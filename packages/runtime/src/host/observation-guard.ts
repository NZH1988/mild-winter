/**
 * 宿主侧「陈旧观测」外层守卫 —— W-313 K-06（宿主工具，非协议原语）
 *
 * 背景（G-003 / G-025 实证）：模型取 F 帧快照后，若世界在慢推理期间被外部推进了若干 tick，
 * 基于旧观测产出的动作仍可能被受理（`ok:true`），打到已经漂移的世界上。
 * 本模块提供一个**纯判定、零副作用**的外层守卫：调用方在写入前先回答一个问题——
 * 「我基于第几帧做的决策」与「当前协议逻辑帧」是否仍在允许的滞后窗口内？
 *
 * 设计边界：
 *   - 唯一时间基准是协议逻辑帧 `snapshot.frame`，由注入的 `getCurrentFrame()` 读取
 *     （典型用法 `() => provider.snapshot().frame`）；**不读引擎内部业务 tick，不读墙钟**。
 *   - 守卫只做判定：内部绝不调用 `act` / `submit` / `stepOnce` 或任何写入方法，
 *     不修改任何快照 / Provider。通过（`ok:true`）后由调用方自行调用
 *     `bridge.enqueueAct` 或 `provider.act`。
 *   - 它不是协议原语：不改 `EnsoProvider` 五方法、不加第六方法、不新增协议错误码。
 *
 * 适用边界：K-06 防的是「慢推理期间世界被外部推进导致基于旧观测决策错位」（G-003／G-025），
 * **不能**解释或掩盖单进程地图生成逻辑 bug（G-012 已证伪归因）。
 *
 * 判定规则：
 *   - `expectedFrame` 必须是非负安全整数（观测所基于的协议逻辑帧）。
 *   - `maxLagTicks` 默认 `0`（严格同帧）；合法值＝非负安全整数或 `Infinity`
 *     （显式 `Infinity` 关闭滞后上限，但仍保留负滞后检查）。
 *   - `lagTicks = currentFrame - expectedFrame`；
 *     通过当且仅当 `lagTicks >= 0 && (maxLagTicks === Infinity || lagTicks <= maxLagTicks)`。
 *   - **负 lag 一并拒绝**：基准帧晚于当前帧，说明时间倒流或拿错了世界实例，同样不给通过。
 *   - 参数校验（`expectedFrame` / `maxLagTicks` / 回调形状）在调用 `getCurrentFrame` 之前完成；
 *     `getCurrentFrame` 返回非有限数或非安全整数时抛参数错误；参数错误绝不包装成 `ok:false`。
 *     回调自身抛出的错误原样透传（不吞错、不误判为 stale）。
 *
 * 组合范式（先守卫、后写入）：
 * ```ts
 * const check = checkExpectedFrame({
 *   expectedFrame: snapshot.frame,
 *   getCurrentFrame: () => provider.snapshot().frame,
 * });
 * if (!check.ok) {
 *   // 观测已陈旧：不要 act，重新取快照再决策
 *   return { kind: 'stale', lagTicks: check.lagTicks };
 * }
 * return provider.act(action);
 * ```
 */

/** 拒绝原因（本模块唯一拒绝原因；不新增协议错误码）。 */
export type ExpectedFrameRejectReason = 'stale-observation';

/** 参数错误定位字段（仅用于错误消息与测试断言，不是协议字段）。 */
export type ExpectedFrameParamField =
  | 'options'
  | 'expectedFrame'
  | 'maxLagTicks'
  | 'getCurrentFrame'
  | 'currentFrame';

/**
 * 守卫参数错误：统一继承 `RangeError`，便于调用方既可按 `ExpectedFrameGuardError` 精确捕获，
 * 也可按 `RangeError` 宽捕获。**绝不以 `ok:false` 返回**——参数错误是编程错误，不是「观测陈旧」。
 */
export class ExpectedFrameGuardError extends RangeError {
  readonly field: ExpectedFrameParamField;
  readonly detail: string;

  constructor(field: ExpectedFrameParamField, detail: string) {
    super(`expectedFrame 守卫参数错误（${field}）：${detail}`);
    this.name = 'ExpectedFrameGuardError';
    this.field = field;
    this.detail = detail;
  }
}

export interface ExpectedFrameCheckOptions {
  /** 观测所基于的协议逻辑帧（`snapshot.frame`）；必须是非负安全整数。 */
  readonly expectedFrame: number;
  /** 读取当前协议逻辑帧，典型用法 `() => provider.snapshot().frame`；必须返回安全整数。 */
  readonly getCurrentFrame: () => number;
  /** 允许的最大滞后 tick 数；默认 `0`（严格同帧）；合法值＝非负安全整数或 `Infinity`。 */
  readonly maxLagTicks?: number;
}

export interface ExpectedFrameCheckPass {
  readonly ok: true;
  readonly expectedFrame: number;
  readonly currentFrame: number;
  readonly lagTicks: number;
}

export interface ExpectedFrameCheckReject {
  readonly ok: false;
  readonly reason: ExpectedFrameRejectReason;
  readonly expectedFrame: number;
  readonly currentFrame: number;
  readonly lagTicks: number;
  /** 本次判定实际生效的 `maxLagTicks`（默认 0 已解析；显式 Infinity 原样回显）。 */
  readonly maxLagTicks: number;
}

export type ExpectedFrameCheckResult = ExpectedFrameCheckPass | ExpectedFrameCheckReject;

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function describeValue(value: unknown): string {
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return `${value.toString()}n`;
  if (value === null) return 'null';
  if (typeof value === 'object') return Array.isArray(value) ? 'Array' : 'Object';
  if (typeof value === 'function') return 'Function';
  return String(value);
}

/**
 * 判定「基于 `expectedFrame` 帧的观测」相对当前协议逻辑帧是否仍在允许滞后窗口内。
 *
 * 纯函数式判定：除调用一次注入的 `getCurrentFrame()` 读取当前帧外，不做任何读写；
 * 参数校验先于读取完成。通过返回 `{ ok:true, expectedFrame, currentFrame, lagTicks }`，
 * 拒绝返回 `{ ok:false, reason:'stale-observation', expectedFrame, currentFrame, lagTicks, maxLagTicks }`。
 *
 * 负 lag（`currentFrame < expectedFrame`）同样按 `stale-observation` 拒绝：
 * 基准帧晚于当前帧说明时间倒流或拿错了世界实例。
 *
 * @throws {ExpectedFrameGuardError} 参数非法（继承 `RangeError`）；回调自身抛错则原样透传。
 */
export function checkExpectedFrame(options: ExpectedFrameCheckOptions): ExpectedFrameCheckResult {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new ExpectedFrameGuardError(
      'options',
      `参数必须是对象 { expectedFrame, getCurrentFrame, maxLagTicks? }，收到 ${describeValue(options)}`,
    );
  }

  // ---- 1. 参数校验全部先于 getCurrentFrame（参数错误不得触碰世界、不得包装成 ok:false） ----
  const expectedFrame: unknown = options.expectedFrame;
  if (!isSafeNonNegativeInteger(expectedFrame)) {
    throw new ExpectedFrameGuardError(
      'expectedFrame',
      `expectedFrame 必须是非负安全整数，收到 ${describeValue(expectedFrame)}`,
    );
  }

  const rawMaxLag: unknown = options.maxLagTicks;
  let maxLagTicks: number;
  if (rawMaxLag === undefined) {
    maxLagTicks = 0;
  } else if (rawMaxLag === Infinity) {
    maxLagTicks = Infinity;
  } else if (isSafeNonNegativeInteger(rawMaxLag)) {
    maxLagTicks = rawMaxLag;
  } else {
    throw new ExpectedFrameGuardError(
      'maxLagTicks',
      `maxLagTicks 必须是非负安全整数或 Infinity，收到 ${describeValue(rawMaxLag)}`,
    );
  }

  const getCurrentFrame: unknown = options.getCurrentFrame;
  if (typeof getCurrentFrame !== 'function') {
    throw new ExpectedFrameGuardError(
      'getCurrentFrame',
      `getCurrentFrame 必须是 () => number 函数，收到 ${describeValue(getCurrentFrame)}`,
    );
  }

  // ---- 2. 读取当前协议逻辑帧（只读一次；回调抛错原样透传） ----
  const rawCurrent: unknown = (getCurrentFrame as () => unknown)();
  if (typeof rawCurrent !== 'number' || !Number.isSafeInteger(rawCurrent)) {
    throw new ExpectedFrameGuardError(
      'currentFrame',
      `getCurrentFrame() 必须返回安全整数（协议逻辑帧 snapshot.frame），收到 ${describeValue(rawCurrent)}`,
    );
  }
  const currentFrame = rawCurrent;

  // ---- 3. 滞后判定：负 lag 一律拒绝；Infinity 只关闭上限、不关闭负滞后检查 ----
  const lagTicks = currentFrame - expectedFrame;
  if (lagTicks >= 0 && (maxLagTicks === Infinity || lagTicks <= maxLagTicks)) {
    return { ok: true, expectedFrame, currentFrame, lagTicks };
  }
  return {
    ok: false,
    reason: 'stale-observation',
    expectedFrame,
    currentFrame,
    lagTicks,
    maxLagTicks,
  };
}
