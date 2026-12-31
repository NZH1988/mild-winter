/**
 * W-137 · `checkSerializable` 的容器盲区（小美自做，ENSO 归架构师维护）。
 *
 * 旧实现只 `Array.isArray` 分叉、其余一律 `Object.entries`；
 * 而 `Object.entries` 对 `Map` / `Set` / `Date` / `RegExp` 返回空数组，
 * 于是这些值被当成「没有子节点的普通对象」直接放行。
 *
 * 最严重的一例：`new Map([['hp', Infinity]])` —— 旧实现零违规，
 * 而标准 codec 的 Map 分支能把 string 键 Map 存下去 ⇒ **内存里的坏值两道防线都看不见**。
 *
 * 本文件的每一条都用「旧实现会怎样」对照，确保断言不是恒真。
 */

import { describe, expect, it } from 'vitest';

import { checkSerializable } from '../src/validate.js';
import { guardProvider, EnsoSnapshotRejectedError } from '../src/guard.js';
import type { EnsoFrame, EnsoProvider, EnsoSnapshot, EnsoAction } from '../src/types.js';

/** 旧实现（Object.entries 分叉）的行为复刻，只为证明"新用例在旧代码上必红"。 */
function oldCheckSerializable(value: unknown): string[] {
  const hits: string[] = [];
  const ancestors = new WeakSet<object>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'function') {
      hits.push(`function@${path}`);
      return;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'number' && !Number.isFinite(node)) hits.push(`non-finite@${path}`);
      if (node === undefined) hits.push(`undefined@${path}`);
      return;
    }
    if (ancestors.has(node)) {
      hits.push(`circular@${path}`);
      return;
    }
    ancestors.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
    } else {
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        walk(child, `${path}.${key}`);
      }
    }
    ancestors.delete(node);
  };
  walk(value, '$');
  return hits;
}

describe('W-137 · checkSerializable 必须走进容器内部', () => {
  // ── 验收 1：Map 里的坏值 ────────────────────────────────────────────
  it('Map 的值含 Infinity → 检出（旧实现放行）', () => {
    const v = new Map<string, unknown>([['hp', Number.POSITIVE_INFINITY]]);
    // 非空跑前置：先证明旧实现真的放行，否则下面的断言可能恒真
    expect(oldCheckSerializable(v)).toEqual([]);

    const r = checkSerializable(v);
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('"hp"');
  });

  it('Map 的值含 NaN → 检出', () => {
    const r = checkSerializable({ m: new Map([['x', Number.NaN]]) });
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('"x"');
  });

  it('嵌套 Map（Map 里套 Map）→ 递归到最内层坏值', () => {
    const inner = new Map<string, unknown>([['deep', Number.POSITIVE_INFINITY]]);
    const r = checkSerializable({ outer: new Map([['mid', inner]]) });
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('"deep"');
  });

  // ── 验收 2：Set 里的坏值 ────────────────────────────────────────────
  it('Set 的成员含 Infinity → 检出（旧实现放行）', () => {
    const v = new Set<unknown>([1, Number.POSITIVE_INFINITY]);
    expect(oldCheckSerializable(v)).toEqual([]);

    const r = checkSerializable(v);
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('Set 元素');
  });

  it('Set 的成员含 undefined → 检出', () => {
    const r = checkSerializable(new Set<unknown>([undefined]));
    expect(r.violations).toContain('not-serializable');
  });

  // ── 验收 3：Map 非 string 键（与 codec 同口径）──────────────────────
  it('Map 的非 string 键 → 检出（旧实现放行；codec 同样拒收）', () => {
    const v = new Map<unknown, unknown>([
      [1, 'a'],
      [true, 'b'],
    ]);
    expect(oldCheckSerializable(v)).toEqual([]);

    const r = checkSerializable(v);
    expect(r.violations).toContain('not-serializable');
    const text = r.details.join('\n');
    expect(text).toContain('非 string');
    expect(text).toContain('1');
  });

  it('Map 非 string 键与坏值同时存在 → 两条都报', () => {
    const v = new Map<unknown, unknown>([[1, Number.POSITIVE_INFINITY]]);
    const r = checkSerializable(v);
    expect(r.violations.filter((x) => x === 'not-serializable').length).toBeGreaterThanOrEqual(2);
  });

  // ── 验收 4：Date / RegExp（codec 拒收）────────────────────────────
  it('Date → 检出（旧实现放行）', () => {
    const v = { at: new Date(0) };
    expect(oldCheckSerializable(v)).toEqual([]);

    const r = checkSerializable(v);
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('Date');
  });

  it('RegExp → 检出（旧实现放行）', () => {
    const v = { re: /x/g };
    expect(oldCheckSerializable(v)).toEqual([]);

    const r = checkSerializable(v);
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('RegExp');
  });

  // ── 验收 6：不许误伤合法值（防过度拦截）────────────────────────────
  it('干净的 Map / Set / 普通对象 → 通过', () => {
    const v = {
      m: new Map<string, unknown>([['a', 1]]),
      s: new Set<unknown>([1, 'two', { k: 3 }]),
      arr: [1, 2, { nested: 'ok' }],
    };
    const r = checkSerializable(v);
    expect(r.violations).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('空 Map / 空 Set → 通过', () => {
    const r = checkSerializable({ m: new Map(), s: new Set() });
    expect(r.ok).toBe(true);
  });

  // ── 环检测在容器内部仍有效（不能被 Map/Set 分支绕过）────────────────
  it('Map 内部的自引用 → 仍报 circular-reference', () => {
    const m = new Map<string, unknown>();
    m.set('self', m);
    expect(checkSerializable(m).violations).toContain('circular-reference');
  });

  it('Set 内部的自引用 → 仍报 circular-reference', () => {
    const s = new Set<unknown>();
    s.add({ back: s });
    expect(checkSerializable(s).violations).toContain('circular-reference');
  });

  it('Map 与 Set 交叉引用 → 仍报 circular-reference', () => {
    const m = new Map<string, unknown>();
    const s = new Set<unknown>([m]);
    m.set('s', s);
    expect(checkSerializable(m).violations).toContain('circular-reference');
  });

  // ── DAG 不误判：容器里的共享子对象仍不得报环 ────────────────────────
  it('Map / Set 里的共享子对象（DAG）→ 不误判为环', () => {
    const shared = { hp: 10 };
    const r = checkSerializable({ m: new Map([['a', shared]]), s: new Set([shared]) });
    expect(r.violations).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────
// 验收 5：把本单与 W-134 的 guardProvider 串起来
// —— 修完检查，必须验到守卫层真的拦住了，不能只在单元测试里绿
// ─────────────────────────────────────────────────────────────────────
function makeProvider(getSnapshot: () => EnsoSnapshot): EnsoProvider {
  const provider: EnsoProvider = {
    describe: () => ({
      ensoVersion: '1.0.0',
      id: 'w137-probe',
      actionKinds: ['wait'],
      timeModel: 'turn-based',
      determinism: { seedable: true, replayable: true },
    }),
    snapshot: getSnapshot,
    actions: () => [],
    act: () => ({ ok: true }),
    reset: () => {},
  } as unknown as EnsoProvider;
  return provider;
}

describe('W-137 · 出口守卫必须真的拦住容器内的坏值', () => {
  const mkSnapshot = (state: Record<string, unknown>): EnsoSnapshot => ({
    frame: 0 as EnsoFrame,
    status: { phase: 'playing' },
    state,
  });

  it('包了守卫：Map 里有 Infinity → 抛 EnsoSnapshotRejectedError（W-232后快照整体拒 Map，路径到 Map 字段）', () => {
    const provider = guardProvider(
      makeProvider(() => mkSnapshot({ bag: new Map([['hp', Number.POSITIVE_INFINITY]]) })),
    );
    let caught: unknown;
    try {
      provider.snapshot();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EnsoSnapshotRejectedError);
    expect(String((caught as Error).message)).toContain('bag');
  });

  it('没包守卫：同一个坏值照样交出去（把"接线前的老世界"钉进测试）', () => {
    const raw = makeProvider(() =>
      mkSnapshot({ bag: new Map([['hp', Number.POSITIVE_INFINITY]]) }),
    );
    // 裸 provider 不检查——这正是"忘了包"必须能被看出来的原因
    expect(() => raw.snapshot()).not.toThrow();
  });

  it('W-232：包了守卫的 Snapshot 里干净的 Map / Set 也拒（checkSerializable 的 codec 口径另测通过）', () => {
    const provider = guardProvider(
      makeProvider(() =>
        mkSnapshot({ bag: new Map([['hp', 10]]), tags: new Set(['a', 'b']) }),
      ),
    );
    expect(() => provider.snapshot()).toThrow(EnsoSnapshotRejectedError);
    expect(checkSerializable({ bag: new Map([['hp', 10]]), tags: new Set(['a', 'b']) }).ok).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────
// R-1（Qoder 审计阻断项，2026-12-13）：容器内 BigInt / Symbol / 稀疏数组
// —— 6 例「checkSerializable 过、encodeSaveValue 不过」。根因在**叶节点**，
//    不是我新增的 Map/Set 分支：原语分支没拒 bigint/symbol、对象分支看不见
//    symbol 键、数组 forEach 跳过空洞。Map/Set 递归走到这些叶节点后被旧规则放行。
// ─────────────────────────────────────────────────────────────────────
describe('W-137 R-1 · 叶节点不得让 codec 会拒的值通过', () => {
  it('Map 值里的 BigInt → 检出', () => {
    const r = checkSerializable(new Map([['n', 1n]]));
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('not-serializable');
    expect(r.details.join('\n')).toContain('BigInt');
  });

  it('Set 成员里的 BigInt → 检出', () => {
    const r = checkSerializable(new Set([1n]));
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('BigInt');
  });

  it('Map 值里的 Symbol → 检出', () => {
    const r = checkSerializable(new Map([['s', Symbol('x')]]));
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('symbol');
  });

  it('Set 成员里的 Symbol → 检出', () => {
    const r = checkSerializable(new Set([Symbol('x')]));
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('symbol');
  });

  it('Map 值对象带 symbol 键 → 检出（Object.entries 看不见它）', () => {
    const r = checkSerializable(new Map([['o', { [Symbol('x')]: 1 }]]));
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('symbol 键属性');
  });

  it('Set 成员是稀疏数组 → 检出（forEach 会跳过空洞）', () => {
    const sparse = new Array(1);
    expect(0 in sparse).toBe(false); // 非空跑前置：确实是空洞
    const r = checkSerializable(new Set([sparse]));
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('undefined');
  });

  it('顶层裸 BigInt / Symbol / 稀疏数组 → 同样检出', () => {
    expect(checkSerializable(1n).ok).toBe(false);
    expect(checkSerializable(Symbol('y')).ok).toBe(false);
    expect(checkSerializable(new Array(2)).ok).toBe(false);
  });

  it('树内 symbol 键（非容器路径）→ 检出', () => {
    const r = checkSerializable({ plain: { [Symbol('k')]: 1 } });
    expect(r.ok).toBe(false);
    expect(r.details.join('\n')).toContain('symbol 键属性');
  });
});
