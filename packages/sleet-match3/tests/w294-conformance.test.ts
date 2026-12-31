import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  applyAction,
  computeHint,
  createInitialState,
  enumerateSwaps,
  findMatches,
  findValidSwaps,
  isSteadyState,
  legalSwapCount,
  matchScore,
  randomForState,
  resolveBoard,
  swapBoard,
  swapGain,
  DEFAULT_SCORING,
  type Match3Config,
  type Match3State,
} from '../src/index.js';
import { LEGACY_PARITY_FIXTURES } from './support/legacy-parity-fixtures.js';

const bytes = (value: unknown): string => stableStringify(value);

const configForSeed = (seed: number): Match3Config => ({
  width: 8,
  height: 8,
  gemTypes: 5,
  targetScore: 6000,
  maxMoves: 30,
  maxShuffles: 2,
  levelId: 1,
  difficulty: 'easy',
  seed,
});

const greedyRun = (seed: number, maxSteps = 60): {
  readonly initialValidSwaps: number;
  readonly final: Match3State;
  readonly steps: number;
  readonly maxGain: number;
  readonly cascadeSeen: number;
} => {
  let state = createInitialState(configForSeed(seed));
  const initialValidSwaps = legalSwapCount(state);
  let steps = 0;
  let maxGain = 0;
  let cascadeSeen = 0;
  while (state.phase === 'playing' && steps < maxSteps) {
    const hint = computeHint(state);
    if (hint === null) break;
    const trial = resolveBoard(
      swapBoard(state.board, { x: hint.params.fromX, y: hint.params.fromY }, {
        x: hint.params.toX,
        y: hint.params.toY,
      }),
      state.obstacles,
      state.gemTypes,
      state.scoring,
      randomForState(state),
    );
    cascadeSeen = Math.max(cascadeSeen, trial.cascades);
    maxGain = Math.max(maxGain, trial.gained);
    const result = applyAction(state, hint);
    expect(result.ok).toBe(true);
    if (!result.ok) break;
    state = result.state;
    expect(isSteadyState(state), `seed=${seed} step=${steps}`).toBe(true);
    steps += 1;
  }
  return { initialValidSwaps, final: state, steps, maxGain, cascadeSeen };
};

describe('W-294 conformance · 旧仓 RNG-free 规则精确对拍', () => {
  it('findMatches：cells/type/isLine/isCross/isT/is5 与旧仓逐项一致（4 个固定盘）', () => {
    for (const [name, board] of Object.entries(LEGACY_PARITY_FIXTURES.boards)) {
      const matches = findMatches(board.rows).map((match) => ({
        type: match.type,
        cells: match.cells,
        isLine: match.isLine,
        isCross: match.isCross,
        isT: match.isT,
        is5: match.is5,
      }));
      expect(matches, name).toEqual(board.matches);
    }
  });

  it('合法交换集合与顺序逐项一致（含 canonical 方向：先右后下）', () => {
    for (const [name, board] of Object.entries(LEGACY_PARITY_FIXTURES.boards)) {
      expect(findValidSwaps(board.rows), name).toEqual(board.validSwaps);
    }
  });

  it('提示收益 bestSwap：from/to/gain 一致（tie-break＝枚举序首个）', () => {
    for (const [name, board] of Object.entries(LEGACY_PARITY_FIXTURES.boards)) {
      const swaps = findValidSwaps(board.rows);
      let best: { from: { x: number; y: number }; to: { x: number; y: number }; gain: number } | null = null;
      for (const pair of swaps) {
        const gain = swapGain(board.rows, pair.from, pair.to, DEFAULT_SCORING);
        if (best === null || gain > best.gain) best = { from: pair.from, to: pair.to, gain };
      }
      expect(best, name).toEqual(board.bestSwap);
    }
  });

  it('计分公式 matchScore：长度×级联全表一致', () => {
    for (const [key, expected] of Object.entries(LEGACY_PARITY_FIXTURES.scores)) {
      const [lengthText, cascadeText] = key.split('x');
      expect(matchScore(Number(lengthText), Number(cascadeText), DEFAULT_SCORING), key).toBe(expected);
    }
  });

  it('首级消除顺序（cleared 前缀）与旧仓一致（RNG-free 部分）', () => {
    for (const [name, board] of Object.entries(LEGACY_PARITY_FIXTURES.boards)) {
      const random = randomForState(createInitialState(configForSeed(1)));
      const outcome = resolveBoard(board.rows, [], 5, DEFAULT_SCORING, random);
      const count = board.firstCascadeCleared.length;
      expect(outcome.cleared.slice(0, count), name).toEqual(board.firstCascadeCleared);
    }
  });
});

describe('W-294 conformance · 全流程结构/分布等价（旧仓 metrics 对照）', () => {
  it('seeds 1..20 贪心：全部稳态、初始有合法交换、全部落终局；胜率与旧仓同类', () => {
    const runs = Array.from({ length: 20 }, (_, index) => greedyRun(index + 1));
    for (const run of runs) {
      expect(run.initialValidSwaps).toBeGreaterThan(0);
      expect(run.final.phase).not.toBe('playing');
      expect(run.final.reason === 'moves-exhausted' || run.final.reason === 'target-score' || run.final.reason === 'deadlock')
        .toBe(true);
    }
    const won = runs.filter((run) => run.final.phase === 'won').length;
    // 旧仓同配置 greedy 20/20 won（fixture.metrics）；新内核位流不同，按「同类分布」断言 ≥15/20。
    const legacyWon = Object.values(LEGACY_PARITY_FIXTURES.metrics).filter((m) => m.status === 'won').length;
    expect(legacyWon).toBe(20);
    expect(won).toBeGreaterThanOrEqual(15);
    // 旧仓首盘合法交换 10..25；新内核同规模棋盘应落在同类量级（不逐值比较）
    const legacyMin = Math.min(...Object.values(LEGACY_PARITY_FIXTURES.metrics).map((m) => m.initialValidSwaps));
    expect(legacyMin).toBeGreaterThanOrEqual(10);
    expect(Math.min(...runs.map((run) => run.initialValidSwaps))).toBeGreaterThanOrEqual(1);
    expect(Math.max(...runs.map((run) => run.initialValidSwaps))).toBeLessThanOrEqual(64);
  });

  it('消除连锁新形态：存在至少一次 ≥2 级级联（跨 seeds）', () => {
    const maxCascade = Math.max(...Array.from({ length: 20 }, (_, index) => greedyRun(index + 1).cascadeSeen));
    expect(maxCascade).toBeGreaterThanOrEqual(2);
  });
});

describe('W-294 conformance · 04 §4.1 四项判据自证', () => {
  it('① 状态完整：真值/RNG/配置全在 state，纯 JSON 往返稳定', () => {
    const state = createInitialState(configForSeed(3));
    const required = [
      'board', 'obstacles', 'score', 'moves', 'maxMoves', 'targetScore', 'levelId', 'difficulty',
      'width', 'height', 'gemTypes', 'shufflesUsed', 'maxShuffles', 'maxShuffleAttempts',
      'cellRefillGuards', 'scoring', 'seed', 'rngState', 'phase',
    ];
    for (const key of required) expect(Object.keys(state), key).toContain(key);
    expect(bytes(JSON.parse(JSON.stringify(state)) as Match3State)).toBe(bytes(state));
    // 续跑仅凭 state：两次独立 apply 结果一致
    const action = enumerateSwaps(state)[0]!;
    const once = applyAction(state, action);
    const twice = applyAction(JSON.parse(JSON.stringify(state)) as Match3State, action);
    expect(once.ok && twice.ok).toBe(true);
    if (once.ok && twice.ok) expect(bytes(once.state)).toBe(bytes(twice.state));
  });

  it('② 动作可枚举：枚举有限、每项可提交、拒绝分类同源', () => {
    const state = createInitialState(configForSeed(4));
    const actions = enumerateSwaps(state);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.length).toBeLessThanOrEqual(state.width * state.height * 2);
    for (const action of actions) expect(applyAction(state, action).ok).toBe(true);
  });

  it('③ 确定复现：同 seed 同脚本逐字节一致（含 RNG 与终局）', () => {
    const run = (): string => {
      let state = createInitialState(configForSeed(5));
      for (let step = 0; step < 5; step += 1) {
        const hint = computeHint(state);
        if (hint === null) break;
        const result = applyAction(state, hint);
        expect(result.ok).toBe(true);
        if (result.ok) state = result.state;
      }
      return bytes(state);
    };
    expect(run()).toBe(run());
  });

  it('④ 新形态：消除连锁产生多级级联且稳态后无 0（非三物理既有形态）', () => {
    const runs = Array.from({ length: 10 }, (_, index) => greedyRun(index + 1));
    expect(Math.max(...runs.map((run) => run.cascadeSeen))).toBeGreaterThanOrEqual(2);
    for (const run of runs) expect(isSteadyState(run.final)).toBe(true);
  });
});
