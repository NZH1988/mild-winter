/**
 * W-262 · 阶段十七 HB-01：January 固定步时钟契约对齐
 *
 * 覆盖：
 *   1. 缺省 maxSubSteps 统一为 8（原 6）；取消 advance 的 0.25s 预夹断；
 *   2. state.time 恒由 frame × fixedDt 派生（不再浮点累加漂移）；
 *   3. advance(5×dt) 与 5×advance(dt)：frame / time / accumulator / checksum 一致；
 *      累加与减步后做 fixedDt × 1e-9 边界吸附；真实小数相位保留并进入 checksum；
 *   4. 溢出 discard 保留 [0, fixedDt) 小数余量（不再清零）；
 *   5. 非法 delta（NaN／Infinity／负数）抛 RangeError + code 'invalid-delta'（message 原样）；
 *   6. step() 非边界抛 code 'step-phase-misaligned' 且抛前不改真值；stepOnce() 仅 paused 且先归零 acc；
 *   7. 快照校验拒绝 time !== frame × fixedDt 的非自洽快照。
 */

import { describe, expect, it } from 'vitest';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { checksum } from '../../src/prng.js';
import { emptyInput, vec3 } from '../../src/types.js';
import { PHYSICS_DT } from '../../src/types.js';
import { payloadOf } from '../envelope-helpers.js';

const DT = PHYSICS_DT;

function setup(): GameEngine {
  const level = createArenaLevel({
    spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
    triggers: [],
  });
  return new GameEngine(level, { seed: level.seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

function expectInvalidDelta(fn: () => unknown, message: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(RangeError);
  expect((caught as { code?: string }).code).toBe('invalid-delta');
  expect((caught as { canonicalCode?: string }).canonicalCode).toBe('invalid-delta');
  expect((caught as Error).message).toBe(message);
}

function expectCoded(fn: () => unknown, ctor: new (...args: never[]) => Error, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(ctor);
  expect((caught as { code?: string }).code).toBe(code);
}

describe('W-262 · January 固定步时钟（HB-01）', () => {
  it('缺省 maxSubSteps 统一为 8', () => {
    const engine = setup();
    expect(engine.config.maxSubSteps).toBe(8);
  });

  it('advance(5×DT) 与 5×advance(DT)：frame / time / accumulator / checksum 一致', () => {
    const a = setup();
    const b = setup();
    expect(a.advance(DT * 5)).toBe(5);
    for (let i = 0; i < 5; i++) expect(b.advance(DT)).toBe(1);

    expect(a.state.frame).toBe(5);
    expect(b.state.frame).toBe(5);
    expect(a.state.time).toBe(5 * DT);
    expect(a.state.time).toBe(b.state.time);
    expect(a.state.accumulator).toBe(0);
    expect(b.state.accumulator).toBe(0);
    expect(checksum(a.state)).toBe(checksum(b.state));
  });

  it('state.time 恒由 frame × fixedDt 派生：连跑 10,000 步零漂移', () => {
    const engine = setup();
    for (let i = 1; i <= 10000; i++) engine.step();
    expect(engine.state.frame).toBe(10000);
    expect(engine.state.time).toBe(10000 * DT);
    // 旧口径浮点累加在 10,000 步会漂 ~2.48e-11，这里必须精确相等。
    expect(engine.state.time).toBe(engine.state.frame * engine.config.fixedDt);
  });

  it('边界吸附归一化与真实相位保留：半步余量进入 checksum 且可被下一步补上', () => {
    const halfA = setup();
    const halfB = setup();
    const whole = setup();
    halfA.advance(DT * 0.5);
    for (let i = 0; i < 5; i++) halfB.advance(DT * 0.1);
    whole.advance(DT);

    expect(halfA.state.frame).toBe(0);
    expect(halfA.state.accumulator).toBeCloseTo(DT * 0.5, 12);
    expect(halfB.state.accumulator).toBeCloseTo(DT * 0.5, 12);
    expect(halfA.state.accumulator).toBe(halfB.state.accumulator);
    expect(checksum(halfA.state)).toBe(checksum(halfB.state));
    // 半步相位真实可区分（accumulator 在 checksum 内）。
    expect(checksum(halfA.state)).not.toBe(checksum(whole.state));

    // 分 10 次 advance(DT/10) 与一次 advance(DT) 落在同一边界（浮点尾差被吸附归零）。
    const split = setup();
    for (let i = 0; i < 10; i++) split.advance(DT / 10);
    expect(split.state.frame).toBe(1);
    expect(split.state.accumulator).toBe(0);
    expect(checksum(split.state)).toBe(checksum(whole.state));

    // 半步余量再补半步恰好推进一步。
    halfA.advance(DT * 0.5);
    expect(halfA.state.frame).toBe(1);
    expect(halfA.state.accumulator).toBe(0);
    expect(checksum(halfA.state)).toBe(checksum(whole.state));
  });

  it('溢出 discard 保留 [0, DT) 小数余量（不再清零）；maxSubSteps 默认 8', () => {
    const whole = setup();
    expect(whole.advance(DT * 60)).toBe(8);
    expect(whole.state.frame).toBe(8);
    expect(whole.state.accumulator).toBe(0);
    expect(whole.state.accumulator).toBeLessThan(DT);

    const phased = setup();
    expect(phased.advance(DT * 60 + DT * 0.25)).toBe(8);
    expect(phased.state.frame).toBe(8);
    expect(phased.state.accumulator).toBeCloseTo(DT * 0.25, 12);
    expect(phased.state.accumulator).toBeGreaterThan(0);
    expect(phased.state.accumulator).toBeLessThan(DT);

    // 保留的 0.25 步余量不丢：再补 0.75 步恰好推进一步，不补跑被丢弃的整步。
    expect(phased.advance(DT * 0.75)).toBe(1);
    expect(phased.state.frame).toBe(9);
    expect(phased.state.accumulator).toBe(0);
  });

  it('取消 advance 的 0.25s 预夹断：上限只由 maxSubSteps 表达，大 dt 不丢小数余量', () => {
    const engine = setup();
    // 旧行为：advance(0.5) 被夹到 0.25s 只走 6 步并丢余量；新行为：0.5s = 30 步 → 走满 8 步 discard 整步。
    expect(engine.advance(0.5)).toBe(8);
    expect(engine.state.frame).toBe(8);
    expect(engine.state.accumulator).toBe(0);

    const phased = setup();
    // 0.5s + 0.25 步：旧行为夹到 0.25s 丢相位；新行为 8 步后保留 0.25 步余量。
    expect(phased.advance(0.5 + DT * 0.25)).toBe(8);
    expect(phased.state.frame).toBe(8);
    expect(phased.state.accumulator).toBeCloseTo(DT * 0.25, 12);
    expect(phased.state.accumulator).toBeLessThan(DT);
  });

  it('非法 delta（NaN／Infinity／负数）抛 RangeError + code invalid-delta，真值不变', () => {
    const engine = setup();
    engine.advance(DT * 0.5);
    const before = engine.getSnapshot();
    const beforeChecksum = checksum(engine.state);

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -DT]) {
      expectInvalidDelta(() => engine.advance(bad), 'deltaSeconds 必须是非负有限数');
    }
    expect(engine.state.frame).toBe(0);
    expect(engine.getSnapshot()).toEqual(before);
    expect(checksum(engine.state)).toBe(beforeChecksum);
  });

  it('step() 非边界抛 step-phase-misaligned 且抛前不改任何真值（含回放记录）', () => {
    const engine = setup();
    engine.advance(DT * 0.5);
    expect(engine.state.accumulator).toBeCloseTo(DT * 0.5, 12);
    engine.startRecording();
    const frame = engine.state.frame;
    const time = engine.state.time;
    const accumulator = engine.state.accumulator;
    const beforeChecksum = checksum(engine.state);

    expectCoded(() => engine.step(), Error, 'step-phase-misaligned');
    expect(engine.state.frame).toBe(frame);
    expect(engine.state.time).toBe(time);
    expect(engine.state.accumulator).toBe(accumulator);
    expect(checksum(engine.state)).toBe(beforeChecksum);
    // 抛前未写入回放操作/输入/校验和记录。
    const envelope = engine.stopRecording();
    const payload = payloadOf(envelope);
    expect(payload.operations).toEqual([]);
    expect(payload.inputs).toEqual([]);
    expect(payload.checksums).toEqual([]);
    expect(payload.operationChecksums).toEqual([]);

    // 补完当前步边界后 step() 合法；边界上 advance 与 step 交替不错位。
    engine.advance(DT * 0.5);
    expect(engine.state.frame).toBe(1);
    expect(engine.state.accumulator).toBe(0);
    expect(engine.step()).toBe(true);
    expect(engine.state.frame).toBe(2);
    expect(engine.state.time).toBe(2 * DT);
    expect(engine.advance(DT)).toBe(1);
    expect(engine.state.frame).toBe(3);
    expect(engine.step()).toBe(true);
    expect(engine.state.frame).toBe(4);
    expect(engine.state.accumulator).toBe(0);
  });

  it('stepOnce() 仅 paused 时推进一个固定步且调用前先归零 accumulator', () => {
    const engine = setup();
    expect(engine.stepOnce()).toBe(false);
    expect(engine.state.frame).toBe(0);

    engine.setPaused(true);
    expect(engine.stepOnce()).toBe(true);
    expect(engine.state.frame).toBe(1);
    expect(engine.state.accumulator).toBe(0);
    expect(engine.stepOnce()).toBe(true);
    expect(engine.state.frame).toBe(2);
    expect(engine.state.time).toBe(2 * DT);
  });

  it('快照校验拒绝 time !== frame × fixedDt 的非自洽快照', () => {
    const engine = setup();
    engine.advance(DT);
    const valid = engine.getSnapshot();
    expect(valid.state.frame).toBe(1);
    expect(valid.state.time).toBe(DT);

    const restored = setup();
    expect(() => restored.restoreSnapshot(valid)).not.toThrow();
    expect(restored.state.frame).toBe(1);
    expect(restored.state.time).toBe(DT);

    const drifted = structuredClone(valid);
    drifted.state.time = DT + 1e-12;
    expect(() => restored.restoreSnapshot(drifted)).toThrow(/time/i);

    const stale = structuredClone(valid);
    stale.state.time = 123;
    expect(() => restored.restoreSnapshot(stale)).toThrow(/time/i);
    // 被拒快照不改运行态。
    expect(restored.state.frame).toBe(1);
    expect(restored.state.time).toBe(DT);
    expect(restored.state.accumulator).toBe(0);
  });

  it('未暂停时 step() 带显式输入照常推进（守卫不影响合法调用）', () => {
    const engine = setup();
    expect(engine.step({ ...emptyInput(), move: { x: 1, y: 0 } })).toBe(true);
    expect(engine.state.frame).toBe(1);
    expect(engine.state.time).toBe(DT);
  });
});
