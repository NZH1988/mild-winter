/**
 * W-262 · 阶段十七 HB-01：November 固定步时钟契约对齐
 *
 * 覆盖：
 *   1. 逻辑等价调用 `update(5×dt)` 与 5×`update(dt)`：frame / accumulator / checksum 一致；
 *   2. 累加器 `PHYSICS_DT × 1e-9` 边界吸附归一化；真实半步相位保留并进入 checksum；
 *   3. 溢出 discard：余量严格 ∈ [0, PHYSICS_DT)，不残留 ≈PHYSICS_DT 边界值；
 *   4. 非法 deltaTime（NaN／Infinity／负数）抛 RangeError + code 'invalid-delta'（message 原样），真值不变；
 *   5. 缺省 maxSubSteps = 8。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, NOV_DEFAULT_MAX_SUB_STEPS } from '../src/engine/core.js';
import { PHYSICS_DT } from '../src/physics';
import type { LevelConfig } from '../src/types.js';

const DT = PHYSICS_DT;

function makeLevel(): LevelConfig {
  return {
    id: 'w262-clock',
    name: 'w262-clock',
    width: 1000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 100, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'g',
      aabb: { min: { x: 0, y: 104 }, max: { x: 1000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

function makeEngine(maxSubSteps?: number): GameEngine {
  return new GameEngine({ level: makeLevel(), seed: 7, ...(maxSubSteps !== undefined ? { maxSubSteps } : {}) });
}

function expectInvalidDelta(fn: () => unknown): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(RangeError);
  expect((caught as { code?: string }).code).toBe('invalid-delta');
  expect((caught as { canonicalCode?: string }).canonicalCode).toBe('invalid-delta');
  expect((caught as Error).message).toBe('deltaTime 必须是非负有限数');
}

describe('W-262 · November 固定步时钟（HB-01）', () => {
  it('缺省 maxSubSteps 统一为 8', () => {
    expect(NOV_DEFAULT_MAX_SUB_STEPS).toBe(8);
    expect(makeEngine().createSnapshot()).toBeDefined();
    const engine = makeEngine();
    engine.update(DT * 60);
    expect(engine.state.frame).toBe(8);
  });

  it('update(5×DT) 与 5×update(DT)：frame / accumulator / checksum 一致', () => {
    const a = makeEngine();
    const b = makeEngine();
    a.update(DT * 5);
    for (let i = 0; i < 5; i++) b.update(DT);

    expect(a.state.frame).toBe(5);
    expect(b.state.frame).toBe(5);
    const snapA = a.createSnapshot();
    const snapB = b.createSnapshot();
    expect(snapA.accumulator).toBe(0);
    expect(snapB.accumulator).toBe(0);
    expect(snapA.accumulator).toBe(snapB.accumulator);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(snapA).toEqual(snapB);
  });

  it('边界吸附归一化：分 10 次 update(DT/10) 与一次 update(DT) 落在同一边界（不残留浮点尾差）', () => {
    const a = makeEngine();
    const b = makeEngine();
    b.update(DT);
    for (let i = 0; i < 10; i++) a.update(DT / 10);

    expect(a.state.frame).toBe(1);
    expect(b.state.frame).toBe(1);
    expect(a.createSnapshot().accumulator).toBe(0);
    expect(b.createSnapshot().accumulator).toBe(0);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
  });

  it('真实半步相位保留并进入 checksum（accumulator 未从指纹剔除）', () => {
    const a = makeEngine();
    const b = makeEngine();
    a.update(DT);
    b.update(DT * 1.5);

    expect(a.state.frame).toBe(1);
    expect(b.state.frame).toBe(1);
    expect(a.createSnapshot().accumulator).toBe(0);
    expect(b.createSnapshot().accumulator).toBeCloseTo(DT / 2, 12);
    expect(b.createSnapshot().accumulator).toBeGreaterThan(0);
    expect(a.computeChecksum()).not.toBe(b.computeChecksum());

    // 相位真实影响下一步：b 再补半步即推进，a 只积到半步。
    a.update(DT * 0.5);
    b.update(DT * 0.5);
    expect(a.state.frame).toBe(1);
    expect(b.state.frame).toBe(2);
    a.update(DT * 0.5);
    expect(a.state.frame).toBe(2);
    expect(a.createSnapshot().accumulator).toBe(0);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
  });

  it('溢出 discard 余量严格 < DT 且不残留 ≈DT 边界值；真实小数余量保留', () => {
    const whole = makeEngine();
    whole.update(DT * 60);
    expect(whole.state.frame).toBe(8);
    const wholeRemainder = whole.createSnapshot().accumulator;
    expect(wholeRemainder).toBeGreaterThanOrEqual(0);
    expect(wholeRemainder).toBeLessThan(DT);
    // 旧病：DT*60 的浮点余数残留 ≈DT（0.016666666666666264）；归一化后应吸附为 0。
    expect(wholeRemainder).toBe(0);

    const phased = makeEngine();
    phased.update(DT * 60 + DT * 0.25);
    expect(phased.state.frame).toBe(8);
    const remainder = phased.createSnapshot().accumulator;
    expect(remainder).toBeCloseTo(DT * 0.25, 12);
    expect(remainder).toBeGreaterThan(0);
    expect(remainder).toBeLessThan(DT);

    // 保留的 0.25 步余量不丢：再补 0.75 步恰好推进一步，不补跑被丢弃的整步。
    phased.update(DT * 0.75);
    expect(phased.state.frame).toBe(9);
    expect(phased.createSnapshot().accumulator).toBe(0);
  });

  it('非法 deltaTime（NaN／Infinity／负数）抛 RangeError + code invalid-delta，真值不变', () => {
    const engine = makeEngine();
    engine.update(DT * 0.5);
    const before = engine.createSnapshot();
    const beforeChecksum = engine.computeChecksum();

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -DT]) {
      expectInvalidDelta(() => engine.update(bad));
    }
    expect(engine.state.frame).toBe(0);
    expect(engine.createSnapshot()).toEqual(before);
    expect(engine.computeChecksum()).toBe(beforeChecksum);
  });
});
