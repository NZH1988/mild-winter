/**
 * 级联结算：消除 → 扣覆盖物血 → 下落 → 补新 → 再匹配，直到稳态（W-294）
 *
 * 迁移来源：`D:/Work/AIGames/games/match3/src/engine/engine.ts` 的 `collapse`/`resolveBoard`。
 * 保真：级联倍率逐级 +`scoring.cascadeStepMultiplier`；覆盖物每被击中扣 `obstacleDamage` 层血
 * 并加 `obstacleHitScore`；层尽移除；按列自底向上压缩后从顶部补新。
 * 差异：新宝石取数用受管 PRNG 的 `nextInt(1, gemTypes)`（Lemire 无偏），旧仓为 `floor(next()*n)`；
 * 位流与映射都不同，凡涉及 refill 的金值不与旧仓逐字节比较（见 `MIGRATION.md`）。
 */
import type { ManagedRandom } from '@mildwinter/shared/prng';
import { EMPTY } from './config.js';
import type { Match3Obstacle, Match3Scoring } from './types.js';
import { cloneBoard, findMatches, matchScore } from './board.js';

export interface ResolveOutcome {
  readonly board: number[][];
  readonly obstacles: Match3Obstacle[];
  readonly gained: number;
  readonly cascades: number;
  /** 按级联顺序记录的被消除格（同格跨 Match 去重；仅内部/审计用，不进协议状态）。 */
  readonly cleared: { readonly x: number; readonly y: number }[];
  readonly longestMatch: number;
  readonly rng: ManagedRandom;
}

/** 下落 + 补新（只在新宝石处消耗 RNG）。 */
export function collapse(
  board: readonly (readonly number[])[],
  gemTypes: number,
  random: ManagedRandom,
): number[][] {
  const height = board.length;
  const width = board[0]?.length ?? 0;
  const next = cloneBoard(board);

  for (let x = 0; x < width; x += 1) {
    const keep: number[] = [];
    for (let y = height - 1; y >= 0; y -= 1) {
      const gem = next[y]![x]!;
      if (gem !== EMPTY) keep.push(gem);
    }
    for (let y = height - 1, index = 0; y >= 0; y -= 1, index += 1) {
      const kept = keep[index];
      next[y]![x] = kept === undefined ? random.nextInt(1, gemTypes) : kept;
    }
  }
  return next;
}

/**
 * 一次交换后的完整级联结算（不含终局判定；终局顺序在 `state.ts` 的 `settle` 中）。
 *
 * 原子性：本函数只读入参，全部中间结果留在局部变量；返回值即稳态棋盘。
 */
export function resolveBoard(
  board: readonly (readonly number[])[],
  obstacles: readonly Match3Obstacle[],
  gemTypes: number,
  scoring: Match3Scoring,
  random: ManagedRandom,
): ResolveOutcome {
  let current = cloneBoard(board);
  let currentObstacles = obstacles.map((obstacle) => ({ ...obstacle }));
  let gained = 0;
  let cascades = 0;
  let longestMatch = 0;
  const cleared: { x: number; y: number }[] = [];

  for (;;) {
    const matches = findMatches(current);
    if (matches.length === 0) break;
    cascades += 1;

    const cells = new Map<string, { x: number; y: number }>();
    for (const match of matches) {
      longestMatch = Math.max(longestMatch, match.length);
      gained += matchScore(match.length, cascades, scoring);
      for (const cell of match.cells) cells.set(`${cell.x},${cell.y}`, cell);
    }

    for (const cell of cells.values()) {
      cleared.push({ x: cell.x, y: cell.y });
      const hit = currentObstacles.find(
        (obstacle) => obstacle.hp > 0 && obstacle.x === cell.x && obstacle.y === cell.y,
      );
      if (hit !== undefined) {
        (hit as { hp: number }).hp -= scoring.obstacleDamage;
        gained += scoring.obstacleHitScore;
      }
      current[cell.y]![cell.x] = EMPTY;
    }
    currentObstacles = currentObstacles.filter((obstacle) => obstacle.hp > 0);

    current = collapse(current, gemTypes, random);
  }

  return { board: current, obstacles: currentObstacles, gained, cascades, cleared, longestMatch, rng: random };
}
