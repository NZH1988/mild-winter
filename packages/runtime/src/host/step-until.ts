/**
 * `stepUntil` 条件推进外层组合辅助 —— W-312（阶段二十四 · K-07，宿主工具，非协议原语）
 *
 * 依据：`docs/工单/W-312-阶段二十四-K07-stepUntil条件推进外层组合辅助-小美-20270102.md`
 *   （来源：小月 2027-01-02 契约预审批复 `90c20433` §3.1；候选卡 K-07）
 *
 * 背景（G-003／G-010 已实证）：游戏与评测宿主反复自写「推进到条件成立」循环，
 * 必须自备帧数上限守卫与「每步重查条件」两处样板；外部 LLM 控制实时游戏时这是高频样板。
 * 本模块在既有 `EnsoHostPump`／`stepOnce()` **外层**提供纯组合辅助，把这两处样板收口成一次调用。
 *
 * 口径（与工单逐字对齐）：
 *   - **只做外层组合**：不新增 `EnsoProvider` 第六方法、不内建第二套采样器／决策状态机、
 *     不改宿主泵与引擎；`maxTicks` 是唯一的推进上限守卫；
 *   - **循环语义**：每次迭代**先**取当前 `pump.provider.snapshot()` 再求 `predicate`；
 *     成立立即返回 `{ reason:'condition', ticksAdvanced, snapshot }`（初始即满足 → `ticksAdvanced=0`）；
 *     未成立且 `ticksAdvanced < maxTicks` 时 `pump.stepOnce()` 一次再复查；
 *     已推进 `maxTicks` 仍未满足 → `{ reason:'max-ticks', ticksAdvanced, snapshot }`；
 *     第 N tick 满足且 `N === maxTicks` 仍须返回 `condition`、`ticksAdvanced=N`；
 *   - **返回字段统一命名 `snapshot`**（不得用 `lastSnapshot`），`reason` 只有 `'condition' | 'max-ticks'` 两值；
 *   - **参数校验前置**：`maxTicks` 必须是 ≥0 的安全整数（负数／非整数／`NaN`／`Infinity` 一律在动泵前抛错），
 *     `predicate` 非函数同样在动泵前拒绝；`predicate` 自己抛出的异常**原样上抛、不吞**；
 *   - **决策节拍边界**：本单不提供 `decideEveryNTicks` 之类参数；泵已有
 *     `samplingPolicy.sampleEveryNthTick`，需要按节拍决策时由调用方在 `predicate` 内按 `snapshot.frame` 自行组合。
 *
 * 依赖边界：`@mildwinter/runtime` 不新增任何依赖（本文件只 type-only 引 `@mildwinter/enso`），
 * `packages/runtime/src/**` 不引 `node:*`／`process`；不新增 exports 子路径。
 */

import type { EnsoSnapshot } from '@mildwinter/enso';
import type { TickContext } from '../runloop.js';

/**
 * `stepUntil` 的终止原因：**只有两值**。
 *
 * - `'condition'`：`predicate` 在某次快照上成立（含初始即满足、以及第 `maxTicks` tick 恰好满足）；
 * - `'max-ticks'`：已推进 `maxTicks` 步仍未成立。
 */
export type StepUntilReason = 'condition' | 'max-ticks';

/**
 * `stepUntil` 需要的**最小泵结构**（天然兼容 `EnsoHostPump`，不耦合无关方法）。
 *
 * 只要求两件事：能从 `provider` 取当前快照、能精确推进一个固定步。
 */
export interface StepUntilPump {
  /** 协议 Provider（只需快照能力）。`EnsoHostPump.provider` 直接满足。 */
  readonly provider: { snapshot(): EnsoSnapshot };
  /** 精确推进一个固定步（`EnsoHostPump.stepOnce` 直接满足；不碰墙钟累积器）。 */
  stepOnce(): TickContext;
}

/** `stepUntil` 的选项。 */
export interface StepUntilOptions {
  /** 终止条件：对**当前快照**求值，返回真即终止。抛出的异常原样上抛、不被吞。 */
  readonly predicate: (snapshot: EnsoSnapshot) => boolean;
  /** 推进上限：必须是 ≥0 的安全整数（非法值在动泵前抛错，一次泵都不推）。 */
  readonly maxTicks: number;
}

/** `stepUntil` 的返回值。 */
export interface StepUntilResult {
  /** 终止原因（`'condition' | 'max-ticks'`）。 */
  readonly reason: StepUntilReason;
  /** 已推进的固定步数（终止判定那一刻的计数）。 */
  readonly ticksAdvanced: number;
  /** 终止判定那一刻的快照（字段名统一为 `snapshot`）。 */
  readonly snapshot: EnsoSnapshot;
}

/**
 * 推进宿主泵直到 `predicate` 成立或达到 `maxTicks` 上限。
 *
 * 只替代「帧数上限守卫」与「每步重查条件」两处样板；**不替代** `act` 业务拒绝码记账，
 * 也**不替代**「`act` 之后必须显式推进泵」的配对语义；不要求快照带 `checksum`。
 *
 * @param pump 宿主泵（`EnsoHostPump` 可直接传入）。
 * @param options `{ predicate, maxTicks }`。
 * @returns `{ reason, ticksAdvanced, snapshot }`。
 * @throws RangeError `maxTicks` 不是 ≥0 的安全整数（动泵前抛，一次泵都不推）。
 * @throws TypeError `predicate` 非函数、或泵结构不满足最小契约（动泵前抛）。
 */
export function stepUntil(pump: StepUntilPump, options: StepUntilOptions): StepUntilResult {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('stepUntil 需要选项对象（{ predicate, maxTicks }）');
  }

  const maxTicks = options.maxTicks;
  if (typeof maxTicks !== 'number' || !Number.isSafeInteger(maxTicks) || maxTicks < 0) {
    throw new RangeError(
      `stepUntil：maxTicks 须为 ≥0 的安全整数，收到 ${typeof maxTicks === 'number' ? String(maxTicks) : typeof maxTicks}`,
    );
  }

  const predicate = options.predicate;
  if (typeof predicate !== 'function') {
    throw new TypeError(`stepUntil：predicate 必须是函数，收到 ${typeof predicate}`);
  }

  if (pump === null || typeof pump !== 'object') {
    throw new TypeError('stepUntil 需要宿主泵对象');
  }
  const provider = pump.provider;
  if (provider === null || typeof provider !== 'object' || typeof provider.snapshot !== 'function') {
    throw new TypeError('stepUntil：pump.provider 必须是带 snapshot() 的对象');
  }
  if (typeof pump.stepOnce !== 'function') {
    throw new TypeError('stepUntil：pump.stepOnce 必须是函数');
  }

  let ticksAdvanced = 0;
  for (;;) {
    // 每轮先取当前快照再求条件（顺序是本单硬语义：不得「先 step 后求 predicate」）。
    const snapshot = provider.snapshot();
    if (predicate(snapshot)) {
      return { reason: 'condition', ticksAdvanced, snapshot };
    }
    if (ticksAdvanced >= maxTicks) {
      return { reason: 'max-ticks', ticksAdvanced, snapshot };
    }
    pump.stepOnce();
    ticksAdvanced += 1;
  }
}
