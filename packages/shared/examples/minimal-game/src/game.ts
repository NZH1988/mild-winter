/**
 * minimal-game · 猜数字 —— W-106 消费方①（不用引擎）。
 *
 * 【本文件存在的目的】证明共享层"适量化"（03 §六·6.3）：
 *   一个不用引擎的小游戏，只需要 2 个共享模块就能闭环——
 *   ① `@mildwinter/shared/prng`        受管随机源（出题 + 可确定性重演）
 *   ② `@mildwinter/shared/persistence` 存档（最佳战绩，构造注入后端）
 *   不引 enso / audio / i18n / time 中的任何一个（断言 2 ≤ 3 / 断言 6 闭包无 audio）。
 *
 * 【对共享层的全部依赖就是下面两条直接 import（断言 2 计数 = 2）】
 *
 * 【无损绕过（03 §3.3 / 断言 5）】rng 是纯接口注入——调用方给 FixedRng 还是
 *   createRandom(seed)，本文件一行不改都能跑；测试用假随机驱动完整对局。
 *
 * 【Node 无浏览器（断言 7）】不触碰 window / localStorage / AudioContext；
 *   存档后端由调用方注入（Node 测试传 MemoryBackend）。
 */

import type { ManagedRandom } from '@mildwinter/shared/prng';
import {
  createPersistence,
  type Persistence,
  type PersistenceBackend,
} from '@mildwinter/shared/persistence';

export const GUESS_LOW_DEFAULT = 1;
export const GUESS_HIGH_DEFAULT = 100;
export const MAX_ATTEMPTS_DEFAULT = 7;

export type GuessPhase = 'playing' | 'won' | 'lost';
export type GuessHint = 'higher' | 'lower' | 'correct';

/** 对外的只读局面：不含 secret（泄底就不成其为猜数字）。 */
export interface GuessGameView {
  readonly phase: GuessPhase;
  readonly attemptsLeft: number;
  readonly low: number;
  readonly high: number;
  readonly lastHint: GuessHint | null;
  /** 历史最佳（最少尝试次数）；从未存过/读不出时为 null（读失败不伪装成有档）。 */
  readonly bestAttempts: number | null;
}

export interface GuessGame {
  readonly view: GuessGameView;
  /** 出一手猜数；对局结束后再猜一律抛错（不静默开新局）。 */
  guess(n: number): GuessGameView;
}

/** best 存档形状守卫：信封由 persistence 剥掉，这里只认得〈至少 1 次猜中的整数〉。 */
function isBestRecord(data: unknown): data is { attempts: number } {
  if (typeof data !== 'object' || data === null) return false;
  const attempts = (data as { attempts?: unknown }).attempts;
  return typeof attempts === 'number' && Number.isInteger(attempts) && attempts >= 1;
}

export function createGuessGame(options: {
  readonly rng: ManagedRandom;
  /** 存档后端构造注入（03 §3.2 D-009）；本文件不触碰任何全局存储变量。 */
  readonly backend: PersistenceBackend;
  readonly maxAttempts?: number;
  readonly low?: number;
  readonly high?: number;
}): GuessGame {
  const low = options.low ?? GUESS_LOW_DEFAULT;
  const high = options.high ?? GUESS_HIGH_DEFAULT;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS_DEFAULT;
  if (!Number.isInteger(low) || !Number.isInteger(high) || low >= high) {
    throw new RangeError(`createGuessGame: 需要 low < high 的整数区间，收到 [${String(low)}, ${String(high)}]`);
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`createGuessGame: maxAttempts 必须是 ≥1 的整数，收到 ${String(maxAttempts)}`);
  }

  const storage: Persistence = createPersistence({
    namespace: 'minimal-game',
    version: 1,
    backend: options.backend,
  });

  // 读 best：load 三种失败（not-found/corrupt/version-mismatch）都按"没有 best"开局。
  // 这不是静默降级——best 是增强数据，失败语义由 persistence 显式给出（03 §4.4），
  // 消费方读 result.ok 决定用途；不给默认档、不覆盖任何已存数据。
  let bestAttempts: number | null = null;
  const loaded = storage.load('best');
  if (loaded.ok && isBestRecord(loaded.data)) {
    bestAttempts = loaded.data.attempts;
  }

  // 出题：受管随机源的第一次位流消耗。同 seed → 同 secret → 对局可复现。
  const secret = options.rng.nextInt(low, high);

  let phase: GuessPhase = 'playing';
  let attempts = 0;
  let lastHint: GuessHint | null = null;

  const view = (): GuessGameView => ({
    phase,
    attemptsLeft: maxAttempts - attempts,
    low,
    high,
    lastHint,
    bestAttempts,
  });

  return {
    get view(): GuessGameView {
      return view();
    },

    guess(n: number): GuessGameView {
      if (!Number.isInteger(n) || n < low || n > high) {
        throw new RangeError(`guess: 必须是 [${String(low)}, ${String(high)}] 内的整数，收到 ${String(n)}`);
      }
      if (phase !== 'playing') {
        throw new RangeError(`guess: 对局已结束（${phase}），重开请新建实例`);
      }

      attempts += 1;
      if (n === secret) {
        phase = 'won';
        lastHint = 'correct';
        if (bestAttempts === null || attempts < bestAttempts) {
          bestAttempts = attempts;
          // 写 best：save 失败（后端拒写/不可序列化）时保留旧 best、不假装写入成功——
          // SaveResult 是可解释结果（03 §4.4），消费方这里显式选择"不吞失败也不炸对局"。
          const saved = storage.save('best', { attempts });
          if (!saved.ok) {
            bestAttempts = loaded.ok && isBestRecord(loaded.data) ? loaded.data.attempts : null;
          }
        }
      } else {
        lastHint = n < secret ? 'higher' : 'lower';
        if (attempts >= maxAttempts) {
          phase = 'lost';
        }
      }
      return view();
    },
  };
}
