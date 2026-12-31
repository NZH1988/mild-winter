/**
 * W-101 · `time` 逻辑时间——工单 §五 六条验收断言。
 *
 * 本文件只承载断言文本与构造说明；按大王 12-02 令与开工令 `20261209-234731`，
 * 施工人不执行测试，实测跑批由代跑方 / 独立审计方执行。
 * 造红构造与预期现象逐条见《W-101-自检报告-Loomy-20261209.md》。
 */

import { describe, expect, it } from 'vitest';
import { createGameClock } from '../../src/time';

describe('W-101 · createGameClock', () => {
  it('断言 1 · elapsed === frame * dt（≥3 组不同 (frame, tickRate)，工单 §五前置）', () => {
    const cases = [
      [1, 60],
      [97, 30],
      [12345, 120],
      [7, 144],
    ] as const;
    for (const [frame, tickRate] of cases) {
      const clock = createGameClock(frame, tickRate);
      // 关系式断言：dt 取实例属性，与 elapsed 同源比较
      expect(clock.elapsed).toBe(clock.frame * clock.dt);
    }
    // 数值锚点（右侧为可独立推导的表达式，非实现自证）：
    // 仅选乘 1 与 2 的幂缩放两组——这两类缩放在 IEEE-754 下尾数不变、往返精确，
    // 不会出现 frame*(1/tickRate) 与 frame/tickRate 两条路径差 1 ULP 的隐患
    expect(createGameClock(1, 60).elapsed).toBe(1 / 60);
    expect(createGameClock(2, 120).elapsed).toBe(2 / 120);
  });

  it('断言 2 · frame = 0 时 elapsed === 0', () => {
    const clock = createGameClock(0, 60);
    expect(clock.frame).toBe(0);
    // Object.is 排除 -0：dt 恒为正，0 * dt 必须是 +0
    expect(Object.is(clock.elapsed, 0)).toBe(true);
    expect(clock.elapsed).toBe(0);
  });

  it('断言 3 · dt === 1 / tickRate（tickRate 取 30/60/120）', () => {
    expect(createGameClock(0, 30).dt).toBe(1 / 30);
    expect(createGameClock(0, 60).dt).toBe(1 / 60);
    expect(createGameClock(0, 120).dt).toBe(1 / 120);
  });

  it('断言 4 · 返回对象键集恰为 frame/dt/elapsed，不含 pause/scale/now 等键', () => {
    const clock = createGameClock(5, 60);
    expect(Object.keys(clock)).toEqual(['frame', 'dt', 'elapsed']);
    expect(clock).not.toHaveProperty('pause');
    expect(clock).not.toHaveProperty('scale');
    expect(clock).not.toHaveProperty('now');
  });

  it('断言 4b · 外部不可改写（03 §4.5 验收：对象冻结，strict 下赋值抛 TypeError）', () => {
    const clock = createGameClock(5, 60);
    expect(Object.isFrozen(clock)).toBe(true);
    expect(() => {
      (clock as { frame: number }).frame = 99;
    }).toThrow(TypeError);
    expect(clock.frame).toBe(5);
    expect(() => {
      (clock as { elapsed: number }).elapsed = 1;
    }).toThrow(TypeError);
    // 与同参新实例比较（同构确定相等），避免跨浮点路径的 ULP 差异
    expect(clock.elapsed).toBe(createGameClock(5, 60).elapsed);
  });

  it('断言 5 · tickRate <= 0 或非有限数 → 抛 RangeError', () => {
    for (const bad of [0, -1, -60, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => createGameClock(1, bad)).toThrow(RangeError);
    }
  });

  it('断言 6 · frame < 0 或非整数 → 抛 RangeError', () => {
    // NaN / ±Infinity 均非整数（Number.isInteger 为 false），一并落入本断言
    for (const bad of [-1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => createGameClock(bad, 60)).toThrow(RangeError);
    }
  });
});
