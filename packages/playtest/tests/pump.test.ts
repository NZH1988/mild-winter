/**
 * W-225 · playtest 宿主泵（createWithPump / realtime-pump-missing / 每决策 1 tick）测试。
 */
import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, type EnsoAction, type EnsoFrame, type EnsoProvider, type EnsoResult, type EnsoSnapshot } from '@mildwinter/enso';
import { RunLoop } from '@mildwinter/runtime';
import { PlaytestError, runEvaluation, type PlaytestGamePlugin } from '../src/index.js';
import { GameRegistry, StrategyRegistry, type PlayerStrategyPlugin } from '../src/index.js';
import { GameEngine } from '../../december/src/engine/core.js';
import { DecemberEnsoProvider } from '../../december/src/enso/index.js';
import { PHYSICS_DT } from '../../december/src/types.js';
import { testLevel } from '../../december/tests/fixtures.js';

function makeFakeRealtimeProvider(id: string, rejectKinds: readonly string[] = []) {
  let frame = 0;
  let worldValue = 0;
  const actCalls: EnsoAction[] = [];
  const snapshot = (): EnsoSnapshot => ({
    frame: frame as EnsoFrame,
    status: { phase: 'playing' },
    state: { worldValue, score: frame },
  });
  const provider: EnsoProvider = {
    describe: () => ({
      id,
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: ['go', 'bad'],
      deterministic: true,
      summary: 'fake realtime',
    }),
    snapshot,
    actions: () => [{ kind: 'go' }, { kind: 'bad' }],
    act: (action): EnsoResult => {
      actCalls.push(action);
      // 模拟 D-003：act 本身绝不改 frame/worldValue（真实世界推进只发生在泵里）。
      if (rejectKinds.includes(action.kind)) return { ok: false, rejected: 'unknown-kind' };
      return { ok: true };
    },
    reset: () => {
      frame = 0;
      worldValue = 0;
      actCalls.length = 0;
    },
  };
  return {
    provider,
    actCalls,
    advanceOneTick: () => {
      frame += 1;
      worldValue += 1;
    },
    readFrame: () => frame,
  };
}

function pluginWithStrategy(
  gameId: string,
  decisions: readonly (EnsoAction | null)[],
  counters: { calls: number },
): PlayerStrategyPlugin {
  return {
    id: `policy-${gameId}`,
    compatibleGames: [gameId],
    create() {
      return {
        id: `policy-${gameId}`,
        compatibleGames: [gameId],
        decide() {
          const index = counters.calls;
          counters.calls += 1;
          return decisions[index % decisions.length] ?? null;
        },
      };
    },
  };
}

function buildDeps(plugin: PlaytestGamePlugin, policy: PlayerStrategyPlugin) {
  const games = new GameRegistry();
  games.register(plugin);
  const strategies = new StrategyRegistry();
  strategies.register(policy);
  return { games, strategies };
}

describe('W-225 playtest 宿主泵', () => {
  it('realtime 缺 createWithPump：第一次 act 前抛 realtime-pump-missing（PlaytestError）', () => {
    const fake = makeFakeRealtimeProvider('fake-no-pump');
    const counters = { calls: 0 };
    const policy = pluginWithStrategy('fake-no-pump', [{ kind: 'go' }], counters);
    const deps = buildDeps({ id: 'fake-no-pump', create: () => fake.provider }, policy);
    try {
      runEvaluation({ game: 'fake-no-pump', seed: 7, policy: policy.id, maxSteps: 5 }, deps);
      expect.unreachable('应当抛 realtime-pump-missing');
    } catch (error) {
      expect(error).toBeInstanceOf(PlaytestError);
      expect((error as PlaytestError).code).toBe('realtime-pump-missing');
    }
    expect(fake.actCalls).toHaveLength(0);
    expect(counters.calls).toBe(0); // 首 act 前 fail-fast（连策略 decide 都未跑）
  });

  it('createWithPump 存在但 advanceTick 不是函数：同样首 act 前 realtime-pump-missing，不被包成 provider-error', () => {
    const fake = makeFakeRealtimeProvider('fake-bad-pump');
    const counters = { calls: 0 };
    const policy = pluginWithStrategy('fake-bad-pump', [{ kind: 'go' }], counters);
    const plugin: PlaytestGamePlugin = {
      id: 'fake-bad-pump',
      create: () => fake.provider,
      createWithPump: (() => ({ provider: fake.provider, advanceTick: 123 })) as unknown as NonNullable<PlaytestGamePlugin['createWithPump']>,
    };
    const deps = buildDeps(plugin, policy);
    try {
      runEvaluation({ game: 'fake-bad-pump', seed: 7, policy: policy.id, maxSteps: 5 }, deps);
      expect.unreachable('应当抛 realtime-pump-missing');
    } catch (error) {
      expect(error).toBeInstanceOf(PlaytestError);
      expect((error as PlaytestError).code).toBe('realtime-pump-missing');
    }
    expect(fake.actCalls).toHaveLength(0);
    expect(counters.calls).toBe(0);
  });

  it('realtime 每轮 decision（null / rejected / accepted）后各推恰好 1 tick；frame 为决策时 snapshot.frame', () => {
    const fake = makeFakeRealtimeProvider('fake-mix', ['bad']);
    let pumpCalls = 0;
    const counters = { calls: 0 };
    const decisions: (EnsoAction | null)[] = [null, { kind: 'bad' }, { kind: 'go' }];
    const policy = pluginWithStrategy('fake-mix', decisions, counters);
    const deps = buildDeps({
      id: 'fake-mix',
      create: () => {
        throw new Error('realtime 有 createWithPump 时不应调用 create');
      },
      createWithPump: () => ({
        provider: fake.provider,
        advanceTick: (count: number) => {
          expect(count).toBe(1);
          for (let i = 0; i < count; i += 1) fake.advanceOneTick();
          pumpCalls += 1;
        },
      }),
    }, policy);
    const record = runEvaluation({ game: 'fake-mix', seed: 7, policy: policy.id, maxSteps: 6 }, deps);
    expect(record.decisions).toBe(6);
    expect(record.abstains).toBe(2);
    expect(record.rejected).toBe(2);
    expect(record.accepted).toBe(2);
    expect(pumpCalls).toBe(6);
    expect(record.finalFrame).toBe(6);
    expect(record.actions.map((action) => [action.frame, action.kind])).toEqual([
      [1, 'rejected'],
      [2, 'accepted'],
      [4, 'rejected'],
      [5, 'accepted'],
    ]);
    expect(record.score).toBe(6);
  });

  it('turn-based 仍走 create + reset 旧路且不推泵', () => {
    const fake = makeFakeRealtimeProvider('fake-turn');
    const turnProvider: EnsoProvider = {
      ...fake.provider,
      describe: () => ({ ...fake.provider.describe(), timeModel: 'turn-based' as const }),
    };
    let createCalls = 0;
    let resetCalls = 0;
    let advanceCalls = 0;
    const counters = { calls: 0 };
    const policy = pluginWithStrategy('fake-turn', [{ kind: 'go' }], counters);
    const deps = buildDeps({
      id: 'fake-turn',
      create: () => {
        createCalls += 1;
        return {
          ...turnProvider,
          reset: (opts?: { seed?: number }) => { resetCalls += 1; turnProvider.reset(opts ?? {}); },
        };
      },
      createWithPump: () => ({
        provider: turnProvider,
        advanceTick: () => { advanceCalls += 1; },
      }),
    }, policy);
    // 情形 1：只给 create 的旧 turn-based 插件（不传 createWithPump）
    const legacyDeps = buildDeps({
      id: 'fake-turn',
      create: () => {
        createCalls += 1;
        return turnProvider;
      },
    }, policy);
    const record = runEvaluation({ game: 'fake-turn', seed: 7, policy: policy.id, maxSteps: 3 }, legacyDeps);
    expect(createCalls).toBe(1);
    expect(record.decisions).toBe(3);
    expect(record.finalFrame).toBe(0);

    // 情形 2：即便插件带 createWithPump，turn-based 也绝不调 advanceTick
    const record2 = runEvaluation({ game: 'fake-turn', seed: 7, policy: policy.id, maxSteps: 3 }, deps);
    expect(record2.finalFrame).toBe(0);
    expect(advanceCalls).toBe(0);
    expect(resetCalls).toBe(0); // 走了 createWithPump 供给的实例
  });

  it('官方 December realtime Provider + RunLoop 泵：act 后未泵 snapshot 不变，泵后恰好 1 帧；runEvaluation 正常跑', () => {
    const stepSeconds = PHYSICS_DT;
    const engine = new GameEngine(testLevel(), 7, { fixedDt: stepSeconds });
    const provider = new DecemberEnsoProvider(engine, { stepSeconds, seed: 7 });
    const loop = new RunLoop({ step: () => { engine.step(); } }, { tickRate: 1 / stepSeconds });

    const initial = provider.snapshot();
    expect(provider.act({ kind: 'right' }).ok).toBe(true);
    // W-238：act 不推时钟、不改世界状态；`state.input` 是输入态投影，受理当刻就反映未消费的持续键
    const world = (snapshot: typeof initial): Record<string, unknown> => {
      const { input: _input, ...rest } = snapshot.state;
      return rest;
    };
    expect(world(provider.snapshot())).toEqual(world(initial));
    expect(provider.snapshot().state['input']).toEqual({
      held: ['right'],
      move: { x: 0, y: 0 },
      look: { x: 0, y: 0 },
    });
    expect(provider.snapshot().frame).toBe(initial.frame);
    loop.stepOnce();
    expect(provider.snapshot().frame).toBe(initial.frame + 1);

    // 重新用 runEvaluation + 官方 December createWithPump 跑完整评测
    const gamePlugin: PlaytestGamePlugin = {
      id: 'december',
      create: (seed) => {
        const eng = new GameEngine(testLevel(), seed, { fixedDt: stepSeconds });
        return new DecemberEnsoProvider(eng, { stepSeconds, seed });
      },
      createWithPump: (seed) => {
        const eng = new GameEngine(testLevel(), seed, { fixedDt: stepSeconds });
        const prov = new DecemberEnsoProvider(eng, { stepSeconds, seed });
        const lp = new RunLoop({ step: () => { eng.step(); } }, { tickRate: 1 / stepSeconds });
        return {
          provider: prov,
          advanceTick: (count: number) => {
            for (let i = 0; i < count; i += 1) lp.stepOnce();
          },
        };
      },
    };
    const policy = pluginWithStrategy('december', [{ kind: 'right' }, null], { calls: 0 });
    const record = runEvaluation(
      { game: 'december', seed: 7, policy: policy.id, maxSteps: 60 },
      buildDeps(gamePlugin, policy),
    );
    expect(['won', 'lost', 'budget-exhausted']).toContain(record.outcome);
    expect(record.finalFrame).toBeGreaterThan(0);
    expect(record.decisions).toBe(record.abstains + record.accepted + record.rejected);
    const acceptedFrames = record.actions.filter((a) => a.kind === 'accepted').map((a) => a.frame);
    expect(acceptedFrames.length).toBeGreaterThan(0);
    expect(new Set(acceptedFrames).size).toBeGreaterThan(1); // 不只恒 0
  });
});
