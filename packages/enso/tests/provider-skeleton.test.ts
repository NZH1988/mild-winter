/**
 * W-315 · 阶段二十五 · K-45：`createRealtimeEnsoProvider` 自写 realtime Provider 可组合骨架工厂
 *
 * 依据：小月契约预审与开线批复 `496ca52d`；工单
 * `docs/工单/W-315-阶段二十五-K45-createRealtimeEnsoProvider骨架工厂核心-小美-20270102.md`。
 *
 * 本文件的夹具是测试内嵌的混合真值小游戏（离散动作 + 开关 flags + 投射物 + 未消费意图队列 +
 * 终局 + 表现类 extraTag）：它只用于验证骨架的协议边界，不是生产示例实现。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import { sha256Hex } from '@mildwinter/shared/sha256';
import {
  EnsoLifecycleError,
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  createRealtimeEnsoProvider,
  guardLifecycle,
  guardProvider,
  isGuardedProvider,
  replayEnsoProtocolReplay,
  validateProvider,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoProvider,
  type EnsoRejectReason,
  type EnsoSnapshot,
  type EnsoStatus,
  type RealtimeEnsoProvider,
  type RealtimeEnsoProviderConfig,
} from '../src/index.js';

/* ───────────────────────── 混合真值夹具 ───────────────────────── */

type FxPhase = 'playing' | 'won' | 'lost' | 'paused';

interface TestEngine {
  readonly seed: number;
  readonly token: number;
}

interface FxProjectile {
  readonly id: number;
  readonly x: number;
  readonly speed: number;
}

interface FxState {
  readonly seed: number;
  readonly phase: FxPhase;
  readonly reason: string | null;
  readonly score: number;
  readonly target: number;
  readonly enabled: boolean;
  readonly player: { readonly x: number; readonly y: number };
  readonly projectiles: readonly FxProjectile[];
  readonly nextProjectileId: number;
  readonly configApplied: string;
  /** 表现类附加数据：不进入协议快照，只走 saveExtra/loadExtra。 */
  readonly extraTag: string;
}

interface FixtureOptions {
  readonly id?: string;
  readonly deterministic?: boolean;
  readonly dt?: number;
  readonly withExtraHooks?: boolean;
  readonly filterUnavailable?: boolean;
  readonly allowRateLimited?: boolean;
  readonly rateLimitedKind?: string;
  readonly acceptPressedFalse?: boolean;
  readonly mergeIntents?: (intents: readonly EnsoAction[]) => readonly EnsoAction[];
  readonly failBoundaryWhenKind?: string;
  readonly failBoundaryOnCall?: number;
  readonly mutateBoundaryThenThrow?: boolean;
  readonly rejectSnapshotState?: boolean;
  readonly throwInRestoreState?: boolean;
  readonly corruptRestoreState?: boolean;
  readonly throwInLoadExtra?: boolean;
  readonly mutateLoadExtraThenThrow?: boolean;
  readonly leakExtraIntoSnapshot?: boolean;
  readonly validateParamsThrowsFor?: string;
  readonly failInitSeed?: number;
}

interface FixtureCounters {
  engineCreated: number;
  engineSeeds: number[];
  initSeeds: number[];
  initializedEngineTokens: number[];
  applyConfigSeeds: number[];
  boundaryCalls: number;
  boundaryBatches: string[][];
  validateExtraCalls: number;
  loadExtraCalls: number;
  saveExtraCalls: number;
}

interface Fixture {
  readonly provider: RealtimeEnsoProvider;
  readonly counters: FixtureCounters;
}

const TARGET = 3;

function makeFixture(options: FixtureOptions = {}): Fixture {
  const counters: FixtureCounters = {
    engineCreated: 0,
    engineSeeds: [],
    initSeeds: [],
    initializedEngineTokens: [],
    applyConfigSeeds: [],
    boundaryCalls: 0,
    boundaryBatches: [],
    validateExtraCalls: 0,
    loadExtraCalls: 0,
    saveExtraCalls: 0,
  };
  const withExtra = options.withExtraHooks ?? true;

  const createEngine = (seed: number): TestEngine => {
    counters.engineCreated += 1;
    counters.engineSeeds.push(seed);
    return { seed, token: counters.engineCreated };
  };

  const initialState = (seed: number, engine?: TestEngine): FxState => {
    if (options.failInitSeed === seed) throw new Error('fixture init failed');
    counters.initSeeds.push(seed);
    counters.initializedEngineTokens.push(engine?.token ?? -1);
    return {
      seed,
      phase: 'playing',
      reason: null,
      score: 0,
      target: TARGET,
      enabled: true,
      player: { x: 0, y: 0 },
      projectiles: [],
      nextProjectileId: 1,
      configApplied: 'initial',
      extraTag: 'init',
    };
  };

  const applyGameConfig = (state: FxState, ctx: { readonly seed: number }): FxState => {
    counters.applyConfigSeeds.push(ctx.seed);
    return { ...state, configApplied: `cfg:${ctx.seed}` };
  };

  const snapshotOf = (state: FxState): { status: EnsoStatus; state: Record<string, unknown> } => {
    const status: EnsoStatus = state.reason === null
      ? { phase: state.phase }
      : { phase: state.phase, reason: state.reason };
    const truth: Record<string, unknown> = {
      seed: state.seed,
      phase: state.phase,
      reason: state.reason,
      score: state.score,
      target: state.target,
      enabled: state.enabled,
      player: state.player,
      projectiles: state.projectiles,
      nextProjectileId: state.nextProjectileId,
      configApplied: state.configApplied,
    };
    if (options.leakExtraIntoSnapshot === true) truth['extraTag'] = state.extraTag;
    return { status, state: truth };
  };

  const actions = (state: FxState): readonly EnsoAction[] => {
    const list: EnsoAction[] = [
      { kind: 'inc' },
      ...(!options.filterUnavailable || state.enabled ? [{ kind: 'move', params: { x: 1 }, label: 'move right' } as EnsoAction] : []),
      { kind: 'toggle' },
      { kind: 'fire', params: { speed: 2 }, label: 'fire slow' },
    ];
    return list;
  };

  const readNumber = (obj: Record<string, unknown>, key: string): number => {
    const value = obj[key];
    if (typeof value !== 'number') throw new Error(`fixture field ${key} must be number`);
    return value;
  };

  const restoreState = (snapshotState: Readonly<Record<string, unknown>>, ctx: { readonly seed: number }): FxState => {
    if (options.throwInRestoreState === true) throw new Error('fixture restore failed');
    const phase = snapshotState['phase'];
    if (phase !== 'playing' && phase !== 'won' && phase !== 'lost' && phase !== 'paused') {
      throw new Error('fixture phase invalid');
    }
    const reason = snapshotState['reason'];
    if (reason !== null && typeof reason !== 'string') throw new Error('fixture reason invalid');
    const rawPlayer = snapshotState['player'];
    if (rawPlayer === null || typeof rawPlayer !== 'object' || Array.isArray(rawPlayer)) throw new Error('fixture player invalid');
    const player = rawPlayer as Record<string, unknown>;
    const rawProjectiles = snapshotState['projectiles'];
    if (!Array.isArray(rawProjectiles)) throw new Error('fixture projectiles invalid');
    const projectiles: FxProjectile[] = rawProjectiles.map((item) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error('fixture projectile invalid');
      const record = item as Record<string, unknown>;
      return { id: readNumber(record, 'id'), x: readNumber(record, 'x'), speed: readNumber(record, 'speed') };
    });
    const enabled = snapshotState['enabled'];
    if (typeof enabled !== 'boolean') throw new Error('fixture enabled invalid');
    const configApplied = snapshotState['configApplied'];
    if (typeof configApplied !== 'string') throw new Error('fixture configApplied invalid');
    const baseScore = readNumber(snapshotState, 'score');
    return {
      seed: readNumber(snapshotState, 'seed'),
      phase,
      reason,
      score: baseScore + (options.corruptRestoreState === true ? 1 : 0),
      target: readNumber(snapshotState, 'target'),
      enabled,
      player: { x: readNumber(player, 'x'), y: readNumber(player, 'y') },
      projectiles,
      nextProjectileId: readNumber(snapshotState, 'nextProjectileId'),
      configApplied,
      extraTag: 'restored',
    };
  };

  const validateSnapshotState = (snapshot: EnsoSnapshot): boolean => {
    if (options.rejectSnapshotState === true) return false;
    const state = snapshot.state;
    return typeof state['seed'] === 'number'
      && typeof state['score'] === 'number'
      && typeof state['phase'] === 'string'
      && Array.isArray(state['projectiles']);
  };

  const onBoundary = (state: FxState, intents: readonly EnsoAction[]): FxState => {
    counters.boundaryCalls += 1;
    counters.boundaryBatches.push(intents.map((intent) => intent.kind));
    if (options.failBoundaryWhenKind !== undefined && intents.some((intent) => intent.kind === options.failBoundaryWhenKind)) {
      throw new Error('fixture boundary failed by kind');
    }
    if (options.failBoundaryOnCall === counters.boundaryCalls) {
      throw new Error('fixture boundary failed on call');
    }
    if (options.mutateBoundaryThenThrow === true) {
      (state as unknown as { score: number }).score = 999;
      throw new Error('fixture boundary mutated then failed');
    }
    let score = state.score;
    let enabled = state.enabled;
    let phase = state.phase;
    let reason = state.reason;
    let px = state.player.x;
    let py = state.player.y;
    let nextId = state.nextProjectileId;
    let projectiles: FxProjectile[] = state.projectiles
      .map((projectile) => ({ ...projectile, x: projectile.x + projectile.speed }))
      .filter((projectile) => projectile.x <= 50);
    for (const intent of intents) {
      const params = intent.params as Readonly<Record<string, unknown>> | undefined;
      if (intent.kind === 'inc') {
        score += 1;
      } else if (intent.kind === 'move') {
        const dx = params?.['x'];
        if (typeof dx === 'number' && Number.isFinite(dx)) px += dx;
      } else if (intent.kind === 'toggle') {
        enabled = !enabled;
      } else if (intent.kind === 'fire') {
        const rawSpeed = params?.['speed'];
        const speed = typeof rawSpeed === 'number' ? rawSpeed : 1;
        projectiles = [...projectiles, { id: nextId, x: px, speed }];
        nextId += 1;
      }
    }
    if (phase === 'playing' && score >= state.target) {
      phase = 'won';
      reason = 'target reached';
    }
    return {
      ...state,
      phase,
      reason,
      score,
      enabled,
      player: { x: px, y: py },
      projectiles,
      nextProjectileId: nextId,
    };
  };

  const validateParams = (action: EnsoAction): boolean => {
    if (options.validateParamsThrowsFor === action.kind) throw new Error('fixture validateParams failed');
    const params = action.params as Readonly<Record<string, unknown>> | undefined;
    if (action.kind === 'move') {
      const x = params?.['x'];
      return typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 10;
    }
    if (action.kind === 'fire') {
      const speed = params?.['speed'];
      return typeof speed === 'number' && Number.isFinite(speed) && speed > 0 && speed <= 10;
    }
    return true;
  };

  const checkPrecondition = (
    action: EnsoAction,
    ctx: { readonly snapshot: EnsoSnapshot },
  ): boolean | undefined | 'precondition' | 'rate-limited' => {
    if (options.rateLimitedKind === action.kind) return 'rate-limited';
    const enabled = ctx.snapshot.state['enabled'];
    if ((action.kind === 'move' || action.kind === 'fire') && enabled !== true) return false;
    return true;
  };

  const saveExtra = (state: FxState): unknown => {
    counters.saveExtraCalls += 1;
    return { tag: state.extraTag };
  };

  const loadExtra = (state: FxState, extra: unknown): FxState => {
    counters.loadExtraCalls += 1;
    if (options.throwInLoadExtra === true) throw new Error('fixture loadExtra failed');
    if (options.mutateLoadExtraThenThrow === true) {
      (state as unknown as { score: number }).score = 999;
      throw new Error('fixture loadExtra mutated then failed');
    }
    const record = extra as Record<string, unknown>;
    return { ...state, extraTag: String(record['tag']) };
  };

  const validateExtra = (extra: unknown): boolean => {
    counters.validateExtraCalls += 1;
    if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) return false;
    const record = extra as Record<string, unknown>;
    return typeof record['tag'] === 'string';
  };

  const config: RealtimeEnsoProviderConfig<FxState, TestEngine> = {
    id: options.id ?? 'w315-fixture',
    summary: 'W-315 测试夹具：inc 累积到目标即胜的 minimal realtime 混合真值小游戏。',
    actionKinds: ['inc', 'move', 'toggle', 'fire'],
    ...(options.deterministic !== undefined ? { deterministic: options.deterministic } : {}),
    ...(options.dt !== undefined ? { dt: options.dt } : {}),
    createEngine,
    initialState,
    applyGameConfig,
    snapshotOf,
    actions,
    restoreState,
    validateSnapshotState,
    onBoundary,
    validateParams,
    checkPrecondition,
    ...(options.mergeIntents !== undefined ? { mergeIntents: options.mergeIntents } : {}),
    ...(withExtra ? { saveExtra, loadExtra, validateExtra } : {}),
    ...(options.filterUnavailable !== undefined ? { filterUnavailable: options.filterUnavailable } : {}),
    ...(options.allowRateLimited !== undefined ? { allowRateLimited: options.allowRateLimited } : {}),
    ...(options.acceptPressedFalse !== undefined ? { acceptPressedFalse: options.acceptPressedFalse } : {}),
  };

  return { provider: createRealtimeEnsoProvider<FxState, TestEngine>(config), counters };
}

/* ───────────────────────── 测试小工具 ───────────────────────── */

const act = (kind: string, extra?: Record<string, unknown>): EnsoAction =>
  (extra === undefined ? { kind } : { kind, ...extra }) as unknown as EnsoAction;

function pendingActions(snapshot: EnsoSnapshot): readonly EnsoAction[] {
  return (snapshot.state as Record<string, unknown>)['pendingIntents'] as readonly EnsoAction[];
}

function errorCode(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return (error as { readonly code?: unknown }).code;
  }
  throw new Error('expected the call to throw');
}

function cloneSnapshot(snapshot: EnsoSnapshot): Record<string, unknown> {
  return JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
}

function stateOf(snapshot: EnsoSnapshot): Record<string, unknown> {
  return snapshot.state as Record<string, unknown>;
}

function expectReject(provider: RealtimeEnsoProvider, action: unknown, rejected: EnsoRejectReason): void {
  const before = stableStringify(provider.snapshot());
  const result = provider.act(action as EnsoAction);
  expect(result).toEqual({ ok: false, rejected });
  expect(Object.keys(result).sort()).toEqual(['ok', 'rejected']);
  expect(stableStringify(provider.snapshot())).toBe(before);
}

/* ───────────────────────── 配置与描述符 ───────────────────────── */

describe('W-315 骨架：配置、describe 与 summary', () => {
  it('工厂返回标准五方法 + 非协议辅助方法，validateProvider 零违规，describe 固定 realtime 并可冻结', () => {
    const { provider } = makeFixture();
    expect(typeof provider.describe).toBe('function');
    expect(typeof provider.snapshot).toBe('function');
    expect(typeof provider.actions).toBe('function');
    expect(typeof provider.act).toBe('function');
    expect(typeof provider.reset).toBe('function');
    expect(typeof provider.stepFrame).toBe('function');
    expect(typeof provider.restoreSnapshot).toBe('function');
    expect(typeof provider.saveExtra).toBe('function');
    expect(typeof provider.loadExtra).toBe('function');

    const validation = validateProvider(provider);
    expect(validation.ok).toBe(true);
    expect(validation.violations).toEqual([]);

    const descriptor = provider.describe();
    expect(descriptor.id).toBe('w315-fixture');
    expect(descriptor.ensoVersion).toBe('1.0');
    expect(descriptor.timeModel).toBe('realtime');
    expect(descriptor.actionKinds).toEqual(['inc', 'move', 'toggle', 'fire']);
    expect(descriptor.deterministic).toBe(true);
    expect(descriptor.summary).toContain('W-315 测试夹具');
    expect(descriptor.summary).toContain('unknown-kind → invalid-params → not-playing');
    expect(descriptor.summary).not.toContain('not-available');
    expect(descriptor.summary).not.toContain('rate-limited');
    expect(descriptor.summary).toContain('pressed');
    expect(descriptor.summary).toContain('frame');
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor.actionKinds)).toBe(true);
  });

  it('summary 自动段随 filterUnavailable / allowRateLimited 开关变化，配置非法在创建前抛错', () => {
    const filtered = makeFixture({ filterUnavailable: true, allowRateLimited: true, rateLimitedKind: 'fire' }).provider.describe();
    expect(filtered.summary).toContain('unknown-kind → invalid-params → not-playing → not-available → precondition');
    expect(filtered.summary).toContain('rate-limited');
    expect(filtered.summary).toContain('not-available');

    const deterministicFalse = makeFixture({ deterministic: false, dt: 0.5, id: 'other-fixture' }).provider.describe();
    expect(deterministicFalse.deterministic).toBe(false);
    expect(deterministicFalse.id).toBe('other-fixture');

    const valid = makeFixture().provider;
    expect(valid.describe().summary).not.toContain('rate-limited');

    const invalid = (overrides: Record<string, unknown>): (() => RealtimeEnsoProvider) => () =>
      createRealtimeEnsoProvider({
        id: 'bad',
        summary: 'bad',
        actionKinds: ['a'],
        createEngine: (seed: number) => ({ seed }),
        initialState: (seed: number) => ({ seed }),
        snapshotOf: () => ({ status: { phase: 'playing' }, state: {} }),
        actions: () => [{ kind: 'a' }],
        restoreState: () => ({ seed: 0 }),
        onBoundary: (state: unknown) => state,
        ...overrides,
      } as unknown as RealtimeEnsoProviderConfig<unknown, unknown>);
    expect(invalid({ id: '' })).toThrow(TypeError);
    expect(invalid({ actionKinds: [] })).toThrow(TypeError);
    expect(invalid({ actionKinds: ['a', 'a'] })).toThrow(TypeError);
    expect(invalid({ actionKinds: ['a', ''] })).toThrow(TypeError);
    expect(invalid({ dt: 0 })).toThrow(TypeError);
    expect(invalid({ dt: Number.POSITIVE_INFINITY })).toThrow(TypeError);
    expect(invalid({ saveExtra: (): unknown => null })).toThrow(TypeError);
    expect(invalid({ loadExtra: (state: unknown): unknown => state })).toThrow(TypeError);
    expect(invalid({ extraActionKeys: ['k', 'k'] })).toThrow(TypeError);
    expect(invalid({ extraActionKeys: ['kind'] })).toThrow(TypeError);
    expect(invalid({ deterministic: 'yes' })).toThrow(TypeError);
    expect(invalid({ initialState: 'nope' })).toThrow(TypeError);
  });
});

/* ───────────────────────── 拒绝全序与零污染 ───────────────────────── */

describe('W-315 骨架：拒绝五层全序与零污染', () => {
  it('unknown-kind 与 invalid-params 先于其他层，拒绝不改变队列/快照', () => {
    const { provider } = makeFixture();

    expectReject(provider, null, 'unknown-kind');
    expectReject(provider, 'inc', 'unknown-kind');
    expectReject(provider, { kind: '' }, 'unknown-kind');
    expectReject(provider, { kind: 'nope' }, 'unknown-kind');
    expectReject(provider, { kind: 'nope', params: [] }, 'unknown-kind');

    expectReject(provider, { kind: 'inc', bogus: true }, 'invalid-params');
    expectReject(provider, { kind: 'inc', params: [] }, 'invalid-params');
    expectReject(provider, { kind: 'inc', params: null }, 'invalid-params');
    expectReject(provider, { kind: 'toggle', label: 1 }, 'invalid-params');
    expectReject(provider, { kind: 'move', params: { x: 1, pressed: false } }, 'invalid-params');
    expectReject(provider, { kind: 'move', params: { x: 1, pressed: 'yes' } }, 'invalid-params');
    const { provider: fresh } = makeFixture();
    expectReject(fresh, { kind: 'move', params: { x: Number.NaN } }, 'invalid-params');
    expectReject(fresh, { kind: 'move', params: { x: 0 } }, 'invalid-params');
    expectReject(fresh, { kind: 'move', params: { x: 11 } }, 'invalid-params');
    expectReject(fresh, { kind: 'move', params: { x: '1' } }, 'invalid-params');
    expectReject(fresh, { kind: 'fire', params: { speed: 0 } }, 'invalid-params');
    expectReject(fresh, { kind: 'inc', other: undefined } as unknown, 'invalid-params');
  });

  it('invalid-params 先于 not-playing；非 playing 下 act=not-playing、actions=[]', () => {
    const { provider } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1);
    expect(provider.snapshot().status.phase).toBe('won');
    expect(provider.actions()).toEqual([]);

    expectReject(provider, { kind: 'inc' }, 'not-playing');
    expectReject(provider, { kind: 'inc', label: 123 }, 'invalid-params');
    expectReject(provider, { kind: 'nope' }, 'unknown-kind');
    expectReject(provider, { kind: 'move', params: { x: 1 } }, 'not-playing');
    expectReject(provider, { kind: 'fire', params: { speed: 2 } }, 'not-playing');

    provider.reset({ seed: 0 });
    expect(provider.snapshot().status.phase).toBe('playing');
    expect(provider.actions().map((action) => action.kind)).toEqual(['inc', 'move', 'toggle', 'fire']);
  });

  it('not-available 仅 filterUnavailable:true 时启用，且排在 precondition 之前', () => {
    const filtered = makeFixture({ filterUnavailable: true }).provider;
    expect(filtered.act(act('toggle'))).toEqual({ ok: true });
    filtered.stepFrame(1);
    expect(stateOf(filtered.snapshot())['enabled']).toBe(false);
    expect(filtered.actions().map((action) => action.kind)).toEqual(['inc', 'toggle', 'fire']);

    // move 合法且已声明，但 filtered actions 已不含它：not-available 先于 precondition
    expectReject(filtered, { kind: 'move', params: { x: 1 } }, 'not-available');
    // fire 仍在枚举中，进入 precondition 后被业务拒绝
    expectReject(filtered, { kind: 'fire', params: { speed: 2 } }, 'precondition');
    // invalid-params 仍先于 not-available
    expectReject(filtered, { kind: 'move', params: { x: 99 } }, 'invalid-params');

    const full = makeFixture({ filterUnavailable: false }).provider;
    expect(full.act(act('toggle'))).toEqual({ ok: true });
    full.stepFrame(1);
    expect(full.actions().map((action) => action.kind)).toEqual(['inc', 'move', 'toggle', 'fire']);
    expectReject(full, { kind: 'move', params: { x: 1 } }, 'precondition');
  });

  it('validateParams 抛错转 invalid-params；acceptPressedFalse 默认拒绝、显式开启受理；rate-limited 仅显式声明可发射', () => {
    const throwing = makeFixture({ validateParamsThrowsFor: 'move' }).provider;
    expectReject(throwing, { kind: 'move', params: { x: 1 } }, 'invalid-params');

    const pressedDefault = makeFixture().provider;
    expectReject(pressedDefault, { kind: 'move', params: { x: 1, pressed: false } }, 'invalid-params');

    const pressedAccepted = makeFixture({ acceptPressedFalse: true }).provider;
    expect(pressedAccepted.act({ kind: 'move', params: { x: 1, pressed: false } })).toEqual({ ok: true });
    expect(pendingActions(pressedAccepted.snapshot())[0]).toEqual({ kind: 'move', params: { x: 1, pressed: false } });

    const rate = makeFixture({ allowRateLimited: true, rateLimitedKind: 'fire' }).provider;
    expect(rate.describe().summary).toContain('rate-limited');
    expectReject(rate, { kind: 'fire', params: { speed: 2 } }, 'rate-limited');

    const noRate = makeFixture().provider;
    expect(noRate.describe().summary).not.toContain('rate-limited');
    expect(noRate.act({ kind: 'fire', params: { speed: 2 } })).toEqual({ ok: true });
  });

  it('同状态同动作重复投递返回同一拒绝码，拒绝不污染已有队列', () => {
    const { provider } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act(act('toggle'))).toEqual({ ok: true });
    const before = stableStringify(provider.snapshot());
    expect(provider.act({ kind: 'move', params: { x: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'move', params: { x: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'nope' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'nope' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(stableStringify(provider.snapshot())).toBe(before);
    expect(pendingActions(provider.snapshot()).map((action) => action.kind)).toEqual(['inc', 'toggle']);
  });
});

/* ───────────────────────── 队列、快照与步进 ───────────────────────── */

describe('W-315 骨架：意图队列、快照投影与固定步', () => {
  it('快照含 frame/status/state/pendingIntents，整体深冻结且外部篡改不污染内部', () => {
    const { provider } = makeFixture();
    const initial = provider.snapshot();
    expect(initial.frame).toBe(0);
    expect(initial.status).toEqual({ phase: 'playing' });
    expect(pendingActions(initial)).toEqual([]);
    expect(stateOf(initial)['score']).toBe(0);
    expect(stateOf(initial)['target']).toBe(TARGET);
    expect(stateOf(initial)['phase']).toBe('playing');
    expect(stateOf(initial)['configApplied']).toBe('cfg:0');
    expect(Object.isFrozen(initial)).toBe(true);
    expect(Object.isFrozen(initial.status)).toBe(true);
    expect(Object.isFrozen(initial.state)).toBe(true);
    expect(Object.isFrozen(pendingActions(initial))).toBe(true);

    const result = provider.act({ kind: 'move', params: { x: 2 }, label: 'go' });
    expect(result).toEqual({ ok: true });
    expect(Object.prototype.hasOwnProperty.call(result, 'rejected')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, 'events')).toBe(false);
    const afterAct = provider.snapshot();
    expect(afterAct.frame).toBe(0);
    expect(stateOf(afterAct)['score']).toBe(0);
    expect(stateOf(afterAct)['player']).toEqual({ x: 0, y: 0 });
    expect(pendingActions(afterAct)).toEqual([{ kind: 'move', params: { x: 2 }, label: 'go' }]);

    const pending = pendingActions(afterAct);
    expect(Object.isFrozen(pending[0])).toBe(true);
    expect(Object.isFrozen(pending[0]!.params)).toBe(true);
    expect(() => {
      (afterAct.state as Record<string, unknown>)['score'] = 99;
    }).toThrow(TypeError);
    expect(() => {
      (pending as EnsoAction[]).push(act('inc'));
    }).toThrow(TypeError);
    expect(provider.snapshot().frame).toBe(0);
    expect(stateOf(provider.snapshot())['score']).toBe(0);
    expect(pendingActions(provider.snapshot())).toEqual([{ kind: 'move', params: { x: 2 }, label: 'go' }]);

    const actions = provider.actions();
    expect(Object.isFrozen(actions)).toBe(true);
    expect(() => {
      (actions as EnsoAction[]).push(act('inc'));
    }).toThrow(TypeError);
    expect(provider.actions()).toHaveLength(4);
  });

  it('act 只入队；stepFrame(1) 每边界按到达序一次性消费并只消费一次；frame 精确 +1', () => {
    const { provider, counters } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act({ kind: 'move', params: { x: 2 } })).toEqual({ ok: true });
    const before = provider.snapshot();
    expect(pendingActions(before)).toHaveLength(2);

    const afterFirst = provider.stepFrame(1);
    expect(afterFirst.frame).toBe(1);
    expect(stateOf(afterFirst)['score']).toBe(1);
    expect(stateOf(afterFirst)['player']).toEqual({ x: 2, y: 0 });
    expect(pendingActions(afterFirst)).toEqual([]);
    expect(counters.boundaryCalls).toBe(1);
    expect(counters.boundaryBatches[0]).toEqual(['inc', 'move']);

    const afterSecond = provider.stepFrame(1);
    expect(afterSecond.frame).toBe(2);
    expect(stateOf(afterSecond)['score']).toBe(1);
    expect(stateOf(afterSecond)['player']).toEqual({ x: 2, y: 0 });
    expect(pendingActions(afterSecond)).toEqual([]);
    expect(counters.boundaryCalls).toBe(2);
    expect(counters.boundaryBatches[1]).toEqual([]);
  });

  it('stepFrame 默认 1、支持 count=0 / count=n、非法 count 零变化且 RangeError', () => {
    const { provider, counters } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    const current = provider.snapshot();
    const zero = provider.stepFrame(0);
    expect(zero.frame).toBe(0);
    expect(stableStringify(zero)).toBe(stableStringify(current));
    expect(pendingActions(zero)).toHaveLength(1);
    expect(counters.boundaryCalls).toBe(0);

    const one = provider.stepFrame();
    expect(one.frame).toBe(1);
    expect(stateOf(one)['score']).toBe(1);
    expect(counters.boundaryCalls).toBe(1);

    expect(provider.act(act('inc'))).toEqual({ ok: true });
    expect(provider.act(act('toggle'))).toEqual({ ok: true });
    const two = provider.stepFrame(2);
    expect(two.frame).toBe(3);
    expect(stateOf(two)['score']).toBe(2);
    expect(stateOf(two)['enabled']).toBe(false);
    expect(pendingActions(two)).toEqual([]);
    expect(counters.boundaryCalls).toBe(3);
    expect(counters.boundaryBatches[1]).toEqual(['inc', 'toggle']);
    expect(counters.boundaryBatches[2]).toEqual([]);

    const beforeBad = stableStringify(provider.snapshot());
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1' as unknown as number]) {
      expect(() => provider.stepFrame(bad)).toThrow(RangeError);
    }
    expect(stableStringify(provider.snapshot())).toBe(beforeBad);
    expect(counters.boundaryCalls).toBe(3);
  });

  it('终局步正常结算且之后拒绝入队、actions 为空；reset 可重新开局', () => {
    const { provider } = makeFixture();
    for (let i = 0; i < TARGET; i += 1) expect(provider.act(act('inc'))).toEqual({ ok: true });
    const final = provider.stepFrame(1);
    expect(final.frame).toBe(1);
    expect(final.status).toEqual({ phase: 'won', reason: 'target reached' });
    expect(stateOf(final)['score']).toBe(TARGET);
    expect(pendingActions(final)).toEqual([]);
    expect(provider.actions()).toEqual([]);
    expectReject(provider, { kind: 'inc' }, 'not-playing');
    provider.reset({ seed: 0 });
    expect(provider.snapshot().status).toEqual({ phase: 'playing' });
    expect(provider.actions()).toHaveLength(4);
  });

  it('onBoundary 抛错时该步状态/队列/frame 原子回滚；count=2 时已提交的首步保留', () => {
    const failing = makeFixture({ failBoundaryWhenKind: 'fire' }).provider;
    expect(failing.act(act('toggle'))).toEqual({ ok: true });
    expect(failing.act({ kind: 'fire', params: { speed: 2 } })).toEqual({ ok: true });
    const before = stableStringify(failing.snapshot());
    expect(() => failing.stepFrame(1)).toThrow('fixture boundary failed by kind');
    expect(stableStringify(failing.snapshot())).toBe(before);
    expect(failing.snapshot().frame).toBe(0);
    expect(pendingActions(failing.snapshot()).map((action) => action.kind)).toEqual(['toggle', 'fire']);
    expect(stateOf(failing.snapshot())['enabled']).toBe(true);

    const secondFails = makeFixture({ failBoundaryOnCall: 2 });
    expect(secondFails.provider.act(act('inc'))).toEqual({ ok: true });
    expect(() => secondFails.provider.stepFrame(2)).toThrow('fixture boundary failed on call');
    const after = secondFails.provider.snapshot();
    expect(after.frame).toBe(1);
    expect(stateOf(after)['score']).toBe(1);
    expect(pendingActions(after)).toEqual([]);
    expect(secondFails.counters.boundaryCalls).toBe(2);

    // 回调若试图原地改传入真值再抛错，冻结保护必须让内部状态仍零变化。
    const mutating = makeFixture({ mutateBoundaryThenThrow: true });
    expect(mutating.provider.act(act('inc'))).toEqual({ ok: true });
    const mutateBefore = stableStringify(mutating.provider.snapshot());
    expect(() => mutating.provider.stepFrame(1)).toThrow();
    expect(stableStringify(mutating.provider.snapshot())).toBe(mutateBefore);
    expect(stateOf(mutating.provider.snapshot())['score']).toBe(0);
    expect(pendingActions(mutating.provider.snapshot()).map((action) => action.kind)).toEqual(['inc']);
  });

  it('mergeIntents 可配置：缺省恒等原序，配置时按合并结果传给 onBoundary 一次', () => {
    const identity = makeFixture();
    expect(identity.provider.act(act('inc'))).toEqual({ ok: true });
    expect(identity.provider.act({ kind: 'move', params: { x: 1 } })).toEqual({ ok: true });
    identity.provider.stepFrame(1);
    expect(identity.counters.boundaryBatches).toEqual([['inc', 'move']]);

    const reversed = makeFixture({ mergeIntents: (intents) => [...intents].reverse() });
    expect(reversed.provider.act(act('inc'))).toEqual({ ok: true });
    expect(reversed.provider.act({ kind: 'move', params: { x: 1 } })).toEqual({ ok: true });
    reversed.provider.stepFrame(1);
    expect(reversed.counters.boundaryBatches).toEqual([['move', 'inc']]);
    expect(stateOf(reversed.provider.snapshot())['score']).toBe(1);
    expect(stateOf(reversed.provider.snapshot())['player']).toEqual({ x: 1, y: 0 });
  });
});

/* ───────────────────────── reset / 引擎工厂 / 种子 ───────────────────────── */

describe('W-315 骨架：reset、createEngine 与 seed', () => {
  it('创建与每次 reset 都重建新引擎实例、重放 applyGameConfig、清队列与 frame=0', () => {
    const { provider, counters } = makeFixture();
    expect(counters.engineCreated).toBe(1);
    expect(counters.engineSeeds).toEqual([0]);
    expect(counters.initSeeds).toEqual([0]);
    expect(counters.initializedEngineTokens).toEqual([1]);
    expect(counters.applyConfigSeeds).toEqual([0]);
    expect(stateOf(provider.snapshot())['configApplied']).toBe('cfg:0');

    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1);
    const beforeReset = provider.snapshot();
    expect(beforeReset.frame).toBe(1);
    expect(stateOf(beforeReset)['score']).toBe(1);

    provider.reset();
    const afterReset = provider.snapshot();
    expect(afterReset.frame).toBe(0);
    expect(stateOf(afterReset)['score']).toBe(0);
    expect(pendingActions(afterReset)).toEqual([]);
    expect(stateOf(afterReset)['configApplied']).toBe('cfg:0');
    expect(counters.engineCreated).toBe(2);
    expect(counters.engineSeeds).toEqual([0, 0]);
    expect(counters.initSeeds).toEqual([0, 0]);
    expect(counters.initializedEngineTokens).toEqual([1, 2]);
    expect(counters.applyConfigSeeds).toEqual([0, 0]);

    const firstResetSnapshot = stableStringify(afterReset);
    provider.reset();
    expect(counters.engineCreated).toBe(3);
    expect(counters.initializedEngineTokens).toEqual([1, 2, 3]);
    expect(stableStringify(provider.snapshot())).toBe(firstResetSnapshot);
    expect(counters.applyConfigSeeds).toEqual([0, 0, 0]);
  });

  it('seed 支持 0 与异种子重建；无参 reset 用当前种子', () => {
    const { provider, counters } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.reset({ seed: 0 });
    expect(stateOf(provider.snapshot())['seed']).toBe(0);
    expect(pendingActions(provider.snapshot())).toEqual([]);

    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.reset({ seed: 5 });
    expect(stateOf(provider.snapshot())['seed']).toBe(5);
    expect(stateOf(provider.snapshot())['configApplied']).toBe('cfg:5');
    expect(counters.engineSeeds).toEqual([0, 0, 5]);
    expect(counters.initSeeds).toEqual([0, 0, 5]);
    expect(counters.initializedEngineTokens).toEqual([1, 2, 3]);
    expect(counters.applyConfigSeeds).toEqual([0, 0, 5]);

    provider.reset();
    expect(stateOf(provider.snapshot())['seed']).toBe(5);
    expect(counters.engineSeeds).toEqual([0, 0, 5, 5]);
    expect(counters.applyConfigSeeds).toEqual([0, 0, 5, 5]);

    provider.reset({ seed: 0 });
    expect(stateOf(provider.snapshot())['seed']).toBe(0);
    expect(counters.engineSeeds).toEqual([0, 0, 5, 5, 0]);
  });

  it('非法 seed 在修改任何状态前抛带 code=invalid-seed 的 Error，状态/队列零变化', () => {
    const { provider, counters } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    const before = stableStringify(provider.snapshot());
    const engineBefore = counters.engineCreated;
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2, '4', null, {}]) {
      const error = (() => {
        try {
          provider.reset({ seed: bad as number });
        } catch (caught) {
          return caught;
        }
        throw new Error('expected invalid seed to throw');
      })();
      expect(error).toBeInstanceOf(Error);
      expect((error as { readonly code?: unknown }).code).toBe('invalid-seed');
      expect(stableStringify(provider.snapshot())).toBe(before);
      expect(pendingActions(provider.snapshot()).map((action) => action.kind)).toEqual(['inc']);
      expect(counters.engineCreated).toBe(engineBefore);
    }
    expect(counters.engineCreated).toBe(1);
  });

  it('reset 在终局可重新开局；新局构造抛错时旧状态保持不变', () => {
    const { provider } = makeFixture();
    for (let i = 0; i < TARGET; i += 1) expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1);
    expect(provider.snapshot().status.phase).toBe('won');
    provider.reset();
    expect(provider.snapshot().status.phase).toBe('playing');
    expect(stateOf(provider.snapshot())['score']).toBe(0);

    const failing = makeFixture({ failInitSeed: 9 });
    expect(failing.provider.act(act('inc'))).toEqual({ ok: true });
    const before = stableStringify(failing.provider.snapshot());
    expect(() => failing.provider.reset({ seed: 9 })).toThrow('fixture init failed');
    expect(stableStringify(failing.provider.snapshot())).toBe(before);
  });
});

/* ───────────────────────── restoreSnapshot ───────────────────────── */

describe('W-315 骨架：restoreSnapshot 真值/队列原子恢复', () => {
  it('含未消费意图队列的特征局面存读续跑逐步一致', () => {
    const { provider } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1); // frame 1, score 1
    expect(provider.act({ kind: 'move', params: { x: 2 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'fire', params: { speed: 2 } })).toEqual({ ok: true });
    const saved = provider.snapshot();
    expect(saved.frame).toBe(1);
    expect(pendingActions(saved).map((action) => action.kind)).toEqual(['move', 'fire']);
    expect(stableStringify(saved)).toContain('pendingIntents');

    provider.stepFrame(1); // frame 2: move x2, fire projectile at x=2
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1); // frame 3: score2, projectile moves +2
    const uninterrupted = provider.snapshot();
    expect(uninterrupted.frame).toBe(3);
    expect(stateOf(uninterrupted)['score']).toBe(2);
    expect(stateOf(uninterrupted)['player']).toEqual({ x: 2, y: 0 });
    expect((stateOf(uninterrupted)['projectiles'] as readonly FxProjectile[])).toEqual([{ id: 1, x: 4, speed: 2 }]);

    provider.reset({ seed: 9 });
    provider.stepFrame(2);
    expect(provider.act(act('toggle'))).toEqual({ ok: true });
    provider.stepFrame(1);

    provider.restoreSnapshot(saved);
    expect(stableStringify(provider.snapshot())).toBe(stableStringify(saved));
    provider.stepFrame(1);
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    provider.stepFrame(1);
    expect(stableStringify(provider.snapshot())).toBe(stableStringify(uninterrupted));
  });

  it('坏档/缺队列/非法队列/校验钩子拒绝/恢复回调失败/恢复结果不一致均抛 code=invalid-snapshot 且零变化', () => {
    const source = makeFixture();
    expect(source.provider.act(act('inc'))).toEqual({ ok: true });
    const valid = source.provider.snapshot();
    const target = makeFixture();
    expect(target.provider.act(act('toggle'))).toEqual({ ok: true });
    const before = stableStringify(target.provider.snapshot());

    const assertInvalid = (snapshot: unknown): void => {
      expect(errorCode(() => target.provider.restoreSnapshot(snapshot as EnsoSnapshot))).toBe('invalid-snapshot');
      expect(stableStringify(target.provider.snapshot())).toBe(before);
    };

    assertInvalid(null);
    assertInvalid('snapshot');
    assertInvalid({});
    assertInvalid([]);

    const missingQueue = cloneSnapshot(valid);
    delete (missingQueue['state'] as Record<string, unknown>)['pendingIntents'];
    assertInvalid(missingQueue);

    const nonArrayQueue = cloneSnapshot(valid);
    (nonArrayQueue['state'] as Record<string, unknown>)['pendingIntents'] = 'nope';
    assertInvalid(nonArrayQueue);

    const badQueueAction = cloneSnapshot(valid);
    (badQueueAction['state'] as Record<string, unknown>)['pendingIntents'] = [{ kind: 'nope' }];
    assertInvalid(badQueueAction);

    const negativeFrame = cloneSnapshot(valid);
    negativeFrame['frame'] = -1;
    assertInvalid(negativeFrame);

    const nonSafeFrame = cloneSnapshot(valid);
    nonSafeFrame['frame'] = Number.MAX_SAFE_INTEGER + 2;
    assertInvalid(nonSafeFrame);

    const invalidState = cloneSnapshot(valid);
    (invalidState['state'] as Record<string, unknown>)['score'] = Number.POSITIVE_INFINITY;
    assertInvalid(invalidState);

    const rejectHook = makeFixture({ rejectSnapshotState: true }).provider;
    const rejectBefore = stableStringify(rejectHook.snapshot());
    expect(errorCode(() => rejectHook.restoreSnapshot(valid))).toBe('invalid-snapshot');
    expect(stableStringify(rejectHook.snapshot())).toBe(rejectBefore);

    const restoreThrows = makeFixture({ throwInRestoreState: true }).provider;
    const throwBefore = stableStringify(restoreThrows.snapshot());
    expect(errorCode(() => restoreThrows.restoreSnapshot(valid))).toBe('invalid-snapshot');
    expect(stableStringify(restoreThrows.snapshot())).toBe(throwBefore);

    const corruptRestore = makeFixture({ corruptRestoreState: true }).provider;
    const corruptBefore = stableStringify(corruptRestore.snapshot());
    expect(errorCode(() => corruptRestore.restoreSnapshot(valid))).toBe('invalid-snapshot');
    expect(stableStringify(corruptRestore.snapshot())).toBe(corruptBefore);
  });
});

/* ───────────────────────── extra 边界 ───────────────────────── */

describe('W-315 骨架：saveExtra / loadExtra 表现类附加数据边界', () => {
  it('成对配置才挂载；saveExtra 返回深拷贝；loadExtra 不改变协议快照且可回读', () => {
    const without = makeFixture({ withExtraHooks: false }).provider;
    expect(without.saveExtra).toBeUndefined();
    expect(without.loadExtra).toBeUndefined();

    const { provider, counters } = makeFixture();
    expect(typeof provider.saveExtra).toBe('function');
    expect(typeof provider.loadExtra).toBe('function');
    expect(provider.saveExtra!()).toEqual({ tag: 'init' });
    const firstCopy = provider.saveExtra!() as { tag: string };
    firstCopy.tag = 'mutated-by-caller';
    expect(provider.saveExtra!()).toEqual({ tag: 'init' });

    expect(provider.act(act('inc'))).toEqual({ ok: true });
    const before = stableStringify(provider.snapshot());
    expect(provider.loadExtra!({ tag: 'theme-dark' })).toBeUndefined();
    expect(stableStringify(provider.snapshot())).toBe(before);
    expect(provider.saveExtra!()).toEqual({ tag: 'theme-dark' });
    expect(counters.validateExtraCalls).toBe(1);
    expect(counters.loadExtraCalls).toBe(1);

    const second = provider.saveExtra!() as { tag: string };
    second.tag = 'again-mutated';
    expect(provider.saveExtra!()).toEqual({ tag: 'theme-dark' });
  });

  it('坏 extra（非法结构/校验拒绝/恢复钩子抛错/污染协议快照）抛 code=invalid-extra 且零半更新', () => {
    const { provider } = makeFixture();
    expect(provider.act(act('inc'))).toEqual({ ok: true });
    const before = stableStringify(provider.snapshot());
    const extraBefore = stableStringify(provider.saveExtra!());

    for (const bad of [null, 42, 'text', [], { tag: 5 }, { tag: 'ok', n: Number.NaN }]) {
      expect(errorCode(() => provider.loadExtra!(bad))).toBe('invalid-extra');
      expect(stableStringify(provider.snapshot())).toBe(before);
      expect(stableStringify(provider.saveExtra!())).toBe(extraBefore);
    }

    const throwing = makeFixture({ throwInLoadExtra: true });
    const throwBefore = stableStringify(throwing.provider.snapshot());
    expect(errorCode(() => throwing.provider.loadExtra!({ tag: 'x' }))).toBe('invalid-extra');
    expect(stableStringify(throwing.provider.snapshot())).toBe(throwBefore);
    expect(stableStringify(throwing.provider.saveExtra!())).toBe(stableStringify({ tag: 'init' }));

    const mutatingExtra = makeFixture({ mutateLoadExtraThenThrow: true });
    const mutateExtraBefore = stableStringify(mutatingExtra.provider.snapshot());
    expect(errorCode(() => mutatingExtra.provider.loadExtra!({ tag: 'mut' }))).toBe('invalid-extra');
    expect(stableStringify(mutatingExtra.provider.snapshot())).toBe(mutateExtraBefore);
    expect(stateOf(mutatingExtra.provider.snapshot())['score']).toBe(0);

    const leaking = makeFixture({ leakExtraIntoSnapshot: true });
    expect(leaking.provider.act(act('inc'))).toEqual({ ok: true });
    const leakBefore = stableStringify(leaking.provider.snapshot());
    expect(errorCode(() => leaking.provider.loadExtra!({ tag: 'should-not-commit' }))).toBe('invalid-extra');
    expect(stableStringify(leaking.provider.snapshot())).toBe(leakBefore);
    expect(leaking.provider.saveExtra!()).toEqual({ tag: 'init' });
  });

  it('真值隔离性质：同一快照恢复的两实例，一方加载非空 extra 后同动作序列逐步 snapshot 逐字节一致', () => {
    const seedSource = makeFixture();
    expect(seedSource.provider.act(act('inc'))).toEqual({ ok: true });
    expect(seedSource.provider.act(act('fire', { params: { speed: 2 } }))).toEqual({ ok: true });
    seedSource.provider.stepFrame(1);
    expect(seedSource.provider.act(act('move', { params: { x: 1 } }))).toEqual({ ok: true });
    const saved = seedSource.provider.snapshot();

    const left = makeFixture();
    const right = makeFixture();
    left.provider.restoreSnapshot(saved);
    right.provider.restoreSnapshot(saved);
    expect(stableStringify(left.provider.snapshot())).toBe(stableStringify(saved));
    expect(stableStringify(right.provider.snapshot())).toBe(stableStringify(saved));

    left.provider.loadExtra!({ tag: 'non-empty-extra' });
    expect(stableStringify(left.provider.snapshot())).toBe(stableStringify(right.provider.snapshot()));
    expect(left.provider.saveExtra!()).toEqual({ tag: 'non-empty-extra' });
    expect(right.provider.saveExtra!()).toEqual({ tag: 'restored' });

    const steps: readonly (() => void)[] = [
      () => {
        expect(left.provider.act({ kind: 'move', params: { x: 2 } })).toEqual({ ok: true });
        expect(right.provider.act({ kind: 'move', params: { x: 2 } })).toEqual({ ok: true });
      },
      () => {
        left.provider.stepFrame(1);
        right.provider.stepFrame(1);
      },
      () => {
        expect(left.provider.act({ kind: 'inc', label: 'inc-left' })).toEqual({ ok: true });
        expect(right.provider.act({ kind: 'inc', label: 'inc-left' })).toEqual({ ok: true });
        expect(left.provider.act({ kind: 'fire', params: { speed: 3 } })).toEqual({ ok: true });
        expect(right.provider.act({ kind: 'fire', params: { speed: 3 } })).toEqual({ ok: true });
      },
      () => {
        left.provider.stepFrame(2);
        right.provider.stepFrame(2);
      },
    ];
    for (const step of steps) {
      step();
      expect(stableStringify(left.provider.snapshot())).toBe(stableStringify(right.provider.snapshot()));
    }
    expect(stableStringify(left.provider.snapshot())).not.toBe(stableStringify(saved));
  });
});

/* ───────────────────────── 守卫、生命周期与回放闭环 ───────────────────────── */

describe('W-315 骨架：guardProvider / guardLifecycle / validateProvider 兼容', () => {
  it('guardProvider 幂等且非协议辅助方法经代理仍指向同一状态', () => {
    const { provider } = makeFixture();
    const guarded = guardProvider(provider);
    expect(isGuardedProvider(guarded)).toBe(true);
    expect(guardProvider(guarded)).toBe(guarded);
    expect(guarded.describe().id).toBe('w315-fixture');
    expect(guarded.act(act('inc'))).toEqual({ ok: true });
    expect(guarded.stepFrame(1).frame).toBe(1);
    expect(stableStringify(provider.snapshot())).toBe(stableStringify(guarded.snapshot()));
    expect(guarded.saveExtra!()).toEqual({ tag: 'init' });
    const saved = guarded.snapshot();
    provider.act(act('toggle'));
    provider.stepFrame(1);
    expect(guarded.snapshot().frame).toBe(2);
    guarded.restoreSnapshot(saved);
    expect(stableStringify(guarded.snapshot())).toBe(stableStringify(saved));
    expect(stableStringify(provider.snapshot())).toBe(stableStringify(saved));
    const validation = validateProvider(guarded);
    expect(validation.ok).toBe(true);
  });

  it('guardLifecycle 最外层 dispose 后协议五方法抛 EnsoLifecycleError（不改既有守卫行为）', () => {
    const { provider } = makeFixture();
    const handle = guardLifecycle(guardProvider(provider));
    expect(handle.provider.act(act('inc'))).toEqual({ ok: true });
    expect(handle.provider.stepFrame(1).frame).toBe(1);
    expect(handle.disposed).toBe(false);
    handle.dispose();
    expect(handle.disposed).toBe(true);
    for (const call of [
      () => handle.provider.describe(),
      () => handle.provider.snapshot(),
      () => handle.provider.actions(),
      () => handle.provider.act(act('inc')),
      () => handle.provider.reset(),
    ]) {
      expect(call).toThrow(EnsoLifecycleError);
    }
  });
});

describe('W-315 骨架：既有录制／载荷／重演工具链闭环', () => {
  it('同 seed 动作流（含终局最后一步）录制→封装→重演 finalChecksum 一致；篡改一步被检出', async () => {
    const HASH = (snapshot: EnsoSnapshot): string => sha256Hex(stableStringify(snapshot));
    const meta = {
      replayFormatVersion: 1,
      ensoVersion: '1.0',
      prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2',
      providerId: 'w315-fixture',
    } as const;
    const clock = {
      model: 'runtime-tick',
      tickRate: 60,
      mapping: { kind: 'identical' },
    } as const;

    const recorded = makeFixture();
    recorded.provider.reset({ seed: 7 });
    const recorder = createEnsoReplayActionRecorder(recorded.provider, { sourceId: 'w315-replay-test' });
    for (let i = 0; i < TARGET; i += 1) {
      expect(recorder.act({ kind: 'inc' })).toEqual({ ok: true });
      recorded.provider.stepFrame(1);
    }
    const finalSnapshot = recorded.provider.snapshot();
    expect(finalSnapshot.status.phase).toBe('won');
    expect(finalSnapshot.frame).toBe(TARGET);
    const records = recorder.finalize();
    expect(records).toHaveLength(TARGET);
    expect(records.every((record) => record.kind === 'accepted')).toBe(true);
    expect(records[records.length - 1]!.action).toEqual({ kind: 'inc' });

    const payload = createEnsoProtocolReplayPayload({
      actions: records,
      finalSnapshot,
      computeChecksum: HASH,
    });
    const envelope = wrapEnsoReplay({ meta, clock, seed: 7, payload });

    const fresh = makeFixture();
    const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider, {
      advanceTicks: (count: number) => {
        fresh.provider.stepFrame(count);
      },
      restoreSnapshot: (snapshot: EnsoSnapshot) => {
        fresh.provider.restoreSnapshot(snapshot);
      },
      computeChecksum: HASH,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.finalChecksum).toBe(HASH(finalSnapshot));
      expect(stableStringify(outcome.finalSnapshot)).toBe(stableStringify(finalSnapshot));
    }

    const tamperedRecords = records.map((record, index) =>
      index === records.length - 1
        ? { ...record, action: { kind: 'toggle' } }
        : record,
    );
    const tamperedPayload = createEnsoProtocolReplayPayload({
      actions: tamperedRecords,
      finalSnapshot,
      computeChecksum: HASH,
    });
    const tamperedEnvelope = wrapEnsoReplay({ meta, clock, seed: 7, payload: tamperedPayload });
    const tamperedFresh = makeFixture();
    const tamperedOutcome = await replayEnsoProtocolReplay(tamperedEnvelope, tamperedFresh.provider, {
      advanceTicks: (count: number) => {
        tamperedFresh.provider.stepFrame(count);
      },
      restoreSnapshot: (snapshot: EnsoSnapshot) => {
        tamperedFresh.provider.restoreSnapshot(snapshot);
      },
      computeChecksum: HASH,
    });
    expect(tamperedOutcome.ok).toBe(false);
  });
});

describe('W-315 骨架：静态红线（无 Node/墙钟/随机泄漏，无新依赖与 exports 子路径）', () => {
  it('provider-skeleton.ts 不含 node:*／process／Date.now／Math.random／runtime／playtest；package.json 依赖与 exports 未变', () => {
    const source = readFileSync(new URL('../src/provider-skeleton.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/node:/);
    expect(source).not.toMatch(/\bprocess\b/);
    expect(source).not.toMatch(/Date\.now/);
    expect(source).not.toMatch(/Math\.random/);
    expect(source).not.toMatch(/from\s+['"]@mildwinter\/(runtime|playtest)/);
    expect(source).not.toMatch(/\brequire\s*\(/);

    const pkgRaw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      exports?: Record<string, string>;
    };
    expect(pkg.dependencies).toEqual({ '@mildwinter/shared': 'workspace:*' });
    expect(Object.keys(pkg.exports ?? {})).toEqual(['.']);
  });

  it('包根 index.ts 仅在独立 W-315 注释块导出骨架工厂与其类型', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(index).toContain('// ---- W-315 K-45');
    expect(index).toContain('createRealtimeEnsoProvider');
    expect(index).toContain("from './provider-skeleton.js'");
  });
});
