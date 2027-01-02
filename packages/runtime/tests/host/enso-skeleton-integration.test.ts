/**
 * W-316 · 阶段二十五 · K-45：骨架工厂与官方宿主泵／守卫／回放工具链集成验证（内嵌混合真值最小样例）
 *
 * 依据：`docs/工单/W-316-阶段二十五-K45-骨架工厂与官方宿主泵守卫回放集成验证及混合真值最小样例-小美-20270102.md`
 * 前置：W-315 `createRealtimeEnsoProvider`（`@mildwinter/enso` 包根导出）。
 *
 * 本文件只写测试：只从 `@mildwinter/enso`、`@mildwinter/runtime`、`@mildwinter/shared/canonicalize`
 * 公开入口导入，不改任何生产源码，不依赖执行顺序，不留临时文件（无文件写入）。
 *
 * 覆盖（工单 §三）：
 *   1. 内嵌混合真值 fixture：离散动作 gather／pause、带参动作 dash／throw（validateParams 与
 *      checkPrecondition 双拒绝）、flags 真值 shieldOn、计数 score 与投射物 bolts、未消费意图队列
 *      pendingIntents、终局 won／lost 与 paused 状态机路径、restoreState／validateSnapshotState、
 *      成对 saveExtra／loadExtra／validateExtra（表现类附加数据不进协议快照）。
 *   2. 守卫与校验：validateProvider 零违规、guardProvider 幂等、guardLifecycle 组合。
 *   3. 官方宿主泵标准接线（onStep 只调一次 stepFrame(1)）：无双重步进、每 tick 恰好一个固定步。
 *   4. 特征局面（含未消费意图队列）存读续跑逐帧逐字节一致 + 坏快照 invalid-snapshot 原子拒绝。
 *   5. 回放信封闭环：录制含终局最后一步 → 载荷 → 信封 → 重演终局 checksum 一致；篡改／漏终局步检出；
 *      终局后 act 被 not-playing 拒绝且不入流／不入队。
 *   6. extra 真值隔离与原子拒绝：loadExtra 不改协议快照、双实例逐帧一致、坏 extra invalid-extra 零变化。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  EnsoReplayShapeError,
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  createRealtimeEnsoProvider,
  guardLifecycle,
  guardProvider,
  replayEnsoProtocolReplay,
  validateProvider,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoSnapshot,
  type EnsoStatus,
  type RealtimeEnsoProvider,
  type RealtimeEnsoProviderConfig,
  type RealtimeEnsoProviderRunContext,
  type RealtimeEnsoProviderSnapshotContent,
  type RealtimeEnsoProviderValidationContext,
} from '@mildwinter/enso';
import { createEnsoHostPump } from '@mildwinter/runtime';

/* ───────────────────────── 内嵌混合真值 fixture（灯笼漂：lantern-drift） ───────────────────────── */

type LanternPhase = 'playing' | 'won' | 'lost' | 'paused';

interface LanternBolt {
  readonly id: number;
  readonly x: number;
  readonly speed: number;
}

interface LanternPlayer {
  readonly x: number;
  readonly y: number;
}

interface LanternState {
  readonly seed: number;
  readonly phase: LanternPhase;
  readonly reason: string | null;
  readonly score: number;
  readonly goal: number;
  /** 开关型真值（护盾）：进入协议快照，可被恢复与重演。 */
  readonly shieldOn: boolean;
  readonly player: LanternPlayer;
  /** 投射物真值：每固定步按 speed 前进，越过板边即落地计分。 */
  readonly bolts: readonly LanternBolt[];
  readonly nextBoltId: number;
  readonly configTag: string;
  /** 表现类附加数据：不进入协议快照，只走 saveExtra / loadExtra。 */
  readonly displayTag: string;
  readonly bannerColor: string;
}

const LANTERN_GOAL = 3;
const LANTERN_BOARD_EDGE = 12;
const LANTERN_MAX_BOLTS = 3;
const LANTERN_DEFAULT_DISPLAY_TAG = 'default';
const LANTERN_DEFAULT_BANNER_COLOR = '#ffffff';

interface LanternCounters {
  boundaryCalls: number;
  boundaryBatchSizes: number[];
  saveExtraCalls: number;
  loadExtraCalls: number;
  validateExtraCalls: number;
}

interface LanternFixture {
  readonly provider: RealtimeEnsoProvider;
  readonly counters: LanternCounters;
  readonly config: RealtimeEnsoProviderConfig<LanternState>;
}

function requireFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`lantern-drift fixture: ${label} 须为有限 number`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`lantern-drift fixture: ${label} 须为非负安全整数`);
  }
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`lantern-drift fixture: ${label} 须为 boolean`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`lantern-drift fixture: ${label} 须为 string`);
  }
  return value;
}

function requirePhase(value: unknown): LanternPhase {
  if (value !== 'playing' && value !== 'won' && value !== 'lost' && value !== 'paused') {
    throw new Error(`lantern-drift fixture: phase 非法（${String(value)}）`);
  }
  return value;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function makeLanternFixture(options: { readonly id?: string } = {}): LanternFixture {
  const counters: LanternCounters = {
    boundaryCalls: 0,
    boundaryBatchSizes: [],
    saveExtraCalls: 0,
    loadExtraCalls: 0,
    validateExtraCalls: 0,
  };

  const buildStatus = (state: LanternState): EnsoStatus => (
    state.reason === null
      ? { phase: state.phase }
      : { phase: state.phase, reason: state.reason }
  );

  const snapshotOf = (state: LanternState): RealtimeEnsoProviderSnapshotContent => ({
    status: buildStatus(state),
    state: {
      seed: state.seed,
      phase: state.phase,
      reason: state.reason,
      score: state.score,
      goal: state.goal,
      shieldOn: state.shieldOn,
      player: { x: state.player.x, y: state.player.y },
      bolts: state.bolts.map((bolt) => ({ id: bolt.id, x: bolt.x, speed: bolt.speed })),
      nextBoltId: state.nextBoltId,
      configTag: state.configTag,
    },
  });

  const actions = (state: LanternState): readonly EnsoAction[] => {
    if (state.phase !== 'playing') return [];
    return [
      { kind: 'gather', label: '聚集（+1 分）' },
      { kind: 'dash', params: { dx: 1 }, label: '冲刺 +1' },
      { kind: 'dash', params: { dx: 2 }, label: '冲刺 +2' },
      { kind: 'shield', label: '切换护盾' },
      { kind: 'throw', params: { speed: 2 }, label: '投掷 speed 2' },
      { kind: 'pause', label: '暂停' },
    ];
  };

  const restoreState = (snapshotState: Readonly<Record<string, unknown>>): LanternState => {
    const seed = requireNonNegativeInteger(snapshotState['seed'], 'seed');
    const phase = requirePhase(snapshotState['phase']);
    const rawReason = snapshotState['reason'];
    if (rawReason !== null && typeof rawReason !== 'string') {
      throw new Error('lantern-drift fixture: reason 须为 string 或 null');
    }
    const score = requireNonNegativeInteger(snapshotState['score'], 'score');
    const goal = requireNonNegativeInteger(snapshotState['goal'], 'goal');
    const shieldOn = requireBoolean(snapshotState['shieldOn'], 'shieldOn');
    const rawPlayer = snapshotState['player'];
    if (rawPlayer === null || typeof rawPlayer !== 'object' || Array.isArray(rawPlayer)) {
      throw new Error('lantern-drift fixture: player 须为普通对象');
    }
    const playerRecord = rawPlayer as Record<string, unknown>;
    const player: LanternPlayer = {
      x: requireFiniteNumber(playerRecord['x'], 'player.x'),
      y: requireFiniteNumber(playerRecord['y'], 'player.y'),
    };
    const rawBolts = snapshotState['bolts'];
    if (!Array.isArray(rawBolts)) throw new Error('lantern-drift fixture: bolts 须为数组');
    const bolts: LanternBolt[] = rawBolts.map((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`lantern-drift fixture: bolts[${index}] 须为普通对象`);
      }
      const record = item as Record<string, unknown>;
      return {
        id: requireNonNegativeInteger(record['id'], `bolts[${index}].id`),
        x: requireFiniteNumber(record['x'], `bolts[${index}].x`),
        speed: requireFiniteNumber(record['speed'], `bolts[${index}].speed`),
      };
    });
    const nextBoltId = requireNonNegativeInteger(snapshotState['nextBoltId'], 'nextBoltId');
    const configTag = requireString(snapshotState['configTag'], 'configTag');
    return {
      seed,
      phase,
      reason: rawReason,
      score,
      goal,
      shieldOn,
      player,
      bolts,
      nextBoltId,
      configTag,
      displayTag: LANTERN_DEFAULT_DISPLAY_TAG,
      bannerColor: LANTERN_DEFAULT_BANNER_COLOR,
    };
  };

  const validateSnapshotState = (snapshot: EnsoSnapshot): boolean => {
    const state = snapshot.state;
    const phase = state['phase'];
    if (phase !== 'playing' && phase !== 'won' && phase !== 'lost' && phase !== 'paused') return false;
    if (snapshot.status.phase !== phase) return false;
    const seed = state['seed'];
    if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0) return false;
    const score = state['score'];
    const goal = state['goal'];
    if (typeof score !== 'number' || !Number.isSafeInteger(score) || score < 0) return false;
    if (typeof goal !== 'number' || !Number.isSafeInteger(goal) || goal < 1) return false;
    if (typeof state['shieldOn'] !== 'boolean') return false;
    const nextBoltId = state['nextBoltId'];
    if (typeof nextBoltId !== 'number' || !Number.isSafeInteger(nextBoltId) || nextBoltId < 1) return false;
    if (typeof state['configTag'] !== 'string') return false;
    const player = state['player'];
    if (player === null || typeof player !== 'object' || Array.isArray(player)) return false;
    const playerRecord = player as Record<string, unknown>;
    if (!isFiniteNumber(playerRecord['x']) || !isFiniteNumber(playerRecord['y'])) return false;
    const bolts = state['bolts'];
    if (!Array.isArray(bolts)) return false;
    for (const bolt of bolts) {
      if (bolt === null || typeof bolt !== 'object' || Array.isArray(bolt)) return false;
      const record = bolt as Record<string, unknown>;
      if (typeof record['id'] !== 'number' || !isFiniteNumber(record['x']) || !isFiniteNumber(record['speed'])) {
        return false;
      }
    }
    // 语义校验：won 必须真的达到目标；lost 必须是冲刺越界。
    if (phase === 'won' && score < goal) return false;
    if (phase === 'lost' && (playerRecord['x'] as number) <= LANTERN_BOARD_EDGE) return false;
    return true;
  };

  const validateParams = (action: EnsoAction): boolean => {
    const params = (action.params ?? {}) as Record<string, unknown>;
    if (action.kind === 'dash') {
      const dx = params['dx'];
      return dx === 1 || dx === 2;
    }
    if (action.kind === 'throw') {
      const speed = params['speed'];
      return typeof speed === 'number' && Number.isFinite(speed) && speed >= 1 && speed <= 4;
    }
    return true;
  };

  const checkPrecondition = (action: EnsoAction, ctx: RealtimeEnsoProviderValidationContext): boolean => {
    if (action.kind === 'throw') {
      const bolts = ctx.snapshot.state['bolts'];
      return Array.isArray(bolts) && bolts.length < LANTERN_MAX_BOLTS;
    }
    return true;
  };

  const onBoundary = (
    state: LanternState,
    intents: readonly EnsoAction[],
    ctx: RealtimeEnsoProviderRunContext,
  ): LanternState => {
    counters.boundaryCalls += 1;
    counters.boundaryBatchSizes.push(intents.length);
    let score = state.score;
    let shieldOn = state.shieldOn;
    let playerX = state.player.x;
    let nextBoltId = state.nextBoltId;
    let phase: LanternPhase = state.phase;
    let reason: string | null = state.reason;
    const inFlight: LanternBolt[] = state.bolts.map((bolt) => ({ ...bolt }));

    // 边界内按到达序逐条结算意图。
    for (const intent of intents) {
      const params = (intent.params ?? {}) as Record<string, unknown>;
      if (intent.kind === 'gather') {
        score += 1;
      } else if (intent.kind === 'dash') {
        playerX += requireFiniteNumber(params['dx'], 'dash.dx');
      } else if (intent.kind === 'shield') {
        shieldOn = !shieldOn;
      } else if (intent.kind === 'throw') {
        inFlight.push({
          id: nextBoltId,
          x: playerX,
          speed: requireFiniteNumber(params['speed'], 'throw.speed'),
        });
        nextBoltId += 1;
      } else if (intent.kind === 'pause') {
        phase = 'paused';
        reason = 'paused by input';
      } else {
        throw new Error(`lantern-drift fixture: 边界收到未声明动作 ${intent.kind}（frame=${ctx.frame}）`);
      }
    }

    // 投射物每固定步按 speed 前进；越过板边即落地计分并移出在飞列表。
    const stillFlying: LanternBolt[] = [];
    for (const bolt of inFlight) {
      const movedX = bolt.x + bolt.speed;
      if (movedX >= LANTERN_BOARD_EDGE) score += 1;
      else stillFlying.push({ id: bolt.id, x: movedX, speed: bolt.speed });
    }

    if (phase === 'playing') {
      if (playerX > LANTERN_BOARD_EDGE) {
        phase = 'lost';
        reason = 'dash off the board';
      } else if (score >= state.goal) {
        phase = 'won';
        reason = 'goal reached';
      }
    }

    return {
      seed: state.seed,
      phase,
      reason,
      score,
      goal: state.goal,
      shieldOn,
      player: { x: playerX, y: state.player.y },
      bolts: stillFlying,
      nextBoltId,
      configTag: state.configTag,
      displayTag: state.displayTag,
      bannerColor: state.bannerColor,
    };
  };

  const saveExtra = (state: LanternState): unknown => {
    counters.saveExtraCalls += 1;
    return { displayTag: state.displayTag, bannerColor: state.bannerColor };
  };

  const loadExtra = (state: LanternState, extra: unknown): LanternState => {
    counters.loadExtraCalls += 1;
    const record = extra as { displayTag?: unknown; bannerColor?: unknown };
    if (
      record === null
      || typeof record !== 'object'
      || typeof record.displayTag !== 'string'
      || typeof record.bannerColor !== 'string'
    ) {
      throw new Error('lantern-drift fixture: extra 结构非法（validateExtra 已先拦，此处兜底）');
    }
    return { ...state, displayTag: record.displayTag, bannerColor: record.bannerColor };
  };

  const validateExtra = (extra: unknown): boolean => {
    counters.validateExtraCalls += 1;
    if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) return false;
    const record = extra as Record<string, unknown>;
    return typeof record['displayTag'] === 'string' && typeof record['bannerColor'] === 'string';
  };

  const config: RealtimeEnsoProviderConfig<LanternState> = {
    id: options.id ?? 'w316-lantern-drift',
    summary: 'Lantern drift: queued intents settle at fixed boundaries; bolts land to score; reaching the goal wins.',
    actionKinds: ['gather', 'dash', 'shield', 'throw', 'pause'],
    initialState: (seed: number): LanternState => ({
      seed,
      phase: 'playing',
      reason: null,
      score: 0,
      goal: LANTERN_GOAL,
      shieldOn: false,
      player: { x: 0, y: 0 },
      bolts: [],
      nextBoltId: 1,
      configTag: `cfg:${seed}`,
      displayTag: LANTERN_DEFAULT_DISPLAY_TAG,
      bannerColor: LANTERN_DEFAULT_BANNER_COLOR,
    }),
    snapshotOf,
    actions,
    restoreState,
    validateSnapshotState,
    onBoundary,
    validateParams,
    checkPrecondition,
    saveExtra,
    loadExtra,
    validateExtra,
  };

  const provider = createRealtimeEnsoProvider(config);
  return { provider, counters, config };
}

/* ───────────────────────── 测试辅助 ───────────────────────── */

/** 终局 checksum：sha256(stableStringify(snapshot))，与协议回放注入口同口径。 */
const checksum = (snapshot: EnsoSnapshot): string => (
  createHash('sha256').update(stableStringify(snapshot), 'utf8').digest('hex')
);

/** 逐字节可比的规范文本（稳定键序 JSON）。 */
const text = (value: unknown): string => stableStringify(value);

/** 读出协议快照里 `pendingIntents` 的动作 kind 序列（未消费意图队列）。 */
function queuedKinds(snapshot: EnsoSnapshot): string[] {
  const raw = snapshot.state['pendingIntents'];
  if (!Array.isArray(raw)) throw new Error('快照 state.pendingIntents 不是数组');
  return raw.map((item) => String((item as { readonly kind?: unknown }).kind));
}

interface CapturedError {
  readonly code: unknown;
  readonly message: string;
}

/** 捕获同步调用抛出的错误（用于断言 code / message）；未抛则直接失败。 */
function captureError(operation: () => void): CapturedError {
  try {
    operation();
  } catch (error) {
    if (error !== null && typeof error === 'object') {
      const record = error as { readonly code?: unknown; readonly message?: unknown };
      return {
        code: record.code,
        message: typeof record.message === 'string' ? record.message : String(error),
      };
    }
    return { code: undefined, message: String(error) };
  }
  throw new Error('期望抛出错误，但调用成功返回（断言前提不成立）');
}

/** 把冻结快照克隆成可变普通对象，供造坏档用。 */
function cloneSnapshotObject(snapshot: EnsoSnapshot): Record<string, unknown> {
  return JSON.parse(stableStringify(snapshot)) as Record<string, unknown>;
}

/** 特征局面续跑脚本：录下每一步（含 act 结果）的规范文本，终局返回最终快照。 */
interface ScriptTrace {
  readonly trace: readonly string[];
  readonly finalSnapshot: EnsoSnapshot;
}

function runRemainingScript(provider: RealtimeEnsoProvider): ScriptTrace {
  const trace: string[] = [];
  const mark = (label: string, value: unknown): void => {
    trace.push(`${label}|${text(value)}`);
  };
  provider.stepFrame(1);
  mark('step-1', provider.snapshot());
  mark('act-throw-4', provider.act({ kind: 'throw', params: { speed: 4 }, label: '投掷 speed 4' }));
  provider.stepFrame(1);
  mark('step-2', provider.snapshot());
  mark('act-gather', provider.act({ kind: 'gather', label: '聚集' }));
  provider.stepFrame(1);
  mark('step-3', provider.snapshot());
  return { trace, finalSnapshot: provider.snapshot() };
}

/* ───────────────────────── 1. fixture 公开面与状态机 ───────────────────────── */

describe('W-316 骨架集成 · 内嵌混合真值 fixture：公开面、守卫与状态机路径', () => {
  it('validateProvider 零违规；guardProvider 幂等且代理可用；act 只入队；validateParams 与 checkPrecondition 双拒绝零污染', () => {
    const { provider: p } = makeLanternFixture();
    const validation = validateProvider(p);
    expect(validation.ok).toBe(true);
    expect(validation.violations).toEqual([]);

    const descriptor = p.describe();
    expect(descriptor.timeModel).toBe('realtime');
    expect(descriptor.actionKinds).toEqual(['gather', 'dash', 'shield', 'throw', 'pause']);

    const guarded = guardProvider(p);
    expect(guardProvider(p)).toBe(guarded);
    expect(guardProvider(guarded)).toBe(guarded);
    expect(guarded.describe().id).toBe('w316-lantern-drift');
    expect(guarded.actions().map((action) => action.kind)).toContain('dash');

    // act 只入队：真值与 frame 不变，意图进入 pendingIntents。
    expect(guarded.act({ kind: 'gather' })).toEqual({ ok: true });
    const queued = guarded.snapshot();
    expect(queued.frame).toBe(0);
    expect(queued.state['score']).toBe(0);
    expect(queuedKinds(queued)).toEqual(['gather']);

    // validateParams 层：参数越界被 invalid-params 拒绝且不改队列。
    const beforeInvalid = guarded.snapshot();
    expect(guarded.act({ kind: 'dash', params: { dx: 3 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(guarded.act({ kind: 'throw', params: { speed: 99 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(text(guarded.snapshot())).toBe(text(beforeInvalid));
    expect(queuedKinds(guarded.snapshot())).toEqual(['gather']);

    // 一个边界消费队列里 gather 并落下三枚在飞投射物。
    for (let i = 0; i < LANTERN_MAX_BOLTS; i += 1) {
      expect(p.act({ kind: 'throw', params: { speed: 1 } })).toEqual({ ok: true });
    }
    p.stepFrame(1);
    const withBolts = p.snapshot();
    expect(withBolts.frame).toBe(1);
    expect(withBolts.state['score']).toBe(1);
    expect(queuedKinds(withBolts)).toEqual([]);

    // checkPrecondition 层：在飞投射物已达上限 → precondition 拒绝且零变化。
    const beforePrecondition = p.snapshot();
    expect(p.act({ kind: 'throw', params: { speed: 1 } })).toEqual({ ok: false, rejected: 'precondition' });
    expect(text(p.snapshot())).toBe(text(beforePrecondition));
    expect(queuedKinds(p.snapshot())).toEqual([]);
  });

  it('状态机路径：pause 进 paused（actions=[] 且 act 被 not-playing 拒绝）、won 与 lost 两条终局、reset 可复原', () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: 4 });

    expect(p.act({ kind: 'pause' })).toEqual({ ok: true });
    p.stepFrame(1);
    const paused = p.snapshot();
    expect(paused.status).toEqual({ phase: 'paused', reason: 'paused by input' });
    expect(p.actions()).toEqual([]);
    const beforePausedReject = p.snapshot();
    expect(p.act({ kind: 'gather' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(text(p.snapshot())).toBe(text(beforePausedReject));
    expect(queuedKinds(p.snapshot())).toEqual([]);

    p.reset({ seed: 4 });
    expect(p.snapshot().status).toEqual({ phase: 'playing' });
    expect(p.snapshot().frame).toBe(0);

    for (let i = 0; i < LANTERN_GOAL; i += 1) {
      expect(p.act({ kind: 'gather' })).toEqual({ ok: true });
      p.stepFrame(1);
    }
    const won = p.snapshot();
    expect(won.status).toEqual({ phase: 'won', reason: 'goal reached' });
    expect(won.frame).toBe(LANTERN_GOAL);
    expect(won.state['score']).toBe(LANTERN_GOAL);
    expect(p.actions()).toEqual([]);
    const beforeWonReject = p.snapshot();
    expect(p.act({ kind: 'gather' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(text(p.snapshot())).toBe(text(beforeWonReject));
    expect(queuedKinds(p.snapshot())).toEqual([]);

    // lost 终局：连续冲刺越界（7×dx2=14 > 12）。
    p.reset({ seed: 4 });
    for (let i = 0; i < 7; i += 1) {
      expect(p.act({ kind: 'dash', params: { dx: 2 } })).toEqual({ ok: true });
      p.stepFrame(1);
    }
    const lost = p.snapshot();
    expect(lost.status).toEqual({ phase: 'lost', reason: 'dash off the board' });
    expect(lost.state['player']).toEqual({ x: 14, y: 0 });
  });

  it('guardLifecycle 组合：句柄内协议方法可用；dispose 后五方法抛 provider-disposed，辅助方法走基础对象仍可用', () => {
    const { provider: p } = makeLanternFixture();
    const guarded = guardProvider(p);
    const handle = guardLifecycle(guarded, 'w316-lifecycle');
    expect(handle.disposed).toBe(false);

    expect(handle.provider.act({ kind: 'gather' })).toEqual({ ok: true });
    expect(queuedKinds(handle.provider.snapshot())).toEqual(['gather']);

    handle.dispose();
    expect(handle.disposed).toBe(true);
    handle.dispose(); // 幂等
    expect(handle.disposed).toBe(true);

    const disposedCall = captureError(() => {
      handle.provider.snapshot();
    });
    expect(disposedCall.code).toBe('provider-disposed');
    const disposedAct = captureError(() => {
      handle.provider.act({ kind: 'gather' });
    });
    expect(disposedAct.code).toBe('provider-disposed');

    // 非协议辅助方法经基础对象仍可用，已入队意图照常在该对象边界结算。
    p.stepFrame(1);
    expect(p.snapshot().frame).toBe(1);
    expect(p.snapshot().state['score']).toBe(1);
  });
});

/* ───────────────────────── 2. 官方宿主泵：无双重步进 ───────────────────────── */

describe('W-316 骨架集成 · 官方宿主泵标准接线：无双重步进', () => {
  it('stepOnce：游戏帧恰好 +1，世界状态只推进一次（onStep 每个固定步只调一次 stepFrame(1)）', () => {
    const { provider: p, counters } = makeLanternFixture();
    p.reset({ seed: 3 });
    const guarded = guardProvider(p);
    let onStepCalls = 0;
    const published: EnsoSnapshot[] = [];
    const pump = createEnsoHostPump({
      provider: guarded,
      onStep: () => {
        onStepCalls += 1;
        p.stepFrame(1);
      },
      onPublishSnapshot: (snapshot) => {
        published.push(snapshot);
      },
    });

    expect(guarded.act({ kind: 'gather' })).toEqual({ ok: true });
    const before = p.snapshot();
    expect(before.frame).toBe(0);

    pump.stepOnce();

    const after = p.snapshot();
    expect(after.frame - before.frame).toBe(1);
    expect(onStepCalls).toBe(1);
    expect(counters.boundaryCalls).toBe(1);
    expect(after.state['score']).toBe(1);
    expect(queuedKinds(after)).toEqual([]);
    expect(published).toHaveLength(1);
    expect(text(published[0])).toBe(text(after));
    pump.dispose();
  });

  it('advanceTick 与连续 stepOnce 计数对照：每个 pump tick 对应恰好一个 stepFrame(1)，积压意图只结算一次', () => {
    const { provider: p, counters } = makeLanternFixture();
    p.reset({ seed: 8 });
    const guarded = guardProvider(p);
    let onStepCalls = 0;
    const pump = createEnsoHostPump({
      provider: guarded,
      onStep: () => {
        onStepCalls += 1;
        p.stepFrame(1);
      },
    });

    pump.advanceTick(3);
    expect(p.snapshot().frame).toBe(3);
    expect(onStepCalls).toBe(3);
    expect(counters.boundaryCalls).toBe(3);

    pump.stepOnce();
    pump.stepOnce();
    pump.stepOnce();
    pump.stepOnce();
    expect(p.snapshot().frame).toBe(7);
    expect(onStepCalls).toBe(7);
    expect(counters.boundaryCalls).toBe(7);
    expect(p.snapshot().frame).toBe(onStepCalls);

    // 同帧积压两条意图：首个边界一次结算完，第二个边界不重复结算。
    expect(guarded.act({ kind: 'gather' })).toEqual({ ok: true });
    expect(guarded.act({ kind: 'gather' })).toEqual({ ok: true });
    pump.advanceTick(2);
    expect(p.snapshot().frame).toBe(9);
    expect(p.snapshot().state['score']).toBe(2);
    expect(onStepCalls).toBe(9);
    expect(counters.boundaryCalls).toBe(9);
    expect(pump.latestSnapshot === undefined ? '' : text(pump.latestSnapshot)).toBe(text(p.snapshot()));
    pump.dispose();
  });
});

/* ───────────────────────── 3. 特征局面存读续跑 ───────────────────────── */

describe('W-316 骨架集成 · 特征局面存读续跑：逐帧逐字节一致与原子拒绝', () => {
  it('含未消费意图队列的中途局面：存 → reset/推进/extra 破坏 → restoreSnapshot → 同脚本续跑，逐帧逐字节一致', () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: 5 });
    expect(p.act({ kind: 'gather' })).toEqual({ ok: true });
    p.stepFrame(1);

    // 特征场面：队列里压着三条未消费意图（gather / dash / throw），尚未进入固定步边界。
    expect(p.act({ kind: 'gather' })).toEqual({ ok: true });
    expect(p.act({ kind: 'dash', params: { dx: 2 } })).toEqual({ ok: true });
    expect(p.act({ kind: 'throw', params: { speed: 2 } })).toEqual({ ok: true });
    const saved = p.snapshot();
    expect(saved.frame).toBe(1);
    expect(queuedKinds(saved)).toEqual(['gather', 'dash', 'throw']);

    const baseline = runRemainingScript(p);
    expect(baseline.finalSnapshot.status).toEqual({ phase: 'won', reason: 'goal reached' });
    expect(baseline.finalSnapshot.frame).toBe(4);
    expect(baseline.finalSnapshot.state['score']).toBe(LANTERN_GOAL);
    expect(baseline.finalSnapshot.state['player']).toEqual({ x: 2, y: 0 });
    expect(baseline.finalSnapshot.state['bolts']).toEqual([
      { id: 1, x: 8, speed: 2 },
      { id: 2, x: 10, speed: 4 },
    ]);

    // 同一实例 reset ＋ 推进 ＋ extra 干扰，把状态彻底破坏。
    p.reset({ seed: 99 });
    expect(p.act({ kind: 'shield' })).toEqual({ ok: true });
    p.stepFrame(2);
    p.loadExtra?.({ displayTag: 'disturbed', bannerColor: '#000000' });
    expect(text(p.snapshot())).not.toBe(text(saved));

    p.restoreSnapshot(saved);
    expect(text(p.snapshot())).toBe(text(saved));
    expect(queuedKinds(p.snapshot())).toEqual(['gather', 'dash', 'throw']);

    const resumed = runRemainingScript(p);
    expect(resumed.trace).toEqual(baseline.trace);
    expect(text(resumed.finalSnapshot)).toBe(text(baseline.finalSnapshot));
  });

  it('坏快照（缺 pendingIntents／队列非数组／队列含未知动作／validateSnapshotState 拒绝／frame 非法）→ invalid-snapshot 且快照与队列零变化', () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: 12 });
    expect(p.act({ kind: 'gather' })).toEqual({ ok: true });
    expect(p.act({ kind: 'dash', params: { dx: 1 } })).toEqual({ ok: true });
    p.stepFrame(1);
    expect(p.act({ kind: 'shield' })).toEqual({ ok: true });

    const guardSnapshot = p.snapshot();
    const guardText = text(guardSnapshot);
    expect(queuedKinds(guardSnapshot)).toEqual(['shield']);

    const missingQueue = cloneSnapshotObject(guardSnapshot);
    delete (missingQueue['state'] as Record<string, unknown>)['pendingIntents'];

    const badQueueShape = cloneSnapshotObject(guardSnapshot);
    (badQueueShape['state'] as Record<string, unknown>)['pendingIntents'] = 'shield';

    const unknownQueued = cloneSnapshotObject(guardSnapshot);
    (unknownQueued['state'] as Record<string, unknown>)['pendingIntents'] = [{ kind: 'teleport', params: {} }];

    const semanticBad = cloneSnapshotObject(guardSnapshot);
    const semanticState = semanticBad['state'] as Record<string, unknown>;
    semanticState['phase'] = 'won';
    semanticState['reason'] = 'goal reached';
    semanticBad['status'] = { phase: 'won', reason: 'goal reached' };

    const badFrame = cloneSnapshotObject(guardSnapshot);
    badFrame['frame'] = -1;

    const badCases: readonly (readonly [string, Record<string, unknown>])[] = [
      ['缺 pendingIntents', missingQueue],
      ['pendingIntents 非数组', badQueueShape],
      ['pendingIntents 含未知动作', unknownQueued],
      ['validateSnapshotState 拒绝（won 但未达目标）', semanticBad],
      ['frame 非法（-1）', badFrame],
    ];

    for (const [label, candidate] of badCases) {
      const captured = captureError(() => {
        p.restoreSnapshot(candidate as unknown as EnsoSnapshot);
      });
      expect(captured.code, label).toBe('invalid-snapshot');
      expect(text(p.snapshot()), label).toBe(guardText);
      expect(queuedKinds(p.snapshot()), label).toEqual(['shield']);
    }

    // 零变化之后，原队列照常在该边界结算：shieldOn 翻为 true。
    p.stepFrame(1);
    expect(p.snapshot().frame).toBe(2);
    expect(p.snapshot().state['shieldOn']).toBe(true);
  });
});

/* ───────────────────────── 4. 回放信封闭环 ───────────────────────── */

describe('W-316 骨架集成 · 回放信封闭环：录制→载荷→信封→重演', () => {
  const RECORD_SEED = 7;

  function makeReplayMeta(provider: RealtimeEnsoProvider): EnsoReplayMeta {
    return {
      replayFormatVersion: 1,
      ensoVersion: provider.describe().ensoVersion,
      prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2',
      providerId: provider.describe().id,
    };
  }

  const CLOCK: EnsoReplayClock = { model: 'runtime-tick', tickRate: 60, mapping: { kind: 'identical' } };

  it('同 seed 动作流闭环：含终局最后一步照记；重演 outcome.ok=true、finalChecksum 与录制终局一致', async () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: RECORD_SEED });
    const initialSnapshot = p.snapshot();
    expect(initialSnapshot.frame).toBe(0);

    const recorder = createEnsoReplayActionRecorder(p, { sourceId: 'w316-integration' });
    const script: readonly EnsoAction[] = [
      { kind: 'dash', params: { dx: 2 }, label: '冲刺 +2' },
      { kind: 'throw', params: { speed: 4 }, label: '投掷 speed 4' },
      { kind: 'shield', label: '切换护盾' },
      { kind: 'gather', label: '聚集' },
      { kind: 'gather', label: '聚集（导致终局的最后一步）' },
    ];
    for (const action of script) {
      expect(recorder.act(action)).toEqual({ ok: true });
      p.stepFrame(1);
    }
    const finalSnapshot = p.snapshot();
    expect(finalSnapshot.status).toEqual({ phase: 'won', reason: 'goal reached' });
    expect(finalSnapshot.frame).toBe(script.length);
    expect(finalSnapshot.state['score']).toBe(LANTERN_GOAL);

    const records = recorder.finalize();
    expect(records).toHaveLength(script.length);
    expect(records.every((record) => record.kind === 'accepted')).toBe(true);
    expect(records[records.length - 1]!.action).toEqual({ kind: 'gather', label: '聚集（导致终局的最后一步）' });

    const payload = createEnsoProtocolReplayPayload({
      initialSnapshot,
      actions: records,
      finalSnapshot,
      computeChecksum: checksum,
    });
    const envelope = wrapEnsoReplay({ meta: makeReplayMeta(p), clock: CLOCK, seed: RECORD_SEED, payload });

    const replayProvider = makeLanternFixture().provider;
    const outcome = await replayEnsoProtocolReplay(envelope, replayProvider, {
      advanceTicks: (count: number) => {
        replayProvider.stepFrame(count);
      },
      restoreSnapshot: (snapshot: EnsoSnapshot) => {
        replayProvider.restoreSnapshot(snapshot);
      },
      computeChecksum: checksum,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.finalChecksum).toBe(checksum(finalSnapshot));
      expect(text(outcome.finalSnapshot)).toBe(text(finalSnapshot));
      expect(outcome.finalSnapshot.status).toEqual({ phase: 'won', reason: 'goal reached' });
    }
  });

  it('篡改任一步动作或去掉终局最后一步：重演检出分歧（ok:false，checksum-mismatch）', async () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: RECORD_SEED });
    const initialSnapshot = p.snapshot();
    const recorder = createEnsoReplayActionRecorder(p, { sourceId: 'w316-tamper' });
    const script: readonly EnsoAction[] = [
      { kind: 'dash', params: { dx: 2 } },
      { kind: 'throw', params: { speed: 4 } },
      { kind: 'shield' },
      { kind: 'gather' },
      { kind: 'gather' },
    ];
    for (const action of script) {
      expect(recorder.act(action)).toEqual({ ok: true });
      p.stepFrame(1);
    }
    const finalSnapshot = p.snapshot();
    const records = recorder.finalize();
    const meta = makeReplayMeta(p);

    const runReplay = async (actions: readonly typeof records[number][]): Promise<Awaited<ReturnType<typeof replayEnsoProtocolReplay>>> => {
      const payload = createEnsoProtocolReplayPayload({
        initialSnapshot,
        actions,
        finalSnapshot,
        computeChecksum: checksum,
      });
      const envelope = wrapEnsoReplay({ meta, clock: CLOCK, seed: RECORD_SEED, payload });
      const provider = makeLanternFixture().provider;
      return replayEnsoProtocolReplay(envelope, provider, {
        advanceTicks: (count: number) => {
          provider.stepFrame(count);
        },
        restoreSnapshot: (snapshot: EnsoSnapshot) => {
          provider.restoreSnapshot(snapshot);
        },
        computeChecksum: checksum,
      });
    };

    // 对照：未篡改的可重演基线自身必须通过。
    expect((await runReplay(records)).ok).toBe(true);

    // 篡改 1：把最后一步换成 shield（终局不再成立）。
    const tamperedLast = records.map((record, index) => (
      index === records.length - 1 ? { ...record, action: { kind: 'shield' } } : record
    ));
    const tamperedOutcome = await runReplay(tamperedLast);
    expect(tamperedOutcome.ok).toBe(false);
    if (!tamperedOutcome.ok) expect(tamperedOutcome.reason).toBe('checksum-mismatch');

    // 篡改 2：漏掉导致终局的最后一步。
    const droppedLast = records.slice(0, -1);
    const droppedOutcome = await runReplay(droppedLast);
    expect(droppedOutcome.ok).toBe(false);
    if (!droppedOutcome.ok) expect(droppedOutcome.reason).toBe('checksum-mismatch');
  });

  it('终局后 act 被 not-playing 拒绝且不入流／不入队；录制器 finalize 后拒写且不触底层 provider.act', () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: RECORD_SEED });
    const recorder = createEnsoReplayActionRecorder(p, { sourceId: 'w316-terminal' });
    for (let i = 0; i < LANTERN_GOAL; i += 1) {
      expect(recorder.act({ kind: 'gather' })).toEqual({ ok: true });
      p.stepFrame(1);
    }
    const terminalSnapshot = p.snapshot();
    expect(terminalSnapshot.status).toEqual({ phase: 'won', reason: 'goal reached' });
    expect(recorder.getRecords()).toHaveLength(LANTERN_GOAL);

    // 终局后再次 act：not-playing 拒绝，零变化、不入队、录制器动作史不增。
    expect(p.act({ kind: 'gather' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(text(p.snapshot())).toBe(text(terminalSnapshot));
    expect(queuedKinds(p.snapshot())).toEqual([]);
    expect(recorder.getRecords()).toHaveLength(LANTERN_GOAL);

    // finalize 后 recorder.act 拒写（EnsoReplayShapeError），动作史不再增长。
    const records = recorder.finalize();
    expect(records).toHaveLength(LANTERN_GOAL);
    expect(() => recorder.act({ kind: 'gather' })).toThrow(EnsoReplayShapeError);
    expect(recorder.getRecords()).toHaveLength(LANTERN_GOAL);

    // 底层未被触达：另起一局（playing）的录制器 finalize 后拒写，队列仍空、frame 仍为 0。
    const fresh = makeLanternFixture().provider;
    fresh.reset({ seed: RECORD_SEED });
    const sealed = createEnsoReplayActionRecorder(fresh, { sourceId: 'w316-sealed' });
    sealed.finalize();
    expect(() => sealed.act({ kind: 'gather' })).toThrow(EnsoReplayShapeError);
    expect(queuedKinds(fresh.snapshot())).toEqual([]);
    expect(fresh.snapshot().frame).toBe(0);
    expect(fresh.snapshot().state['score']).toBe(0);
  });
});

/* ───────────────────────── 5. extra 真值隔离与原子拒绝 ───────────────────────── */

describe('W-316 骨架集成 · extra 真值隔离与原子拒绝', () => {
  it('两实例同快照恢复：一侧 loadExtra 非空附加数据后同步推进，每步 snapshot 逐字节一致；saveExtra 可回读且不改协议快照', () => {
    const { provider: source } = makeLanternFixture();
    source.reset({ seed: 21 });
    expect(source.act({ kind: 'gather' })).toEqual({ ok: true });
    source.stepFrame(1);
    expect(source.act({ kind: 'dash', params: { dx: 2 } })).toEqual({ ok: true });
    const shared = source.snapshot();
    expect(queuedKinds(shared)).toEqual(['dash']);

    const { provider: a } = makeLanternFixture();
    const { provider: b } = makeLanternFixture();
    a.restoreSnapshot(shared);
    b.restoreSnapshot(shared);
    expect(text(a.snapshot())).toBe(text(shared));
    expect(text(b.snapshot())).toBe(text(shared));

    // extra 只走表现面：加载前后协议快照逐字节不变，且可经 saveExtra 回读。
    const beforeExtra = text(a.snapshot());
    a.loadExtra?.({ displayTag: 'lantern-glow', bannerColor: '#ffaa33' });
    expect(a.saveExtra?.()).toEqual({ displayTag: 'lantern-glow', bannerColor: '#ffaa33' });
    expect(text(a.snapshot())).toBe(beforeExtra);
    expect(text(a.snapshot())).toBe(text(b.snapshot()));

    const assertAligned = (label: string): void => {
      expect(text(a.snapshot()), label).toBe(text(b.snapshot()));
      expect(queuedKinds(a.snapshot()), label).toEqual(queuedKinds(b.snapshot()));
    };

    a.stepFrame(1);
    b.stepFrame(1);
    assertAligned('step-1');

    expect(a.act({ kind: 'throw', params: { speed: 3 } })).toEqual({ ok: true });
    expect(b.act({ kind: 'throw', params: { speed: 3 } })).toEqual({ ok: true });
    assertAligned('queued-throw');

    a.stepFrame(2);
    b.stepFrame(2);
    assertAligned('step-2-3');

    a.loadExtra?.({ displayTag: 'another-caption', bannerColor: '#000000' });
    assertAligned('reload-extra');
    expect(a.saveExtra?.()).toEqual({ displayTag: 'another-caption', bannerColor: '#000000' });
    expect(b.saveExtra?.()).toEqual({ displayTag: 'default', bannerColor: '#ffffff' });
  });

  it('坏 extra（结构非法／validateExtra 拒绝）→ invalid-extra，协议快照、队列与已有 extra 零变化；好 extra 后队列照常结算', () => {
    const { provider: p } = makeLanternFixture();
    p.reset({ seed: 2 });
    expect(p.act({ kind: 'gather' })).toEqual({ ok: true });
    p.loadExtra?.({ displayTag: 'kept', bannerColor: '#123456' });

    const beforeSnapshot = text(p.snapshot());
    const beforeExtra = p.saveExtra?.();
    expect(beforeExtra).toEqual({ displayTag: 'kept', bannerColor: '#123456' });
    expect(queuedKinds(p.snapshot())).toEqual(['gather']);

    const badExtras: readonly unknown[] = [
      null,
      'lantern-glow',
      42,
      [],
      { displayTag: 42, bannerColor: '#ffffff' },
      { displayTag: 'no-color' },
    ];
    for (const bad of badExtras) {
      const captured = captureError(() => {
        p.loadExtra?.(bad);
      });
      expect(captured.code, `bad extra ${JSON.stringify(bad)}`).toBe('invalid-extra');
      expect(text(p.snapshot()), '协议的快照零变化').toBe(beforeSnapshot);
      expect(queuedKinds(p.snapshot()), '队列零变化').toEqual(['gather']);
      expect(p.saveExtra?.(), '已有 extra 零变化').toEqual(beforeExtra);
    }

    // 零变化之后队列照常在该边界结算。
    p.stepFrame(1);
    expect(p.snapshot().frame).toBe(1);
    expect(p.snapshot().state['score']).toBe(1);
    expect(p.saveExtra?.()).toEqual(beforeExtra);
  });
});

/* ───────────────────────── 6. 静态红线 ───────────────────────── */

describe('W-316 骨架集成 · 静态红线：只从公开入口导入、无文件写入', () => {
  it('本测试文件只导入 @mildwinter/enso、@mildwinter/runtime 与 @mildwinter/shared/canonicalize，且不写任何文件', () => {
    const source = readFileSync(new URL('./enso-skeleton-integration.test.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] ?? '');
    const workspaceSpecifiers = [...new Set(specifiers.filter((item) => item.startsWith('@mildwinter/')))].sort();
    expect(workspaceSpecifiers).toEqual([
      '@mildwinter/enso',
      '@mildwinter/runtime',
      '@mildwinter/shared/canonicalize',
    ]);
    const nodeBuiltins = [...new Set(specifiers.filter((item) => item.startsWith('node:')))].sort();
    expect(nodeBuiltins).toEqual(['node:crypto', 'node:fs']);
    // 只读：无任何写盘／删盘调用；无 .only/.skip 之类跳过开关。
    expect(source).not.toMatch(/write\w*Sync\s*\(/);
    expect(source).not.toMatch(/append\w*Sync\s*\(/);
    expect(source).not.toMatch(/mkdir\w*\s*\(|mkdtemp\w*\s*\(|rmSync\s*\(|unlink\w*\s*\(/);
    expect(source).not.toMatch(/\.(only|skip)\s*\(/);
  });
});
