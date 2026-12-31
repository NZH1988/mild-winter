import { describe, expect, it } from 'vitest';
import {
  applyAction,
  computeHint,
  createInitialState,
  type Match3Config,
  type Match3State,
} from '../src/index.js';
import { GOLDEN_MATCH3_VECTOR } from './support/w294-golden.js';

interface GoldenStep {
  readonly board: number[][];
  readonly score: number;
  readonly moves: number;
  readonly shufflesUsed: number;
  readonly rngState: number;
  readonly phase: Match3State['phase'];
  readonly reason?: Match3State['reason'];
}

const snapshot = (state: Match3State): GoldenStep => ({
  board: state.board,
  score: state.score,
  moves: state.moves,
  shufflesUsed: state.shufflesUsed,
  rngState: state.rngState,
  phase: state.phase,
  ...(state.reason === undefined ? {} : { reason: state.reason }),
});

const GOLDEN_CONFIG: Match3Config = {
  width: 6,
  height: 6,
  gemTypes: 4,
  targetScore: 12000,
  maxMoves: 25,
  maxShuffles: 2,
  levelId: 9,
  difficulty: 'medium',
  seed: 12345,
  obstacles: [
    { x: 1, y: 1, type: 'ice', hp: 2 },
    { x: 4, y: 4, type: 'stone', hp: 1 },
  ],
};

describe('W-294 金值向量（新内核自有口径，固定 seed × 配置 × 贪心脚本）', () => {
  it('初始态与逐决策点 board/score/moves/shufflesUsed/rngState/phase/reason 逐字段一致', () => {
    let state = createInitialState(GOLDEN_CONFIG);
    const steps: GoldenStep[] = [snapshot(state)];
    for (let step = 0; step < GOLDEN_MATCH3_VECTOR.steps.length - 1; step += 1) {
      const hint = computeHint(state);
      expect(hint, `step ${step + 1} 应有提示`).not.toBeNull();
      if (hint === null) break;
      const result = applyAction(state, hint);
      expect(result.ok).toBe(true);
      if (!result.ok) break;
      state = result.state;
      steps.push(snapshot(state));
    }
    expect(steps).toEqual(GOLDEN_MATCH3_VECTOR.steps);
  });
});
