/**
 * December Provider 模板 · 运行时装配（W-160；W-231 补标准实时宿主泵接线示例；W-256 收敛到官方宿主泵）
 *
 * 两层：
 *   - `createGameRuntime`：最小可运行运行时（引擎 + Provider + 固定步 RunLoop）；
 *   - `createRealtimeHostPump`：**旧版宿主泵入口（@deprecated）**——W-231 的接线示例，名字与参数签名
 *     保留兼容，内部**薄转发**到 `@mildwinter/runtime` 的官方 `createEnsoHostPump`（W-255，`docs/02 §4.7`）；
 *     模板不再自带 loop / AiDriver / records 的私有复制实现。新代码请直接用官方工厂（映射见下）。
 *
 * 本文件只教接线，不教玩法。
 */

import { guardLifecycle, type EnsoAction, type EnsoResult } from '@mildwinter/enso';
import type { RunLoop } from '@mildwinter/runtime';
import {
  RunLoop as RunLoopImpl,
  ScriptedInputSource,
  createEnsoHostPump,
  type EnsoHostPump,
  type EnsoHostPumpSource,
  type InputSource,
  type SamplingPolicy,
} from '@mildwinter/runtime';
import type { GameEngine } from '@mildwinter/december';
import { createPlaceholderEngine } from './placeholder-scene.js';
import { createGameProvider } from './provider.js';

/** 默认逻辑步长（秒）；调用方可覆盖，但必须显式传进 Provider。 */
export const DEFAULT_STEP_SECONDS = 1 / 60;

export interface GameRuntimeOptions {
  readonly seed?: number;
  readonly stepSeconds?: number;
}

export interface GameRuntime {
  readonly engine: GameEngine;
  readonly provider: ReturnType<typeof createGameProvider>;
  readonly loop: RunLoop;
  readonly seed: number;
  readonly stepSeconds: number;
  /** 释放宿主：成对调用 `loop.dispose()` 与生命周期句柄 `dispose()`（W-237）。 */
  dispose(): void;
}

/** 创建一套最小可运行的游戏运行时（占位场景；无玩法）。 */
export function createGameRuntime(options: GameRuntimeOptions = {}): GameRuntime {
  const seed = options.seed ?? 1;
  const stepSeconds = options.stepSeconds ?? DEFAULT_STEP_SECONDS;
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new RangeError(`stepSeconds 必须是有限正数，收到 ${String(stepSeconds)}`);
  }
  const engine = createPlaceholderEngine(seed, stepSeconds);
  const life = guardLifecycle(createGameProvider(engine, { stepSeconds, seed }), 'december-provider-template');
  const provider = life.provider;
  const loop = new RunLoopImpl({
    step: (dt: number) => {
      engine.update(dt);
    },
  }, { tickRate: 1 / stepSeconds });
  return {
    engine,
    provider,
    loop,
    seed,
    stepSeconds,
    dispose(): void {
      loop.dispose();
      life.dispose();
    },
  };
}

/* ───────────── 旧版宿主泵入口（W-231 示例 → W-256 收敛到官方 createEnsoHostPump） ─────────────
 *
 * 官方实现：`@mildwinter/runtime` 的 `createEnsoHostPump`（W-255，`docs/02-运行时规范.md §4.7`）。
 * 六相位（consumeIntents → step → flushFrameEnd → publishSnapshot → sampleInput → provider.act）、
 * 三入口（advance / stepOnce / advanceTick）、输入 `undefined`／`null`／多动作语义、所有权/dispose、
 * reset 全部收在官方句柄上；本模板只是**旧参数面**（同名同参保兼容），不自己造 loop、AiDriver、
 * 采样或动作记录，也不再私藏另一套泵。
 *
 * 旧 API → 官方 API 参数映射（`createRealtimeHostPump(options)` → `createEnsoHostPump(config)`）：
 *
 *   | 旧 options（本模板）                    | 官方 config（`EnsoHostPumpOptions`）                                        |
 *   |----------------------------------------|------------------------------------------------------------------------------|
 *   | `seed`                                 | 建占位引擎 + `createGameProvider(engine, { stepSeconds, seed })`              |
 *   | `stepSeconds`                          | 同上 + `loopConfig: { tickRate: 1 / stepSeconds }`                            |
 *   | `source`（`InputSource<EnsoAction>`）   | `source`（经相位门适配：非 `playing` 不采样；`reset`/`clear` 透传给底层源）      |
 *   | `samplingPolicy`                       | `samplingPolicy`（原样透传；缺省 `{ sampleEveryNthTick: 1 }`，由官方解析）       |
 *   | `onConsumeIntents`（旧回调不收参数）     | `onConsumeIntents: () => onConsumeIntents()`（相位 1，官方传入的帧号不往旧回调传） |
 *   | （固定，旧 API 无对应项）                 | `inputSourceId: 'ai'`、`label: 'december-provider-template'`、`onStep: (dt) => engine.update(dt)` |
 *
 * 归属（所有权）：本函数把 `createGameProvider(...)` 交给官方工厂，由官方 `guardLifecycle` 包住并把受管
 * 代理交回；官方句柄自建并拥有 `RunLoop`（不传 `loop`，`loopOwnership` 由官方缺省为 `'owned'`），
 * `dispose()` 交官方按 `02 §8.3` 顺序收口。本模板不另建 loop/生命周期句柄、不代销毁、不存第二份记录。
 *
 * 官方新增、旧 API 未暴露的能力：`onFlushFrameEnd`（相位 3 帧末 flush 挂接）、`onPublishSnapshot`（相位 4
 * 快照挂接）、`onAction`/`samples` 观测、同帧多动作（`EnsoAction[]`）、`undefined`（本帧无新采样）与
 * `null`/`[]`（采样到空动作）区分、`advance`/`stepOnce`/`reset`/`latestSnapshot`/`disposed`——
 * 详见 `EnsoHostPump` 与 `docs/02 §4.7`；需要时经返回值的 `official` 取同一官方句柄（或直接用官方工厂）。
 * 旧 API 的 `records` 观测面（`06 §五 ActionRecord` 最小面）由官方 `records` 逐条投影派生，不另存副本。
 *
 * 仍成立的三条硬口径（W-225 定稿；W-256 起由官方泵保证，不再由模板自写）：
 *   1. 推进只发生在宿主帧边界：官方相位 2 的 `onStep` 调 `engine.update(dt)`，别处一律不推；
 *   2. `provider.act` 只投意图、不当时钟：官方相位 6 入队，下一 tick 相位 1 才消费（受理≠生效）；
 *   3. 同一宿主实例既给页面也给评测：`hostPump.provider === provider`，`hostPump.advanceTick` 与 `advanceTick` 同一官方闭包。
 */

/** 宿主泵里的一条动作记录（对齐 06 §五 ActionRecord 的最小面；由官方 `records` 投影派生）。 */
export interface HostPumpActionRecord {
  /** 动作被**投递**时的逻辑帧号（AI 采样取帧边界帧号）。 */
  readonly frame: number;
  readonly sourceId: 'ai' | 'host';
  readonly action: EnsoAction;
  readonly kind: 'accepted' | 'rejected';
  readonly reason?: string;
}

/** 旧版宿主泵的构造选项（W-231 参数面，保持不变；逐项映射见上方注释表）。 */
export interface RealtimeHostPumpOptions {
  readonly seed?: number;
  readonly stepSeconds?: number;
  /** 帧边界采样源（AI／真人同一入口）；缺省＝空脚本（每帧只产出占位 `wait` 意图）。 */
  readonly source?: InputSource<EnsoAction>;
  /** 采样节奏：每 N 个逻辑帧采样一次（属策略面，要写进 describe 的 summary）。 */
  readonly samplingPolicy?: Partial<SamplingPolicy>;
  /** 游戏层在帧边界「消费上一帧以来已受理的意图」的钩子；示例默认空实现（模板不含玩法）。 */
  readonly onConsumeIntents?: () => void;
}

/**
 * 旧版宿主泵句柄：provider ＋ 唯一推进口 ＋ 动作记录。
 *
 * 所有权与生命周期归官方 `EnsoHostPump`（`official` 字段即同一句柄）。
 */
export interface RealtimeHostPump {
  readonly engine: GameEngine;
  readonly provider: ReturnType<typeof createGameProvider>;
  readonly loop: RunLoop;
  /** 旧观测面：按投递顺序的动作记录（由官方 `records` 投影派生）。 */
  readonly records: readonly HostPumpActionRecord[];
  /**
   * 交给 playtest `createWithPump` 的宿主泵：**与 `provider` 同属一局**。
   * 形状与 W-225 定稿的 `PlaytestHostPump` 一致（`provider` ＋ `advanceTick`）。
   */
  readonly hostPump: {
    readonly provider: ReturnType<typeof createGameProvider>;
    advanceTick(count: number): void;
  };
  /** 宿主推进口：推进 count 个完整固定步（官方 `EnsoHostPump.advanceTick`）。 */
  advanceTick(count: number): void;
  /** 帧边界之外手动投一个意图（官方 `submitAction`：受理≠生效；推进仍只在帧边界发生）。 */
  submitAction(action: EnsoAction): EnsoResult;
  /** 释放宿主：官方 `dispose()`（按 `02 §8.3` 顺序收口，幂等）。 */
  dispose(): void;
  /**
   * W-256 新增（只增不改）：底层官方 `EnsoHostPump` 句柄，与 `provider`/`loop`/`records` 同一对象来源。
   * 旧接口够不着的官方能力（`advance`／`stepOnce`／`reset`／`latestSnapshot`／`samples`／`disposed`）走这里。
   */
  readonly official: EnsoHostPump;
}

/**
 * 造一套「标准实时宿主泵」——**@deprecated 请直接用 `@mildwinter/runtime` 的 `createEnsoHostPump`**。
 *
 * 保留 W-231 的同名导出与旧参数签名，内部只做一次参数映射并薄转发官方工厂：
 *   - 相位 1 `consumeIntents` → 官方 `onConsumeIntents`（旧回调不收帧号）；
 *   - 相位 2 `step` → 官方 `onStep` 调 `engine.update(dt)`（唯一推进时钟处）；
 *   - 相位 5/6 采样 → 官方 `sampleInput`（AiDriver ＋ `provider.act` 入队，本模板不再自采样）。
 */
export function createRealtimeHostPump(options: RealtimeHostPumpOptions = {}): RealtimeHostPump {
  const seed = options.seed ?? 1;
  const stepSeconds = options.stepSeconds ?? DEFAULT_STEP_SECONDS;
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new RangeError(`stepSeconds 必须是有限正数，收到 ${String(stepSeconds)}`);
  }
  const engine = createPlaceholderEngine(seed, stepSeconds);
  const source: InputSource<EnsoAction> = options.source ?? new ScriptedInputSource<EnsoAction>([], { kind: 'wait' });

  // 旧 sampleInput 的相位门：非 `playing` 不采样（直接跳过，不调 provider.act）。旧语义保留在源适配层。
  const gatedSource: EnsoHostPumpSource = {
    sample: (frame, snapshot) => (snapshot.status.phase === 'playing' ? source.sample(frame, snapshot) : undefined),
    reset: () => {
      const resettable = source as InputSource<EnsoAction> & { reset?: () => void };
      if (typeof resettable.reset === 'function') resettable.reset();
    },
    clear: () => {
      const clearable = source as InputSource<EnsoAction> & { clear?: () => void };
      if (typeof clearable.clear === 'function') clearable.clear();
    },
  };

  const consumeIntents = options.onConsumeIntents;
  const pump = createEnsoHostPump({
    provider: createGameProvider(engine, { stepSeconds, seed }),
    label: 'december-provider-template',
    source: gatedSource,
    ...(options.samplingPolicy === undefined ? {} : { samplingPolicy: options.samplingPolicy }),
    inputSourceId: 'ai',
    loopConfig: { tickRate: 1 / stepSeconds },
    onStep: (dt: number) => {
      engine.update(dt);
    },
    ...(consumeIntents === undefined ? {} : { onConsumeIntents: () => { consumeIntents(); } }),
  });

  // 官方句柄暴露的是受管 `EnsoProvider`；运行时同一对象，这里按旧签名投回模板的 provider 类型。
  const provider = pump.provider as ReturnType<typeof createGameProvider>;

  const legacyRecords = (): HostPumpActionRecord[] =>
    pump.records.map((record) => ({
      frame: record.frame,
      sourceId: record.sourceId === 'host' ? ('host' as const) : ('ai' as const),
      action: record.action,
      kind: record.kind,
      ...(record.kind === 'rejected' ? { reason: record.reason ?? 'unknown' } : {}),
    }));

  // 旧错误类型兼容（W-237 生命周期矩阵断言）：旧实现 dispose 后推进口由 RunLoop 抛 RunLoopError、
  // submitAction 经 guardLifecycle 受管 provider 抛 EnsoLifecycleError；官方句柄对两者统一抛
  // EnsoHostPumpError(pump-disposed)。这里只把「已 dispose」两路径按旧错误面转发，未 dispose 时直通官方口。
  const advanceTick = (count: number): void => {
    if (pump.disposed) pump.loop.stepOnce(); // 已释放 loop → RunLoopError（旧 loop 路径）
    pump.advanceTick(count);
  };
  const submitAction = (action: EnsoAction): EnsoResult => {
    if (pump.disposed) return pump.provider.act(action); // 受管 provider → EnsoLifecycleError（旧 guardLifecycle 路径）
    return pump.submitAction(action);
  };

  return {
    engine,
    provider,
    loop: pump.loop,
    get records(): readonly HostPumpActionRecord[] {
      return legacyRecords();
    },
    // 与 provider 同源：评测拿到的就是这一局。
    hostPump: { provider, advanceTick },
    advanceTick,
    submitAction,
    dispose(): void {
      pump.dispose();
    },
    official: pump,
  };
}
