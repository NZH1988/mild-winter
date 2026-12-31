import { describe, expect, it } from 'vitest';
import type { EnsoAction } from '@mildwinter/enso';
import {
  GameRegistry,
  StrategyRegistry,
  runEvaluation,
  type PlayerObservation,
  type PlayerStrategyPlugin,
} from '../../playtest/src/index.js';
import { MATCH3_PROVIDER_ID, createMatch3Provider, type Match3Config } from '../src/index.js';

const policy: PlayerStrategyPlugin = {
  id: 'w295-first-swap',
  compatibleGames: [MATCH3_PROVIDER_ID],
  description: '确定性策略：取当前 actions() 首项（无则弃权）。',
  create: () => ({
    id: 'w295-first-swap',
    compatibleGames: [MATCH3_PROVIDER_ID],
    decide: (observation: PlayerObservation): EnsoAction | null => observation.actions[0] ?? null,
  }),
};

const runWith = (config: Match3Config, maxSteps: number) => {
  const games = new GameRegistry();
  games.register({
    id: MATCH3_PROVIDER_ID,
    create: (seed: number) => createMatch3Provider(config, seed),
  });
  const strategies = new StrategyRegistry();
  strategies.register(policy);
  return runEvaluation(
    { game: MATCH3_PROVIDER_ID, seed: config.seed, policy: policy.id, maxSteps },
    { games, strategies },
  );
};

describe('W-295 playtest 真接入（不改 playtest 任何文件）', () => {
  it('won：经真实 runEvaluation 走 create(seed) 路径，accepted 与 finalFrame 对齐，终局不与预算混', () => {
    const record = runWith(
      { width: 6, height: 6, gemTypes: 4, targetScore: 1, maxMoves: 50, maxShuffles: 2, levelId: 2, difficulty: 'easy', seed: 11 },
      10,
    );
    expect(record.outcome).toBe('won');
    expect(record.outcome).not.toBe('budget-exhausted');
    expect(record.accepted).toBeGreaterThan(0);
    expect(record.finalFrame).toBe(record.accepted);
    expect(record.terminalSnapshot?.status.phase).toBe('won');
    expect(record.config.seed).toBe(11);
  });

  it('lost/moves-exhausted：maxMoves=1 步尽即终局，finalFrame=accepted=1，不混 budget', () => {
    const record = runWith(
      { width: 6, height: 6, gemTypes: 4, targetScore: 1_000_000_000, maxMoves: 1, maxShuffles: 2, levelId: 3, difficulty: 'easy', seed: 12 },
      10,
    );
    expect(record.outcome).toBe('lost');
    expect(record.terminalSnapshot?.status.phase).toBe('lost');
    expect(record.terminalSnapshot?.status.reason).toBe('moves-exhausted');
    expect(record.accepted).toBe(1);
    expect(record.finalFrame).toBe(record.accepted);
  });

  it('lost/deadlock：无合法交换且洗牌额度 0 的棋盘开局即终局', () => {
    const record = runWith(
      { width: 1, height: 3, gemTypes: 3, targetScore: 100, maxMoves: 10, maxShuffles: 0, levelId: 4, difficulty: 'easy', seed: 13 },
      5,
    );
    expect(record.outcome).toBe('lost');
    expect(record.terminalSnapshot?.status.reason).toBe('deadlock');
    expect(record.finalFrame).toBe(record.accepted);
  });
});
