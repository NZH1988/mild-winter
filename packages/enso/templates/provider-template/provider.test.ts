/**
 * Provider 模板 · 最小验证测试
 *
 * 用法：复制到 <你的游戏>/tests/provider.test.ts（tests/ 子目录是硬要求，
 * 本仓 vitest 只收录 packages/*\/tests/** 与 packages/*\/examples/**\/tests/**）。
 * 复制后 import 路径 '../src/provider.js' 正好对上，不用改。
 */

import { describe, expect, it } from 'vitest';
import { validateProvider } from '@mildwinter/enso';
import { CounterProvider } from '../src/provider.js';

describe('模板可用性', () => {
  it('挂载前校验零违规', () => {
    const r = validateProvider(new CounterProvider());
    expect(r.violations).toEqual([]);     // 非空跑前置：violations 列表本身可为空
    expect(r.ok).toBe(true);
  });

  it('五方法齐全且动作都声明过', () => {
    const p = new CounterProvider();
    const d = p.describe();
    expect(d.actionKinds).toEqual(['inc', 'double']);
    for (const a of p.actions()) {
      expect(d.actionKinds).toContain(a.kind);
    }
  });

  it('act 推进逻辑帧，效果在下一帧快照可见', () => {
    const p = new CounterProvider();
    const f0 = p.snapshot().frame;
    expect(p.act({ kind: 'inc' }).ok).toBe(true);
    expect(p.snapshot().frame).toBe(f0 + 1);
    expect((p.snapshot().state as { score: number }).score).toBe(1);
  });

  it('拒绝未知动作带原因码，reset 回到初始', () => {
    const p = new CounterProvider();
    const r = p.act({ kind: 'jump' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('unknown-kind');
    p.act({ kind: 'inc' });
    p.reset();
    expect(p.snapshot().frame).toBe(0);
  });
});
