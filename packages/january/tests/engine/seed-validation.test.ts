/**
 * W-140 · seed 校验常驻用例（补 W-138 A-1：新行为零常驻断言）
 * 钉住 January GameEngine 的 seed 安全整数校验——删掉校验，本文件必红。
 */
import { describe, it, expect } from 'vitest';
import { GameEngine, createArenaLevel } from '../../src/engine/core';
import type { GameEngineOptions } from '../../src/engine/core';

/** W-140 造红判据：非法 options 必须抛 RangeError，且 message 点名 seed 与静默塌缩。 */
function expectSeedRejected(options: Partial<GameEngineOptions>): void {
  const make = () => new GameEngine(createArenaLevel(), options as GameEngineOptions);
  expect(make).toThrowError(RangeError);
  expect(make).toThrowError(/seed.*静默变成 0/);
}

describe('W-140 · January seed 安全整数校验（常驻）', () => {
  it('options 传空对象（漏传 seed）→ RangeError', () => {
    expectSeedRejected({});
  });

  it('整个 options 漏传 → seed 错（RangeError），不是 TypeError', () => {
    const make = () => new GameEngine(createArenaLevel(), undefined as unknown as GameEngineOptions);
    expect(make).toThrowError(RangeError);
    expect(make).toThrowError(/seed.*静默变成 0/);
  });

  it('seed = NaN → RangeError', () => {
    expectSeedRejected({ seed: Number.NaN });
  });

  it('seed = Infinity → RangeError', () => {
    expectSeedRejected({ seed: Number.POSITIVE_INFINITY });
  });

  it('seed = -Infinity → RangeError', () => {
    expectSeedRejected({ seed: Number.NEGATIVE_INFINITY });
  });

  it('边界合法 seed（42 / 0 / -1 / 2**32）不抛——防过度拦截', () => {
    for (const seed of [42, 0, -1, 2 ** 32]) {
      expect(() => new GameEngine(createArenaLevel(), { seed })).not.toThrow();
    }
  });
});
