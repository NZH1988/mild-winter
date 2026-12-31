/**
 * 死局自动洗牌（有界、确定）——W-294 工单 §二.6
 *
 * 迁移来源：旧仓 `engine.ts` `shuffleBoard`（只读参考）：收集全部非空宝石类型 → Fisher-Yates → 接受条件
 * 「洗后无匹配且仍有合法交换」，最多试 60 次；达不到则返回原盘。
 * 差异：随机源换为受管 PRNG 的 `nextInt(0, i)`；`maxShuffleAttempts` 可注入（默认 60）；
 * 试洗用尽时由 `state.ts` 写死 `lost/deadlock`（本函数只报告 `ok:false`，不判终局）。
 */
import type { ManagedRandom } from '@mildwinter/shared/prng';
import { boardHasNoMatchAndSwap, cloneBoard } from './board.js';

export interface ShuffleOutcome {
  readonly board: number[][];
  /** 是否洗出了满足接受条件的棋盘（false＝试洗上限内未达成，调用方按 `lost/deadlock` 兜底）。 */
  readonly ok: boolean;
  /** 实际执行的试洗次数（审计/金值用，不进协议状态）。 */
  readonly attempts: number;
  readonly rng: ManagedRandom;
}

/**
 * 有界洗牌：最多 `maxAttempts` 次试洗；每次 Fisher-Yates 全盘重排宝石类型。
 * 不改变覆盖物；不增删宝石数量。
 */
export function shuffleBoardBounded(
  board: readonly (readonly number[])[],
  maxAttempts: number,
  random: ManagedRandom,
): ShuffleOutcome {
  const height = board.length;
  const width = board[0]?.length ?? 0;
  const pool: number[] = [];
  for (const row of board) for (const gem of row) if (gem !== 0) pool.push(gem);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const types = [...pool];
    for (let index = types.length - 1; index > 0; index -= 1) {
      const swapWith = random.nextInt(0, index);
      const current = types[index]!;
      types[index] = types[swapWith]!;
      types[swapWith] = current;
    }
    const next = cloneBoard(board);
    let cursor = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const type = types[cursor];
        if (type !== undefined) next[y]![x] = type;
        cursor += 1;
      }
    }
    if (boardHasNoMatchAndSwap(next)) {
      return { board: next, ok: true, attempts: attempt, rng: random };
    }
  }
  return { board: cloneBoard(board), ok: false, attempts: maxAttempts, rng: random };
}
