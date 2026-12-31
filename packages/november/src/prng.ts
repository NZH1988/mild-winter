/**
 * November 引擎 PRNG 适配层（W-258 · A-4 三引擎无偏 PRNG 统一收口）。
 *
 * 底层统一走 `@mildwinter/shared/prng` 公开 `createRandom`（mulberry32＋Lemire）。对外保留
 * November 既有外观与区间语义：
 * - `nextInt(max)` [0, max) 半开 → `random.nextInt(0, max-1)`；
 * - `nextRange(min,max)` [min, max) → `random.nextInt(min, max-1)`；
 * - `nextBool(prob)`、`nextVec2()`、`nextAngle()` 用 `random.next()` 组合实现；
 *   `nextVec2()` 单位圆内均匀采用极坐标 r=sqrt(next())、theta=2π·next()；
 * - `deriveSeed()` 用 `Math.floor(random.next() * 0x100000000) >>> 0` 取 32 位混合值再 xor 哈希。
 *
 * 版本口径：位流序列与整数映射同时变为 shared 标准 mulberry32＋Lemire；回放信封见
 * `replay-envelope.ts` 的 v2 标识。
 */

import { createRandom } from '@mildwinter/shared/prng';
import type { Vec2 } from './types';

export interface PRNG {
  next: () => number;           // [0, 1)
  nextInt: (max: number) => number; // [0, max) 半开，max 须为 ≥1 安全整数
  nextRange: (min: number, max: number) => number; // [min, max) 整数区间，min/max 须为安全整数且 min < max
  nextBool: (prob?: number) => boolean;
  nextVec2: () => Vec2;         // 单位圆内均匀分布（r=sqrt(next()) 极坐标法）
  nextAngle: () => number;      // [0, 2π)
  getState: () => number;
  setState: (state: number) => void;
}

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`createPRNG: ${label} 必须是安全整数，收到 ${String(value)}`);
  }
}

/** 由 seed 构造 November PRNG 适配器（底层 shared 无偏实现） */
export function createPRNG(seed: number): PRNG {
  // 对外 seed 契约保持 W-140：任意安全整数均可；适配层按旧行为折叠到 u32 后交给 shared（其只收 [0,2^32-1]）。
  const random = createRandom(seed >>> 0);

  const next = (): number => random.next();

  return {
    next,
    nextInt: (max: number): number => {
      assertSafeInteger(max, 'max');
      if (max < 1) {
        throw new RangeError(`createPRNG.nextInt: max 必须 ≥ 1，收到 ${String(max)}`);
      }
      if (max > 0x100000000) {
        throw new RangeError(`createPRNG.nextInt: max 超出 32 位无偏映射上限，收到 ${String(max)}`);
      }
      return random.nextInt(0, max - 1);
    },
    nextRange: (min: number, max: number): number => {
      assertSafeInteger(min, 'min');
      assertSafeInteger(max, 'max');
      if (min >= max) {
        throw new RangeError(`createPRNG.nextRange: min(${String(min)}) 必须小于 max(${String(max)})`);
      }
      if (max - min > 0x100000000) {
        throw new RangeError(`createPRNG.nextRange: 区间宽度(${String(max - min)}) 超出 32 位无偏映射上限`);
      }
      return random.nextInt(min, max - 1);
    },
    nextBool: (prob = 0.5) => next() < prob,
    nextVec2: () => {
      // 单位圆内均匀分布（极坐标法）：r=sqrt(next()) 保证面积均匀，theta=2π·next()
      const r = Math.sqrt(next());
      const theta = next() * 2 * Math.PI;
      return { x: r * Math.cos(theta), y: r * Math.sin(theta) };
    },
    nextAngle: () => next() * 2 * Math.PI,
    getState: () => random.getState().state,
    setState: (state: number) => {
      random.setState({ state });
    },
  };
}

/** 种子哈希：字符串 -> 32 位无符号整数 */
export function hashSeed(str: string): number {
  let h = 0x811C9DC5; // FNV offset basis
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193); // FNV prime
  }
  return h >>> 0;
}

/** 派生子种子：父种子 + 盐值 -> 子种子（返回 uint32） */
export function deriveSeed(parentSeed: number, salt: string | number): number {
  const saltStr = typeof salt === 'number' ? salt.toString() : salt;
  const h = hashSeed(`${parentSeed}-${saltStr}`);
  const random = createRandom(parentSeed >>> 0);
  const mixed = Math.floor(random.next() * 0x100000000) >>> 0;
  return (mixed ^ h) >>> 0;
}

// W-131：删除 getGlobalPRNG / setGlobalPRNG 惰性全局单例（全仓零调用方，首次读墙钟播种）。
// 需要随机的调用方一律显式 createPRNG(seed) 注入，确定性由调用方负责。