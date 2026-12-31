/**
 * W-103 · persistence 命名空间与实例隔离——工单 §七 断言 6 / 7。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-103-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, MemoryBackend } from '../../src/persistence';

describe('W-103 · 命名空间与实例隔离（isolation）', () => {
  it('断言 6 · 同一后端、两个命名空间，同 slot 名互不覆盖', () => {
    const backend = new MemoryBackend(); // 共享同一后端（如浏览器同一个 localStorage）
    const gameA = createPersistence({ namespace: 'gameA', version: 1, backend });
    const gameB = createPersistence({ namespace: 'gameB', version: 1, backend });

    expect(gameA.save('slot1', { owner: 'A' })).toEqual({ ok: true, slot: 'slot1' });
    expect(gameB.save('slot1', { owner: 'B' })).toEqual({ ok: true, slot: 'slot1' });

    // 各读各的——若实现用全局 key（无命名空间前缀），后写者覆盖先写者 → 红
    const fromA = gameA.load('slot1');
    const fromB = gameB.load('slot1');
    expect(fromA).toEqual({ ok: true, data: { owner: 'A' } });
    expect(fromB).toEqual({ ok: true, data: { owner: 'B' } });
  });

  it('断言 7 · list() 只列本实例命名空间内的 slot', () => {
    const backend = new MemoryBackend();
    const gameA = createPersistence({ namespace: 'gameA', version: 1, backend });
    const gameB = createPersistence({ namespace: 'gameB', version: 1, backend });

    gameA.save('s1', 1);
    gameA.save('s2', 2);
    gameB.save('s3', 3);

    expect(gameA.list()).toEqual(['s1', 's2']); // 不含 s3 → 列出全部即红
    expect(gameB.list()).toEqual(['s3']); // 不含 s1 / s2
  });

  it('前缀防混叠 · ns=a 的 list 不混入 ns=ab 的 slot（前缀设计见自检报告 §二）', () => {
    const backend = new MemoryBackend();
    const nsA = createPersistence({ namespace: 'a', version: 1, backend });
    const nsAB = createPersistence({ namespace: 'ab', version: 1, backend });

    nsA.save('x', 1);
    nsAB.save('x', 2);

    expect(nsA.list()).toEqual(['x']);
    expect(nsA.load('x')).toEqual({ ok: true, data: 1 }); // 仍是 a 自己的档
    expect(nsAB.load('x')).toEqual({ ok: true, data: 2 });
  });

  it('后端实例隔离 · 同命名空间、不同后端实例，互不可见', () => {
    const backend1 = new MemoryBackend();
    const backend2 = new MemoryBackend();
    const store1 = createPersistence({ namespace: 'same-ns', version: 1, backend: backend1 });
    const store2 = createPersistence({ namespace: 'same-ns', version: 1, backend: backend2 });

    store1.save('slot', { from: 'backend1' });
    store2.save('slot', { from: 'backend2' });

    expect(store1.load('slot')).toEqual({ ok: true, data: { from: 'backend1' } });
    expect(store2.load('slot')).toEqual({ ok: true, data: { from: 'backend2' } });
    expect(store1.list()).toEqual(['slot']);
  });

  it('remove 隔离 · A 命名空间 remove 不影响 B 命名空间同 slot', () => {
    const backend = new MemoryBackend();
    const gameA = createPersistence({ namespace: 'gameA', version: 1, backend });
    const gameB = createPersistence({ namespace: 'gameB', version: 1, backend });

    gameA.save('shared-name', { owner: 'A' });
    gameB.save('shared-name', { owner: 'B' });

    gameA.remove('shared-name');

    expect(gameA.load('shared-name').ok).toBe(false);
    expect(gameB.load('shared-name')).toEqual({ ok: true, data: { owner: 'B' } });
  });
});
