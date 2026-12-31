/**
 * W-290 · K-35 turn-based 决策点消费契约对账探针 · 同场景规则内核（仅测试层，不入生产）。
 * 阶段二十转正（依小月 K-35 裁定书 240631f，2026-12-30）：本场景与探针保留为常驻契约回归；
 * 甲案（`act` 原子结算）为唯一 `turn-based` 协议语义；乙案纯投递仅作「反例对照锚」。
 *
 * 场景：`w290-ladder`（阶梯试金石）——turn-based、确定性、受管 PRNG（shared `createRandom`）。
 * 同一份规则内核分别装配两案 Provider：
 *  - 甲案 `createAtomicBundle(seed)`：`act` 受理即原子结算一个决策点（frame+1 与新快照立即可见）；
 *  - 乙案 `createDeliveryBundle(seed)`：`act` 只投递入队（纯投递，不改 state/frame/PRNG）；
 *    决策点由宿主/评测适配层在 Provider 之外调用 `advanceDecision()` 消费（非协议第六方法；
 *    该推进口**不是协议要求**，只作非协议内部适配参考）。
 *
 * 两案共用：拒绝全序 `unknown-kind → invalid-params → not-playing → not-available → precondition`、
 * 同一 `reset` 语义（含 `invalid-seed` 原子抛错）、同一 `describe().summary` 事实声明、
 * 同一 `06 ReplayFile` 构建与重演函数。
 *
 * 拒绝码分类固定规则（K-35 裁定 §三.6，W-291 起钉死不再混用）：
 *  - `actions()` 的 `step` 参数集**不按 pos 过滤**（列全集 n=1..3）；
 *  - 非法参数（n 非 1..3 整数等）→ `invalid-params`；
 *  - 参数合法但按规则会越过终点（如 pos=6 时 n=3）→ `precondition`（summary 声明的枚举外二次前置）；
 *  - 已声明但**不在当前 `actions()`**（如空撤销栈时的 `undo`）→ `not-available`。
 *
 * 本文件不修改 `packages/*\/src` 任何生产代码，也不改 `00–06` 契约（W-291 起 01/04/06 由契约单同步）。
 */
import { createHash } from 'node:crypto';
import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoPhase,
  type EnsoProvider,
  type EnsoRejectReason,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { createRandom, type ManagedRandom } from '@mildwinter/shared/prng';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import type {
  PlayerObservation,
  PlayerStrategy,
} from '../../src/index.js';

export const W290_GAME_ID = 'w290-ladder';
export const W290_GOAL = 8;
export const W290_MAX_STEP = 3;
export const W290_PRNG_ALGORITHM_VERSION = 'shared-mulberry32-lemitre-v2';
export const W290_ACTION_KINDS = ['step', 'roll', 'wait', 'undo'] as const;

export type LadderMode = 'atomic' | 'delivery';

/** 06 §五 ActionRecord 形状（与 playtest record.ts 同形，探针本地定义避免依赖内部）。 */
export interface W290ActionRecord {
  readonly frame: number;
  readonly sourceId: string;
  readonly action: EnsoAction;
  readonly kind: 'accepted' | 'rejected';
  readonly reason?: string;
}

/** 06 §二 ReplayFile（探针视图；`initialSnapshot` 按 §2.5 条件省略，不伪造 runtimeSnapshot）。 */
export interface W290ReplayFile {
  readonly meta: {
    readonly replayFormatVersion: number;
    readonly ensoVersion: string;
    readonly prngAlgorithmVersion: string;
    readonly providerId: string;
  };
  readonly clock: {
    readonly model: 'enso-logical';
    readonly mapping: { readonly kind: 'identical' };
  };
  readonly seed: number;
  readonly actions: readonly W290ActionRecord[];
  readonly checks: {
    readonly finalSnapshotChecksum: string;
    readonly actionCount: number;
  };
}

interface HistoryEntry {
  readonly pos: number;
  readonly rolls: number;
  readonly rngState: number;
}

interface LadderState {
  readonly frame: number;
  readonly pos: number;
  readonly rolls: number;
  readonly history: readonly HistoryEntry[];
  readonly rngState: number;
}

interface FaultFlag {
  pending: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 01 §4.5：合法种子 = 非负安全整数；本 Provider 按 `seed >>> 0` 折叠为 u32 交受管 PRNG。 */
function isValidSeed(seed: unknown): seed is number {
  return typeof seed === 'number' && Number.isSafeInteger(seed) && seed >= 0;
}

function invalidSeedError(seed: unknown): Error & { code: string } {
  const error = new Error(`w290-ladder reset: 非法种子 ${String(seed)}（须为非负安全整数）`) as Error & { code: string };
  error.code = 'invalid-seed';
  return error;
}

function cloneAction(action: EnsoAction): EnsoAction {
  return JSON.parse(JSON.stringify(action)) as EnsoAction;
}

function initialState(rng: ManagedRandom): LadderState {
  return { frame: 0, pos: 0, rolls: 0, history: [], rngState: rng.getState().state };
}

function makeSnapshot(state: LadderState, phase: EnsoPhase, pending?: readonly EnsoAction[]): EnsoSnapshot {
  const reason =
    phase === 'won'
      ? 'reached-goal'
      : phase === 'lost'
        ? 'overshoot'
        : phase === 'paused'
          ? 'host-paused'
          : undefined;
  return {
    frame: state.frame as EnsoFrame,
    status: { phase, ...(reason === undefined ? {} : { reason }) },
    state: {
      pos: state.pos,
      rolls: state.rolls,
      rngState: state.rngState,
      history: state.history.map((entry) => ({ pos: entry.pos, rolls: entry.rolls, rngState: entry.rngState })),
      ...(pending !== undefined && pending.length > 0 ? { pending: pending.map(cloneAction) } : {}),
    },
  };
}

const SUMMARY_COMMON =
  `规则：pos 从 0 出发，到达 ${W290_GOAL} 判胜（won，reason=reached-goal）；` +
  `step 需 params.n 为 1..${W290_MAX_STEP} 的整数前进 n；actions() 的 step 参数集不按 pos 过滤（列 n=1..${W290_MAX_STEP} 全集），越过终点的 step 属枚举层不区分的二次前置条件，由 act 同步拒 precondition；` +
  `roll 消耗受管 PRNG 一次取 1..${W290_MAX_STEP} 前进，越过终点判负（lost，reason=overshoot）；` +
  'wait 空过一回合（不耗 PRNG、不入撤销栈）；undo 从显式快照栈恢复上一决策点（不猜逆操作，空栈时不在 actions() 中，act 返回 not-available），恢复该点 pos/rolls/rngState。' +
  '动作类别：全部为离散指令，无连续数值轴。' +
  'act 即时拒绝码清单（全序）：unknown-kind → invalid-params → not-playing → not-available → precondition（rate-limited 为保留码不发射）。' +
  'frame 语义：已结算决策点序号，reset 后初值 0。status.phase：正常等待输入保持 playing；won/lost 与宿主显式暂停 paused 时 actions() 返回 []，act 先按 unknown-kind → invalid-params → not-playing 判定并拒绝，且不修改 state/frame/PRNG。' +
  'turn-based 下 not-available 表示该动作当前不在 actions() 中，应重查 actions()，世界不会随时间自走。' +
  'seed：非负安全整数，按 seed >>> 0 折叠为 u32 交受管 PRNG；reset 非法种子在改动任何状态前抛 Error（code=invalid-seed）。';

const SUMMARY_ATOMIC =
  `${SUMMARY_COMMON} 消费模型（甲案·turn-based 原子决策回合）：一次 act 受理即原子完成一个决策点结算，frame+1 与新快照立即可见；所有校验与拒绝判定先于任何真值/PRNG 变更，被拒或异常分支 snapshot 与 RNG 逐字节不变。`;

const SUMMARY_DELIVERY =
  `${SUMMARY_COMMON} 消费模型（乙案·保留纯投递＋宿主适配层决策点推进口）：act 只把意图入队，不改游戏状态/frame/PRNG（state.pending 投影未消费队列，空队列不建键）；由宿主/评测适配层在决策点调用推进口 advanceDecision() 消费队首意图，消费后 frame+1 并发布新快照；等待输入保持 playing。`;

export function descriptorFor(mode: LadderMode): EnsoDescriptor {
  return {
    id: W290_GAME_ID,
    ensoVersion: ENSO_VERSION,
    timeModel: 'turn-based',
    actionKinds: [...W290_ACTION_KINDS],
    deterministic: true,
    summary: mode === 'atomic' ? SUMMARY_ATOMIC : SUMMARY_DELIVERY,
  };
}

function validateParams(kind: string, params: unknown): boolean {
  if (kind === 'step') {
    if (!isPlainObject(params)) return false;
    const n = params['n'];
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= W290_MAX_STEP;
  }
  // roll / wait / undo：无参数；允许省略或空对象
  return params === undefined || (isPlainObject(params) && Object.keys(params).length === 0);
}

function isAvailable(kind: string, state: LadderState): boolean {
  if (kind === 'undo') return state.history.length > 0;
  return true;
}

/** 拒绝全序：unknown-kind → invalid-params → not-playing → not-available → precondition。 */
function classifyAction(action: EnsoAction, state: LadderState, phase: EnsoPhase): EnsoRejectReason | null {
  const kind: unknown = action.kind;
  if (typeof kind !== 'string' || !(W290_ACTION_KINDS as readonly string[]).includes(kind)) {
    return 'unknown-kind';
  }
  if (!validateParams(kind, action.params)) return 'invalid-params';
  if (phase !== 'playing') return 'not-playing';
  if (!isAvailable(kind, state)) return 'not-available';
  if (kind === 'step') {
    const n = (action.params as { readonly n: number }).n;
    if (state.pos + n > W290_GOAL) return 'precondition';
  }
  return null;
}

function listActions(state: LadderState, phase: EnsoPhase): EnsoAction[] {
  if (phase !== 'playing') return [];
  const actions: EnsoAction[] = [];
  for (let n = 1; n <= W290_MAX_STEP; n += 1) actions.push({ kind: 'step', params: { n } });
  actions.push({ kind: 'roll' }, { kind: 'wait' });
  if (state.history.length > 0) actions.push({ kind: 'undo' });
  return actions;
}

function historyEntry(state: LadderState): HistoryEntry {
  return { pos: state.pos, rolls: state.rolls, rngState: state.rngState };
}

/**
 * 纯结算函数：只在已通过校验后调用。成功返回新 state/phase；注入故障在 RNG 消耗后抛出，
 * 由调用方按 prev 快照回滚 RNG（state 本身不可变，回滚即保持旧引用）。
 */
function settle(
  current: LadderState,
  currentPhase: EnsoPhase,
  action: EnsoAction,
  rng: ManagedRandom,
  fault: FaultFlag,
): { readonly state: LadderState; readonly phase: EnsoPhase } {
  const kind = action.kind;
  if (kind === 'step') {
    const n = (action.params as { readonly n: number }).n;
    const pos = current.pos + n;
    return {
      state: {
        frame: current.frame + 1,
        pos,
        rolls: current.rolls,
        history: [...current.history, historyEntry(current)],
        rngState: current.rngState,
      },
      phase: pos === W290_GOAL ? 'won' : currentPhase,
    };
  }
  if (kind === 'roll') {
    const n = rng.nextInt(1, W290_MAX_STEP);
    if (fault.pending) {
      fault.pending = false;
      throw new Error('w290-injected-fault-after-rng');
    }
    const rngState = rng.getState().state;
    const pos = current.pos + n;
    return {
      state: {
        frame: current.frame + 1,
        pos,
        rolls: current.rolls + 1,
        history: [...current.history, historyEntry(current)],
        rngState,
      },
      phase: pos === W290_GOAL ? 'won' : pos > W290_GOAL ? 'lost' : currentPhase,
    };
  }
  if (kind === 'wait') {
    return { state: { ...current, frame: current.frame + 1 }, phase: currentPhase };
  }
  // undo：从显式快照栈恢复（非逆操作猜测），不消耗 PRNG
  const last = current.history[current.history.length - 1];
  if (last === undefined) throw new Error('w290 internal: undo without history');
  rng.setState({ state: last.rngState });
  return {
    state: {
      frame: current.frame + 1,
      pos: last.pos,
      rolls: last.rolls,
      history: current.history.slice(0, -1),
      rngState: last.rngState,
    },
    phase: currentPhase,
  };
}

export interface W290AtomicBundle {
  readonly provider: EnsoProvider;
  setPaused(paused: boolean): void;
  injectFaultAfterRngOnce(): void;
  rngState(): number;
  actCalls(): number;
}

export function createAtomicBundle(seed: number): W290AtomicBundle {
  if (!isValidSeed(seed)) throw invalidSeedError(seed);
  let currentSeed: number = seed;
  let rng: ManagedRandom = createRandom(seed >>> 0);
  let state: LadderState = initialState(rng);
  let phase: EnsoPhase = 'playing';
  const fault: FaultFlag = { pending: false };
  let actCalls = 0;

  const provider: EnsoProvider = {
    describe: () => descriptorFor('atomic'),
    snapshot: () => makeSnapshot(state, phase),
    actions: () => listActions(state, phase),
    act(action: EnsoAction): EnsoResult {
      actCalls += 1;
      const rejected = classifyAction(action, state, phase);
      if (rejected !== null) return { ok: false, rejected };
      const prevState = state;
      const prevPhase = phase;
      const prevRng = rng.getState();
      try {
        const next = settle(state, phase, action, rng, fault);
        state = next.state;
        phase = next.phase;
        return { ok: true };
      } catch (error) {
        state = prevState;
        phase = prevPhase;
        rng.setState(prevRng);
        throw error;
      }
    },
    reset(resetOptions?: { readonly seed?: number }): void {
      const nextSeed = resetOptions?.seed ?? currentSeed;
      if (!isValidSeed(nextSeed)) throw invalidSeedError(nextSeed);
      const nextRng = createRandom(nextSeed >>> 0);
      rng = nextRng;
      currentSeed = nextSeed;
      state = initialState(nextRng);
      phase = 'playing';
      fault.pending = false;
    },
  };

  return {
    provider,
    setPaused(paused: boolean): void {
      if (phase === 'paused' && !paused) phase = 'playing';
      else if (phase === 'playing' && paused) phase = 'paused';
    },
    injectFaultAfterRngOnce(): void {
      fault.pending = true;
    },
    rngState: () => rng.getState().state,
    actCalls: () => actCalls,
  };
}

export interface W290DeliveryBundle {
  readonly provider: EnsoProvider;
  advanceDecision(): boolean;
  setPaused(paused: boolean): void;
  injectFaultAfterRngOnce(): void;
  pendingCount(): number;
  rngState(): number;
  actCalls(): number;
  advanceCalls(): number;
  advanceConsumed(): number;
}

export function createDeliveryBundle(seed: number): W290DeliveryBundle {
  if (!isValidSeed(seed)) throw invalidSeedError(seed);
  let currentSeed: number = seed;
  let rng: ManagedRandom = createRandom(seed >>> 0);
  let state: LadderState = initialState(rng);
  let phase: EnsoPhase = 'playing';
  let queue: EnsoAction[] = [];
  const fault: FaultFlag = { pending: false };
  let actCalls = 0;
  let advanceCalls = 0;
  let advanceConsumed = 0;

  const provider: EnsoProvider = {
    describe: () => descriptorFor('delivery'),
    snapshot: () => makeSnapshot(state, phase, queue),
    actions: () => listActions(state, phase),
    act(action: EnsoAction): EnsoResult {
      actCalls += 1;
      const rejected = classifyAction(action, state, phase);
      if (rejected !== null) return { ok: false, rejected };
      queue.push(cloneAction(action));
      return { ok: true };
    },
    reset(resetOptions?: { readonly seed?: number }): void {
      const nextSeed = resetOptions?.seed ?? currentSeed;
      if (!isValidSeed(nextSeed)) throw invalidSeedError(nextSeed);
      const nextRng = createRandom(nextSeed >>> 0);
      rng = nextRng;
      currentSeed = nextSeed;
      state = initialState(nextRng);
      phase = 'playing';
      queue = [];
      fault.pending = false;
    },
  };

  return {
    provider,
    advanceDecision(): boolean {
      advanceCalls += 1;
      if (phase !== 'playing') return false;
      const head = queue[0];
      if (head === undefined) return false;
      const prevState = state;
      const prevPhase = phase;
      const prevRng = rng.getState();
      try {
        const next = settle(state, phase, head, rng, fault);
        state = next.state;
        phase = next.phase;
        queue = queue.slice(1);
        advanceConsumed += 1;
        return true;
      } catch (error) {
        state = prevState;
        phase = prevPhase;
        rng.setState(prevRng);
        throw error;
      }
    },
    setPaused(paused: boolean): void {
      if (phase === 'paused' && !paused) phase = 'playing';
      else if (phase === 'playing' && paused) phase = 'paused';
    },
    injectFaultAfterRngOnce(): void {
      fault.pending = true;
    },
    pendingCount: () => queue.length,
    rngState: () => rng.getState().state,
    actCalls: () => actCalls,
    advanceCalls: () => advanceCalls,
    advanceConsumed: () => advanceConsumed,
  };
}

/** 提示：只读纯函数（固定 tie-break：取不越界的最大步长），不消耗 RNG、不污染 state。 */
export function computeHint(snapshot: EnsoSnapshot): EnsoAction | null {
  if (snapshot.status.phase !== 'playing') return null;
  const pos = snapshot.state['pos'];
  if (typeof pos !== 'number') return null;
  const remain = W290_GOAL - pos;
  if (remain <= 0) return null;
  return { kind: 'step', params: { n: Math.min(W290_MAX_STEP, remain) } };
}

/** 探针 checksum：stableStringify + sha256（同 02 §7.2.1 算法形状；输入为协议快照，口径待小月裁）。 */
export function snapshotChecksum(snapshot: EnsoSnapshot): string {
  return createHash('sha256').update(stableStringify(snapshot)).digest('hex');
}

export function buildReplayFile(
  seed: number,
  actions: readonly W290ActionRecord[],
  finalSnapshot: EnsoSnapshot,
): W290ReplayFile {
  return {
    meta: {
      replayFormatVersion: 1,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: W290_PRNG_ALGORITHM_VERSION,
      providerId: W290_GAME_ID,
    },
    clock: { model: 'enso-logical', mapping: { kind: 'identical' } },
    seed,
    actions: actions.map((record) => cloneRecord(record)),
    checks: {
      finalSnapshotChecksum: snapshotChecksum(finalSnapshot),
      actionCount: actions.length,
    },
  };
}

function cloneRecord(record: W290ActionRecord): W290ActionRecord {
  return {
    frame: record.frame,
    sourceId: record.sourceId,
    action: cloneAction(record.action),
    kind: record.kind,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
  };
}

export type W290ReplayFailure = 'corrupt' | 'provider-mismatch' | 'accepted-mismatch' | 'checksum-mismatch';

export type W290ReplayOutcome =
  | {
      readonly ok: true;
      readonly finalSnapshot: EnsoSnapshot;
      readonly finalChecksum: string;
      readonly replayedActions: number;
    }
  | {
      readonly ok: false;
      readonly reason: W290ReplayFailure;
      readonly detail: string;
    };

/**
 * 06 §二/§五/§六 重演：reset(seed) 重建起点（§2.5 省略 initialSnapshot 的唯一条件）→
 * 逐条动作 act + 比对 kind/reason（accepted-mismatch，不等终局）→ 终局 checksum 比对。
 * 乙案按所提适配层：每条动作后由宿主推进口 advanceDecision() 消费（空队列为空操作）。
 */
export function replayW290(file: W290ReplayFile, mode: LadderMode): W290ReplayOutcome {
  if (!file || typeof file !== 'object') return { ok: false, reason: 'corrupt', detail: 'file-not-object' };
  const descriptor = descriptorFor(mode);
  if (!file.meta || file.meta.providerId !== descriptor.id) {
    return { ok: false, reason: 'provider-mismatch', detail: `expected ${descriptor.id} got ${String(file.meta?.providerId)}` };
  }
  if (file.meta.ensoVersion !== ENSO_VERSION) {
    return { ok: false, reason: 'corrupt', detail: `enso-version-unsupported: ${String(file.meta.ensoVersion)}` };
  }
  if (file.meta.prngAlgorithmVersion !== W290_PRNG_ALGORITHM_VERSION) {
    return { ok: false, reason: 'corrupt', detail: `prng-algorithm-unknown: ${String(file.meta.prngAlgorithmVersion)}` };
  }
  if (
    !file.clock ||
    file.clock.model !== 'enso-logical' ||
    !file.clock.mapping ||
    file.clock.mapping.kind !== 'identical'
  ) {
    return { ok: false, reason: 'corrupt', detail: 'clock-invalid' };
  }
  if (!isValidSeed(file.seed)) return { ok: false, reason: 'corrupt', detail: 'seed-invalid' };
  if (!Array.isArray(file.actions) || !file.checks || file.checks.actionCount !== file.actions.length) {
    return { ok: false, reason: 'corrupt', detail: 'actions-or-checks-invalid' };
  }

  const atomic = mode === 'atomic' ? createAtomicBundle(file.seed) : null;
  const delivery = mode === 'delivery' ? createDeliveryBundle(file.seed) : null;
  const provider = atomic !== null ? atomic.provider : delivery!.provider;
  provider.reset({ seed: file.seed });

  for (let index = 0; index < file.actions.length; index += 1) {
    const record = file.actions[index];
    if (record === undefined) return { ok: false, reason: 'corrupt', detail: `missing-action-${index}` };
    const result = provider.act(record.action);
    if (delivery !== null) delivery.advanceDecision();
    const actualKind: 'accepted' | 'rejected' = result.ok ? 'accepted' : 'rejected';
    if (actualKind !== record.kind) {
      return {
        ok: false,
        reason: 'accepted-mismatch',
        detail: `action[${index}] expected ${record.kind} got ${actualKind}`,
      };
    }
    if (!result.ok && record.kind === 'rejected' && result.rejected !== record.reason) {
      return {
        ok: false,
        reason: 'accepted-mismatch',
        detail: `action[${index}] reason expected ${record.reason} got ${String(result.rejected)}`,
      };
    }
  }

  const finalSnapshot = provider.snapshot();
  const finalChecksum = snapshotChecksum(finalSnapshot);
  if (finalChecksum !== file.checks.finalSnapshotChecksum) {
    return {
      ok: false,
      reason: 'checksum-mismatch',
      detail: `expected ${file.checks.finalSnapshotChecksum} got ${finalChecksum}`,
    };
  }
  return { ok: true, finalSnapshot, finalChecksum, replayedActions: file.actions.length };
}

export interface W290AdapterConfig {
  readonly game: string;
  readonly seed: number;
  readonly policy: string;
  readonly maxSteps: number;
}

export interface W290AdapterResult {
  readonly outcome: 'won' | 'lost' | 'budget-exhausted';
  readonly reason?: string;
  readonly decisions: number;
  readonly finalFrame: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly abstains: number;
  readonly rejectedReasons: Readonly<Record<string, number>>;
  readonly initialSnapshot: EnsoSnapshot;
  readonly terminalSnapshot: EnsoSnapshot;
  readonly actions: readonly W290ActionRecord[];
  readonly advanceCalls: number;
  readonly advanceConsumed: number;
}

/**
 * 乙案外挂适配层演示（仅探针内，不改生产 runner）：
 * 与 `runEvaluation` 同口径的决策循环，唯一差别是每轮决策后由宿主侧调用
 * `advanceDecision()` 在决策点消费队首意图（空队列为空操作），而不是调用实时固定步泵。
 */
export function runEvaluationWithDecisionPump(
  config: W290AdapterConfig,
  strategy: PlayerStrategy,
  createBundle: (seed: number) => W290DeliveryBundle,
): W290AdapterResult {
  const bundle = createBundle(config.seed);
  const provider = bundle.provider;
  provider.reset({ seed: config.seed });

  const descriptor = provider.describe();
  const frozenDescriptor = JSON.parse(JSON.stringify(descriptor)) as EnsoDescriptor;
  strategy.reset?.({ descriptor: frozenDescriptor });

  let snapshot: EnsoSnapshot = JSON.parse(JSON.stringify(provider.snapshot())) as EnsoSnapshot;
  const initialSnapshot = snapshot;
  let lastResult: EnsoResult | null = null;
  let step = 0;
  let accepted = 0;
  let rejected = 0;
  let abstains = 0;
  const rejectedReasons: Record<string, number> = {};
  const actionsLog: W290ActionRecord[] = [];
  let outcome: 'won' | 'lost' | 'budget-exhausted' = 'budget-exhausted';
  let outcomeReason: string | undefined;

  for (;;) {
    const phase = snapshot.status.phase;
    if (phase === 'won' || phase === 'lost') {
      outcome = phase;
      outcomeReason = snapshot.status.reason;
      break;
    }
    if (step >= config.maxSteps) break;

    const actions = provider.actions();
    const observation: PlayerObservation = {
      descriptor: frozenDescriptor,
      snapshot: JSON.parse(JSON.stringify(snapshot)) as EnsoSnapshot,
      actions: JSON.parse(JSON.stringify(actions)) as EnsoAction[],
      step,
      lastResult: lastResult === null ? null : (JSON.parse(JSON.stringify(lastResult)) as EnsoResult),
    };
    const decision = strategy.decide(observation);
    if (decision === null) {
      abstains += 1;
      lastResult = null;
      step += 1;
      bundle.advanceDecision();
      snapshot = JSON.parse(JSON.stringify(provider.snapshot())) as EnsoSnapshot;
      continue;
    }
    const result = provider.act(decision);
    const reason = result.ok ? undefined : result.rejected === undefined ? 'unknown' : String(result.rejected);
    actionsLog.push({
      frame: snapshot.frame,
      sourceId: `policy:${strategy.id}`,
      action: cloneAction(decision),
      kind: result.ok ? 'accepted' : 'rejected',
      ...(reason === undefined ? {} : { reason }),
    });
    if (result.ok) accepted += 1;
    else {
      rejected += 1;
      const key = reason ?? 'unknown';
      rejectedReasons[key] = (rejectedReasons[key] ?? 0) + 1;
    }
    lastResult = result;
    step += 1;
    bundle.advanceDecision();
    snapshot = JSON.parse(JSON.stringify(provider.snapshot())) as EnsoSnapshot;
  }

  return {
    outcome,
    ...(outcomeReason === undefined ? {} : { reason: outcomeReason }),
    decisions: step,
    finalFrame: snapshot.frame,
    accepted,
    rejected,
    abstains,
    rejectedReasons,
    initialSnapshot,
    terminalSnapshot: snapshot,
    actions: actionsLog,
    advanceCalls: bundle.advanceCalls(),
    advanceConsumed: bundle.advanceConsumed(),
  };
}
