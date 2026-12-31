/** 确定性测试 - RNG */

import { describe, it, expect } from 'vitest';
import { createPRNG, hashSeed, shuffle } from '../../src/prng';

describe('确定性随机', () => {
  it('相同种子产生相同序列', () => {
    const rng1 = createPRNG(12345);
    const rng2 = createPRNG(12345);
    for (let i = 0; i < 100; i++) {
      expect(rng1.next()).toBe(rng2.next());
    }
  });

  it('不同种子产生不同序列', () => {
    const rng1 = createPRNG(12345);
    const rng2 = createPRNG(54321);
    let diff = false;
    for (let i = 0; i < 10; i++) {
      if (rng1.next() !== rng2.next()) { diff = true; break; }
    }
    expect(diff).toBe(true);
  });

  it('nextInt 在范围内', () => {
    const rng = createPRNG(999);
    for (let i = 0; i < 100; i++) {
      const v = rng.nextInt(5, 15);
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThanOrEqual(15);
    }
  });

  it('状态可序列化/恢复', () => {
    const rng = createPRNG(42);
    const vals1: number[] = [];
    for (let i = 0; i < 5; i++) vals1.push(rng.next());
    const state = rng.getState();
    const vals2: number[] = [];
    for (let i = 0; i < 5; i++) vals2.push(rng.next());
    // 恢复状态
    rng.setState(state);
    const vals3: number[] = [];
    for (let i = 0; i < 5; i++) vals3.push(rng.next());
    expect(vals2).toEqual(vals3);
  });

  it('hashSeed 确定性', () => {
    expect(hashSeed('test')).toBe(hashSeed('test'));
    expect(hashSeed('test')).not.toBe(hashSeed('different'));
  });

  it('shuffle 确定性', () => {
    const arr1 = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const arr2 = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const rng1 = createPRNG(111);
    const rng2 = createPRNG(111);
    shuffle(arr1, rng1);
    shuffle(arr2, rng2);
    expect(arr1).toEqual(arr2);
  });
});