import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  DEFAULT_SCORING,
  MAX_SEED,
  applyAction,
  classifySwap,
  computeHint,
  createInitialState,
  enumerateSwaps,
  isSteadyState,
  legalSwapCount,
  randomForState,
  resolveBoard,
  settleState,
  swapBoard,
  swapGain,
  type Match3Config,
  type Match3State,
} from '../src/index.js';

const bytes = (value: unknown): string => stableStringify(value);

const BASE: Match3Config = {
  width: 6,
  height: 6,
  gemTypes: 4,
  targetScore: 5000,
  maxMoves: 20,
  maxShuffles: 2,
  levelId: 1,
  difficulty: 'easy',
  seed: 7,
};

const nearMatchPair = (state: Match3State): { from: { x: number; y: number }; to: { x: number; y: number } } | null => {
  const adjacent: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      if (x + 1 < state.width) adjacent.push({ from: { x, y }, to: { x: x + 1, y } });
      if (y + 1 < state.height) adjacent.push({ from: { x, y }, to: { x, y: y + 1 } });
    }
  }
  const legal = new Set(enumerateSwaps(state).map((action) => {
    const p = action.params;
    return `${p.fromX},${p.fromY}->${p.toX},${p.toY}`;
  }));
  for (const pair of adjacent) {
    const key = `${pair.from.x},${pair.from.y}->${pair.to.x},${pair.to.y}`;
    if (!legal.has(key)) return pair;
  }
  return null;
};

describe('W-294 match3 内核 · 配置与初始状态', () => {
  it('配置校验：非法参数显式抛错（不静默折转）', () => {
    const bad: Partial<Match3Config>[] = [
      { width: 0 },
      { height: 33 },
      { gemTypes: 2 },
      { gemTypes: 9 },
      { seed: -1 },
      { seed: MAX_SEED + 1 },
      { maxShuffleAttempts: 0 },
      { scoring: { cascadeStepMultiplier: -1 } },
    ];
    for (const override of bad) {
      expect(() => createInitialState({ ...BASE, ...override }), JSON.stringify(override)).toThrow();
    }
    expect(() =>
      createInitialState({
        ...BASE,
        obstacles: [
          { x: 1, y: 1, type: 'ice', hp: 1 },
          { x: 1, y: 1, type: 'stone', hp: 1 },
        ],
      }),
    ).toThrow(/重复坐标/);
  });

  it('初始状态：稳态无 0、无匹配、至少一个合法交换、seed 原值保留、rngState 为 uint32', () => {
    const state = createInitialState(BASE);
    expect(state.board).toHaveLength(6);
    expect(state.board.every((row) => row.length === 6)).toBe(true);
    expect(isSteadyState(state)).toBe(true);
    expect(legalSwapCount(state)).toBeGreaterThan(0);
    expect(state.seed).toBe(7);
    expect(Number.isInteger(state.rngState)).toBe(true);
    expect(state.rngState).toBeGreaterThanOrEqual(0);
    expect(state.rngState).toBeLessThanOrEqual(0xffffffff);
    expect(state.phase).toBe('playing');
    expect(state.reason).toBeUndefined();
    expect(state.scoring).toEqual(DEFAULT_SCORING);
  });

  it('同 seed 双跑逐字节一致；大 seed 按 S>>>0 折叠且原始 seed 保留', () => {
    expect(bytes(createInitialState(BASE))).toBe(bytes(createInitialState(BASE)));
    const foldedA = createInitialState({ ...BASE, seed: 7 + 2 ** 32 });
    const foldedB = createInitialState({ ...BASE, seed: 7 });
    expect(foldedA.seed).toBe(7 + 2 ** 32);
    expect(foldedB.seed).toBe(7);
    expect(bytes(foldedA.board)).toBe(bytes(foldedB.board));
    expect(foldedA.rngState).toBe(foldedB.rngState);
  });

  it('obstacles 归一为 (y,x) 行主序且纯 JSON', () => {
    const state = createInitialState({
      ...BASE,
      obstacles: [
        { x: 2, y: 1, type: 'ice', hp: 2 },
        { x: 0, y: 0, type: 'stone', hp: 1 },
        { x: 1, y: 1, type: 'jelly', hp: 1 },
      ],
    });
    expect(state.obstacles.map((o) => `${o.y},${o.x}`)).toEqual(['0,0', '1,1', '1,2']);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});

describe('W-294 内核 · 枚举与分类同源', () => {
  it('枚举出的每个 swap 都被 classify/apply 接受；反向同一交换也接受', () => {
    const state = createInitialState(BASE);
    const actions = enumerateSwaps(state);
    expect(actions.length).toBe(legalSwapCount(state));
    for (const action of actions) {
      expect(classifySwap(state, action), JSON.stringify(action)).toEqual({ accepted: true });
      const reversed = {
        kind: 'swap' as const,
        params: {
          fromX: action.params.toX,
          fromY: action.params.toY,
          toX: action.params.fromX,
          toY: action.params.fromY,
        },
      };
      expect(classifySwap(state, reversed), `reverse ${JSON.stringify(action)}`).toEqual({ accepted: true });
    }
  });

  it('相邻但不成连 → not-available；非相邻/越界/同格/缺键 → invalid-params；未知 kind → unknown-kind', () => {
    const state = createInitialState(BASE);
    const invalid = nearMatchPair(state);
    expect(invalid).not.toBeNull();
    const action = {
      kind: 'swap' as const,
      params: { fromX: invalid!.from.x, fromY: invalid!.from.y, toX: invalid!.to.x, toY: invalid!.to.y },
    };
    expect(classifySwap(state, action)).toEqual({ accepted: false, rejected: 'not-available' });
    expect(classifySwap(state, { kind: 'swap', params: { fromX: 0, fromY: 0, toX: 2, toY: 2 } }))
      .toEqual({ accepted: false, rejected: 'invalid-params' });
    expect(classifySwap(state, { kind: 'swap', params: { fromX: -1, fromY: 0, toX: 0, toY: 0 } }))
      .toEqual({ accepted: false, rejected: 'invalid-params' });
    expect(classifySwap(state, { kind: 'swap', params: { fromX: 0, fromY: 0, toX: 0, toY: 0 } }))
      .toEqual({ accepted: false, rejected: 'invalid-params' });
    expect(classifySwap(state, { kind: 'swap', params: { fromX: 0, fromY: 0 } }))
      .toEqual({ accepted: false, rejected: 'invalid-params' });
    expect(classifySwap(state, { kind: 'teleport', params: {} })).toEqual({ accepted: false, rejected: 'unknown-kind' });
    expect(classifySwap(state, null)).toEqual({ accepted: false, rejected: 'unknown-kind' });
  });

  it('拒绝分支状态与 RNG 逐字节不变（T3 内核侧）', () => {
    const state = createInitialState(BASE);
    const before = bytes(state);
    const invalid = nearMatchPair(state)!;
    const result = applyAction(state, {
      kind: 'swap',
      params: { fromX: invalid.from.x, fromY: invalid.from.y, toX: invalid.to.x, toY: invalid.to.y },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.rejected).toBe('not-available');
    expect(bytes(result.state)).toBe(before);
    expect(result.state).toBe(state);
  });
});

describe('W-294 内核 · 一次 swap 原子结算到稳态', () => {
  it('受理即稳态：board 无 0、无匹配、moves+1、score 增加、RNG 前进', () => {
    const state = createInitialState(BASE);
    const action = enumerateSwaps(state)[0]!;
    const beforeRng = state.rngState;
    const result = applyAction(state, action);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.state;
    expect(next.moves).toBe(state.moves + 1);
    expect(next.score).toBeGreaterThan(state.score);
    expect(isSteadyState(next)).toBe(true);
    expect(next.rngState).not.toBe(beforeRng);
    expect(next.phase).toBe('playing');
  });

  it('步尽且未达标 → lost/moves-exhausted；最后一步压线达标 → won 优先', () => {
    const lostBase: Match3Config = { ...BASE, targetScore: 1_000_000, maxMoves: 1 };
    const lostState = createInitialState(lostBase);
    const lostResult = applyAction(lostState, enumerateSwaps(lostState)[0]!);
    expect(lostResult.ok).toBe(true);
    if (lostResult.ok) {
      expect(lostResult.state.phase).toBe('lost');
      expect(lostResult.state.reason).toBe('moves-exhausted');
      expect(lostResult.state.moves).toBe(1);
    }

    const winBase: Match3Config = { ...BASE, targetScore: 1, maxMoves: 1 };
    const winState = createInitialState(winBase);
    const winResult = applyAction(winState, enumerateSwaps(winState)[0]!);
    expect(winResult.ok).toBe(true);
    if (winResult.ok) {
      expect(winResult.state.phase).toBe('won');
      expect(winResult.state.reason).toBe('target-score');
      expect(winResult.state.shufflesUsed).toBe(0);
    }
  });

  it('终局后动作一律 not-playing 且状态不变', () => {
    const state = createInitialState({ ...BASE, targetScore: 1, maxMoves: 1 });
    const result = applyAction(state, enumerateSwaps(state)[0]!);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const terminal = result.state;
    expect(terminal.phase).toBe('won');
    expect(enumerateSwaps(terminal)).toEqual([]);
    const before = bytes(terminal);
    const again = applyAction(terminal, { kind: 'swap', params: { fromX: 0, fromY: 0, toX: 1, toY: 0 } });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.rejected).toBe('not-playing');
    expect(bytes(again.state)).toBe(before);
    expect(computeHint(terminal)).toBeNull();
  });

  it('查询路径（枚举/分类/提示）零 RNG 消耗、零状态变化', () => {
    const state = createInitialState(BASE);
    const before = bytes(state);
    for (let i = 0; i < 5; i += 1) {
      enumerateSwaps(state);
      computeHint(state);
      const pair = nearMatchPair(state);
      if (pair !== null) {
        classifySwap(state, {
          kind: 'swap',
          params: { fromX: pair.from.x, fromY: pair.from.y, toX: pair.to.x, toY: pair.to.y },
        });
      }
    }
    expect(bytes(state)).toBe(before);
  });

  it('提示：属于合法枚举、取最大即时收益、同分按枚举序取首个、重复调用一致', () => {
    const state = createInitialState(BASE);
    const hint = computeHint(state);
    expect(hint).not.toBeNull();
    expect(enumerateSwaps(state)).toContainEqual(hint);
    expect(bytes(computeHint(state))).toBe(bytes(hint));

    const gains = enumerateSwaps(state).map((action) => ({
      action,
      gain: swapGain(
        state.board,
        { x: action.params.fromX, y: action.params.fromY },
        { x: action.params.toX, y: action.params.toY },
        state.scoring,
      ),
    }));
    const hintGain = swapGain(
      state.board,
      { x: hint!.params.fromX, y: hint!.params.fromY },
      { x: hint!.params.toX, y: hint!.params.toY },
      state.scoring,
    );
    const maxGain = Math.max(...gains.map((entry) => entry.gain));
    expect(hintGain).toBe(maxGain);
    // 同分取枚举序首个（严格大于才替换）
    const firstMax = gains.find((entry) => entry.gain === maxGain)!.action;
    expect(hint).toEqual(firstMax);
  });
});

describe('W-294 内核 · 死局洗牌有界与兜底', () => {
  const playingWithBoard = (state: Match3State, board: number[][], overrides: Partial<Match3State> = {}): Match3State => {
    const { reason: _reason, ...rest } = state;
    void _reason;
    return { ...rest, board, phase: 'playing', ...overrides };
  };
  // 1 列 3 行全异色：任何交换都凑不出三连 → 无合法交换，且洗牌也永远洗不出。
  const DEAD_COLUMN = [[1], [2], [3]];

  it('无合法交换且额度 0 → lost/deadlock 且未洗牌（settleState）', () => {
    const base = createInitialState({ ...BASE, width: 1, height: 3, maxShuffles: 0 });
    const state = settleState(playingWithBoard(base, DEAD_COLUMN));
    expect(state.phase).toBe('lost');
    expect(state.reason).toBe('deadlock');
    expect(state.shufflesUsed).toBe(0);
  });

  it('洗牌洗不出合法交换：用 1 次额度后写死 lost/deadlock（不无限循环）', () => {
    const base = createInitialState({ ...BASE, width: 1, height: 3, maxShuffles: 2 });
    const state = settleState(
      playingWithBoard(base, DEAD_COLUMN, { maxShuffleAttempts: 5, shufflesUsed: 0 }),
    );
    expect(state.phase).toBe('lost');
    expect(state.reason).toBe('deadlock');
    expect(state.shufflesUsed).toBe(1);
    // 试洗上限内的 RNG 前进是确定的：同输入重跑逐字节一致
    expect(bytes(state)).toBe(
      bytes(settleState(playingWithBoard(base, DEAD_COLUMN, { maxShuffleAttempts: 5, shufflesUsed: 0 }))),
    );
  });

  it('有合法交换时 settleState 原样返回（幂等）', () => {
    const state = createInitialState(BASE);
    expect(bytes(settleState(state))).toBe(bytes(state));
  });

  it('终局时不发生洗牌：shufflesUsed 与 winner 局面保持', () => {
    const state = createInitialState({ ...BASE, targetScore: 1, maxMoves: 1 });
    const result = applyAction(state, enumerateSwaps(state)[0]!);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.phase).toBe('won');
      expect(result.state.shufflesUsed).toBe(0);
    }
  });

  it('终局态直调 settleState 不洗牌、不耗 RNG、不加 shufflesUsed（S2 回补）', () => {
    const base = createInitialState({ ...BASE, width: 1, height: 3, maxShuffles: 2 });
    const dead = playingWithBoard(base, DEAD_COLUMN, { shufflesUsed: 0 });
    const won: Match3State = { ...dead, phase: 'won', score: dead.targetScore };
    const lost: Match3State = { ...dead, phase: 'lost', reason: 'moves-exhausted' };
    for (const terminal of [won, lost]) {
      const settled = settleState(terminal);
      expect(bytes(settled)).toBe(bytes(terminal));
      expect(settled.phase).toBe(terminal.phase);
      expect(settled.shufflesUsed).toBe(0);
    }
  });
});

describe('W-294 内核 · 状态纯 JSON 与续跑', () => {
  it('JSON 往返后续跑与不中断运行逐字节一致', () => {
    const state = createInitialState(BASE);
    let straight = state;
    for (let step = 0; step < 3; step += 1) {
      const hint = computeHint(straight);
      expect(hint).not.toBeNull();
      if (hint === null) break;
      const result = applyAction(straight, hint);
      expect(result.ok).toBe(true);
      if (result.ok) straight = result.state;
    }
    let resumed = JSON.parse(JSON.stringify(state)) as Match3State;
    for (let step = 0; step < 3; step += 1) {
      const hint = computeHint(resumed);
      expect(hint).not.toBeNull();
      if (hint === null) break;
      const result = applyAction(resumed, hint);
      expect(result.ok).toBe(true);
      if (result.ok) resumed = result.state;
    }
    expect(bytes(resumed)).toBe(bytes(straight));
  });

  it('障碍物：命中扣血、加计分、hp 归零移除（只对恰好命中的格子放障碍）', () => {
    const base = createInitialState(BASE);
    const action = enumerateSwaps(base)[0]!;
    const randomA = randomForState(base);
    const resolvedA = resolveBoard(
      swapBoard(base.board, { x: action.params.fromX, y: action.params.fromY }, {
        x: action.params.toX,
        y: action.params.toY,
      }),
      [],
      base.gemTypes,
      base.scoring,
      randomA,
    );
    const counts = new Map<string, number>();
    for (const cell of resolvedA.cleared) {
      const key = `${cell.x},${cell.y}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const single = resolvedA.cleared.find((cell) => counts.get(`${cell.x},${cell.y}`) === 1);
    expect(single).toBeDefined();
    const target = single!;
    const withObstacle: Match3State = {
      ...base,
      obstacles: [{ x: target.x, y: target.y, type: 'ice', hp: 2 }],
    };
    const result = applyAction(withObstacle, action);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.state;
    const remaining = next.obstacles.find((o) => o.x === target.x && o.y === target.y);
    expect(remaining?.hp).toBe(1);
    const withoutObstacle = applyAction(base, action);
    expect(withoutObstacle.ok).toBe(true);
    if (withoutObstacle.ok) {
      expect(next.score - withoutObstacle.state.score).toBe(base.scoring.obstacleHitScore);
    }
  });
});
