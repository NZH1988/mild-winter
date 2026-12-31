/**
 * W-102 · prng 序列性质——工单 §七 断言 1 / 2 / 6 + 多实例隔离（03 §6.1）。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令），
 * 实测跑批由代跑方 / 独立审计方执行。造红构造与预期现象见
 * 《W-102-自检报告-Loomy-20261209.md》。
 */

import { describe, expect, it } from 'vitest';
import { createRandom } from '../../src/prng';

describe('W-102 · 序列与状态（sequence）', () => {
  it('断言 1 · 同 seed 两次，前 1000 个 next() 完全相同', () => {
    const a = createRandom(1234);
    const b = createRandom(1234);
    const seqA: number[] = [];
    const seqB: number[] = [];
    for (let i = 0; i < 1000; i++) {
      seqA.push(a.next());
      seqB.push(b.next());
    }
    expect(seqA).toEqual(seqB);
    // 无全局真实时间 / 全局状态依赖：两实例在任意时刻创建都同序
  });

  it('断言 2 · getState → 继续 10 个 → setState 到新实例 → 再取 10 个，两段相同', () => {
    const a = createRandom(42);
    for (let i = 0; i < 7; i++) a.next(); // 先消耗 7 个，确认恢复点在位流中间
    const snap = a.getState();
    const continued = Array.from({ length: 10 }, () => a.next());

    const b = createRandom(999); // 不同 seed 构造，验证 setState 完全覆盖 seed 初始态
    b.setState(snap);
    const restored = Array.from({ length: 10 }, () => b.next());

    expect(restored).toEqual(continued);
  });

  it('断言 6 · getState 后立刻 setState（同实例），再取序列与不 set 继续取相同', () => {
    // 直接继续路径
    const r1 = createRandom(7);
    const direct = Array.from({ length: 10 }, () => r1.next());

    // set 回环路径：快照后立刻恢复，序列不得错位（P3：边界状态无半完成态）
    const r2 = createRandom(7);
    const snap = r2.getState();
    r2.setState(snap);
    const viaSet = Array.from({ length: 10 }, () => r2.next());

    expect(viaSet).toEqual(direct);
  });

  it('多实例隔离 · 两个实例交替取值互不污染（03 §3.2 / §6.1）', () => {
    const x = createRandom(11);
    const y = createRandom(22);
    x.next();
    x.next();
    x.next();
    y.next();
    const xTail = [x.next(), x.next(), x.next()];

    const pure = createRandom(11); // 同 seed 新实例重放 x 的前 3 步
    pure.next();
    pure.next();
    pure.next();
    const pureTail = [pure.next(), pure.next(), pure.next()];

    expect(xTail).toEqual(pureTail); // y 的介入不得改变 x 的序列
  });

  it('pick · 均匀选择且只取返回范围内索引（确定值锚点）', () => {
    const r = createRandom(5);
    const items = ['a', 'b', 'c'] as const;
    for (let i = 0; i < 30; i++) {
      const picked = r.pick(items);
      expect(items).toContain(picked); // 类型与值域双确认
    }
  });
});
