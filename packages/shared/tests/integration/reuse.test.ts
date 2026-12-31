/**
 * W-106 集成测试 · reuse —— 断言 1 / 4：两个消费方用的是「同一份」packages/shared/src。
 *
 * 取证方式：importClosure()（真 import 图，见 helpers/import-graph.ts）。
 */

import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';

import { ROOT, importClosure, rel } from './helpers/import-graph';

const MINIMAL_ENTRY = resolve(ROOT, 'packages', 'shared', 'examples', 'minimal-game', 'src', 'game.ts');
const ENSO_ENTRY = resolve(ROOT, 'packages', 'shared', 'examples', 'with-enso', 'src', 'dice-duel.ts');

function sharedFiles(closure: Set<string>): Set<string> {
  return new Set([...closure].filter((f) => rel(f).startsWith('packages/shared/src/')));
}

describe('W-106 断言 1 / 4 · 两个消费方，同一套共享层', () => {
  it('两个入口的闭包都解析到 packages/shared/src 下的真实文件', () => {
    const minimal = sharedFiles(importClosure(MINIMAL_ENTRY));
    const enso = sharedFiles(importClosure(ENSO_ENTRY));

    expect(minimal.size).toBeGreaterThan(0);
    expect(enso.size).toBeGreaterThan(0);
    for (const f of [...minimal, ...enso]) {
      expect(rel(f)).toMatch(/^packages\/shared\/src\//);
      expect(rel(f)).not.toMatch(/node_modules/);
    }
  });

  it('断言4 · 路径断言：两边用到的是同一批物理文件（交集非空，非"各写一套"）', () => {
    const minimal = sharedFiles(importClosure(MINIMAL_ENTRY));
    const enso = sharedFiles(importClosure(ENSO_ENTRY));
    const shared = [...minimal].filter((f) => enso.has(f));

    // 至少共享 persistence（两边都做存档）与 prng 类型面
    expect(shared).toContain(resolve(ROOT, 'packages', 'shared', 'src', 'persistence', 'index.ts'));
    expect(shared).toContain(resolve(ROOT, 'packages', 'shared', 'src', 'prng', 'index.ts'));
    expect(shared.length).toBeGreaterThanOrEqual(2);
  });

  it('断言1 · 同一实现的文件证据：两边闭包里的 prng/persistence 实现文件逐个相同', () => {
    const minimal = sharedFiles(importClosure(MINIMAL_ENTRY));
    const enso = sharedFiles(importClosure(ENSO_ENTRY));

    // prng：两边共享同一位流与映射实现（不是各带一份拷贝）
    const minimalPrng = [...minimal].filter((f) => rel(f).startsWith('packages/shared/src/prng/'));
    const ensoPrng = [...enso].filter((f) => rel(f).startsWith('packages/shared/src/prng/'));
    for (const f of minimalPrng) {
      expect(ensoPrng).toContain(f);
    }

    // persistence：两消费方共用的工厂与后端文件相同（含 MemoryBackend——Node 下无浏览器也可跑）
    expect(minimal).toContain(resolve(ROOT, 'packages', 'shared', 'src', 'persistence', 'memory-backend.ts'));
    expect(enso).toContain(resolve(ROOT, 'packages', 'shared', 'src', 'persistence', 'memory-backend.ts'));
  });
});
