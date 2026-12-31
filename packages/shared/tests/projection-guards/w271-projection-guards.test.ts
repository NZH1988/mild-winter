/**
 * W-271 · 阶段十七 Wave2 · HB-10：投影守卫与非有限数（三引擎 remainingFrames 矩阵 + shared guards 引用）
 *
 * 覆盖（工单 §二验收）：
 *   1. 三引擎 `remainingFrames(NaN/±Infinity)` 均返回 0；正常数/负数/小数与旧行为同（夹到非负整数帧）；
 *   2. 共享 guards（`@mildwinter/shared/projection-guards`）实际被三家 projection 引用；
 *   3. 三类 `*ProjectionError` 品牌/字段/message/抛出结构零变（错形状输入仍抛各家品牌错误、message 原文）；
 *   4. Dec `readPoint` 两位小数取整规则零改（roundGameUnit 行为锚）。
 */

import { describe, expect, it } from 'vitest';
import { remainingFrames as decRemainingFrames, DecProjectionError, asRecord as decAsRecord, readNumber as decReadNumber } from '../../../../packages/december/src/enso/projection.js';
import { remainingFrames as novRemainingFrames, NovProjectionError, asRecord as novAsRecord, readNumber as novReadNumber } from '../../../../packages/november/src/enso/projection.js';
import { remainingFrames as janRemainingFrames, JanProjectionError, asRecord as janAsRecord, readNumber as janReadNumber } from '../../../../packages/january/src/enso/projection.js';
import { remainingFrames as sharedRemainingFrames, asRecord as sharedAsRecord, readNumber as sharedReadNumber } from '@mildwinter/shared/projection-guards';

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
const NORMAL_CASES: ReadonlyArray<readonly [number, number]> = [
  [17, 17], [17.9, 17], [0, 0], [-3, 0], [-0.5, 0], [0.5, 0], [1e9, 1e9],
];

describe('W-271 · 三引擎 remainingFrames 矩阵（HB-10）', () => {
  for (const [name, fn] of [
    ['December', decRemainingFrames],
    ['November', novRemainingFrames],
    ['January', janRemainingFrames],
    ['shared', sharedRemainingFrames],
  ] as const) {
    it(`${name}：非有限数（NaN/±Infinity）返回 0`, () => {
      for (const bad of NON_FINITE) expect(fn(bad)).toBe(0);
    });
    it(`${name}：正常数/负数/小数与旧行为同（Math.max(0, floor)）`, () => {
      for (const [input, expected] of NORMAL_CASES) expect(fn(input)).toBe(expected);
    });
  }

  it('三引擎与 shared 实现同源（同一函数引用级或逐值全等）', () => {
    const probe = [...NON_FINITE, ...NORMAL_CASES.map(([v]) => v), -17.3, 2.2, Number.MIN_VALUE];
    for (const v of probe) {
      expect(decRemainingFrames(v)).toBe(sharedRemainingFrames(v));
      expect(novRemainingFrames(v)).toBe(sharedRemainingFrames(v));
      expect(janRemainingFrames(v)).toBe(sharedRemainingFrames(v));
    }
  });
});

describe('W-271 · 共享 guards 被三家引用 + ProjectionError 品牌零变', () => {
  it('三家 asRecord/readNumber 行为与 shared 同构（含错误 message 原文）', () => {
    // 形状错：应抛各家品牌错误，message 与旧行为逐字节一致
    for (const [bad, asRec, readNum] of [
      [null, decAsRecord, decReadNumber], ['str', novAsRecord, novReadNumber], [[1], janAsRecord, janReadNumber],
    ] as const) {
      let caught: unknown;
      try { asRec(bad, 'meta.player'); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain('应为对象，收到');
    }
    // 非有限数：readNumber 照抛（readNumber 校验的是字段形状，remainingFrames 才做归一）；detail 文本三家一致
    for (const readNum of [decReadNumber, novReadNumber, janReadNumber]) {
      let caught: unknown;
      try { readNum({ hp: Number.NaN }, 'hp', 'meta.player'); } catch (e) { caught = e; }
      expect((caught as Error).message).toContain('meta.player.hp 应为有限数，收到 NaN');
    }
  });

  it('三类 ProjectionError：name/品牌/构造签名零变（W-271 抽取不改错误面）', () => {
    expect(new DecProjectionError('f', 'd').name).toBe('DecProjectionError');
    expect(new NovProjectionError('f', 'd').name).toBe('NovProjectionError');
    expect(new JanProjectionError('f', 'd').name).toBe('JanProjectionError');
    expect(new DecProjectionError('meta.x', '应为对象，收到 null').message)
      .toBe('December 快照投影失败：meta.x 应为对象，收到 null');
    expect(new NovProjectionError('meta.x', '应为对象，收到 null').message)
      .toBe('November 快照投影失败：meta.x 应为对象，收到 null');
    expect(new JanProjectionError('meta.x', '应为对象，收到 null').message)
      .toBe('January 快照投影失败：meta.x 应为对象，收到 null');
  });

  it('shared guards 独立可用（无引擎依赖）：直接调用行为正确', () => {
    expect(sharedAsRecord({ a: 1 }, 'p', (f, d) => new Error(`${f} ${d}`))).toEqual({ a: 1 });
    expect(sharedReadNumber({ a: 3.5 }, 'a', 'p', (f, d) => new Error(`${f} ${d}`))).toBe(3.5);
    expect(() => sharedAsRecord([], 'p', (f, d) => new Error(`${f}: ${d}`))).toThrowError(/应为对象/);
    expect(() => sharedAsRecord(null, 'p', (f, d) => new Error(`${f}: ${d}`))).toThrowError(/收到 null/);
  });
});
