/**
 * W-103 · persistence 往返与生命周期——工单 §七 断言 1 / 8。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令），
 * 实测跑批由审计方（小浣熊）/代跑人执行。造红构造与预期现象见
 * 《W-103-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, MemoryBackend } from '../../src/persistence';

describe('W-103 · 往返与生命周期（roundtrip）', () => {
  it('断言 1 · save → load 往返，data 深相等（多形状快照）', () => {
    const persistence = createPersistence({
      namespace: 'roundtrip',
      version: 1,
      backend: new MemoryBackend(),
    });

    // 多形状快照：嵌套对象 / 数组 / 标量 / null / unicode——序列化丢任一字段即红
    const snapshots: unknown[] = [
      { player: { hp: 80, pos: { x: 12, y: -3 } }, score: 9750 },
      { inventory: ['sword', 'potion', { id: 7, qty: 2 }], flags: [true, false] },
      '纯字符串快照',
      42,
      true,
      null,
      { note: '存档✓ 中文与 emoji ✓' },
    ];

    snapshots.forEach((snapshot, i) => {
      const slot = `s${i}`;
      const saved = persistence.save(slot, snapshot);
      expect(saved).toEqual({ ok: true, slot });

      const loaded = persistence.load(slot);
      expect(loaded).toEqual({ ok: true, data: snapshot });
    });
  });

  it('断言 8 · remove() 后 load → not-found（且 list 不再含该 slot）', () => {
    const persistence = createPersistence({
      namespace: 'lifecycle',
      version: 1,
      backend: new MemoryBackend(),
    });

    expect(persistence.save('slot1', { hp: 100 })).toEqual({ ok: true, slot: 'slot1' });
    expect(persistence.load('slot1')).toEqual({ ok: true, data: { hp: 100 } });

    persistence.remove('slot1');

    const after = persistence.load('slot1');
    expect(after.ok).toBe(false);
    if (!after.ok) expect(after.reason).toBe('not-found');
    expect(persistence.list()).not.toContain('slot1');
  });

  it('辅助 · save 返回 SaveResult 成功形态；list 按字典序确定性输出', () => {
    const persistence = createPersistence({
      namespace: 'listorder',
      version: 1,
      backend: new MemoryBackend(),
    });
    // 故意乱序保存，list() 应输出字典序
    persistence.save('beta', 1);
    persistence.save('alpha', 2);
    persistence.save('charlie', 3);
    expect(persistence.list()).toEqual(['alpha', 'beta', 'charlie']);
  });
});
