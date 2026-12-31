/**
 * 棋盘工具：匹配检测、合法交换枚举/判定、计分（W-294）
 *
 * 迁移来源：`D:/Work/AIGames/games/match3/src/engine/engine.ts`（只读参考）的
 * `findRuns`/`findMatches`/`hasAnyMatch`/`matchScore`/`findValidSwaps`/`bestSwap`。
 * 规则逻辑保真：≥3 连、相交 run 合并为一个 Match（十字/T 形标记）、行主序扫描、
 * 合法 swap＝相邻＋双方非空＋交换后成连；枚举顺序＝`for y → for x`、先右后下。
 * 差异：棋盘为 `number[][]`；RNG 不在此层（判定/枚举零消耗）。
 */
import type { Match3Scoring, Match3SwapPair } from './types.js';

export interface Match3Run {
  readonly cells: { readonly x: number; readonly y: number }[];
  readonly type: number;
  readonly horizontal: boolean;
}

export interface Match3Match {
  readonly cells: { readonly x: number; readonly y: number }[];
  readonly type: number;
  readonly length: number;
  readonly isLine: boolean;
  readonly isCross: boolean;
  readonly isT: boolean;
  readonly is5: boolean;
}

export const isAdjacent = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean => Math.abs(ax - bx) + Math.abs(ay - by) === 1;

export function cloneBoard(board: readonly (readonly number[])[]): number[][] {
  return board.map((row) => [...row]);
}

/** 交换两颗宝石（返回新棋盘；越界/空值返回原棋盘）。 */
export function swapBoard(
  board: readonly (readonly number[])[],
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): number[][] {
  const height = board.length;
  const width = board[0]?.length ?? 0;
  if (from.x < 0 || from.x >= width || from.y < 0 || from.y >= height) return cloneBoard(board);
  if (to.x < 0 || to.x >= width || to.y < 0 || to.y >= height) return cloneBoard(board);
  const a = board[from.y]![from.x]!;
  const b = board[to.y]![to.x]!;
  if (a === 0 || b === 0) return cloneBoard(board);
  const next = cloneBoard(board);
  next[from.y]![from.x] = b;
  next[to.y]![to.x] = a;
  return next;
}

function findRuns(board: readonly (readonly number[])[]): Match3Run[] {
  const height = board.length;
  const width = board[0]?.length ?? 0;
  const runs: Match3Run[] = [];

  for (let y = 0; y < height; y += 1) {
    let x = 0;
    while (x < width) {
      const type = board[y]![x]!;
      if (type === 0) { x += 1; continue; }
      let end = x;
      while (end + 1 < width && board[y]![end + 1] === type) end += 1;
      if (end - x + 1 >= 3) {
        const cells: { x: number; y: number }[] = [];
        for (let i = x; i <= end; i += 1) cells.push({ x: i, y });
        runs.push({ cells, type, horizontal: true });
      }
      x = end + 1;
    }
  }

  for (let x = 0; x < width; x += 1) {
    let y = 0;
    while (y < height) {
      const type = board[y]![x]!;
      if (type === 0) { y += 1; continue; }
      let end = y;
      while (end + 1 < height && board[end + 1]![x] === type) end += 1;
      if (end - y + 1 >= 3) {
        const cells: { x: number; y: number }[] = [];
        for (let i = y; i <= end; i += 1) cells.push({ x, y: i });
        runs.push({ cells, type, horizontal: false });
      }
      y = end + 1;
    }
  }
  return runs;
}

const cellKey = (x: number, y: number): string => `${x},${y}`;

/** 找出全部 ≥3 连；相交 run 合并为一个 Match（顺序与旧仓一致：按 run 首次出现序）。 */
export function findMatches(board: readonly (readonly number[])[]): Match3Match[] {
  const runs = findRuns(board);
  if (runs.length === 0) return [];

  const parent = runs.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) current = parent[current]!;
    return current;
  };
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  const owner = new Map<string, number>();
  runs.forEach((run, index) => {
    for (const cell of run.cells) {
      const key = cellKey(cell.x, cell.y);
      const previous = owner.get(key);
      if (previous === undefined) owner.set(key, index);
      else union(previous, index);
    }
  });

  const groups = new Map<number, { run: Match3Run; index: number }[]>();
  runs.forEach((run, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push({ run, index });
    groups.set(root, list);
  });

  const matches: Match3Match[] = [];
  for (const list of groups.values()) {
    const cells = new Map<string, { x: number; y: number }>();
    for (const entry of list) {
      for (const cell of entry.run.cells) cells.set(cellKey(cell.x, cell.y), cell);
    }
    const merged = [...cells.values()];
    const hasHorizontal = list.some((entry) => entry.run.horizontal);
    const hasVertical = list.some((entry) => !entry.run.horizontal);
    matches.push({
      cells: merged,
      type: list[0]!.run.type,
      length: merged.length,
      isLine: list.length === 1,
      isCross: hasHorizontal && hasVertical,
      isT: hasHorizontal && hasVertical && list.length >= 2,
      is5: merged.length >= 5,
    });
  }
  return matches;
}

/** 棋盘上是否还有匹配（稳态判据之一）。 */
export const hasAnyMatch = (board: readonly (readonly number[])[]): boolean => findMatches(board).length > 0;

/** 单次匹配得分（旧仓公式：base*n + 长度奖励，乘级联倍率）。 */
export function matchScore(length: number, cascade: number, scoring: Match3Scoring): number {
  const base = scoring.basePerGem * length;
  const lengthBonus = length >= 5 ? scoring.fivePlusBonus : length === 4 ? scoring.fourBonus : 0;
  const multiplier = 1 + scoring.cascadeStepMultiplier * (cascade - 1);
  return Math.round((base + lengthBonus) * multiplier);
}

/** 交换后是否「成连」（判定同源核心）。 */
export function swapCreatesMatch(
  board: readonly (readonly number[])[],
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): boolean {
  return hasAnyMatch(swapBoard(board, from, to));
}

/** 洗牌后是否「无匹配且仍有合法交换」（洗牌接受条件）。 */
export function boardHasNoMatchAndSwap(
  board: readonly (readonly number[])[],
): boolean {
  return !hasAnyMatch(board) && findValidSwaps(board).length > 0;
}

/**
 * 全部合法交换（canonical 方向：`from` 在 `to` 的上方或同行左侧）。
 *
 * 顺序固定：`for y → for x`，先右后下（与旧仓 `findValidSwaps` 一致）。
 * 反向同一交换（`to → from`）归一为同一条，判定层（`classifySwap`）双向均接受。
 */
export function findValidSwaps(board: readonly (readonly number[])[]): Match3SwapPair[] {
  const height = board.length;
  const width = board[0]?.length ?? 0;
  const swaps: Match3SwapPair[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (board[y]![x] === 0) continue;
      const here = { x, y };
      if (x + 1 < width && board[y]![x + 1] !== 0 && swapCreatesMatch(board, here, { x: x + 1, y })) {
        swaps.push({ from: here, to: { x: x + 1, y } });
      }
      if (y + 1 < height && board[y + 1]![x] !== 0 && swapCreatesMatch(board, here, { x, y: y + 1 })) {
        swaps.push({ from: here, to: { x, y: y + 1 } });
      }
    }
  }
  return swaps;
}

/** 一步交换的「眼前收益」（首级匹配分之和；用于提示与旧仓对拍）。 */
export function swapGain(
  board: readonly (readonly number[])[],
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  scoring: Match3Scoring,
): number {
  const trial = swapBoard(board, from, to);
  let gain = 0;
  for (const match of findMatches(trial)) gain += matchScore(match.length, 1, scoring);
  return gain;
}
