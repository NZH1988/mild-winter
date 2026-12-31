/**
 * CustomProvider 模板 · 最小验证测试
 *
 * 用法：复制到 <你的游戏>/tests/enso/provider.test.ts（tests/ 子目录是硬要求，
 * 由 vitest include 白名单收录）。复制后 import 路径 '../src/provider.js' 正好对上，不用改。
 */

import { describe, expect, it } from 'vitest';
import { validateProvider } from '@mildwinter/enso';
import { CustomProvider, createCustomProvider } from '../../src/provider.js';

describe('CustomProvider · 纯 ENSO 自写 Provider 骨架', () => {
  it('validateProvider 零违规', () => {
    const r = validateProvider(new CustomProvider());
    expect(r.ok).toBe(true);
    expect(r.violations).toEqual([]);
  });

  it('五方法齐全且动作都声明过', () => {
    const p = createCustomProvider();
    const d = p.describe();
    expect(d.id).toBe('custom-provider');
    expect(d.ensoVersion).toBe('1.0');
    expect(d.timeModel).toBe('turn-based');
    expect(d.deterministic).toBe(true);
    expect(d.actionKinds).toEqual(['inc', 'reset-score']);
    for (const a of p.actions()) {
      expect(d.actionKinds).toContain(a.kind);
    }
  });

  it('act 推进逻辑帧，效果在下一帧快照可见', () => {
    const p = createCustomProvider();
    const f0 = p.snapshot().frame;
    expect(p.act({ kind: 'inc' }).ok).toBe(true);
    expect(p.snapshot().frame).toBe(f0 + 1);
    expect((p.snapshot().state as { score: number }).score).toBe(1);
  });

  it('拒绝未知动作带原因码，reset({ seed }) 回到初始并可复现', () => {
    const p = createCustomProvider();
    const r = p.act({ kind: 'jump' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('unknown-kind');
    p.act({ kind: 'inc' });
    p.reset({ seed: 7 });
    expect(p.snapshot().frame).toBe(0);
    expect((p.snapshot().state as { seed: number | null }).seed).toBe(7);
  });

  it('同 seed 同动作序列产出逐帧相等快照', () => {
    const run = (seed: number) => {
      const p = createCustomProvider({ seed });
      const frames: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        p.act({ kind: 'inc' });
        frames.push(JSON.stringify(p.snapshot()));
      }
      return frames;
    };
    expect(run(3)).toEqual(run(3));
  });
});
