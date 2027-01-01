/**
 * W-297 · K-41 通用回放载荷契约提案 · 纯测试探针（不改生产源码、不改既有测试断言）。
 *
 * 在测试层用最小合成「自写五方法 + 引擎/游戏混合真值 + realtime 宿主泵」Provider
 * 复现 K-41 三类缺口，并演练提案方向：
 *  1) 终局后计划动作不入动作流（真实发生史）；
 *  2) 被拒动作保留 kind/rejected reason，重演中途可证伪；
 *  3) 标准协议载荷 checksum 口径通用化（sha256(stableStringify(终局 EnsoSnapshot))），
 *     私有 payload 即使外层信封 verified 也不能冒充跨工具标准回放；
 *  4) 混合 realtime 的 state 真值边界、optional initialSnapshot 与工具侧注入 checksum；
 *  5) 旧 EnsoReplay 信封零改动兼容（任意 payload 仍由既有信封三函数原样承载）。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  validateEnsoReplay,
  wrapEnsoReplay,
  unwrapEnsoReplay,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoReplay,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { createRandom } from '@mildwinter/shared/prng';
import { stableStringify } from '@mildwinter/shared/canonicalize';

const PROBE_PROVIDER_ID = 'w297-hybrid-realtime-probe';
const PROBE_PRNG_ID = 'shared-mulberry32-lemitre-v2';
const PROBE_TICK_RATE = 60;
const GOAL_POS = 5;

type ProbeFailureCode =
  | 'corrupt'
  | 'format-unsupported'
  | 'provider-mismatch'
  | 'prng-algorithm-unknown'
  | 'checksum-mismatch'
  | 'accepted-mismatch';

class ProbeReplayError extends Error {
  readonly code: ProbeFailureCode;
  constructor(code: ProbeFailureCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'ProbeReplayError';
    this.code = code;
  }
}

type ProbeActionRecord =
  | {
      readonly frame: number;
      readonly sourceId: string;
      readonly action: EnsoAction;
      readonly kind: 'accepted';
    }
  | {
      readonly frame: number;
      readonly sourceId: string;
      readonly action: EnsoAction;
      readonly kind: 'rejected';
      readonly reason: string;
    };

interface ProbeDecisionLogEntry {
  readonly frame: number;
  readonly snapshotChecksum: string;
  readonly actionIndexes: readonly number[];
  readonly note?: unknown;
}

interface ProbeReplayChecks {
  readonly finalSnapshotChecksum: string;
  readonly actionCount: number;
  /** 提案新增可选停泵锚：realtime 协议快照分支重演时用于把宿主泵推进到终局帧。 */
  readonly finalFrame?: number;
}

/** 提案中的标准协议载荷四键（不新增第六方法、不改 EnsoReplayMeta/Clock/Seed 外层）。 */
interface StandardProtocolPayload {
  readonly initialSnapshot?: EnsoSnapshot;
  readonly actions: readonly ProbeActionRecord[];
  readonly decisionLog?: readonly ProbeDecisionLogEntry[];
  readonly checks: ProbeReplayChecks;
}

type ProbeResult =
  | { readonly ok: true; readonly snapshot: EnsoSnapshot; readonly checksum: string }
  | { readonly ok: false; readonly code: ProbeFailureCode; readonly detail: string };

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProbeReplayError('corrupt', `${label} 应为对象`);
  }
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checksumOf(snapshot: EnsoSnapshot): string {
  return createHash('sha256').update(stableStringify(snapshot)).digest('hex');
}

function assertSnapshotShape(value: unknown, label: string): asserts value is EnsoSnapshot {
  const snap = asRecord(value, label);
  if (typeof snap['frame'] !== 'number' || !Number.isFinite(snap['frame'])) {
    throw new ProbeReplayError('corrupt', `${label}.frame 应为有限数`);
  }
  const status = asRecord(snap['status'], `${label}.status`);
  const phase = status['phase'];
  if (phase !== 'playing' && phase !== 'won' && phase !== 'lost' && phase !== 'paused') {
    throw new ProbeReplayError('corrupt', `${label}.status.phase 非法`);
  }
  if (!isRecord(snap['state'])) throw new ProbeReplayError('corrupt', `${label}.state 应为对象`);
  // 纯 JSON 往返安全检查：非纯对象/undefined/非有限数会在 roundtrip 后改变稳定串或抛错。
  const roundtrip = cloneJson(snap);
  if (stableStringify(roundtrip) !== stableStringify(snap)) {
    throw new ProbeReplayError('corrupt', `${label} 非纯 JSON 快照`);
  }
}

function validateActionRecord(value: unknown, index: number, lastFrame: number): ProbeActionRecord {
  const rec = asRecord(value, `actions[${index}]`);
  if (typeof rec['frame'] !== 'number' || !Number.isSafeInteger(rec['frame']) || rec['frame'] < lastFrame) {
    throw new ProbeReplayError('corrupt', `actions[${index}].frame 须为非负且非递减安全整数`);
  }
  if (typeof rec['sourceId'] !== 'string' || rec['sourceId'].length === 0) {
    throw new ProbeReplayError('corrupt', `actions[${index}].sourceId 须为非空字符串`);
  }
  if (!isRecord(rec['action']) || typeof rec['action']['kind'] !== 'string' || rec['action']['kind'].length === 0) {
    throw new ProbeReplayError('corrupt', `actions[${index}].action 须为带 kind 的 EnsoAction`);
  }
  if ('accepted' in rec) throw new ProbeReplayError('corrupt', `actions[${index}] 禁止 accepted 布尔字段`);
  const rawAction = cloneJson(rec['action']) as unknown as EnsoAction;
  if (rec['kind'] === 'accepted') {
    if ('reason' in rec && rec['reason'] !== undefined) {
      throw new ProbeReplayError('corrupt', `actions[${index}] accepted 不得带 reason`);
    }
    return { frame: rec['frame'], sourceId: rec['sourceId'], action: rawAction, kind: 'accepted' };
  }
  if (rec['kind'] === 'rejected') {
    if (typeof rec['reason'] !== 'string' || rec['reason'].length === 0) {
      throw new ProbeReplayError('corrupt', `actions[${index}] rejected 必有非空 reason`);
    }
    return { frame: rec['frame'], sourceId: rec['sourceId'], action: rawAction, kind: 'rejected', reason: rec['reason'] };
  }
  throw new ProbeReplayError('corrupt', `actions[${index}].kind 非法`);
}

function validateDecisionLog(value: unknown, actionCount: number): readonly ProbeDecisionLogEntry[] {
  if (!Array.isArray(value)) throw new ProbeReplayError('corrupt', 'decisionLog 应为数组');
  let lastFrame = -1;
  const entries: ProbeDecisionLogEntry[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const entry = asRecord(value[i], `decisionLog[${i}]`);
    const frame = entry['frame'];
    if (typeof frame !== 'number' || !Number.isSafeInteger(frame) || frame < lastFrame) {
      throw new ProbeReplayError('corrupt', `decisionLog[${i}].frame 非降序非法`);
    }
    lastFrame = frame;
    if (typeof entry['snapshotChecksum'] !== 'string' || entry['snapshotChecksum'].length === 0) {
      throw new ProbeReplayError('corrupt', `decisionLog[${i}].snapshotChecksum 非法`);
    }
    if (!Array.isArray(entry['actionIndexes'])) {
      throw new ProbeReplayError('corrupt', `decisionLog[${i}].actionIndexes 应为数组`);
    }
    const actionIndexes: number[] = [];
    for (const rawIndex of entry['actionIndexes']) {
      if (typeof rawIndex !== 'number' || !Number.isSafeInteger(rawIndex) || rawIndex < 0 || rawIndex >= actionCount) {
        throw new ProbeReplayError('corrupt', `decisionLog[${i}].actionIndexes 越界`);
      }
      actionIndexes.push(rawIndex);
    }
    entries.push({
      frame,
      snapshotChecksum: entry['snapshotChecksum'],
      actionIndexes,
      ...('note' in entry ? { note: cloneJson(entry['note']) } : {}),
    });
  }
  return entries;
}

/** 提案方向：纯函数标准载荷校验器（不解析 Provider 私有 payload，不猜测）。 */
function validateStandardProtocolPayload(value: unknown): StandardProtocolPayload {
  const payload = asRecord(value, 'payload');
  if (
    !Array.isArray(payload['actions']) ||
    !isRecord(payload['checks']) ||
    payload['actions'].some((item) => !isRecord(item)) ||
    typeof payload['checks']['finalSnapshotChecksum'] !== 'string'
  ) {
    throw new ProbeReplayError('format-unsupported', '非标准协议载荷：缺 actions / checks.finalSnapshotChecksum 标准键');
  }
  const checks = payload['checks'];
  const actions: ProbeActionRecord[] = [];
  let lastFrame = -1;
  const rawActions = payload['actions'];
  for (let i = 0; i < rawActions.length; i += 1) {
    const record = validateActionRecord(rawActions[i], i, lastFrame);
    lastFrame = record.frame;
    actions.push(record);
  }
  const checksum = checks['finalSnapshotChecksum'];
  if (typeof checksum !== 'string' || !/^[0-9a-f]{64}$/.test(checksum)) {
    throw new ProbeReplayError('format-unsupported', 'checks.finalSnapshotChecksum 须为 64 位小写 hex');
  }
  if (checks['actionCount'] !== actions.length) {
    throw new ProbeReplayError('corrupt', `checks.actionCount=${String(checks['actionCount'])} 与 actions.length=${actions.length} 不符`);
  }
  const finalFrame = checks['finalFrame'];
  if (finalFrame !== undefined && (typeof finalFrame !== 'number' || !Number.isSafeInteger(finalFrame) || finalFrame < 0)) {
    throw new ProbeReplayError('corrupt', 'checks.finalFrame 若提供须为非负安全整数');
  }
  const allowedKeys = new Set(['initialSnapshot', 'actions', 'decisionLog', 'checks']);
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) throw new ProbeReplayError('format-unsupported', `标准载荷出现未知顶层键 ${key}`);
  }
  const allowedCheckKeys = new Set(['finalSnapshotChecksum', 'actionCount', 'finalFrame']);
  for (const key of Object.keys(checks)) {
    if (!allowedCheckKeys.has(key)) throw new ProbeReplayError('format-unsupported', `标准 checks 出现未知键 ${key}`);
  }
  const base = {
    actions,
    ...('initialSnapshot' in payload
      ? (() => {
          assertSnapshotShape(payload['initialSnapshot'], 'initialSnapshot');
          return { initialSnapshot: cloneJson(payload['initialSnapshot']) };
        })()
      : {}),
    ...('decisionLog' in payload ? { decisionLog: validateDecisionLog(payload['decisionLog'], actions.length) } : {}),
    checks: {
      finalSnapshotChecksum: checksum,
      actionCount: actions.length,
      ...(finalFrame === undefined ? {} : { finalFrame }),
    },
  };
  return base;
}

/** 提案方向：纯函数构造器（checksum 由调用方注入，同步路径不引 node:crypto）。 */
function createStandardProtocolPayload(input: {
  readonly actions: readonly ProbeActionRecord[];
  readonly finalSnapshot: EnsoSnapshot;
  readonly computeChecksum: (snapshot: EnsoSnapshot) => string;
  readonly initialSnapshot?: EnsoSnapshot;
  readonly decisionLog?: readonly ProbeDecisionLogEntry[];
}): StandardProtocolPayload {
  const payload: StandardProtocolPayload = {
    ...(input.initialSnapshot === undefined ? {} : { initialSnapshot: cloneJson(input.initialSnapshot) }),
    actions: cloneJson(input.actions),
    ...(input.decisionLog === undefined ? {} : { decisionLog: cloneJson(input.decisionLog) }),
    checks: {
      finalSnapshotChecksum: input.computeChecksum(input.finalSnapshot),
      actionCount: input.actions.length,
      finalFrame: input.finalSnapshot.frame as number,
    },
  };
  return validateStandardProtocolPayload(payload);
}

interface HybridHarness {
  readonly provider: EnsoProvider;
  advanceTick(count: number): void;
  restore(snapshot: EnsoSnapshot): void;
}

type HybridPhase = 'playing' | 'won';

interface HybridInternal {
  currentSeed: number;
  tick: number;
  pos: number;
  score: number;
  phase: HybridPhase;
  reason?: string;
  pending: number[];
  rng: ReturnType<typeof createRandom>;
}

function createHybridRealtimeHarness(seed: number): HybridHarness {
  const internal: HybridInternal = {
    currentSeed: seed >>> 0,
    tick: 0,
    pos: 0,
    score: 0,
    phase: 'playing',
    pending: [],
    rng: createRandom(seed >>> 0),
  };

  const describe = (): EnsoDescriptor => ({
    id: PROBE_PROVIDER_ID,
    ensoVersion: ENSO_VERSION,
    timeModel: 'realtime',
    actionKinds: ['move'],
    deterministic: true,
    summary:
      'W-297 合成混合真值 realtime 探针：五方法纯投递，宿主 advanceTick(1) 固定步消费；' +
      'state 同时投影 engine（tick/rngState/pending）与 world（pos/score）真值。',
  });

  const snapshot = (): EnsoSnapshot => {
    const status: EnsoSnapshot['status'] =
      internal.phase === 'won' ? { phase: 'won', reason: internal.reason ?? 'goal' } : { phase: 'playing' };
    return {
      frame: internal.tick as EnsoFrame,
      status,
      state: {
        engine: {
          tick: internal.tick,
          rngState: internal.rng.getState(),
          pending: [...internal.pending],
        },
        world: {
          pos: internal.pos,
          score: internal.score,
        },
      },
    };
  };

  const reset = (options?: { readonly seed?: number }): void => {
    const nextSeed = options?.seed === undefined ? internal.currentSeed : options.seed;
    if (!Number.isSafeInteger(nextSeed) || nextSeed < 0) {
      throw new RangeError(`invalid seed: ${String(nextSeed)}`);
    }
    internal.currentSeed = nextSeed >>> 0;
    internal.tick = 0;
    internal.pos = 0;
    internal.score = 0;
    internal.phase = 'playing';
    delete internal.reason;
    internal.pending = [];
    internal.rng = createRandom(nextSeed >>> 0);
  };

  const actions = (): readonly EnsoAction[] => {
    if (internal.phase !== 'playing') return [];
    return [
      { kind: 'move', params: { delta: 1 }, label: '前进 1 格' },
      { kind: 'move', params: { delta: 2 }, label: '前进 2 格' },
      { kind: 'move', params: { delta: 3 }, label: '前进 3 格' },
    ];
  };

  const act = (action: EnsoAction): EnsoResult => {
    if (internal.phase !== 'playing') return { ok: false, rejected: 'not-playing' };
    if (action.kind !== 'move') return { ok: false, rejected: 'unknown-kind' };
    const delta = action.params?.['delta'];
    if (typeof delta !== 'number' || !Number.isSafeInteger(delta) || delta < 1 || delta > 3) {
      return { ok: false, rejected: 'invalid-params' };
    }
    internal.pending.push(delta);
    return { ok: true };
  };

  const provider: EnsoProvider = { describe, snapshot, actions, act, reset };

  const advanceTick = (count: number): void => {
    for (let step = 0; step < count; step += 1) {
      if (internal.phase !== 'playing') break;
      internal.tick += 1;
      const batch = internal.pending;
      internal.pending = [];
      for (const delta of batch) {
        thisNoop();
        const roll = internal.rng.nextInt(0, 1);
        internal.pos += delta;
        internal.score += delta + roll;
        if (internal.pos >= GOAL_POS) {
          internal.phase = 'won';
          internal.reason = 'goal';
          internal.pending = [];
          break;
        }
      }
    }
  };

  const restore = (saved: EnsoSnapshot): void => {
    assertSnapshotShape(saved, 'initialSnapshot');
    const state = saved.state;
    const engine = asRecord(state['engine'], 'initialSnapshot.state.engine');
    const world = asRecord(state['world'], 'initialSnapshot.state.world');
    const tick = engine['tick'];
    const pos = world['pos'];
    const score = world['score'];
    const pending = engine['pending'];
    const rngState = engine['rngState'];
    if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick < 0) {
      throw new ProbeReplayError('corrupt', 'initialSnapshot.engine.tick 非法');
    }
    if (typeof pos !== 'number' || typeof score !== 'number') {
      throw new ProbeReplayError('corrupt', 'initialSnapshot.world 非法');
    }
    if (!Array.isArray(pending) || pending.some((v) => typeof v !== 'number' || !Number.isInteger(v))) {
      throw new ProbeReplayError('corrupt', 'initialSnapshot.engine.pending 非法');
    }
    if (!isRecord(rngState) || typeof rngState['state'] !== 'number') {
      throw new ProbeReplayError('corrupt', 'initialSnapshot.engine.rngState 非法');
    }
    internal.tick = tick;
    internal.pos = pos;
    internal.score = score;
    internal.pending = [...(pending as number[])];
    internal.phase = saved.status.phase === 'won' ? 'won' : 'playing';
    if (saved.status.reason !== undefined) internal.reason = saved.status.reason;
    else delete internal.reason;
    internal.rng.setState({ state: rngState['state'] });
    if (stableStringify(provider.snapshot()) !== stableStringify(saved)) {
      throw new ProbeReplayError('corrupt', 'restore 后 snapshot 未逐字段还原 initialSnapshot');
    }
  };

  return { provider, advanceTick, restore };
}

function thisNoop(): void {
  // 仅用于将混合真值更新语句保留在循环体内；无状态、无外部副作用。
}

interface ActualRecorder {
  act(action: EnsoAction): EnsoResult;
  finalize(): readonly ProbeActionRecord[];
  count(): number;
}

/** 提案方向：只记录真实投递的 act 记录器；终局后不再追加任何计划动作。 */
function createActualRecorder(provider: EnsoProvider, sourceId: string): ActualRecorder {
  const records: ProbeActionRecord[] = [];
  let finalized = false;
  return {
    act(action: EnsoAction): EnsoResult {
      if (finalized) throw new ProbeReplayError('corrupt', 'recorder 已 finalize，拒绝写入终局后计划动作');
      const before = provider.snapshot();
      if (before.status.phase !== 'playing') {
        finalized = true;
        throw new ProbeReplayError('corrupt', 'Provider 已终局，recorder 拒绝写入未投递计划动作');
      }
      const result = provider.act(action);
      const clonedAction = cloneJson(action);
      const frame = before.frame as number;
      if (result.ok) {
        records.push({ frame, sourceId, action: clonedAction, kind: 'accepted' });
      } else {
        records.push({
          frame,
          sourceId,
          action: clonedAction,
          kind: 'rejected',
          reason: result.rejected ?? 'unknown',
        });
      }
      return result;
    },
    finalize(): readonly ProbeActionRecord[] {
      finalized = true;
      return cloneJson(records);
    },
    count(): number {
      return records.length;
    },
  };
}

type PlannedStep =
  | { readonly type: 'act'; readonly action: EnsoAction }
  | { readonly type: 'tick'; readonly count: number };

function runHybridPlan(
  harness: HybridHarness,
  sourceId: string,
  steps: readonly PlannedStep[],
  options: { readonly initialSnapshot?: EnsoSnapshot } = {},
): { readonly payload: StandardProtocolPayload; readonly finalSnapshot: EnsoSnapshot; readonly recordCount: number } {
  if (options.initialSnapshot !== undefined) {
    harness.restore(options.initialSnapshot);
  }
  const recorder = createActualRecorder(harness.provider, sourceId);
  for (const step of steps) {
    if (harness.provider.snapshot().status.phase !== 'playing') break; // 终局后计划动作不投递也不入流
    if (step.type === 'act') {
      recorder.act(step.action);
    } else {
      harness.advanceTick(step.count);
    }
  }
  const actions = recorder.finalize();
  const finalSnapshot = harness.provider.snapshot();
  const payload = createStandardProtocolPayload({
    actions,
    finalSnapshot,
    computeChecksum: checksumOf,
    ...(options.initialSnapshot === undefined ? {} : { initialSnapshot: options.initialSnapshot }),
  });
  return { payload, finalSnapshot, recordCount: actions.length };
}

function createStandardMeta(): EnsoReplayMeta {
  return {
    replayFormatVersion: 1,
    ensoVersion: ENSO_VERSION,
    prngAlgorithmVersion: PROBE_PRNG_ID,
    providerId: PROBE_PROVIDER_ID,
  };
}

function createHybridClock(): EnsoReplayClock {
  return { model: 'runtime-tick', tickRate: PROBE_TICK_RATE, mapping: { kind: 'identical' } };
}

function wrapHybridPayload(seed: number, payload: StandardProtocolPayload): EnsoReplay {
  return wrapEnsoReplay({
    meta: createStandardMeta(),
    clock: createHybridClock(),
    seed,
    payload,
  });
}

/**
 * 提案方向：标准协议载荷重演工具（测试层探针版）。
 * - 信封仍走既有 validateEnsoReplay / unwrapEnsoReplay，零改动；
 * - checksum 由调用方注入，工具侧计算 sha256(stableStringify(终局 EnsoSnapshot))；
 * - initialSnapshot 存在时用 Provider 非协议恢复钩子恢复并逐字段核验；省略时 reset(seed)；
 * - 逐动作比对 kind/reason，终局比对 checksum + finalFrame。
 */
function replayStandardPayload(
  envelope: unknown,
  harness: HybridHarness,
  options: { readonly computeChecksum: (snapshot: EnsoSnapshot) => string; readonly requireVerified?: boolean },
): ProbeResult {
  try {
    const status = validateEnsoReplay(envelope);
    if (options.requireVerified === true && status !== 'verified') {
      throw new ProbeReplayError('corrupt', `信封完整性需 verified，收到 ${status}`);
    }
    const unwrapped = unwrapEnsoReplay(envelope);
    const meta = unwrapped.meta;
    const clock = unwrapped.clock;
    const seed = unwrapped.seed;
    if (meta.providerId !== harness.provider.describe().id) {
      throw new ProbeReplayError('provider-mismatch', `期望 ${harness.provider.describe().id}，收到 ${meta.providerId}`);
    }
    if (meta.ensoVersion !== ENSO_VERSION) {
      throw new ProbeReplayError('format-unsupported', `ensoVersion=${meta.ensoVersion}`);
    }
    if (meta.prngAlgorithmVersion !== PROBE_PRNG_ID) {
      throw new ProbeReplayError('prng-algorithm-unknown', `prngAlgorithmVersion=${meta.prngAlgorithmVersion}`);
    }
    if (clock.model !== 'runtime-tick' || clock.tickRate !== PROBE_TICK_RATE) {
      throw new ProbeReplayError('corrupt', 'clock 须为 runtime-tick / 60Hz');
    }
    if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
      throw new ProbeReplayError('corrupt', 'seed 须为安全整数');
    }
    const payload = validateStandardProtocolPayload(unwrapped.payload);
    if (payload.initialSnapshot !== undefined) {
      harness.restore(payload.initialSnapshot);
    } else {
      harness.provider.reset({ seed });
    }
    const startFrame = harness.provider.snapshot().frame as number;
    if (payload.actions.length > 0 && payload.actions[0]!.frame < startFrame) {
      throw new ProbeReplayError('corrupt', '首条动作 frame 早于起点 frame');
    }
    for (let i = 0; i < payload.actions.length; i += 1) {
      const rec = payload.actions[i]!;
      const before = harness.provider.snapshot();
      if (before.status.phase !== 'playing') {
        throw new ProbeReplayError('corrupt', `actions[${i}] 出现在终局之后`);
      }
      if ((before.frame as number) !== rec.frame) {
        throw new ProbeReplayError('corrupt', `actions[${i}].frame 决策前应为 ${String(before.frame)}，记录 ${rec.frame}`);
      }
      const result = harness.provider.act(rec.action);
      const actualKind = result.ok ? 'accepted' : 'rejected';
      if (actualKind !== rec.kind) {
        throw new ProbeReplayError('accepted-mismatch', `actions[${i}] kind 期望 ${rec.kind}，实际 ${actualKind}`);
      }
      if (!result.ok && rec.kind === 'rejected' && result.rejected !== rec.reason) {
        throw new ProbeReplayError(
          'accepted-mismatch',
          `actions[${i}] reason 期望 ${rec.reason}，实际 ${String(result.rejected)}`,
        );
      }
      const currentFrame = harness.provider.snapshot().frame as number;
      const nextFrame = i + 1 < payload.actions.length ? payload.actions[i + 1]!.frame : payload.checks.finalFrame;
      if (nextFrame !== undefined && nextFrame > currentFrame) {
        harness.advanceTick(nextFrame - currentFrame);
      }
    }
    const finalSnapshot = harness.provider.snapshot();
    if (payload.checks.finalFrame !== undefined && (finalSnapshot.frame as number) !== payload.checks.finalFrame) {
      throw new ProbeReplayError(
        'corrupt',
        `finalFrame 期望 ${payload.checks.finalFrame}，实际 ${String(finalSnapshot.frame)}`,
      );
    }
    const actualChecksum = options.computeChecksum(finalSnapshot);
    if (actualChecksum !== payload.checks.finalSnapshotChecksum) {
      throw new ProbeReplayError(
        'checksum-mismatch',
        `期望 ${payload.checks.finalSnapshotChecksum}，实际 ${actualChecksum}`,
      );
    }
    return { ok: true, snapshot: finalSnapshot, checksum: actualChecksum };
  } catch (error) {
    if (error instanceof ProbeReplayError) {
      return { ok: false, code: error.code, detail: error.message };
    }
    return { ok: false, code: 'corrupt', detail: error instanceof Error ? error.message : String(error) };
  }
}

const PLAN: readonly PlannedStep[] = [
  { type: 'act', action: { kind: 'move', params: { delta: 2 } } }, // accepted @ frame 0
  { type: 'act', action: { kind: 'move', params: { delta: 0 } } }, // rejected invalid-params @ frame 0
  { type: 'act', action: { kind: 'teleport' } }, // rejected unknown-kind @ frame 0
  { type: 'tick', count: 1 },
  { type: 'act', action: { kind: 'move', params: { delta: 3 } } }, // accepted @ frame 1
  { type: 'tick', count: 1 }, // reaches goal -> won @ frame 2
  { type: 'act', action: { kind: 'move', params: { delta: 1 } } }, // 终局后计划动作：不入流
];

describe('W-297 · K-41 通用回放载荷契约提案探针', () => {
  it('① 真实发生史：终局后计划动作不入流，拒绝动作保留 kind/reason', () => {
    const harness = createHybridRealtimeHarness(7);
    const { payload, finalSnapshot, recordCount } = runHybridPlan(harness, 'policy:probe', PLAN);
    expect(finalSnapshot.status.phase).toBe('won');
    expect(finalSnapshot.frame).toBe(2);
    expect(recordCount).toBe(4);
    expect(payload.actions.length).toBe(4);
    expect(payload.checks.actionCount).toBe(4);
    expect(payload.actions.map((r) => `${String(r.frame)}:${r.kind}`)).toEqual([
      '0:accepted',
      '0:rejected',
      '0:rejected',
      '1:accepted',
    ]);
    expect(payload.actions[1]).toMatchObject({ kind: 'rejected', reason: 'invalid-params' });
    expect(payload.actions[2]).toMatchObject({ kind: 'rejected', reason: 'unknown-kind' });
    expect('accepted' in (payload.actions[0] as unknown as Record<string, unknown>)).toBe(false);
    expect('initialSnapshot' in payload).toBe(false); // reset 开局且尚未消费任何动作：§2.5 唯一省略条件
    expect(payload.checks.finalSnapshotChecksum).toBe(checksumOf(finalSnapshot));
  });

  it('② 标准协议载荷：信封 verified → 重演 checksum/快照深等 → 篡改三类全拦', () => {
    const harness = createHybridRealtimeHarness(7);
    const { payload, finalSnapshot } = runHybridPlan(harness, 'policy:probe', PLAN);
    const envelope = wrapHybridPayload(7, payload);
    expect(validateEnsoReplay(envelope)).toBe('verified');

    const replayHarness = createHybridRealtimeHarness(99);
    const okResult = replayStandardPayload(envelope, replayHarness, { computeChecksum: checksumOf, requireVerified: true });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.checksum).toBe(payload.checks.finalSnapshotChecksum);
      expect(stableStringify(okResult.snapshot)).toBe(stableStringify(finalSnapshot));
    }

    // 篡改 A：终局后插入动作并改 actionCount（保持 checksum 不变）→ 重演必须因终局后动作拒绝
    const postTerminal: StandardProtocolPayload = {
      ...payload,
      actions: [
        ...payload.actions,
        { frame: 2, sourceId: 'tamper', action: { kind: 'move', params: { delta: 1 } }, kind: 'accepted' },
      ],
      checks: { ...payload.checks, actionCount: payload.actions.length + 1 },
    };
    expect(validateStandardProtocolPayload(postTerminal).actions.length).toBe(5);
    const postResult = replayStandardPayload(wrapHybridPayload(7, postTerminal), createHybridRealtimeHarness(99), {
      computeChecksum: checksumOf,
      requireVerified: true,
    });
    expect(postResult).toMatchObject({ ok: false, code: 'corrupt' });

    // 篡改 B：被拒动作 reason 改动（final snapshot 不变）→ 中途 kind/reason 比对必抓
    const tamperedActions = payload.actions.map((rec, index) =>
      index === 1 && rec.kind === 'rejected' ? { ...rec, reason: 'precondition' } : rec,
    );
    const tamperedReason: StandardProtocolPayload = {
      ...payload,
      actions: tamperedActions,
    };
    const reasonResult = replayStandardPayload(wrapHybridPayload(7, tamperedReason), createHybridRealtimeHarness(99), {
      computeChecksum: checksumOf,
      requireVerified: true,
    });
    expect(reasonResult).toMatchObject({ ok: false, code: 'accepted-mismatch' });

    // 篡改 C：改终局 checksum 并重签外层 → 终局 checksum 不符
    const badChecksum: StandardProtocolPayload = {
      ...payload,
      checks: { ...payload.checks, finalSnapshotChecksum: '0'.repeat(64) },
    };
    const checksumResult = replayStandardPayload(wrapHybridPayload(7, badChecksum), createHybridRealtimeHarness(99), {
      computeChecksum: checksumOf,
      requireVerified: true,
    });
    expect(checksumResult).toMatchObject({ ok: false, code: 'checksum-mismatch' });
  });

  it('③ 私有 payload 外层 verified ≠ 跨工具标准（K-41 痛点 3/4）：结构校验直接拒绝', () => {
    const harness = createHybridRealtimeHarness(7);
    const { finalSnapshot } = runHybridPlan(harness, 'policy:probe', PLAN);
    // 仿 G-001：私有键 initial / checks.finalSnapshot(全量 stable 串) / 纯动作类型数组 / 自造 PRNG 别名。
    const legacyPayload = {
      format: 'legacy-private-emulate/1',
      seed: 7,
      initial: { opaque: true },
      actions: ['move', 'move'],
      checks: {
        finalSnapshot: stableStringify(finalSnapshot),
        finalChecksum: checksumOf(finalSnapshot),
        finalFrame: finalSnapshot.frame,
        outcome: finalSnapshot.status.phase,
      },
    };
    const legacyEnvelope = wrapEnsoReplay({
      meta: {
        replayFormatVersion: 1,
        ensoVersion: ENSO_VERSION,
        prngAlgorithmVersion: 'mulberry32-dec-1',
        providerId: 'legacy-private-emulate',
      },
      clock: createHybridClock(),
      seed: 7,
      payload: legacyPayload,
    });
    expect(validateEnsoReplay(legacyEnvelope)).toBe('verified');
    expect(unwrapEnsoReplay(legacyEnvelope).payload).toEqual(legacyPayload);
    expect(() => validateStandardProtocolPayload(legacyPayload)).toThrowError(ProbeReplayError);
    try {
      validateStandardProtocolPayload(legacyPayload);
    } catch (error) {
      expect(error).toMatchObject({ code: 'format-unsupported' });
    }
  });

  it('④ 混合 realtime：非 reset 起点必须携带 initialSnapshot，state 真值边界与 checksum 纳入 engine+world', () => {
    const warm = createHybridRealtimeHarness(7);
    warm.advanceTick(2); // 模拟从运行中的存档/中途接管开始录制（frame=2）
    const initialSnapshot = warm.provider.snapshot();
    expect(initialSnapshot.frame).toBe(2);
    expect(initialSnapshot.status.phase).toBe('playing');

    const midPlan: readonly PlannedStep[] = [
      { type: 'act', action: { kind: 'move', params: { delta: 3 } } },
      { type: 'tick', count: 1 },
      { type: 'act', action: { kind: 'move', params: { delta: 2 } } },
      { type: 'tick', count: 1 },
      { type: 'act', action: { kind: 'move', params: { delta: 1 } } }, // 终局后计划动作（本轮已 won）
    ];
    const { payload, finalSnapshot } = runHybridPlan(warm, 'source:resume', midPlan, { initialSnapshot });
    expect('initialSnapshot' in payload).toBe(true);
    expect(stableStringify(payload.initialSnapshot)).toBe(stableStringify(initialSnapshot));
    expect(finalSnapshot.status.phase).toBe('won');
    expect(payload.actions.length).toBe(2); // 终局后计划动作未投递不入流
    expect(payload.checks.finalFrame).toBe(4);

    const freshHarness = createHybridRealtimeHarness(12345); // 故意用不同 seed：验证 replay 从 initialSnapshot 恢复而非 reset(seed)
    const envelope = wrapHybridPayload(7, payload);
    const result = replayStandardPayload(envelope, freshHarness, { computeChecksum: checksumOf, requireVerified: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.checksum).toBe(payload.checks.finalSnapshotChecksum);
      expect(stableStringify(result.snapshot)).toBe(stableStringify(finalSnapshot));
    }

    // 验证终局快照 state 同时含 engine/world 真值；改其中任一字段 checksum 必变（覆盖非盲区）
    const stateRecord = finalSnapshot.state as unknown as Record<string, unknown>;
    expect(Object.keys(stateRecord)).toEqual(expect.arrayContaining(['engine', 'world']));
    const mutated = cloneJson(finalSnapshot) as unknown as { state: { world: { score: number } } };
    mutated.state.world.score += 1;
    expect(checksumOf(mutated as unknown as EnsoSnapshot)).not.toBe(payload.checks.finalSnapshotChecksum);
  });

  it('⑤ 旧 EnsoReplay 信封兼容：既有 wrap/validate/unwrap 三函数对任意旧 payload 行为不变', () => {
    const oldPayload = { arbitrary: ['engine-private', 1, true], checksum: 'legacy-private' };
    const oldEnvelope = wrapEnsoReplay({
      meta: createStandardMeta(),
      clock: createHybridClock(),
      seed: 42,
      payload: oldPayload,
    });
    expect(validateEnsoReplay(oldEnvelope)).toBe('verified');
    const unwrapped = unwrapEnsoReplay(oldEnvelope);
    expect(unwrapped.meta).toEqual(createStandardMeta());
    expect(unwrapped.clock).toEqual(createHybridClock());
    expect(unwrapped.seed).toBe(42);
    expect(unwrapped.payload).toEqual(oldPayload);
    expect(unwrapped.integrityStatus).toBe('verified');
    // 标准校验器只拒绝「冒充标准载荷」，不改变旧信封本身可读取性
    expect(() => validateStandardProtocolPayload(unwrapped.payload)).toThrowError(ProbeReplayError);
  });

  it('⑥ 确定性：同 seed 双跑标准载荷稳定串一致；跨 seed 终局 checksum 不同', () => {
    const runA = runHybridPlan(createHybridRealtimeHarness(7), 'policy:probe', PLAN);
    const runB = runHybridPlan(createHybridRealtimeHarness(7), 'policy:probe', PLAN);
    expect(stableStringify(runA.payload)).toBe(stableStringify(runB.payload));
    const runDifferent = runHybridPlan(createHybridRealtimeHarness(8), 'policy:probe', PLAN);
    expect(runDifferent.payload.checks.finalSnapshotChecksum).not.toBe(runA.payload.checks.finalSnapshotChecksum);
  });
});
