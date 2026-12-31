/**
 * W-102 · prng 失败语义——工单 §七 断言 7（六种非法输入各抛错）
 *        + 口径挂起项（seed / range 超域）+ 不静默重置的序列级验证。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-102-自检报告-Loomy-20261209.md》。
 *
 * 六种失败语义的编号口径（工单 §六表格的四行展开）：
 *   ① nextInt(min > max)　② min 非整数/非有限　③ max 非整数/非有限
 *   ④ pick([])　⑤ setState 形态非法　⑥ setState 值域非法
 *   另两项施工口径（range > 2^32 抛错、seed 非法抛错）已经小美 2026-12-10 全认可
 *   （开工令 20261210-173808-73883a 摘录），转正式口径。
 *
 * 2026-12-10 修复（开工令 20261210-173808-73883a）：F2——「非法 setState 被拒后
 * 实例继续原序列」用例自比错位（baseline 取自位置 4、replay 只重放 2 个就取样，
 * 两样本永不相等 → 恒红；MCode 审计发现，实现无误），改为比较位置严格对齐。
 */

import { describe, expect, it } from 'vitest';
import { createRandom } from '../../src/prng';
import type { RandomState } from '../../src/prng';

describe('W-102 · 失败语义（errors）', () => {
  // 共享实例只走抛错路径：所有校验先于位流消耗，用例间无状态串扰
  const rng = createRandom(1);

  it('① nextInt(min > max) → 抛 RangeError', () => {
    expect(() => rng.nextInt(5, 3)).toThrow(RangeError);
    expect(() => rng.nextInt(1, 0)).toThrow(RangeError);
  });

  it('② min 非整数 / 非有限 → 抛 RangeError', () => {
    expect(() => rng.nextInt(0.5, 3)).toThrow(RangeError);
    expect(() => rng.nextInt(Number.NaN, 3)).toThrow(RangeError);
    expect(() => rng.nextInt(Number.POSITIVE_INFINITY, 3)).toThrow(RangeError);
  });

  it('③ max 非整数 / 非有限 → 抛 RangeError', () => {
    expect(() => rng.nextInt(0, 3.5)).toThrow(RangeError);
    expect(() => rng.nextInt(0, Number.NaN)).toThrow(RangeError);
    expect(() => rng.nextInt(0, Number.NEGATIVE_INFINITY)).toThrow(RangeError);
  });

  it('④ pick([]) → 抛 RangeError', () => {
    expect(() => rng.pick([])).toThrow(RangeError);
  });

  it('⑤ setState 形态非法 → 抛 RangeError（null / 缺字段 / 字段非数）', () => {
    expect(() => rng.setState(null as unknown as RandomState)).toThrow(RangeError);
    expect(() => rng.setState(undefined as unknown as RandomState)).toThrow(RangeError);
    expect(() => rng.setState({} as unknown as RandomState)).toThrow(RangeError);
    expect(() => rng.setState({ state: '7' } as unknown as RandomState)).toThrow(RangeError);
  });

  it('⑥ setState 值域非法 → 抛 RangeError（负数 / 超 2^32-1 / 小数 / NaN）', () => {
    expect(() => rng.setState({ state: -1 })).toThrow(RangeError);
    expect(() => rng.setState({ state: 4294967296 })).toThrow(RangeError);
    expect(() => rng.setState({ state: 1.5 })).toThrow(RangeError);
    expect(() => rng.setState({ state: Number.NaN })).toThrow(RangeError);
  });

  it('非法 setState 被拒后实例继续原序列（"不得静默回初始 seed" 的序列级验证，F2 修复）', () => {
    const r = createRandom(9);
    const snap = r.getState(); // 位置 0（未消耗）
    r.next();
    r.next(); // 位置 2
    const baseline = [r.next(), r.next()]; // 位置 4 取样（共消耗 4 个）

    expect(() => r.setState({ state: -1 })).toThrow(RangeError);
    const afterRejected = [r.next(), r.next()]; // 被拒后续取：位置 4 → 6

    // 独立重放对照（F2 修复点：比较位置严格对齐——审计 F2 指出原用例
    // baseline 取自位置 4、replay 只重放 2 个就取样，两样本永不相等）：
    //   replay 从 snap 快进到位置 4（补齐 2 次 next()，共 4 次）→ 取样应等于 baseline；
    //   再快进到位置 6 → 取样应等于 afterRejected。
    //   若非法 setState 被静默处理（重置到初始 seed 或污染状态），
    //   afterRejected 与干净序列位置 6 失配 → 红；实现正确则逐位相等（P3）。
    const replay = createRandom(9);
    replay.setState(snap);
    replay.next();
    replay.next();
    const replayAt4 = [replay.next(), replay.next()];
    expect(replayAt4).toEqual(baseline);
    const replayAt6 = [replay.next(), replay.next()];
    expect(afterRejected).toEqual(replayAt6);
    // 终态逐位一致：被拒的 setState 不消耗、不扰动位流
    expect(r.getState()).toEqual(replay.getState());
  });

  it('range > 2^32 → 抛 RangeError（原挂起口径，小美 2026-12-10 全认可转正式）', () => {
    expect(() => rng.nextInt(0, 4294967296)).toThrow(RangeError);
    expect(() => rng.nextInt(-2147483648, 2147483648)).toThrow(RangeError);
  });

  it('seed 非法 → 抛 RangeError（原挂起口径，小美 2026-12-10 全认可转正式）', () => {
    expect(() => createRandom(-1)).toThrow(RangeError);
    expect(() => createRandom(1.5)).toThrow(RangeError);
    expect(() => createRandom(4294967296)).toThrow(RangeError);
    expect(() => createRandom(Number.NaN)).toThrow(RangeError);
  });

  it('边界有效值 · range = 2^32 闭区间端点（恒等映射路径）可正常取值', () => {
    const r = createRandom(3);
    const v = r.nextInt(-2147483648, 2147483647);
    expect(Number.isInteger(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(-2147483648);
    expect(v).toBeLessThanOrEqual(2147483647);
  });
});
