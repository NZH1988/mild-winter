/**
 * December 引擎 PRNG 适配层（W-258 · A-4 三引擎无偏 PRNG 统一收口）。
 *
 * 底层统一走 `@mildwinter/shared/prng` 公开 `createRandom`（mulberry32＋Lemire 无偏闭区间），
 * 本文件只保留 December 既有对外外观：`next()`/`nextInt(min,max)` 闭区间/`nextFloat()` [0,1)/
 * `getState()`/`setState(state)` 裸 number 状态。
 *
 * 版本口径：位流序列与整数映射同时变为 shared 标准 mulberry32＋Lemire（原 v1 末步混自增后
 * state，且 nextInt 用取整法）；回放信封见 `replay-envelope.ts` 的 v2 标识。
 */

import { createRandom } from '@mildwinter/shared/prng';

export interface PRNG {
  next: () => number;
  /** [min, max] 闭区间整数；非法参数抛 RangeError */
  nextInt: (min: number, max: number) => number;
  /** [0, 1) 均匀浮点 */
  nextFloat: () => number;
  getState: () => number;
  setState: (state: number) => void;
}

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`createPRNG: ${label} 必须是安全整数，收到 ${String(value)}`);
  }
}

export function createPRNG(seed: number): PRNG {
  // 对外 seed 契约保持 W-140：任意安全整数均可；适配层按旧行为折叠到 u32 后交给 shared（其只收 [0,2^32-1]）。
  const random = createRandom(seed >>> 0);
  return {
    next: () => random.next(),
    nextInt: (min: number, max: number) => {
      assertSafeInteger(min, 'min');
      assertSafeInteger(max, 'max');
      return random.nextInt(min, max);
    },
    nextFloat: () => random.next(),
    getState: () => random.getState().state,
    setState: (state: number) => {
      random.setState({ state });
    },
  };
}

/** FNV-1a 字符串哈希 → u32 种子 */
export function hashSeed(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Fisher-Yates 洗牌（原地）；j = nextInt(0, i) 走 shared Lemire 无偏闭区间 */
export function shuffle<T>(arr: T[], rng: PRNG): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rng.nextInt(0, i);
    const a = arr[i]!;
    const b = arr[j]!;
    [arr[i], arr[j]] = [b, a];
  }
  return arr;
}