import { describe, expect, it } from 'vitest';
import type { EnsoAction } from '@mildwinter/enso';
import {
  GameRegistry,
  PlayerContractError,
  PlaytestError,
  StrategyRegistry,
  runEvaluation,
  type PlayerObservation,
  type PlayerStrategyPlugin,
} from '../src/index.js';
import { FakeProvider, type FakeProviderOptions } from './support/fake-provider.js';

function plugin(
  id: string,
  decide: (observation: PlayerObservation) => EnsoAction | null,
  games: readonly string[] = ['fake'],
  reset?: () => void,
): PlayerStrategyPlugin {
  return {
    id,
    compatibleGames: [...games],
    create() {
      return {
        id,
        compatibleGames: [...games],
        ...(reset === undefined ? {} : { reset }),
        decide,
      };
    },
  };
}

function setup(opts: FakeProviderOptions, policy: PlayerStrategyPlugin, gameId = 'fake') {
  let created: FakeProvider | null = null;
  const games = new GameRegistry();
  games.register({ id: gameId, create: () => { created = new FakeProvider(opts); return created; } });
  const strategies = new StrategyRegistry();
  strategies.register(policy);
  return {
    games,
    strategies,
    provider: (): FakeProvider => {
      if (!created) throw new Error('provider 未创建');
      return created;
    },
  };
}

const config = (overrides: Partial<{ game: string; seed: number; policy: string; maxSteps: number }> = {}) => ({
  game: 'fake',
  seed: 7,
  policy: 'p',
  maxSteps: 10,
  ...overrides,
});

function codeOfPlaytest(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PlaytestError ? error.code : undefined;
  }
  return undefined;
}

function codeOfContract(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PlayerContractError ? error.code : undefined;
  }
  return undefined;
}

describe('W-170 runner · 终局/预算/拒绝', () => {
  it('到终局：3 步 won，不再询问策略', () => {
    const deps = setup({ winAfterActs: 3 }, plugin('p', () => ({ kind: 'step' })));
    const record = runEvaluation(config({ maxSteps: 10 }), deps);
    expect(record.outcome).toBe('won');
    expect(record.decisions).toBe(3);
    expect(record.finalFrame).toBe(3);
    expect(record.accepted).toBe(3);
    expect(record.actions).toHaveLength(3);
    expect(record.terminalSnapshot.status.phase).toBe('won');
    expect(record.actions[0]).toMatchObject({ frame: 0, sourceId: 'policy:p', kind: 'accepted' });
  });

  it('lost 终局：outcome/reason 原样记录', () => {
    const deps = setup({ loseAfterActs: 2 }, plugin('p', () => ({ kind: 'step' })));
    const record = runEvaluation(config({ maxSteps: 10 }), deps);
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('fake-lost');
    expect(record.decisions).toBe(2);
    expect(record.terminalSnapshot.status.phase).toBe('lost');
  });

  it('lastResult 回传：下一轮能看到上一轮 act 的拒绝结果', () => {
    let captured: PlayerObservation | null = null;
    const deps = setup({}, plugin('p', (observation) => {
      if (observation.step === 0) return { kind: 'boom' };
      captured = observation;
      return null;
    }));
    runEvaluation(config({ maxSteps: 2 }), deps);
    expect(captured).not.toBeNull();
    const lastResult = (captured as unknown as PlayerObservation).lastResult;
    expect(lastResult).toMatchObject({ ok: false, rejected: 'unknown-kind' });
  });

  it('超预算 → budget-exhausted（wait 持续走出 maxSteps 后停止，不死循环）', () => {
    const deps = setup({}, plugin('p', (obs) => obs.actions.find((a) => a.kind === 'wait') ?? null));
    const record = runEvaluation(config({ maxSteps: 5 }), deps);
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.decisions).toBe(5);
    expect(record.accepted).toBe(5);
    expect(record.abstains).toBe(0);
  });

  it('拒绝结果被记录（rejected + reason + 计数）', () => {
    const deps = setup({}, plugin('p', () => ({ kind: 'boom' })));
    const record = runEvaluation(config({ maxSteps: 3 }), deps);
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.decisions).toBe(3);
    expect(record.rejected).toBe(3);
    expect(record.rejectedReasons).toEqual({ 'unknown-kind': 3 });
    expect(record.actions.every((a) => a.kind === 'rejected' && a.reason === 'unknown-kind')).toBe(true);
  });

  it('策略返回 null：不调用 act，计弃权，预算仍收敛', () => {
    const deps = setup({}, plugin('p', () => null));
    const record = runEvaluation(config({ maxSteps: 4 }), deps);
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.decisions).toBe(4);
    expect(record.abstains).toBe(4);
    expect(record.actions).toHaveLength(0);
    expect(deps.provider().calls).not.toContain('act');
  });

  it('paused → 默认 fail-fast（PlaytestError.paused-phase）', () => {
    const deps = setup({ paused: true }, plugin('p', () => ({ kind: 'wait' })));
    expect(codeOfPlaytest(() => runEvaluation(config(), deps))).toBe('paused-phase');
  });

  it('maxSteps=0 → invalid-run-config（reset 前失败）', () => {
    const deps = setup({}, plugin('p', () => ({ kind: 'wait' })));
    expect(codeOfPlaytest(() => runEvaluation(config({ maxSteps: 0 }), deps))).toBe('invalid-run-config');
  });

  it('provider act 抛错 → provider-error（不映射为 lost）', () => {
    const deps = setup({ throwOnAct: true }, plugin('p', () => ({ kind: 'step' })));
    expect(codeOfPlaytest(() => runEvaluation(config(), deps))).toBe('provider-error');
  });
});

describe('W-170 runner · 合同错误', () => {
  it('非法 decision → invalid-strategy-decision', () => {
    const deps = setup({}, plugin('p', () => ({}) as never));
    expect(codeOfContract(() => runEvaluation(config(), deps))).toBe('invalid-strategy-decision');
  });

  it('策略 decide 抛错 → strategy-error（保留 cause）', () => {
    const deps = setup({}, plugin('p', () => { throw new Error('decide boom'); }));
    try {
      runEvaluation(config(), deps);
      expect.unreachable('应抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(PlayerContractError);
      expect((error as PlayerContractError).code).toBe('strategy-error');
      expect(((error as PlayerContractError).cause as Error).message).toBe('decide boom');
    }
  });

  it('策略 reset 抛错 → strategy-error', () => {
    const deps = setup({}, plugin('p', () => ({ kind: 'wait' }), ['fake'], () => { throw new Error('reset boom'); }));
    expect(codeOfContract(() => runEvaluation(config(), deps))).toBe('strategy-error');
  });

  it('未知策略 → unknown-policy', () => {
    const deps = setup({}, plugin('p', () => ({ kind: 'wait' })));
    expect(codeOfContract(() => runEvaluation(config({ policy: 'nope' }), deps))).toBe('unknown-policy');
  });
});

describe('W-170 runner · 注册/描述符/纯观测', () => {
  it('未知游戏 → unknown-game；重复游戏 → duplicate-game-id', () => {
    const games = new GameRegistry();
    expect(codeOfPlaytest(() => games.get('nope'))).toBe('unknown-game');
    games.register({ id: 'x', create: () => new FakeProvider() });
    expect(codeOfPlaytest(() => games.register({ id: 'x', create: () => new FakeProvider() }))).toBe('duplicate-game-id');
  });

  it('registry id 与 descriptor.id 不一致 → game-descriptor-mismatch', () => {
    const deps = setup({}, plugin('p', () => ({ kind: 'wait' }), ['fake']), 'alias');
    expect(codeOfPlaytest(() => runEvaluation(config({ game: 'alias' }), deps))).toBe('game-descriptor-mismatch');
  });

  it('observation 只有五字段、深冻结、无 provider/seed', () => {
    let captured: PlayerObservation | null = null;
    const deps = setup({}, plugin('p', (observation) => { captured = observation; return null; }));
    runEvaluation(config({ maxSteps: 1 }), deps);
    expect(captured).not.toBeNull();
    const observation = captured as unknown as PlayerObservation;
    expect(Object.keys(observation).sort()).toEqual(['actions', 'descriptor', 'lastResult', 'snapshot', 'step']);
    expect(Object.isFrozen(observation.snapshot)).toBe(true);
    expect(Object.isFrozen(observation.snapshot.state)).toBe(true);
    expect(Object.isFrozen(observation.actions)).toBe(true);
    expect('provider' in observation).toBe(false);
    expect('seed' in observation).toBe(false);
    expect(observation.lastResult).toBeNull();
  });

  it('仅调用五个公开方法（provider.calls）', () => {
    const deps = setup({ winAfterActs: 2 }, plugin('p', () => ({ kind: 'step' })));
    runEvaluation(config(), deps);
    const allowed = new Set(['describe', 'snapshot', 'actions', 'act', 'reset']);
    expect(new Set(deps.provider().calls).size).toBeGreaterThan(0);
    expect([...new Set(deps.provider().calls)].every((call) => allowed.has(call))).toBe(true);
    expect(deps.provider().calls).toContain('reset');
    expect(deps.provider().calls).toContain('describe');
    expect(deps.provider().calls).toContain('actions');
    expect(deps.provider().calls).toContain('act');
  });

  it('同 seed 同策略 → recordHash/序列化一致', () => {
    const deps = setup({ winAfterActs: 3 }, plugin('p', () => ({ kind: 'step' })));
    const a = runEvaluation(config(), deps);
    const b = runEvaluation(config(), deps);
    expect(a.recordHash).toBe(b.recordHash);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('score 只在 state.score 为有限数时记录', () => {
    const deps = setup({ winAfterActs: 1, score: 42 }, plugin('p', () => ({ kind: 'step' })));
    const record = runEvaluation(config(), deps);
    expect(record.score).toBe(42);
  });
});
