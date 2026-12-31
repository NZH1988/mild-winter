/**
 * 官方宿主泵与 Provider 绑定面 —— W-255（阶段十六 · 运行时最后一公里）
 *
 * 依据：`docs/02-运行时规范.md §4.7`（`04fef0f`）
 *   §4.1–4.3 InputSource / AiDriver / 每 tick 固定六相位
 *   §5.3 两条推进入口（advance / stepOnce）与 executeOneTick
 *   §8.1 reset 分工 / §8.3 销毁顺序
 * 以及 `docs/工单/W-255-阶段十六-官方宿主泵与Provider绑定面-小美-20261226.md`
 *
 * 定位：runtime 的宿主绑定工具（**非协议原语**）——不改 `EnsoProvider` 五方法、不加第六方法；
 * `@mildwinter/runtime` 仍只依赖 `@mildwinter/enso`，不 import 三引擎包、不 import playtest；
 * 句柄自身就是 `{ provider, advanceTick }` 结构，天然 TS 兼容 `playtest.createWithPump`。
 *
 * 六相位唯一顺序（每个 tick 严格按序，一字不歪）：
 *   1 consumeIntents → 2 step(dt) → 3 flushFrameEnd → 4 publishSnapshot
 *   → 5 sampleInput（内部走 AiDriver.sampleAt）→ 6 provider.act（只入队）
 *
 * 关键口径：
 *   - 在 tick F 第 4 步发布快照 F 后采样；第 6 步 `provider.act` 只把意图投入待消费队列，
 *     留待 F+1 第 1 步消费——**绝不同 tick 采样同 tick 生效**；
 *   - `advance(realDeltaSeconds)`、`stepOnce()`、`advanceTick(count)` 三入口走同一条
 *     `RunLoop` 相位 / 同一个 `executeOneTick` 路径；`advanceTick` 只走精确固定步、
 *     不碰墙钟累积器；
 *   - 输入空值语义：`undefined`（本帧无新采样）直接跳过；`null` / 空数组是采样空动作
 *     （无动作但属于「有采样」）；同帧多条 `readonly EnsoAction[]` 按确定顺序逐条 `act`；
 *   - 生命周期：用 W-237 `guardLifecycle` 包住 provider；句柄拥有其自建 `RunLoop` 与生命周期
 *     句柄，外部注入既有实例必须在配置显式声明所有权（`loopOwnership`），未声明拒绝创建、
 *     绝不代销毁；`dispose()` 幂等并按 §8.3 顺序收口；
 *   - `reset()` 协调 `provider.reset` 与 `RunLoop` 的 tick、累积器、待消费意图及输入游标，
 *     并清泵自身观测状态与输入源游标。
 */

import {
  guardLifecycle,
  type EnsoAction,
  type EnsoProvider,
  type EnsoRejectReason,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import {
  AiDriver,
  resolveSamplingPolicy,
  type InputSource,
  type SamplingPolicy,
} from '../input-source.js';
import {
  RunLoop,
  type AdvanceResult,
  type RunLoopConfig,
  type TickContext,
  type TickHooks,
} from '../runloop.js';

/** 官方泵受管方法的错误码。 */
export type EnsoHostPumpErrorCode =
  | 'pump-disposed'
  | 'invalid-config'
  | 'invalid-input'
  | 'external-loop-not-fresh';

/**
 * 官方宿主泵专用错误类。
 *
 * 与 provider 生命周期错误分工：泵自身状态/配置/输入错误抛本类；已销毁 provider 的协议调用
 * 仍按 W-237 `guardLifecycle` 契约抛 `EnsoLifecycleError`（`code: 'provider-disposed'`）。
 */
export class EnsoHostPumpError extends Error {
  readonly code: EnsoHostPumpErrorCode;

  constructor(code: EnsoHostPumpErrorCode, message: string) {
    super(message);
    this.name = 'EnsoHostPumpError';
    this.code = code;
  }
}

/**
 * 泵输入源在单个采样点可产出的值（AI 与真人共用同一 `InputSource` 管线）：
 * - `EnsoAction`：单条动作；
 * - `readonly EnsoAction[]`：同帧多条动作（按数组顺序逐条 `provider.act`；空数组＝采样空动作）；
 * - `null`：采样结果为空动作；
 * - `undefined`：本帧无新采样（直接跳过；`AiDriver` 非采样点也返回 `undefined`）。
 */
export type EnsoHostPumpInput = EnsoAction | readonly EnsoAction[] | null | undefined;

/**
 * 泵输入源：`InputSource<EnsoHostPumpInput>` 的宿主扩展。
 *
 * 有状态的输入源（游标、待取队列等）可实现 `reset()`（或兼容 `QueueInputSource` 的 `clear()`），
 * 泵协调 `reset()` 时会调用它把输入游标恢复到初始状态（02 §8.1）。
 */
export interface EnsoHostPumpSource extends InputSource<EnsoHostPumpInput> {
  /** 重置输入源自身游标/队列（优先调用）。 */
  reset?(): void;
  /** 兼容 `QueueInputSource.clear()` 的兜底清理（无 `reset()` 时调用）。 */
  clear?(): void;
}

/** loop 所有权声明：`'owned'` 泵在 dispose 时释放；`'external'` 外部保留，泵不得代毁。 */
export type HostPumpLoopOwnership = 'owned' | 'external';

/** 官方宿主泵构造配置。 */
export interface EnsoHostPumpOptions {
  /** 要绑定的 `EnsoProvider`（必填；泵用 `guardLifecycle` 包住它，句柄暴露受管代理）。 */
  readonly provider: EnsoProvider;
  /** `guardLifecycle` 的 context 标签（仅用于错误信息）；默认 `'enso-host-pump'`。 */
  readonly label?: string;
  /** 帧边界采样源；缺省＝每帧无新采样（不调用 `provider.act`）。 */
  readonly source?: EnsoHostPumpSource;
  /** 采样节奏（属策略，应写入 describe().summary）；默认 `{ sampleEveryNthTick: 1 }`。 */
  readonly samplingPolicy?: Partial<SamplingPolicy>;
  /** 动作记录里的输入来源标识；默认 `'input'`（AI/真人同管线）。 */
  readonly inputSourceId?: string;
  /** 泵自建 `RunLoop` 时使用的配置；注入外部 loop 时不得同时传。 */
  readonly loopConfig?: Partial<RunLoopConfig>;
  /**
   * 外部注入既有 `RunLoop`（必须尚未推进且无待消费意图/游标）。
   * 此时必须显式声明 `loopOwnership`（`'owned'` 或 `'external'`）；未声明直接拒绝创建。
   */
  readonly loop?: RunLoop;
  /** loop 所有权：未传 loop 时默认 `'owned'`；传 loop 时必填。 */
  readonly loopOwnership?: HostPumpLoopOwnership;
  /** 相位 1：消费上一帧边界以来已受理意图的宿主钩子（游戏/Provider 层落账处）。 */
  readonly onConsumeIntents?: (frame: number) => void;
  /** 相位 2：固定步推进（dt = 1/tickRate）。 */
  readonly onStep?: (dt: number, frame: number) => void;
  /** 相位 3：帧末 flush（音频等）挂接点。 */
  readonly onFlushFrameEnd?: (frame: number) => void;
  /** 相位 4：发布本 tick 稳定快照后的观察挂接点（收到与相位 5 采样同一份快照）。 */
  readonly onPublishSnapshot?: (snapshot: EnsoSnapshot, frame: number) => void;
  /** 相位 6：每次 `provider.act` 之后的观察钩子（受理/拒绝结果均可观测）。 */
  readonly onAction?: (record: HostPumpActionRecord) => void;
}

/** 一次 `provider.act` 调用（采样输入或宿主直投）的可观测记录。 */
export interface HostPumpActionRecord {
  /** 动作被投递时的 tick 帧号 F（F 相位 6 入队，实际效果在 F+1 相位 1 消费后可见）。 */
  readonly frame: number;
  /** 同帧动作批次内的 0 起序号（单条＝0；宿主 `submitAction`＝0）。 */
  readonly index: number;
  /** 来源标识：采样输入默认 `'input'`（可配 `inputSourceId`），宿主直投 `'host'`。 */
  readonly sourceId: string;
  readonly action: EnsoAction;
  /** `provider.act` 的原始返回（受理/拒绝）。 */
  readonly result: EnsoResult;
  readonly kind: 'accepted' | 'rejected';
  /** 被拒绝时透传 `result.rejected`（存在时）。 */
  readonly reason?: EnsoRejectReason;
}

/** 单 tick 相位 5/6 的采样结果类别（用于区分 `undefined` 与 `null`/`[]`）。 */
export type HostPumpSampleKind = 'undefined' | 'empty' | 'single' | 'batch';

/** 单 tick 采样观测记录。 */
export interface HostPumpSampleRecord {
  readonly frame: number;
  readonly kind: HostPumpSampleKind;
  /** 本帧采样出的动作条数（`undefined`/`empty` 为 0）。 */
  readonly actionCount: number;
  /** true＝本帧无新采样（未到采样点或 source 返回 `undefined`）；false＝有采样结果（含空采样）。 */
  readonly skipped: boolean;
}

/**
 * 官方宿主泵句柄。
 *
 * 同时天然满足 `PlaytestHostPump` 的结构契约（`readonly provider` + `advanceTick(count)`），
 * 且二者同属一局；不新增任何 `playtest` 依赖。
 */
export interface EnsoHostPump {
  /** 受管 provider（W-237 `guardLifecycle` 代理；泵 dispose 后五方法抛 `provider-disposed`）。 */
  readonly provider: EnsoProvider;
  /** 底层 `RunLoop`（自建或外部注入）。 */
  readonly loop: RunLoop;
  /** 是否已 `dispose()`。 */
  readonly disposed: boolean;
  /** 生效的采样节奏策略。 */
  readonly samplingPolicy: SamplingPolicy;
  /** 相位 4 最新发布的稳定快照（首 tick 前 / reset 后 / dispose 后为 `undefined`）。 */
  readonly latestSnapshot: EnsoSnapshot | undefined;
  /** 按调用顺序累积的动作记录（受理/拒绝）。 */
  readonly records: readonly HostPumpActionRecord[];
  /** 按 tick 累积的采样观测记录（区分 undefined / 空采样 / 单条 / 多条）。 */
  readonly samples: readonly HostPumpSampleRecord[];
  /** 真实时间入口：走 `RunLoop.advance`（累积器、同一六相位）。 */
  advance(realDeltaSeconds: number): AdvanceResult;
  /** 精确推进一帧，不碰累积器（同一六相位）。 */
  stepOnce(): TickContext;
  /** 精确推进 `count` 个固定步（逐次 `stepOnce`，同一六相位，不碰累积器）。 */
  advanceTick(count: number): void;
  /**
   * 宿主直投一条动作：直接调用 `provider.act`（只入队、不推进时钟）并记录。
   * 便捷口，供宿主/模板旧 API 映射；不绕过六相位，不推进任何 tick。
   */
  submitAction(action: EnsoAction): EnsoResult;
  /** 协调重置：`provider.reset` + `RunLoop.reset` + 泵观测状态 + 输入源游标（02 §8.1）。 */
  reset(options?: { readonly seed?: number }): void;
  /** 幂等销毁：按 02 §8.3 顺序收口。 */
  dispose(): void;
}

function isActionLike(value: unknown): value is EnsoAction {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 创建官方宿主泵（`02 §4.7`）。
 *
 * 六相位、三入口、输入语义、所有权/dispose 与 reset 契约全部收口在本函数返回的句柄上；
 * 不新增强制配置或隐式全局单例。
 */
export function createEnsoHostPump(options: EnsoHostPumpOptions): EnsoHostPump {
  if (options === null || typeof options !== 'object') {
    throw new EnsoHostPumpError('invalid-config', 'createEnsoHostPump 需要配置对象');
  }
  const rawProvider = options.provider;
  if (rawProvider === null || (typeof rawProvider !== 'object' && typeof rawProvider !== 'function')) {
    throw new EnsoHostPumpError('invalid-config', 'createEnsoHostPump 需要 provider 实例');
  }

  // ── loop 所有权解析：外部注入必须显式声明，未声明不得代销毁 ──
  const externalLoop = options.loop;
  let loopOwnership: HostPumpLoopOwnership;
  if (externalLoop !== undefined) {
    if (options.loopOwnership === undefined) {
      throw new EnsoHostPumpError(
        'invalid-config',
        '外部注入 loop 必须在配置中显式声明 loopOwnership（"owned" 或 "external"）；未声明不得代为销毁',
      );
    }
    if (options.loopOwnership !== 'owned' && options.loopOwnership !== 'external') {
      throw new EnsoHostPumpError(
        'invalid-config',
        `loopOwnership 只能为 owned 或 external，收到 ${String(options.loopOwnership)}`,
      );
    }
    if (options.loopConfig !== undefined) {
      throw new EnsoHostPumpError(
        'invalid-config',
        '注入外部 loop 时不得同时传 loopConfig（配置由外部 loop 持有）',
      );
    }
    if (!(externalLoop instanceof RunLoop)) {
      throw new EnsoHostPumpError('invalid-config', 'options.loop 必须是 RunLoop 实例');
    }
    if (externalLoop.isDisposed) {
      throw new EnsoHostPumpError('invalid-config', '外部注入的 loop 已 dispose，不能接管');
    }
    if (
      externalLoop.frame !== 0 ||
      externalLoop.accumulator !== 0 ||
      externalLoop.consumedIntentCount !== 0 ||
      externalLoop.pendingIntents.length !== 0 ||
      Object.keys(externalLoop.inputCursors).length !== 0
    ) {
      throw new EnsoHostPumpError(
        'external-loop-not-fresh',
        '外部注入的 loop 必须尚未推进且无待消费意图/游标（不能半途接管既有 RunLoop）',
      );
    }
    loopOwnership = options.loopOwnership;
  } else {
    if (options.loopOwnership === 'external') {
      throw new EnsoHostPumpError(
        'invalid-config',
        '未注入 loop 时 loopOwnership 不能为 external（泵会自建并拥有 loop）',
      );
    }
    if (options.loopOwnership !== undefined && options.loopOwnership !== 'owned') {
      throw new EnsoHostPumpError(
        'invalid-config',
        `loopOwnership 只能为 owned 或 external，收到 ${String(options.loopOwnership)}`,
      );
    }
    loopOwnership = 'owned';
  }

  const samplingPolicy = resolveSamplingPolicy(options.samplingPolicy);
  const inputSourceId = options.inputSourceId ?? 'input';
  if (typeof inputSourceId !== 'string' || inputSourceId.length === 0) {
    throw new EnsoHostPumpError('invalid-config', 'inputSourceId 必须是非空字符串');
  }

  // W-237：provider 一律经 guardLifecycle 包住；句柄对外只暴露受管代理。
  const life = guardLifecycle(rawProvider, options.label ?? 'enso-host-pump');
  const provider = life.provider;

  const source: EnsoHostPumpSource = options.source ?? { sample: () => undefined };
  const driver = new AiDriver<EnsoHostPumpInput>(source, samplingPolicy);

  const records: HostPumpActionRecord[] = [];
  const samples: HostPumpSampleRecord[] = [];
  let latestSnapshot: EnsoSnapshot | undefined;
  let disposed = false;

  // 回调存为可变引用：dispose 第 3 步清空（清帧末 flush/音频回调与监听引用）。
  let onConsumeIntents = options.onConsumeIntents;
  let onStep = options.onStep;
  let onFlushFrameEnd = options.onFlushFrameEnd;
  let onPublishSnapshot = options.onPublishSnapshot;
  let onAction = options.onAction;

  let previousHooks: TickHooks | undefined;
  let hooksBoundExternally = false;

  const pushSample = (
    frame: number,
    kind: HostPumpSampleKind,
    actionCount: number,
    skipped: boolean,
  ): void => {
    samples.push({ frame, kind, actionCount, skipped });
  };

  const runAction = (
    frame: number,
    index: number,
    sourceId: string,
    action: EnsoAction,
  ): EnsoResult => {
    // 相位 6：act 只把意图投入待消费队列（是否受理由 provider 决定），不推进任何时钟。
    const result = provider.act(action);
    const record: HostPumpActionRecord = {
      frame,
      index,
      sourceId,
      action,
      result,
      kind: result.ok ? 'accepted' : 'rejected',
      ...(result.ok || result.rejected === undefined ? {} : { reason: result.rejected }),
    };
    records.push(record);
    onAction?.(record);
    return result;
  };

  const handleSampled = (frame: number, sampled: EnsoHostPumpInput): void => {
    // 非采样帧 / source 返回 undefined：本帧无新采样，直接跳过（不调用 act）。
    if (sampled === undefined) {
      pushSample(frame, 'undefined', 0, true);
      return;
    }
    // 采样结果为空动作：属于「有采样」，与 undefined 区分记录，同样不调用 act。
    if (sampled === null) {
      pushSample(frame, 'empty', 0, false);
      return;
    }
    if (Array.isArray(sampled)) {
      const actions = sampled as readonly EnsoAction[];
      if (actions.length === 0) {
        pushSample(frame, 'empty', 0, false);
        return;
      }
      // 先整体校验形状再逐条投递：坏输入不会只投一半。
      for (let index = 0; index < actions.length; index += 1) {
        const action = actions[index];
        if (!isActionLike(action)) {
          throw new EnsoHostPumpError(
            'invalid-input',
            `sampleInput 第 ${index} 条不是合法动作对象（frame=${frame}）`,
          );
        }
      }
      pushSample(frame, 'batch', actions.length, false);
      for (let index = 0; index < actions.length; index += 1) {
        // 同帧多条按确定顺序逐条 provider.act，不得只取 [0] 丢后续。
        runAction(frame, index, inputSourceId, actions[index] as EnsoAction);
      }
      return;
    }
    if (!isActionLike(sampled)) {
      throw new EnsoHostPumpError(
        'invalid-input',
        `sampleInput 返回值既不是动作也不是动作数组（frame=${frame}）`,
      );
    }
    pushSample(frame, 'single', 1, false);
    runAction(frame, 0, inputSourceId, sampled);
  };

  // 六相位钩子：由 RunLoop.executeOneTick 按固定顺序调用。
  // 每个钩子先看 disposed：若在 tick 中途被 dispose，剩余相位直接收手，不触碰已释放的生命周期。
  const hooks: TickHooks = {
    // 相位 1：消费上一帧边界以来已受理的意图。
    consumeIntents: () => {
      if (disposed) return;
      onConsumeIntents?.(loop.frame);
    },
    // 相位 2：固定步推进（唯一推进模拟的地方由宿主钩子决定）。
    step: (dt: number) => {
      if (disposed) return;
      onStep?.(dt, loop.frame);
    },
    // 相位 3：帧末 flush（音频等），可挂接。
    flushFrameEnd: () => {
      if (disposed) return;
      onFlushFrameEnd?.(loop.frame);
    },
    // 相位 4：发布本 tick 的稳定快照（先取快照存下，再通知观察钩子）。
    publishSnapshot: () => {
      if (disposed) return;
      const frame = loop.frame;
      const snapshot = provider.snapshot();
      latestSnapshot = snapshot;
      onPublishSnapshot?.(snapshot, frame);
    },
    // 相位 5 + 6：到采样点由 AiDriver.sampleAt 采样（读取第 4 步发布的同一份快照），
    // 再把采样出的动作按确定顺序逐条 provider.act（只入队，留待下一 tick 第 1 步消费）。
    sampleInput: (frame: number) => {
      if (disposed) return;
      const snapshot = latestSnapshot;
      if (snapshot === undefined) return;
      const sampled = driver.sampleAt(frame, snapshot);
      handleSampled(frame, sampled);
    },
  };

  let loop: RunLoop;
  if (externalLoop !== undefined) {
    // 接管外部注入的既有 RunLoop：绑定六相位钩子并记住先前钩子，销毁时归还。
    previousHooks = externalLoop.bindHooks(hooks);
    hooksBoundExternally = true;
    loop = externalLoop;
  } else {
    loop = new RunLoop(hooks, options.loopConfig);
  }

  const assertPumpLive = (operation: string): void => {
    if (disposed) {
      throw new EnsoHostPumpError(
        'pump-disposed',
        `EnsoHostPump 已 dispose，不能再调用 ${operation}（02 §8.1/§8.3）`,
      );
    }
  };

  // 三入口共用 RunLoop 同一 executeOneTick 路径；advanceTick 只走精确固定步、不碰累积器。
  const advance = (realDeltaSeconds: number): AdvanceResult => {
    assertPumpLive('advance');
    return loop.advance(realDeltaSeconds);
  };

  const stepOnce = (): TickContext => {
    assertPumpLive('stepOnce');
    return loop.stepOnce();
  };

  const advanceTick = (count: number): void => {
    assertPumpLive('advanceTick');
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`advanceTick：count 须为非负整数，收到 ${String(count)}`);
    }
    for (let index = 0; index < count; index += 1) {
      loop.stepOnce();
    }
  };

  const submitAction = (action: EnsoAction): EnsoResult => {
    assertPumpLive('submitAction');
    if (!isActionLike(action)) {
      throw new EnsoHostPumpError('invalid-input', 'submitAction 需要合法动作对象');
    }
    return runAction(loop.frame, 0, 'host', action);
  };

  const reset = (resetOptions?: { readonly seed?: number }): void => {
    assertPumpLive('reset');
    // 1) 先重置游戏事实（失败则不动运行时，避免半重置）。
    provider.reset(resetOptions);
    // 2) 再重置运行时：tick / 累积器 / 待消费意图 / 输入游标。
    loop.reset();
    // 3) 清泵观测状态与输入源游标，使重置后与全新局同序列。
    latestSnapshot = undefined;
    records.length = 0;
    samples.length = 0;
    if (typeof source.reset === 'function') {
      source.reset();
    } else if (typeof source.clear === 'function') {
      source.clear();
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    // 1) 停真实时间泵/调度：立即门控全部受管入口；自有 loop 释放（外部 loop 不代销毁）。
    disposed = true;
    const ownsLoop = loopOwnership === 'owned';
    if (ownsLoop && hooksBoundExternally && previousHooks !== undefined) {
      // 自有外部 loop 即将被 dispose：先归还钩子（bindHooks 要求活实例），再释放 loop。
      loop.bindHooks(previousHooks);
      hooksBoundExternally = false;
      previousHooks = undefined;
    }
    if (ownsLoop) {
      loop.dispose();
    }
    // 2) 解挂并释放 provider 生命周期句柄：阻止新的协议访问（五方法一律 provider-disposed）。
    life.dispose();
    // 3) 清帧末 flush/音频回调与监听引用；外部保留的 loop 归还先前钩子，防止销毁后幽灵调用。
    if (hooksBoundExternally && previousHooks !== undefined) {
      loop.bindHooks(previousHooks);
      hooksBoundExternally = false;
      previousHooks = undefined;
    }
    onConsumeIntents = undefined;
    onStep = undefined;
    onFlushFrameEnd = undefined;
    onPublishSnapshot = undefined;
    onAction = undefined;
    latestSnapshot = undefined;
  };

  return {
    get provider(): EnsoProvider {
      return provider;
    },
    get loop(): RunLoop {
      return loop;
    },
    get disposed(): boolean {
      return disposed;
    },
    get samplingPolicy(): SamplingPolicy {
      return samplingPolicy;
    },
    get latestSnapshot(): EnsoSnapshot | undefined {
      return latestSnapshot;
    },
    get records(): readonly HostPumpActionRecord[] {
      return records;
    },
    get samples(): readonly HostPumpSampleRecord[] {
      return samples;
    },
    advance,
    stepOnce,
    advanceTick,
    submitAction,
    reset,
    dispose,
  };
}
