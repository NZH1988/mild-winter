/**
 * W-262 · 阶段十七 HB-01：December 最小补丁（非法 deltaTime 改抛 RangeError + 公共码 invalid-delta）
 *
 * December W-226 逻辑已合规（整数 frame / time 派生 / 边界归一化 / discard / step 守卫），本单不重写；
 * 仅补「非法 deltaTime 三引擎一律抛带公共码的错」的缺口，并回归确认合法路径与真值不变。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { PHYSICS_DT } from '../../src/types';
import { testLevel } from '../fixtures';

const STEP = PHYSICS_DT;

describe('W-262 · December 非法 deltaTime coded（最小补丁）', () => {
  it('缺省 maxSubSteps = 8（W-226 既有口径保持）', () => {
    expect(new GameEngine(testLevel(), 7).createSnapshot().config.maxSubSteps).toBe(8);
  });

  it('NaN／Infinity／负数抛 RangeError + code invalid-delta，抛前不改任何真值', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.update(STEP * 0.5);
    const before = engine.createSnapshot();
    const beforeChecksum = engine.computeChecksum();

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -STEP]) {
      let caught: unknown;
      try { engine.update(bad); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(RangeError);
      expect((caught as { code?: string }).code).toBe('invalid-delta');
      expect((caught as { canonicalCode?: string }).canonicalCode).toBe('invalid-delta');
      expect((caught as Error).message).toBe('deltaTime 必须是非负有限数');
    }
    expect(engine.state.frame).toBe(0);
    expect(engine.state.accumulator).toBeCloseTo(STEP * 0.5, 12);
    expect(engine.createSnapshot()).toEqual(before);
    expect(engine.computeChecksum()).toBe(beforeChecksum);
  });

  it('合法路径不退化：update(0) 合法且不改状态；update(5×STEP) 与 5×update(STEP) 一致', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.update(STEP * 0.5);
    const before = engine.computeChecksum();
    expect(() => engine.update(0)).not.toThrow();
    expect(engine.computeChecksum()).toBe(before);

    const a = new GameEngine(testLevel(), 7);
    const b = new GameEngine(testLevel(), 7);
    a.update(STEP * 5);
    for (let i = 0; i < 5; i++) b.update(STEP);
    expect(a.state.frame).toBe(5);
    expect(a.state.time).toBe(5 * STEP);
    expect(a.state.accumulator).toBe(0);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
  });
});
