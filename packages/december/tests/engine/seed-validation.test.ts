/**
 * W-140 · seed 校验常驻用例（补 W-138 A-1：新行为零常驻断言）
 * 钉住 December GameEngine 的 seed 安全整数校验——删掉校验，本文件必红。
 */
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { testLevel } from '../fixtures';

/** W-140 造红判据：非法 seed 必须抛 RangeError，且 message 点名 seed 与静默塌缩。 */
function expectSeedRejected(seed?: number): void {
  const make = () => new GameEngine(testLevel(), seed as number);
  expect(make).toThrowError(RangeError);
  expect(make).toThrowError(/seed.*静默变成 0/);
}

describe('W-140 · December seed 安全整数校验（常驻）', () => {
  it('漏传 seed → RangeError', () => {
    expectSeedRejected(undefined);
  });

  it('seed = NaN → RangeError', () => {
    expectSeedRejected(Number.NaN);
  });

  it('seed = Infinity → RangeError', () => {
    expectSeedRejected(Number.POSITIVE_INFINITY);
  });

  it('seed = -Infinity → RangeError', () => {
    expectSeedRejected(Number.NEGATIVE_INFINITY);
  });

  it('边界合法 seed（42 / 0 / -1 / 2**32）不抛——防过度拦截', () => {
    for (const seed of [42, 0, -1, 2 ** 32]) {
      expect(() => new GameEngine(testLevel(), seed)).not.toThrow();
    }
  });
});
