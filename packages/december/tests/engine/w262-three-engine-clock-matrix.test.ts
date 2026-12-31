/**
 * W-262 · 阶段十七 HB-01：三引擎固定步时钟契约跨引擎矩阵
 *
 * 用同一组时钟断言横向约束 Dec / Nov / Jan 三家（各自独立实例与夹具）：
 *   - 默认 maxSubSteps 统一 8；
 *   - 合并推进与分批推进等价（frame / accumulator / checksum 一致；含 time 的引擎 time === frame × fixedDt）；
 *   - 真实半步相位保留并进入 checksum；边界吸附消除浮点尾差；
 *   - 溢出 discard 余量严格 ∈ [0, fixedDt)，且保留真实小数余量（Nov 不残留 ≈fixedDt、Jan 不清零）；
 *   - 非法 delta 一律抛 RangeError + code 'invalid-delta'，真值不变；
 *   - step() 非边界守卫（Dec/Jan 有公有 step；Nov 无公有 step，只暴露 update/stepOnce）。
 *
 * 说明：本文件只做只读跨引擎断言，不改任何引擎行为。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine as DecemberEngine } from '../../src/engine/core.js';
import { PHYSICS_DT } from '../../src/types.js';
import { testLevel as decemberLevel } from '../fixtures.js';
import { GameEngine as NovemberEngine, NOV_DEFAULT_MAX_SUB_STEPS } from '../../../november/src/engine/core.js';
import { PHYSICS_DT as NOV_DT } from '../../../november/src/physics/index.js';
import type { LevelConfig as NovLevelConfig } from '../../../november/src/types.js';
import { createArenaLevel, GameEngine as JanuaryEngine } from '../../../january/src/engine/core.js';
import { checksum as janChecksum } from '../../../january/src/prng.js';
import { PHYSICS_DT as JAN_DT, vec3 } from '../../../january/src/types.js';

const DEC_DT = PHYSICS_DT;

interface ClockAdapter {
  readonly name: string;
  readonly dt: number;
  create(): unknown;
  maxSubStepsDefault(): number;
  stepBy(engine: unknown, dt: number): void;
  frame(engine: unknown): number;
  accumulator(engine: unknown): number;
  time(engine: unknown): number | undefined;
  checksum(engine: unknown): number;
  invalidDelta(engine: unknown, dt: number): () => unknown;
}

function novLevel(): NovLevelConfig {
  return {
    id: 'w262-matrix', name: 'w262-matrix', width: 1000, height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 100, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'g', aabb: { min: { x: 0, y: 104 }, max: { x: 1000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
    cameraLerp: 0.1, music: 'm',
  };
}

const ADAPTERS: readonly ClockAdapter[] = [
  {
    name: 'December',
    dt: DEC_DT,
    create: () => new DecemberEngine(decemberLevel(), 7),
    maxSubStepsDefault: () => new DecemberEngine(decemberLevel(), 7).createSnapshot().config.maxSubSteps,
    stepBy: (engine, dt) => (engine as DecemberEngine).update(dt),
    frame: engine => (engine as DecemberEngine).state.frame,
    accumulator: engine => (engine as DecemberEngine).state.accumulator,
    time: engine => (engine as DecemberEngine).state.time,
    checksum: engine => (engine as DecemberEngine).computeChecksum(),
    invalidDelta: (engine, dt) => () => (engine as DecemberEngine).update(dt),
  },
  {
    name: 'November',
    dt: NOV_DT,
    create: () => new NovemberEngine({ level: novLevel(), seed: 7 }),
    maxSubStepsDefault: () => NOV_DEFAULT_MAX_SUB_STEPS,
    stepBy: (engine, dt) => (engine as NovemberEngine).update(dt),
    frame: engine => (engine as NovemberEngine).state.frame,
    accumulator: engine => (engine as NovemberEngine).createSnapshot().accumulator,
    time: () => undefined,
    checksum: engine => (engine as NovemberEngine).computeChecksum(),
    invalidDelta: (engine, dt) => () => (engine as NovemberEngine).update(dt),
  },
  {
    name: 'January',
    dt: JAN_DT,
    create: () => new JanuaryEngine(createArenaLevel({
      spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
      triggers: [],
    }), { seed: 1337, aiBehaviors: [], winWhenEnemiesDefeated: false }),
    maxSubStepsDefault: () => new JanuaryEngine(createArenaLevel({
      spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
      triggers: [],
    }), { seed: 1337, aiBehaviors: [], winWhenEnemiesDefeated: false }).config.maxSubSteps,
    stepBy: (engine, dt) => { (engine as JanuaryEngine).advance(dt); },
    frame: engine => (engine as JanuaryEngine).state.frame,
    accumulator: engine => (engine as JanuaryEngine).state.accumulator,
    time: engine => (engine as JanuaryEngine).state.time,
    checksum: engine => janChecksum((engine as JanuaryEngine).state),
    invalidDelta: (engine, dt) => () => (engine as JanuaryEngine).advance(dt),
  },
];

for (const adapter of ADAPTERS) {
  describe(`W-262 · 三引擎时钟矩阵 · ${adapter.name}`, () => {
    it('默认 maxSubSteps 统一为 8', () => {
      expect(adapter.maxSubStepsDefault()).toBe(8);
    });

    it('合并推进 5×dt 与分批 5 次 dt 等价（frame / accumulator / checksum / time）', () => {
      const merged = adapter.create();
      const split = adapter.create();
      adapter.stepBy(merged, adapter.dt * 5);
      for (let i = 0; i < 5; i++) adapter.stepBy(split, adapter.dt);

      expect(adapter.frame(merged)).toBe(5);
      expect(adapter.frame(split)).toBe(5);
      expect(adapter.accumulator(merged)).toBe(0);
      expect(adapter.accumulator(split)).toBe(0);
      expect(adapter.checksum(merged)).toBe(adapter.checksum(split));
      const time = adapter.time(merged);
      if (time !== undefined) {
        expect(time).toBe(5 * adapter.dt);
        expect(adapter.time(split)).toBe(time);
      }
    });

    it('边界吸附：10 次 dt/10 与一次 dt 落在同一边界、checksum 一致', () => {
      const split = adapter.create();
      const whole = adapter.create();
      for (let i = 0; i < 10; i++) adapter.stepBy(split, adapter.dt / 10);
      adapter.stepBy(whole, adapter.dt);
      expect(adapter.frame(split)).toBe(1);
      expect(adapter.accumulator(split)).toBe(0);
      expect(adapter.checksum(split)).toBe(adapter.checksum(whole));
    });

    it('真实半步相位保留并进入 checksum；补半步后与整步到达同一逻辑状态', () => {
      const phased = adapter.create();
      const whole = adapter.create();
      adapter.stepBy(phased, adapter.dt * 1.5);
      adapter.stepBy(whole, adapter.dt);

      expect(adapter.frame(phased)).toBe(1);
      expect(adapter.accumulator(phased)).toBeCloseTo(adapter.dt * 0.5, 12);
      expect(adapter.accumulator(phased)).toBeGreaterThan(0);
      expect(adapter.checksum(phased)).not.toBe(adapter.checksum(whole));

      adapter.stepBy(phased, adapter.dt * 0.5);
      expect(adapter.frame(phased)).toBe(2);
      expect(adapter.accumulator(phased)).toBe(0);
      adapter.stepBy(whole, adapter.dt);
      expect(adapter.frame(whole)).toBe(2);
      expect(adapter.checksum(phased)).toBe(adapter.checksum(whole));
    });

    it('溢出 discard：整步丢弃、余量严格 ∈ [0, dt) 且不残留 ≈dt；真实小数余量保留', () => {
      const whole = adapter.create();
      adapter.stepBy(whole, adapter.dt * 60);
      expect(adapter.frame(whole)).toBe(8);
      const wholeRemainder = adapter.accumulator(whole);
      expect(wholeRemainder).toBeGreaterThanOrEqual(0);
      expect(wholeRemainder).toBeLessThan(adapter.dt);
      // 不残留 ≈fixedDt 边界值（Nov 旧病）也不清零丢真实相位（Jan 旧病，整步情形归一为 0）。
      expect(adapter.dt - wholeRemainder).toBeGreaterThan(adapter.dt * 1e-9);
      expect(wholeRemainder).toBe(0);

      const phased = adapter.create();
      adapter.stepBy(phased, adapter.dt * 60 + adapter.dt * 0.25);
      expect(adapter.frame(phased)).toBe(8);
      const remainder = adapter.accumulator(phased);
      expect(remainder).toBeCloseTo(adapter.dt * 0.25, 12);
      expect(remainder).toBeGreaterThan(0);
      expect(remainder).toBeLessThan(adapter.dt);

      adapter.stepBy(phased, adapter.dt * 0.75);
      expect(adapter.frame(phased)).toBe(9);
      expect(adapter.accumulator(phased)).toBe(0);
    });

    it('非法 delta（NaN／Infinity／负数）抛 RangeError + code invalid-delta，真值不变', () => {
      const engine = adapter.create();
      adapter.stepBy(engine, adapter.dt * 0.5);
      const frame = adapter.frame(engine);
      const accumulator = adapter.accumulator(engine);
      const checksum = adapter.checksum(engine);

      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -adapter.dt]) {
        let caught: unknown;
        try { adapter.invalidDelta(engine, bad)(); } catch (error) { caught = error; }
        expect(caught).toBeInstanceOf(RangeError);
        expect((caught as { code?: string }).code).toBe('invalid-delta');
        expect((caught as { canonicalCode?: string }).canonicalCode).toBe('invalid-delta');
      }
      expect(adapter.frame(engine)).toBe(frame);
      expect(adapter.accumulator(engine)).toBe(accumulator);
      expect(adapter.checksum(engine)).toBe(checksum);
    });
  });
}

describe('W-262 · 三引擎入口混用守卫', () => {
  function expectCode(fn: () => unknown, code: string): void {
    let caught: unknown;
    try { fn(); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { code?: string }).code).toBe(code);
  }

  it('December / January 公有 step() 在非边界抛 step-phase-misaligned 且真值不变；November 无公有 step', () => {
    const dec = new DecemberEngine(decemberLevel(), 7);
    dec.update(DEC_DT * 0.5);
    const decBefore = dec.computeChecksum();
    expectCode(() => dec.step(), 'step-phase-misaligned');
    expect(dec.state.frame).toBe(0);
    expect(dec.state.accumulator).toBeCloseTo(DEC_DT * 0.5, 12);
    expect(dec.computeChecksum()).toBe(decBefore);

    const jan = new JanuaryEngine(createArenaLevel({
      spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
      triggers: [],
    }), { seed: 1337, aiBehaviors: [], winWhenEnemiesDefeated: false });
    jan.advance(JAN_DT * 0.5);
    const janBefore = janChecksum(jan.state);
    expectCode(() => jan.step(), 'step-phase-misaligned');
    expect(jan.state.frame).toBe(0);
    expect(jan.state.accumulator).toBeCloseTo(JAN_DT * 0.5, 12);
    expect(janChecksum(jan.state)).toBe(janBefore);

    const nov = new NovemberEngine({ level: novLevel(), seed: 7 });
    expect((nov as unknown as { step?: unknown }).step).toBeUndefined();
  });
});
