/**
 * ENSO 快照出口守卫 —— W-134（按 D-026 裁示：丙′）
 *
 * 【要解决的问题不是"没有检查"，是"检查不在运行时路径上"】
 * ENSO 协议层早就把「快照不许含非有限数 / undefined」写成了代码：
 * `validate.ts` 的 `checkSerializable`（`:62-69` 查 `Number.isFinite` 与 `undefined`）、
 * `checkSnapshot`（`:94` 调它）、`validateProvider`（`:174` 调 `checkSnapshot`）。
 * 实核调用点：`checkSerializable` 只被 `checkSnapshot` 与**测试**调用，
 * **没有任何引擎在 `snapshot()` 的返回路径上调 `validateProvider`**。
 * 于是坏值能一路走到 codec 甚至存档——不是没人管，是管它的人没上班。
 *
 * 【本函数的定位：把已有的检查接上出口，不改检查本身】
 * `guardProvider(provider)` 是**装饰器**：包一层，`snapshot()` 返回前过 `checkSnapshot`，
 * 不合规即抛。三点必须一起成立，否则就退化成"另一个没人调的校验"：
 *   1. **装在一处**（宿主/装配层的挂载点），不是每个引擎自己调——
 *      三个自觉点必漏（W-116 教训：同一件事写在三处，改一处就漏两处）；
 *   2. **协议包侧是纯函数**，零引擎类型 import（本文件只 import `./types.js` 与 `./validate.js`）；
 *   3. **默认路径必须包**：裸 provider 不守（见测试 §验收 12），所以"忘了包"是可观测的失败。
 *
 * 【为什么不改 checksum 口径（甲案挂账 W-136）】
 * 甲让指纹"看得见"坏值，丙′让坏值"出不去"——后者更根本，且不动 `stableStringify`／
 * 不改 January 全部指纹、不改 `replay.test.ts:26` 的对外契约、不给已收口单补注。
 * 指纹的证明边界另见 D-026 §五：**凡进指纹的字段必须在算法里显式声明，声明外的差异指纹不负责发现。**
 *
 * 【为什么 snapshot 每次都查，而不是只在存档前查】
 * 快照是 AI 的**唯一输入**（`EnsoSnapshot` 三条不变量之首是可序列化）。坏值若只在存档前拦，
 * AI 已经读过它了——那正是 W-118 的形态（坏值一路到 codec 才响，期间 AI 与回放都在用脏快照）。
 * 代价是逐帧扫一遍快照树；实测数据见 `docs/工单/W-134-施工自检报告-小虾-20261213.md` §验收 10。
 */

import type { EnsoAction, EnsoProvider, EnsoResult, EnsoSnapshot } from './types.js';
import {
  checkActResult,
  checkActions,
  checkSnapshot,
  type CheckResult,
  type Violation,
} from './validate.js';

/** 已返回的守卫代理（用于 isGuardedProvider 与对代理重复 guard）。 */
const GUARDED_PROXIES = new WeakSet<object>();
/** 原对象 → 已返回的守卫代理。同一原对象重复 guard 必须返回同一引用，不叠加扫描。 */
const GUARDED_BY_SOURCE = new WeakMap<object, object>();

/** 快照出口守卫拒绝时抛的错。带上完整 `CheckResult`，便于调用方定位字段。 */
export class EnsoSnapshotRejectedError extends Error {
  /** 逐条违规（与原 `CheckResult.violations` 同值）。 */
  readonly violations: readonly Violation[];
  /** 逐条人类可读说明，含**字段路径**（如 `$.state.targetDistance`）。 */
  readonly details: readonly string[];

  constructor(context: string, result: CheckResult) {
    super(
      `ENSO 快照守卫拒绝：${context} 返回的快照不合规（${result.violations.join(', ')}）\n` +
        result.details.map((detail) => `  - ${detail}`).join('\n'),
    );
    this.name = 'EnsoSnapshotRejectedError';
    this.violations = result.violations;
    this.details = result.details;
  }
}

/** actions() 出口守卫拒绝时抛的错。带完整 CheckResult（violations/details 含字段路径）。 */
export class EnsoActionsRejectedError extends Error {
  readonly violations: readonly Violation[];
  readonly details: readonly string[];

  constructor(context: string, result: CheckResult) {
    super(
      `ENSO 动作清单守卫拒绝：${context} 的 actions() 不合规（${result.violations.join(', ')}）\n` +
        result.details.map((detail) => `  - ${detail}`).join('\n'),
    );
    this.name = 'EnsoActionsRejectedError';
    this.violations = result.violations;
    this.details = result.details;
  }
}

/** act() 出口守卫拒绝时抛的错。带完整 CheckResult（violations/details 含字段路径）。 */
export class EnsoResultRejectedError extends Error {
  readonly violations: readonly Violation[];
  readonly details: readonly string[];

  constructor(context: string, result: CheckResult) {
    super(
      `ENSO 动作结果守卫拒绝：${context} 的 act() 不合规（${result.violations.join(', ')}）\n` +
        result.details.map((detail) => `  - ${detail}`).join('\n'),
    );
    this.name = 'EnsoResultRejectedError';
    this.violations = result.violations;
    this.details = result.details;
  }
}

/**
 * 给 provider 套上协议出口守卫。
 *
 * - 保持原对象的一切方法可调用（内部用 `Proxy` 转发并绑定到原对象，
 *   所以 `stepFrame()` / `save()` 这类**非协议面**方法照常可用，
 *   引擎适配器不需要为了守卫改自己的形状）；
 * - 拦截 `snapshot()`（checkSnapshot）、`actions()`（检查每次返回的清单）、
 *   `act()`（检查每次返回结果）；不合规分别抛
 *   `EnsoSnapshotRejectedError` / `EnsoActionsRejectedError` / `EnsoResultRejectedError`
 *   （message 与 details 含字段路径）；
 * - 幂等：同一个 provider 包两次还是同一个守卫，不会翻倍扫描。
 *
 * @param provider 任何协议合规（或待检查）的 provider
 * @param context 错误信息里的来源标签，默认取 `describe().id`
 */
export function guardProvider<T extends EnsoProvider>(provider: T, context?: string): T {
  if (!provider || typeof provider.snapshot !== 'function') {
    throw new TypeError('guardProvider 需要一个 provider（缺少 snapshot 方法）');
  }
  if (GUARDED_PROXIES.has(provider)) return provider;
  const existing = GUARDED_BY_SOURCE.get(provider);
  if (existing) return existing as T;

  const label = (): string => context ?? `provider "${provider.describe().id}"`;

  const guarded = new Proxy(provider, {
    get(target, property, receiver) {
      if (property === 'snapshot') {
        return (): EnsoSnapshot => {
          const snapshot = target.snapshot();
          const result = checkSnapshot(snapshot);
          if (!result.ok) throw new EnsoSnapshotRejectedError(label(), result);
          return snapshot;

        };
      }
      if (property === 'actions') {
        return (): readonly EnsoAction[] => {
          const actions = target.actions();
          const result = checkActions(actions, target.describe().actionKinds);
          if (!result.ok) throw new EnsoActionsRejectedError(label(), result);
          return actions;
        };
      }
      if (property === 'act') {
        return (action: EnsoAction): EnsoResult => {
          const actResult = target.act(action);
          const result = checkActResult(actResult);
          if (!result.ok) throw new EnsoResultRejectedError(label(), result);
          return actResult;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      // 绑定到原对象：类实例的私有字段（#x）在 Proxy 上访问会 TypeError
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

  GUARDED_PROXIES.add(guarded);
  GUARDED_BY_SOURCE.set(provider, guarded);
  return guarded as T;
}

/** 这个 provider 是否已被 `guardProvider` 包过（供装配层断言"默认路径已接线"）。 */
export function isGuardedProvider(provider: object): boolean {
  return GUARDED_PROXIES.has(provider);
}
