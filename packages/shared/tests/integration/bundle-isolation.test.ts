/**
 * W-106 集成测试 · bundle-isolation —— 适量化与隔离（断言 2 / 6 / 8）。
 *
 * 断言 2 口径（小美 §七·五②）：数 minimal-game 消费方 src/** 里从
 * `@mildwinter/shared/<子路径>` 的直接 import 语句条数，≤3；不数传递依赖。
 * 前置：先断言计数 ≥1（排除"什么都没引"的假通过）。
 *
 * 断言 6 判据（小美 §七·五③）：从 minimal-game 入口做 import 图传递闭包，
 * 断言闭包不含 packages/shared/src/audio/**；本测试就是真 import 图（helpers/import-graph.ts）。
 *
 * 断言 8：time 模块（依赖叶子）的闭包不越过 src/time/ 边界（不 import 任何兄弟模块）。
 */

import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { ROOT, countDirectImports, importClosure, rel } from './helpers/import-graph';

const MINIMAL_ENTRY = resolve(ROOT, 'packages', 'shared', 'examples', 'minimal-game', 'src', 'game.ts');
const MINIMAL_SRC = resolve(ROOT, 'packages', 'shared', 'examples', 'minimal-game', 'src');

/** 消费方 src/** 的全部 .ts 文件（tests 不算消费方源码）。 */
function minimalSrcFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = resolve(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts')) out.push(p);
    }
  };
  walk(MINIMAL_SRC);
  return out;
}

describe('W-106 断言 2 · 适量化：minimal-game 直接 import ≤3', () => {
  it('前置 · 确实引用了共享层（排除"什么都没引"的假通过）', () => {
    const n = countDirectImports(minimalSrcFiles(), '@mildwinter/shared');
    expect(n).toBeGreaterThanOrEqual(1);
  });

  it('断言2 · 直接 import 数 ≤3（本单实测 =2：/prng + /persistence）', () => {
    const n = countDirectImports(minimalSrcFiles(), '@mildwinter/shared');
    expect(n).toBeLessThanOrEqual(3);
    expect(n).toBe(2); // 钉死当前值：多了要显式改这条，而不是静默变大
    // 可证伪性：计数器基于真 import 声明（helpers/import-graph.ts 的 AST 解析），
    // 给 src 加一条 `import … from '@mildwinter/shared/<子路径>'` 它就 +1；
    // 「加到 4 条应变红」的演练记录见 docs/共享层验收报告.md §证伪。
  });
});

describe('W-106 断言 6 · 只引 prng/persistence 时，闭包不含 audio', () => {
  it('minimal-game 入口闭包 ∩ packages/shared/src/audio/** = ∅', () => {
    const closure = importClosure(MINIMAL_ENTRY);
    const audioFiles = [...closure].filter((f) => rel(f).startsWith('packages/shared/src/audio/'));
    expect(audioFiles).toEqual([]);
  });

  it('闭包里出现的 shared 模块目录恰为消费方声明所需（prng + persistence）', () => {
    const closure = importClosure(MINIMAL_ENTRY);
    const modules = new Set(
      [...closure]
        .map((f) => rel(f))
        .filter((p) => p.startsWith('packages/shared/src/'))
        .map((p) => p.split('/')[3]),
    );
    expect([...modules].sort()).toEqual(['persistence', 'prng']);
  });
});

describe('W-106 断言 8 · time 是依赖叶子', () => {
  it('time/index.ts 闭包不越过 src/time/ 边界', () => {
    const timeIndex = resolve(ROOT, 'packages', 'shared', 'src', 'time', 'index.ts');
    const closure = importClosure(timeIndex);
    const outside = [...closure].filter((f) => !rel(f).startsWith('packages/shared/src/time/'));
    expect(outside).toEqual([]);
  });
});
