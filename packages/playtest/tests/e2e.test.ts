import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EnsoAction } from '@mildwinter/enso';
import { RunLoop } from '@mildwinter/runtime';
import {
  GameRegistry,
  StrategyRegistry,
  randomPolicy,
  referenceFrostDash,
  referenceFrostLane,
  runEvaluation,
  serializeRunRecord,
  waitPolicy,
  type PlayerStrategyPlugin,
} from '../src/index.js';
import { createFrostProvider } from '../../../fixtures/frost-dash/src/provider.js';
import { createGameRuntime as createNovemberTemplateRuntime } from '../../../templates/engine/november-provider/src/runtime.js';
import { GameEngine } from '../../december/src/engine/core.js';
import { DecemberEnsoProvider } from '../../december/src/enso/index.js';
import { PHYSICS_DT } from '../../december/src/types.js';
import { testLevel } from '../../december/tests/fixtures.js';

function createDecemberWithPump(seed: number) {
  const stepSeconds = PHYSICS_DT;
  const engine = new GameEngine(testLevel(), seed, { fixedDt: stepSeconds });
  const provider = new DecemberEnsoProvider(engine, { stepSeconds, seed });
  const loop = new RunLoop({ step: () => { engine.step(); } }, { tickRate: 1 / stepSeconds });
  return {
    provider,
    advanceTick: (count: number): void => {
      for (let i = 0; i < count; i += 1) loop.stepOnce();
    },
  };
}

function makeDeps(extra: readonly PlayerStrategyPlugin[] = []) {
  const games = new GameRegistry();
  games.register({ id: 'frost-dash', create: (seed) => createFrostProvider(seed) });
  games.register({
    id: 'december',
    create: (seed) => {
      const stepSeconds = PHYSICS_DT;
      const engine = new GameEngine(testLevel(), seed, { fixedDt: stepSeconds });
      return new DecemberEnsoProvider(engine, { stepSeconds, seed });
    },
    createWithPump: createDecemberWithPump,
  });

  const strategies = new StrategyRegistry();
  strategies.register(referenceFrostDash);
  strategies.register(referenceFrostLane);
  strategies.register(waitPolicy);
  strategies.register(randomPolicy);
  for (const plugin of extra) strategies.register(plugin);
  return { games, strategies };
}

const config = (game: string, policy: string, maxSteps: number, seed = 7) => ({ game, seed, policy, maxSteps });

describe('W-170 e2e · 真实游戏池（只经 ENSO 五方法）', () => {
  it('frost-dash 参考策略 → won，动作日志/06 旁侧记录完整（turn-based 旧路不变）', () => {
    const record = runEvaluation(config('frost-dash', 'reference-frost-dash', 500), makeDeps());
    expect(record.outcome).toBe('won');
    expect(record.decisions).toBeGreaterThan(0);
    expect(record.accepted).toBeGreaterThan(0);
    expect(record.rejected).toBe(0);
    expect(record.terminalSnapshot.status.phase).toBe('won');
    expect(record.initialSnapshot.status.phase).toBe('playing');
    expect(record.actions.length).toBe(record.accepted);
    expect(record.actions[0]).toMatchObject({
      frame: 0,
      sourceId: 'policy:reference-frost-dash',
      kind: 'accepted',
    });
    expect(record.replay.kind).toBe('06-action-record-log');
    expect(record.replay.missing).toContain('prngAlgorithmVersion');
    expect(record.replay.missing).toContain('finalSnapshotChecksum');
    expect(record.score).toBeNull();
  });

  it('november 官方模板 runtime 经 createWithPump 泵随决策推进 frame（游戏样例用例已随包迁入 AIGames）', () => {
    const games = new GameRegistry();
    games.register({
      id: 'november',
      create: (seed) => createNovemberTemplateRuntime({ seed }).provider,
      createWithPump: (seed) => {
        const rt = createNovemberTemplateRuntime({ seed });
        return { provider: rt.provider, advanceTick: (count: number) => { for (let i = 0; i < count; i += 1) rt.loop.stepOnce(); } };
      },
    });
    const stepPolicy: PlayerStrategyPlugin = {
      id: 'nov-first-action',
      compatibleGames: ['november'],
      create() {
        return {
          id: 'nov-first-action',
          compatibleGames: ['november'],
          decide: (obs) => obs.actions.length > 0 ? { kind: obs.actions[0]!.kind } : null,
        };
      },
    };
    const strategies = new StrategyRegistry();
    strategies.register(stepPolicy);
    const record = runEvaluation({ game: 'november', seed: 7, policy: 'nov-first-action', maxSteps: 40 }, { games, strategies });
    expect(['won', 'lost', 'budget-exhausted']).toContain(record.outcome);
    expect(record.finalFrame).toBeGreaterThan(0);
  });

  it('december 官方 realtime Provider + RunLoop 泵经 createWithPump → frame 随决策推进', () => {
    let createCalls = 0;
    const games = new GameRegistry();
    games.register({
      id: 'december',
      create: () => {
        createCalls += 1;
        throw new Error('realtime 不应走 create');
      },
      createWithPump: createDecemberWithPump,
    });
    const move: PlayerStrategyPlugin = {
      id: 'dec-move-right',
      compatibleGames: ['december'],
      create() {
        return {
          id: 'dec-move-right',
          compatibleGames: ['december'],
          decide: (): EnsoAction => ({ kind: 'right' }),
        };
      },
    };
    const strategies = new StrategyRegistry();
    strategies.register(move);
    const record = runEvaluation({ game: 'december', seed: 7, policy: 'dec-move-right', maxSteps: 90 }, { games, strategies });
    expect(createCalls).toBe(0);
    expect(record.descriptor.timeModel).toBe('realtime');
    expect(['won', 'lost', 'budget-exhausted']).toContain(record.outcome);
    expect(record.finalFrame).toBeGreaterThan(0);
    const acceptedFrames = record.actions.filter((action) => action.kind === 'accepted').map((action) => action.frame);
    expect(acceptedFrames.length).toBeGreaterThan(1);
    expect(new Set(acceptedFrames).size).toBeGreaterThan(1);
  });

  it('同 seed 同策略同配置 → recordHash/序列化一致', () => {
    const a = runEvaluation(config('frost-dash', 'reference-frost-dash', 500), makeDeps());
    const b = runEvaluation(config('frost-dash', 'reference-frost-dash', 500), makeDeps());
    expect(a.recordHash).toBe(b.recordHash);
    expect(serializeRunRecord(a)).toBe(serializeRunRecord(b));
  });

  it('弱基线 wait + 小预算 → budget-exhausted（不死循环）', () => {
    const record = runEvaluation(config('frost-dash', 'wait', 7), makeDeps());
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.decisions).toBe(7);
    expect(record.accepted).toBe(7);
  });

  it('协议拒绝被记录（未知 kind → rejected/unknown-kind）', () => {
    const reject: PlayerStrategyPlugin = {
      id: 'reject',
      compatibleGames: ['frost-dash'],
      create() {
        return {
          id: 'reject',
          compatibleGames: ['frost-dash'],
          decide: (): EnsoAction => ({ kind: 'teleport' }),
        };
      },
    };
    const record = runEvaluation(config('frost-dash', 'reject', 3), makeDeps([reject]));
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.rejected).toBe(3);
    expect(record.rejectedReasons).toEqual({ 'unknown-kind': 3 });
    expect(record.actions.every((action) => action.kind === 'rejected' && action.reason === 'unknown-kind')).toBe(true);
  });

  it('random 弱策略同样可复算（同配置两次 hash 相同）', () => {
    const a = runEvaluation(config('frost-dash', 'random', 20), makeDeps());
    const b = runEvaluation(config('frost-dash', 'random', 20), makeDeps());
    expect(a.recordHash).toBe(b.recordHash);
  });

  it('通用 runner/注册表无按游戏名分支；内置策略只 import 公开类型（静态检查）', () => {
    const runner = readFileSync(new URL('../src/runner.ts', import.meta.url), 'utf8');
    const registry = readFileSync(new URL('../src/registry.ts', import.meta.url), 'utf8');
    for (const source of [runner, registry]) {
      expect(source).not.toContain('frost-dash');
      expect(source).not.toContain('frost-lane');
      expect(source).not.toContain('november-control');
    }
    const policyDir = new URL('../src/policies/', import.meta.url);
    for (const name of ['reference-frost-dash.ts', 'reference-frost-lane.ts', 'wait.ts', 'random.ts']) {
      const source = readFileSync(new URL(name, policyDir), 'utf8');
      expect(source).not.toContain('@mildwinter/november');
      expect(source).not.toContain('@mildwinter/december');
      expect(source).not.toContain('guardProvider');
      expect(source).not.toContain('validateProvider');
      expect(source).not.toContain('provider.');
    }
  });
});
