/**
 * W-293 · K-36 `turn-based` 评测适配（可选工具层，纯函数、确定性、只读）。
 * W-293 原单补正（2026-12-30，据小玉审计 `bbca966`／小美终裁 `47a09fb`）：
 *   - B-1 默认阈值 `minWinRateGap=1`＋`winRateGap >= minWinRateGap`，同分默认不通过、
 *     reference won 且 degraded 未 won（gap=1）靠胜率支判为劣（第二遍补正 MA8）；
 *   - B-2 `noActionAvailable` 只认显式 `terminalActions===[]`；零受理/弃权另给
 *     `zeroAcceptedStall` 独立指标，不混报成规则死局；
 *   - S-1 `trailingNoProgress` 只数末尾连续非 accepted 段（无 snapshots 时为近似值，见 O-5）；
 *   - S-2 `expected:'deadlock'` 与 reference 已 won 自相矛盾记 failure；
 *   - S-3 聚合 `attributions` 按 `referenceDiagnosis.attribution` 累加，与 per-case 一致；
 *   - S-4 阈值参数校验非负有限数，非法抛 `TypeError`；
 *   - O-4 入参接受 `TurnBasedRunRecord` 别名／完整记录直接传入。
 *
 * 定位：在 `@mildwinter/playtest` 现有 `runEvaluation` / `PlaytestRunRecord` 之上
 * 提供两个纯函数：
 *   1. `diagnoseTurnBasedTermination(record)` —— 回合制终止健康诊断与四互斥归因；
 *   2. `evaluateTurnBasedTrials(trials, options)` —— reference/degraded 结构化判据，
 *      剔除 K-22 实时制「idle 挂机必输」硬条件，明确区分「可解／死局／预算不足／显式负例」。
 *
 * 硬边界：不改 `runEvaluation`、不改 K-22 实时三档判据、不改 verify 挂点、零新依赖；
 * 不主动调用 provider、不写状态、不消耗 RNG、不读墙钟，同输入同输出。
 * 契约依据：`01` T1–T6（W-291 甲案）、池卡 K-36、小美 W-293 工单。
 */
import { stableStringify } from '@mildwinter/shared/canonicalize';
import type { EnsoAction, EnsoSnapshot } from '@mildwinter/enso';
import type { PlaytestActionRecord, PlaytestOutcome, PlaytestRunRecord } from './record.js';

/** 诊断输入：`TurnBasedRunRecord`／`PlaytestRunRecord` 或同源最少字段（全部只读）。 */
export interface TurnBasedDiagnosticInput {
  readonly config: { readonly maxSteps: number };
  readonly outcome: PlaytestOutcome;
  readonly reason?: string;
  readonly decisions: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly abstains: number;
  readonly terminalSnapshot?: Pick<EnsoSnapshot, 'status' | 'frame'>;
  readonly actions?: readonly PlaytestActionRecord[];
  /** 可选：每决策轮进入时的协议快照（只读序列），用于精确统计连续无状态变化回合。 */
  readonly snapshots?: readonly Pick<EnsoSnapshot, 'status' | 'frame' | 'state'>[];
  /** 可选：终局时的合法动作列表（仅 `terminalActions === []` 为规则死局信号）。 */
  readonly terminalActions?: readonly EnsoAction[];
}

/** 互斥归因：可解终局／死局空转未决／普通预算不足／显式终局负例。 */
export type TurnBasedAttribution =
  | 'solvable'
  | 'deadlock-idle'
  | 'budget-insufficient'
  | 'explicit-lost';

export interface TurnBasedTerminationDiagnosis {
  readonly abstains: number;
  /** 末尾连续「无状态变化/弃权（或纯拒绝）」回合数；无 snapshots 时为近似值（见 O-5）。 */
  readonly consecutiveNoProgressRounds: number;
  /** 最长连续「无状态变化/弃权（或纯拒绝）」回合数；无 snapshots 时为近似值（同 O-5，不用全程 rejected 放大）。 */
  readonly maxConsecutiveNoProgressRounds: number;
  /** `budget-exhausted` 且 `phase === 'playing'`（未提供终局快照时按 outcome 推断）。 */
  readonly budgetExhaustedButPlaying: boolean;
  /** **仅**显式 `terminalActions === []` 为真（规则死局信号，不因零受理/弃权误报）。 */
  readonly noActionAvailable: boolean;
  /** 零受理但仍以空转耗尽预算的独立指标（策略层零推进，非规则死局）。 */
  readonly zeroAcceptedStall: boolean;
  readonly attribution: TurnBasedAttribution;
  readonly isDeadlockIdle: boolean;
  readonly summary: string;
}

/** S-1 第二遍：只数 actions 中最长连续非 accepted 段，不用全程 rejected 放大。 */
function longestNoProgressRun(actions: readonly PlaytestActionRecord[]): number {
  let longest = 0;
  let run = 0;
  for (const action of actions) {
    if (action.kind === 'accepted') { run = 0; continue; }
    run += 1;
    if (run > longest) longest = run;
  }
  return longest;
}

/**
 * S-1：只数末尾连续「无 accepted 动作」段，**不把全程 abstains 加进末尾**。
 * O-5：runner 弃权轮不写 actionsLog，故无 snapshots 时本值与最长段均为近似值，
 *      需要精确逐轮无进展证据时请传入 `snapshots`。
 */
function trailingNoProgress(actions: readonly PlaytestActionRecord[]): number {
  let tail = 0;
  for (let i = actions.length - 1; i >= 0; i -= 1) {
    if (actions[i]!.kind === 'accepted') break;
    tail += 1;
  }
  return tail;
}

/** 基于只读快照序列精确统计最长/末尾连续无状态变化回合数。 */
function noProgressFromSnapshots(
  snapshots: readonly Pick<EnsoSnapshot, 'status' | 'frame' | 'state'>[],
): { readonly tail: number; readonly max: number } {
  if (snapshots.length === 0) return { tail: 0, max: 0 };
  let max = 0;
  let run = 0;
  for (let i = 1; i < snapshots.length; i += 1) {
    const same = stableStringify(snapshots[i]!) === stableStringify(snapshots[i - 1]!);
    run = same ? run + 1 : 0;
    if (run > max) max = run;
  }
  return { tail: run, max };
}

/**
 * 回合制终止健康诊断（纯函数，只读）。
 *
 * 约定语义（W-293 工单 §二.1 + B-2 补正）：
 *  - **仅** `terminalActions === []`（`actions()==[]`）且 `playing` 空转到预算耗尽 →
 *    `attribution='deadlock-idle'`（「死局/空转未决」），绝不静默归为普通预算不足；
 *  - 策略层零受理/全非法/全弃权但 `actions` 非空 → `zeroAcceptedStall=true`，
 *    归 `budget-insufficient` 并写明「策略零推进（非规则死局）」，不混报死局；
 *  - 预算内未达 won 但存在受理进展、非死局 → `'budget-insufficient'`；
 *  - `won` → `'solvable'`，`lost` → `'explicit-lost'`（死局已投影 lost 或显式 pass 后终局）。
 */
export function diagnoseTurnBasedTermination(
  input: TurnBasedDiagnosticInput | TurnBasedRunRecord,
): TurnBasedTerminationDiagnosis {
  const abstains = input.abstains;
  const actions = input.actions ?? [];
  const snapshots = 'snapshots' in input ? input.snapshots : undefined;
  const snapNoProgress = snapshots ? noProgressFromSnapshots(snapshots) : null;
  const consecutiveNoProgressRounds = snapNoProgress
    ? snapNoProgress.tail
    : trailingNoProgress(actions);
  const maxConsecutiveNoProgressRounds = snapNoProgress
    ? snapNoProgress.max
    : longestNoProgressRun(actions);

  const budgetExhaustedButPlaying =
    input.outcome === 'budget-exhausted' &&
    (input.terminalSnapshot === undefined || input.terminalSnapshot.status.phase === 'playing');

  // B-2：只认显式 actions()==[] 证据，零受理/弃权不再误判规则死局。
  const terminalActions = 'terminalActions' in input ? input.terminalActions : undefined;
  const noActionAvailable = terminalActions !== undefined && terminalActions.length === 0;
  const zeroAcceptedStall =
    budgetExhaustedButPlaying && input.accepted === 0 && (abstains > 0 || input.rejected > 0 || input.decisions > 0);

  let attribution: TurnBasedAttribution;
  let summary: string;
  if (input.outcome === 'won') {
    attribution = 'solvable';
    summary = '预算决策轮内达 won，可解终局';
  } else if (input.outcome === 'lost') {
    attribution = 'explicit-lost';
    summary = `显式终局负例 lost${input.reason === undefined ? '' : `（${input.reason}）`}`;
  } else if (noActionAvailable && budgetExhaustedButPlaying) {
    attribution = 'deadlock-idle';
    summary = 'actions()==[] 且 playing 空转到预算耗尽：死局/空转未决（非普通预算不足）';
  } else if (zeroAcceptedStall) {
    attribution = 'budget-insufficient';
    summary = '策略层零受理/全弃权/全非法动作且预算耗尽：策略零推进（非规则死局，actions 非空）';
  } else {
    attribution = 'budget-insufficient';
    summary = '预算内未达 won 但存在有效受理进展：预算不足（非死局）';
  }
  return {
    abstains,
    consecutiveNoProgressRounds,
    maxConsecutiveNoProgressRounds,
    budgetExhaustedButPlaying,
    noActionAvailable,
    zeroAcceptedStall,
    attribution,
    isDeadlockIdle: attribution === 'deadlock-idle',
    summary,
  };
}

/** 一组同场景的 reference / degraded 试炼记录（复用 `PlaytestRunRecord` 或其最少字段）。 */
export interface TurnBasedTrialCase {
  readonly name: string;
  readonly reference: TurnBasedDiagnosticInput | TurnBasedRunRecord;
  readonly degraded: TurnBasedDiagnosticInput | TurnBasedRunRecord;
  /** 预期场景类别；省略时按 reference 诊断归因自动识别。 */
  readonly expected?: 'solvable' | 'deadlock' | 'budget-insufficient';
}

/** 判据阈值（全部参数化、确定性；缺省见 `DEFAULT_TURN_BASED_THRESHOLDS`）。 */
export interface TurnBasedTrialThresholds {
  /** degraded 相对 reference 多消耗的决策轮数下限（剩余预算差），默认 1。 */
  readonly minBudgetGap?: number;
  /** degraded 相对 reference 的胜率差下限（含等号），默认 1（reference won、degraded 未 won 即 gap=1 成立）；0 = 含同分（gap=0 也满足，等于关闭胜率支的筛除作用）。 */
  readonly minWinRateGap?: number;
}

/** B-1 第二遍补正（MA8）：默认 `minWinRateGap=1` 配合 `>=`，同分（gap=0）不通过、gap=1 胜率支成立。 */
export const DEFAULT_TURN_BASED_THRESHOLDS: Required<TurnBasedTrialThresholds> = Object.freeze({
  minBudgetGap: 1,
  minWinRateGap: 1,
});

/** S-4：阈值参数校验——非负有限数，非法抛 TypeError。 */
function assertThresholds(thresholds: Required<TurnBasedTrialThresholds>): void {
  for (const [key, value] of Object.entries(thresholds)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`TurnBasedTrialThresholds.${key} 必须是非负有限数，收到 ${String(value)}`);
    }
  }
}

export interface TurnBasedTrialCaseResult {
  readonly name: string;
  readonly attribution: TurnBasedAttribution;
  readonly referenceDiagnosis: TurnBasedTerminationDiagnosis;
  readonly degradedDiagnosis: TurnBasedTerminationDiagnosis;
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface TurnBasedTrialEvaluation {
  readonly passed: boolean;
  readonly thresholds: Required<TurnBasedTrialThresholds>;
  /** S-3：按 `referenceDiagnosis.attribution` 累加，与 per-case 完全一致。 */
  readonly attributions: Readonly<Record<TurnBasedAttribution, number>>;
  readonly cases: readonly TurnBasedTrialCaseResult[];
  readonly failures: readonly string[];
}

/**
 * 回合制 reference/degraded 结构化判据（纯函数，确定性）。
 *
 * 与 K-22 实时三档的关键差异：**剔除「idle 挂机必输」硬条件**——挂机不动的
 * degraded 可以是 `budget-exhausted`，只要其胜率或剩余预算显著劣于 reference 即可。
 * 三类归因互斥不混报：可解／死局空转未决／预算不足，另显式终局负例。
 */
export function evaluateTurnBasedTrials(
  trials: readonly TurnBasedTrialCase[],
  options: { readonly thresholds?: TurnBasedTrialThresholds } = {},
): TurnBasedTrialEvaluation {
  const thresholds: Required<TurnBasedTrialThresholds> = {
    ...DEFAULT_TURN_BASED_THRESHOLDS,
    ...(options.thresholds ?? {}),
  };
  assertThresholds(thresholds);
  const attributions: Record<TurnBasedAttribution, number> = {
    solvable: 0,
    'deadlock-idle': 0,
    'budget-insufficient': 0,
    'explicit-lost': 0,
  };
  const cases: TurnBasedTrialCaseResult[] = [];
  const failures: string[] = [];

  for (const trial of trials) {
    const referenceDiagnosis = diagnoseTurnBasedTermination(trial.reference);
    const degradedDiagnosis = diagnoseTurnBasedTermination(trial.degraded);
    const failuresOfCase: string[] = [];
    // S-3：直方图与 per-case 同源，均取 referenceDiagnosis.attribution。
    attributions[referenceDiagnosis.attribution] += 1;
    const kind = trial.expected
      ?? (referenceDiagnosis.isDeadlockIdle
        ? 'deadlock'
        : referenceDiagnosis.attribution === 'budget-insufficient'
          ? 'budget-insufficient'
          : 'solvable');

    if (kind === 'solvable') {
      if (trial.reference.outcome !== 'won') {
        failuresOfCase.push('reference 未在预算决策轮内达 won');
      }
      if (referenceDiagnosis.isDeadlockIdle) {
        failuresOfCase.push('reference 为死局/空转未决，不得当合格参考');
      }
      const winRateGap = (trial.reference.outcome === 'won' ? 1 : 0)
        - (trial.degraded.outcome === 'won' ? 1 : 0);
      const budgetGap = trial.degraded.decisions - trial.reference.decisions;
      const degradedWorse = winRateGap >= thresholds.minWinRateGap
        || budgetGap >= thresholds.minBudgetGap;
      if (!degradedWorse) {
        failuresOfCase.push('degraded 胜率或剩余预算未显著劣于 reference');
      }
      // 刻意不要求 degraded.outcome === 'lost'：剔除 K-22「idle 挂机必输」硬条件。
    } else if (kind === 'deadlock') {
      // S-2：expected 与 reference 诊断自相矛盾必须记 failure。
      if (trial.reference.outcome === 'won') {
        failuresOfCase.push('expected deadlock 与 reference 已 won 自相矛盾');
      } else if (referenceDiagnosis.isDeadlockIdle || trial.reference.outcome === 'budget-exhausted') {
        failuresOfCase.push('规则死局挂到预算耗尽/空转未决，应投影 lost 或显式 pass 后终局');
      } else if (trial.reference.outcome !== 'lost') {
        failuresOfCase.push('死局场景未给出明确终局');
      }
    } else {
      if (referenceDiagnosis.isDeadlockIdle) {
        failuresOfCase.push('预算不足被误判为死局/空转未决');
      }
      if (trial.reference.outcome === 'won') {
        failuresOfCase.push('与预算不足预期不符：reference 已 won');
      }
    }

    const passed = failuresOfCase.length === 0;
    if (!passed) failures.push(`${trial.name}: ${failuresOfCase.join('；')}`);
    cases.push({
      name: trial.name,
      attribution: referenceDiagnosis.attribution,
      referenceDiagnosis,
      degradedDiagnosis,
      passed,
      failures: failuresOfCase,
    });
  }

  const passed = trials.length > 0 && failures.length === 0;
  if (trials.length === 0) failures.push('至少需要一个回合制试炼用例');
  return { passed, thresholds, attributions, cases, failures };
}

/** 类型别名：完整 `PlaytestRunRecord` 可直接作为诊断/evaluate 入参（O-4）。 */
export type TurnBasedRunRecord = PlaytestRunRecord;
