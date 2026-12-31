/**
 * 固定步运行时泵 —— W-001
 *
 * 依据：`docs/02-运行时规范.md` v1.0
 *   §三 配置与不变量 R1–R6
 *   §五 累积器算法（含浮点容差与 discard「丢整帧、保小数」）
 *   §六 页面可见性与失焦
 *   §八 重置与销毁
 *
 * 边界（工单第八节）：本文件不碰渲染、插值、输入事件绑定、物理积分、存档格式，
 * 也不决定"这一帧是什么玩法"——它只决定**什么时候推进一帧**，以及推进时**相位固定**。
 */

/** 溢出策略。§5.2：两种策略产生不同后续快照，恢复时不得更换。 */
import type { PendingIntent } from './snapshot.js';

export type OverflowPolicy = 'discard' | 'carry';

export interface RunLoopConfig {
  /** 每秒逻辑帧数。默认 60；必须为有限正数。 */
  tickRate: number;
  /** 单次 advance 最多补跑的逻辑帧数。默认 5；必须为正整数。 */
  maxCatchUpTicks: number;
  /** 超出补跑上限后的处理。默认 discard。 */
  overflowPolicy: OverflowPolicy;
  /** 失焦恢复间隔达到多少毫秒时丢弃该间隔。默认 200；必须为非负有限数。 */
  visibilityResetMs: number;
}

export const DEFAULT_RUNLOOP_CONFIG: Readonly<RunLoopConfig> = Object.freeze({
  tickRate: 60,
  maxCatchUpTicks: 5,
  overflowPolicy: 'discard' as OverflowPolicy,
  visibilityResetMs: 200,
});

/**
 * 比率容差（§3.2）。`acc / dt` 在浮点下常得 0.9999999999999999，
 * 直接 floor 会周期性少跑一帧——表现为极低概率的"卡一下"，最难查。
 *
 * 取 1e-9 而非规范字面的 1e-10：工单验收 §七·1 的构造值
 * `acc/dt = 0.9999999999` 与整帧的差**恰好等于** 1e-10，
 * 而浮点表示把它变成 1.0000000000000002e-10 —— 用 1e-10 会漏判成 0 帧。
 * 1e-9 留了 10 倍余量，仍远小于半帧（0.5），不会把真正不足一帧的输入误判成整帧
 * （见测试「显著不足一帧时确实不跑」）。
 */
export const NEAR_TICK_RATIO_EPSILON = 1e-9;

/** 每个逻辑帧的固定相位（§4.3）。六步顺序不可调换。 */
export interface TickHooks {
  /** 1. 消费上一帧边界以来已受理的意图，按确定顺序应用。 */
  consumeIntents?(): void;
  /** 2. 引擎或游戏的固定步推进。运行时把 dt 交出去。 */
  step(dt: number): void;
  /** 3. step 完成后、下一 tick 开始前，flush 音频等帧末请求。 */
  flushFrameEnd?(): void;
  /** 4. 发布本 tick 的稳定快照。 */
  publishSnapshot?(): void;
  /** 5. 到达采样点时读取稳定快照并采样输入源（AI／真人同一入口）。 */
  sampleInput?(frame: number): void;
}

export interface AdvanceResult {
  /** 本次实际推进的逻辑帧数。 */
  readonly ticks: number;
  /** 因超出 maxCatchUpTicks 被丢弃的整帧数（仅 discard 策略非零）。 */
  readonly dropped: number;
  /** 本次结束时累积器余量。 */
  readonly accumulator: number;
}

export interface TickContext {
  readonly frame: number;
  readonly dt: number;
  /**
   * 累计时间（秒）= frame * dt（W-111 M4）。
   *
   * 与 shared 层 `GameClock`（`time/clock.ts` 的 frame / dt / elapsed）结构兼容，
   * 可**直接**作为 GameClock 形参传入（如 audio 模块），无需手写适配层。
   *
   * 口径：与 `GameClock` 一致——`elapsed` 由 frame 与 dt 同一乘积产出，
   * 不采用 frame / tickRate 直接算（两者可能差 1 ULP，见 shared `fixed-clock.ts` 注释）。
   */
  readonly elapsed: number;
}

/** 运行时自身的错误。distinguishing 于游戏/引擎错误，便于测试断言。 */
export class RunLoopError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunLoopError';
  }
}

function resolveConfig(input: Partial<RunLoopConfig>): RunLoopConfig {
  const tickRate = input.tickRate ?? DEFAULT_RUNLOOP_CONFIG.tickRate;
  if (!Number.isFinite(tickRate) || tickRate <= 0) {
    throw new RunLoopError(`RunLoopConfig.tickRate 必须为有限正数，收到 ${tickRate}`);
  }

  const maxCatchUpTicks = input.maxCatchUpTicks ?? DEFAULT_RUNLOOP_CONFIG.maxCatchUpTicks;
  if (!Number.isInteger(maxCatchUpTicks) || maxCatchUpTicks <= 0) {
    throw new RunLoopError(
      `RunLoopConfig.maxCatchUpTicks 必须为正整数，收到 ${maxCatchUpTicks}`,
    );
  }

  const overflowPolicy = input.overflowPolicy ?? DEFAULT_RUNLOOP_CONFIG.overflowPolicy;
  if (overflowPolicy !== 'discard' && overflowPolicy !== 'carry') {
    throw new RunLoopError(
      `RunLoopConfig.overflowPolicy 只能为 discard 或 carry，收到 ${String(overflowPolicy)}`,
    );
  }

  const visibilityResetMs = input.visibilityResetMs ?? DEFAULT_RUNLOOP_CONFIG.visibilityResetMs;
  if (!Number.isFinite(visibilityResetMs) || visibilityResetMs < 0) {
    throw new RunLoopError(
      `RunLoopConfig.visibilityResetMs 必须为非负有限数，收到 ${visibilityResetMs}`,
    );
  }

  return { tickRate, maxCatchUpTicks, overflowPolicy, visibilityResetMs };
}

/**
 * 固定步泵。
 *
 * 两条推进入口（§5.3）共用同一个 `executeOneTick`：
 *   - `advance(realDeltaSeconds)`：真实时间泵驱动，走累积器（线上路径）
 *   - `stepOnce()`：测试/逐帧调试，精确推进一帧，**不碰累积器**（测试路径）
 *
 * 相位一致是硬要求：两条入口都不得跳过 consumeIntents / flushFrameEnd / publishSnapshot / sampleInput。
 */
export class RunLoop {
  private readonly configValue: RunLoopConfig;
  private hooks: TickHooks;
  private accumulatorValue = 0;
  private nextFrame = 0;
  private paused = false;
  private hidden = false;
  private disposed = false;
  // ── W-111 M2：待消费意图队列 / 全局消费进度 / 输入源恢复点 ──
  private pendingIntentsValue: PendingIntent[] = [];
  private consumedIntentCountValue = 0;
  private inputCursorsValue: Record<string, unknown> = {};

  constructor(hooks: TickHooks, config: Partial<RunLoopConfig> = {}) {
    this.configValue = resolveConfig(config);
    this.hooks = hooks;
  }

  /**
   * W-255：绑定/替换相位钩子，并返回先前钩子。
   *
   * 仅用于官方宿主泵 `createEnsoHostPump` 接管外部注入的既有 RunLoop（以及销毁时归还先前钩子）；
   * 不改变既有算法与相位顺序，也不改变任何旧调用方的行为。已 dispose 的实例不可再绑定。
   */
  bindHooks(hooks: TickHooks): TickHooks {
    this.assertLive('bindHooks');
    const previous = this.hooks;
    this.hooks = hooks;
    return previous;
  }

  /** 生效配置（冻结副本语义：只读引用，恢复校验以此逐字段比较）。 */
  get config(): Readonly<RunLoopConfig> {
    return this.configValue;
  }

  /** 一个逻辑帧的时长，恒为 1/tickRate（R1）。 */
  get tickDuration(): number {
    return 1 / this.configValue.tickRate;
  }

  /** 下一个要推进的帧序号（0 起）。 */
  get frame(): number {
    return this.nextFrame;
  }

  /** 累积器余量。 */
  get accumulator(): number {
    return this.accumulatorValue;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isHidden(): boolean {
    return this.hidden;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** 待消费意图队列（只读视图；消费走 takeNextIntent，不移除元素）。 */
  get pendingIntents(): readonly PendingIntent[] {
    return this.pendingIntentsValue;
  }

  /** 已消费条数（全局下标）。 */
  get consumedIntentCount(): number {
    return this.consumedIntentCountValue;
  }

  /** 输入源恢复点（opaque，运行时只存不解释）。 */
  get inputCursors(): Readonly<Record<string, unknown>> {
    return this.inputCursorsValue;
  }

  /**
   * 按真实时间推进（§5.1 逐行）。
   *
   * - R1：dt 恒为 1/tickRate，与传入 delta 无关
   * - R2：单次推进帧数 ≤ maxCatchUpTicks
   * - R3：discard 策略处理后累积器 ∈ [0, dt)
   * - R4：pause 或 hidden 期间不推进、不累积
   */
  advance(realDeltaSeconds: number): AdvanceResult {
    this.assertLive('advance');
    if (!Number.isFinite(realDeltaSeconds) || realDeltaSeconds < 0) {
      throw new RunLoopError(
        `advance 需要有限非负秒数，收到 ${String(realDeltaSeconds)}`,
      );
    }

    // R4：暂停或页面隐藏期间，真实时间不进累积器。
    if (this.paused || this.hidden) {
      return { ticks: 0, dropped: 0, accumulator: this.accumulatorValue };
    }

    const dt = this.tickDuration;
    const acc = this.accumulatorValue + realDeltaSeconds;
    const ratio = acc / dt;
    if (!Number.isFinite(ratio)) {
      throw new RunLoopError(`累积器比率超出可表示范围（acc=${acc}, dt=${dt}）`);
    }

    // §3.2 浮点容差：接近整数时取 round，否则 floor。
    const nearest = Math.round(ratio);
    const available =
      Math.abs(ratio - nearest) <= NEAR_TICK_RATIO_EPSILON ? nearest : Math.floor(ratio);

    // R2：单帧补跑上限。
    const ticks = Math.min(available, this.configValue.maxCatchUpTicks);
    const excess = available - ticks;

    this.accumulatorValue = acc;

    for (let index = 0; index < ticks; index += 1) {
      this.accumulatorValue = Math.max(0, this.accumulatorValue - dt);
      this.executeOneTick();
    }

    // §5.2 discard：丢整帧、保小数。
    let dropped = 0;
    if (excess > 0 && this.configValue.overflowPolicy === 'discard') {
      dropped = excess;
      this.accumulatorValue = Math.max(0, this.accumulatorValue - excess * dt);
    }

    return { ticks, dropped, accumulator: this.accumulatorValue };
  }

  /**
   * 精确推进一个逻辑帧，且不改变累积器（R5）。
   *
   * 相位与 advance 完全相同——这是"测试通过但线上漂"的唯一防线。
   */
  stepOnce(): TickContext {
    this.assertLive('stepOnce');
    const before = this.accumulatorValue;
    const frame = this.nextFrame;
    this.executeOneTick();
    // 自我守则：任何未来改动若让 stepOnce 碰累积器，这里立刻炸。
    if (this.accumulatorValue !== before) {
      throw new RunLoopError('stepOnce 不得修改累积器（R5）');
    }
    // W-111 M4：dt 只取一次，elapsed 由同一乘积产出（与 shared GameClock 同口径）
    const dt = this.tickDuration;
    return { frame, dt, elapsed: frame * dt };
  }

  pause(): void {
    this.assertLive('pause');
    this.paused = true;
  }

  resume(): void {
    this.assertLive('resume');
    this.paused = false;
  }

  /**
   * 页面可见性（§六）。
   *
   * hidden 期间 advance 不推进也不累积（与 pause 同效，但语义不同：
   * 一个是用户暂停，一个是浏览器停止 rAF）。
   */
  setHidden(hidden: boolean): void {
    this.assertLive('setHidden');
    this.hidden = hidden;
  }

  /**
   * 从隐藏恢复。
   *
   * 间隔 ≥ visibilityResetMs → 丢弃该间隔、累积器归零（这段时间没有发生模拟）；
   * 间隔更短 → 按正常时间计入，走同一条 advance 路径。
   */
  resumeFromHidden(elapsedMs: number): void {
    this.assertLive('resumeFromHidden');
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new RunLoopError(`resumeFromHidden 需要有限非负毫秒数，收到 ${String(elapsedMs)}`);
    }
    this.hidden = false;
    if (elapsedMs >= this.configValue.visibilityResetMs) {
      this.accumulatorValue = 0;
      return;
    }
    this.advance(elapsedMs / 1000);
  }

  /** 重置泵状态，不销毁实例（§8.1：reset 后可再次 start）。 */
  reset(): void {
    this.assertLive('reset');
    this.accumulatorValue = 0;
    this.nextFrame = 0;
    this.paused = false;
    this.hidden = false;
    // M2：队列整体清空并归零进度（唯一允许裁剪的时机）
    this.pendingIntentsValue = [];
    this.consumedIntentCountValue = 0;
    this.inputCursorsValue = {};
  }

  /** 终止运行时。幂等；此后除 dispose 外的一切调用抛错（R6）。 */
  dispose(): void {
    this.disposed = true;
    this.pendingIntentsValue = [];
    this.consumedIntentCountValue = 0;
    this.inputCursorsValue = {};
  }

  /**
   * 从快照恢复泵状态（§7.3）。
   *
   * 调用方必须先用 `assertRestorable(currentConfig, snapshot)` 校验配置与结构；
   * 本方法只落值，不重复解释配置语义。顺序不可颠倒——先校验、后落值，
   * 才能保证失败时不留下"只恢复了一半"的运行时。
   */
  restore(state: {
    readonly frame: number;
    readonly accumulator: number;
    /** M2：待消费意图队列（原样写回，不裁剪、不消费）。 */
    readonly pendingIntents?: readonly PendingIntent[] | undefined;
    /** M2：已消费条数（原样写回，不 +1 不 -1）。 */
    readonly consumedIntentCount?: number | undefined;
    /** M2：输入源恢复点（opaque，只存不解释）。 */
    readonly inputCursors?: Readonly<Record<string, unknown>> | undefined;
  }): void {
    this.assertLive('restore');
    if (!Number.isInteger(state.frame) || state.frame < 0) {
      throw new RunLoopError(`恢复失败：frame 必须为非负整数，收到 ${String(state.frame)}`);
    }
    if (!Number.isFinite(state.accumulator) || state.accumulator < 0) {
      throw new RunLoopError(
        `恢复失败：accumulator 必须为非负有限数，收到 ${String(state.accumulator)}`,
      );
    }
    // 先校验后落值：失败不得留下「只恢复了一半」的运行时
    const intents = state.pendingIntents ?? [];
    const count = state.consumedIntentCount ?? 0;
    if (!Number.isInteger(count) || count < 0 || count > intents.length) {
      throw new RunLoopError(
        `恢复失败：consumedIntentCount=${String(count)} 必须是 0..pendingIntents.length(${intents.length}) 的整数`,
      );
    }
    this.nextFrame = state.frame;
    this.accumulatorValue = state.accumulator;
    this.pendingIntentsValue = [...intents];
    this.consumedIntentCountValue = count;
    this.inputCursorsValue = { ...(state.inputCursors ?? {}) };
    this.paused = false;
    this.hidden = false;
  }

  /**
   * 受理一条意图（入队，不消费）。
   *
   * M2：入队只 push，**不移除**；消费由 `takeNextIntent` 推进下标。
   */
  enqueueIntent(intent: PendingIntent): void {
    this.assertLive('enqueueIntent');
    if (typeof intent.sourceId !== 'string' || intent.sourceId.length === 0) {
      throw new RunLoopError('enqueueIntent：sourceId 必须是非空字符串');
    }
    if (!Number.isInteger(intent.acceptedAtFrame)) {
      throw new RunLoopError('enqueueIntent：acceptedAtFrame 必须是整数');
    }
    this.pendingIntentsValue.push(intent);
  }

  /**
   * 取走下一条待消费意图（消费一条，进度 +1）。
   *
   * **不移除数组元素**——`consumedIntentCount` 是下标，裁剪会让下标与长度脱钩。
   * 队列清空只发生在 reset / dispose / 整体重建。
   */
  takeNextIntent(): PendingIntent | undefined {
    this.assertLive('takeNextIntent');
    if (this.consumedIntentCountValue >= this.pendingIntentsValue.length) return undefined;
    const intent = this.pendingIntentsValue[this.consumedIntentCountValue];
    this.consumedIntentCountValue += 1;
    return intent;
  }

  /** 写入一个输入源的恢复点（opaque，运行时只存不解释）。 */
  setInputCursor(sourceId: string, cursor: unknown): void {
    this.assertLive('setInputCursor');
    if (typeof sourceId !== 'string' || sourceId.length === 0) {
      throw new RunLoopError('setInputCursor：sourceId 必须是非空字符串');
    }
    this.inputCursorsValue[sourceId] = cursor;
  }

  /** 是否已 dispose。供外层在销毁顺序里判断（§8.3）。 */
  get disposedOnce(): boolean {
    return this.disposed;
  }

  /**
   * 每个逻辑帧的唯一执行体（§4.3 六步相位）。
   *
   * advance 与 stepOnce 都只能走这里：任何"测试入口少跑几步"的实现
   * 都会造成测试与线上行为分叉。
   */
  private executeOneTick(): void {
    const frame = this.nextFrame;
    const dt = this.tickDuration;

    this.hooks.consumeIntents?.();
    this.hooks.step(dt);
    this.hooks.flushFrameEnd?.();
    this.hooks.publishSnapshot?.();
    this.hooks.sampleInput?.(frame);

    this.nextFrame += 1;
  }

  private assertLive(operation: string): void {
    if (this.disposed) {
      throw new RunLoopError(`RunLoop 已 dispose，不能再调用 ${operation}（R6）`);
    }
  }
}
