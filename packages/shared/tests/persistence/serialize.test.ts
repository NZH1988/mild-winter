/**
 * W-108 · persistence 序列化正确性——工单 §五 10 断言 + §三 七形态全覆盖。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令），
 * 实测由审计方（灵犀）独立跑。造红构造与预期现象见
 * 《W-108-自检报告-Loomy-20261211.md》。
 *
 * 【前置纪律（工单 §五）】断言 1/2 必须先断言 save 返回 ok:true——
 * 否则「拒绝」也会让 instanceof 断言以某种方式通过（假绿）。
 * 【断言 8 附加】detail 必须含「无法无损表示」（编码层明确文案）——
 * 区别于 stringify 的英文 TypeError 文案，防止「删检测靠 catch 兜底」的变异仍绿。
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, MemoryBackend } from '../../src/persistence';
import type { Persistence } from '../../src/persistence';

/** key 契约（index.ts 头注释写死）：mw.persistence.<namespace>.<slot> */
const keyOf = (namespace: string, slot: string): string =>
  `mw.persistence.${namespace}.${slot}`;

/** 每用例独立实例（杜绝状态串扰），backend 暴露以便断言 10 检查存储原文 */
function build(namespace: string): {
  backend: MemoryBackend;
  persistence: Persistence;
} {
  const backend = new MemoryBackend();
  return { backend, persistence: createPersistence({ namespace, version: 1, backend }) };
}

describe('W-108 · persistence 序列化正确性（Set/Map 假成功修复）', () => {
  it('断言 1 · Set 顶层：save → load → data.s instanceof Set 且内容相等（前置先证 ok:true）', () => {
    const { persistence } = build('settop');
    const saved = persistence.save('s1', { s: new Set([1, 2, 3]) });
    // 前置：save 必须 ok:true（否则「拒绝」会让后续 instanceof 断言假性通过）
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const loaded = persistence.load('s1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as { s: unknown };
    expect(data.s instanceof Set).toBe(true);
    const restored = data.s as Set<unknown>;
    expect(restored.size).toBe(3);
    expect(restored.has(1)).toBe(true);
    expect(restored.has(2)).toBe(true);
    expect(restored.has(3)).toBe(true);
  });

  it('断言 2 · Map 顶层：往返后 data.m instanceof Map 且 get("a")===1（前置先证 ok:true）', () => {
    const { persistence } = build('maptop');
    const saved = persistence.save('m1', { m: new Map([['a', 1]]) });
    expect(saved.ok).toBe(true); // 前置
    if (!saved.ok) return;

    const loaded = persistence.load('m1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as { m: unknown };
    expect(data.m instanceof Map).toBe(true);
    expect((data.m as Map<string, number>).get('a')).toBe(1);
  });

  it('断言 3 · 嵌套 Set：{a:{b:new Set([1])}} 往返后 data.a.b instanceof Set', () => {
    const { persistence } = build('nested');
    const saved = persistence.save('n1', { a: { b: new Set([1]) } });
    expect(saved.ok).toBe(true); // 前置
    const loaded = persistence.load('n1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as { a: { b: unknown } };
    expect(data.a.b instanceof Set).toBe(true);
    expect([...(data.a.b as Set<number>)].length).toBe(1);
  });

  it('断言 4 · 数组内 Set：[new Set([1])] 往返后 data[0] instanceof Set', () => {
    const { persistence } = build('arrset');
    const saved = persistence.save('a1', [new Set([1])]);
    expect(saved.ok).toBe(true); // 前置
    const loaded = persistence.load('a1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as unknown[];
    expect(data[0] instanceof Set).toBe(true);
  });

  it('断言 5 · 空 Set / 空 Map 往返后仍是空实例（不是 {}，§三形态 7）', () => {
    const { persistence } = build('emptycol');
    const saved = persistence.save('e1', { s: new Set<number>(), m: new Map<string, string>() });
    expect(saved.ok).toBe(true); // 前置
    const loaded = persistence.load('e1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as { s: unknown; m: unknown };
    expect(data.s instanceof Set).toBe(true);
    expect((data.s as Set<unknown>).size).toBe(0);
    expect(data.m instanceof Map).toBe(true);
    expect((data.m as Map<string, unknown>).size).toBe(0);
    // 「变形为 {}」显式排除（工单断言 5 证伪方式）
    expect(data.s).not.toEqual({});
    expect(data.m).not.toEqual({});
  });

  it('断言 5 补 · Set 装对象（§三形态 5）：往返后元素深相等', () => {
    const { persistence } = build('setobj');
    const saved = persistence.save('s2', { s: new Set([{ x: 1 }, { y: 2 }]) });
    expect(saved.ok).toBe(true);
    const loaded = persistence.load('s2');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const data = loaded.data as { s: Set<{ x?: number; y?: number }> };
    expect(data.s instanceof Set).toBe(true);
    const items = [...data.s];
    expect(items.length).toBe(2);
    expect(items.some((item) => item.x === 1)).toBe(true);
    expect(items.some((item) => item.y === 2)).toBe(true);
  });

  it('断言 6 · save({d: new Date()}) → ok:false（Date 检测拦截，detail 说明丢类型）', () => {
    const { persistence } = build('datedeny');
    const bad = persistence.save('d1', { d: new Date('2026-12-10T00:00:00Z') });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('data.d');
      expect(bad.detail).toContain('Date');
    }
  });

  it('断言 7 · save({r: /x/g}) → ok:false（RegExp 检测拦截）', () => {
    const { persistence } = build('regexdeny');
    const bad = persistence.save('r1', { r: /x/g });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('data.r');
      expect(bad.detail).toContain('RegExp');
    }
  });

  it('断言 8 · save({b: 1n}) → ok:false 且 reason 明确（不抛未捕获异常）', () => {
    const { persistence } = build('bigintdeny');
    const bad = persistence.save('b1', { b: 1n });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('data.b');
      // 「reason 明确」：detail 含我方中文文案片段——变异删检测后 stringify
      // 的英文 TypeError 文案（Do not know how to serialize a BigInt）不含
      // 「无法无损表示」，靠 catch 兜底的变异仍会红
      expect(bad.detail).toContain('BigInt');
      expect(bad.detail).toContain('无法无损表示');
    }
  });

  it('断言 9 · 老问题不回归：顶层/嵌套 undefined 仍 ok:false（W-103 断言 9/10）', () => {
    const { persistence } = build('regress');
    // 顶层 undefined（W-103 断言 9 同款）
    const badTop = persistence.save('u1', undefined);
    expect(badTop.ok).toBe(false);
    if (!badTop.ok) {
      expect(badTop.reason).toBe('serialize-failed');
    }
    // 嵌套 undefined（W-103 断言 10 同款）
    const badNested = persistence.save('u2', { a: undefined });
    expect(badNested.ok).toBe(false);
    if (!badNested.ok) {
      expect(badNested.reason).toBe('serialize-failed');
      expect(badNested.detail).toContain('data.a');
    }
    // 两条都不得留下半成品
    expect(persistence.load('u1').ok).toBe(false);
    expect(persistence.load('u2').ok).toBe(false);
  });

  it('断言 10 · 普通数据编码形状不变：深相等 + 存储原文无 __mwtype 标记（§三·五）', () => {
    const { backend, persistence } = build('plainv');
    const saved = persistence.save('plain', { a: 1, b: [1, 2], c: 'x' });
    expect(saved.ok).toBe(true); // 前置
    if (!saved.ok) return;
    // 存储原文：无任何 __mwtype 包装（普通数据走原生 JSON 形状——只增不改）
    const raw = backend.get(keyOf('plainv', 'plain'));
    expect(typeof raw).toBe('string');
    expect(raw as string).not.toContain('__mwtype');
    // 读回深相等
    const loaded = persistence.load('plain');
    expect(loaded).toEqual({ ok: true, data: { a: 1, b: [1, 2], c: 'x' } });
  });

  it('形态 6 · Map 对象键 → ok:false 且 reason 明确（设计判断 2：拒绝）', () => {
    const { persistence } = build('mapobjkey');
    const bad = persistence.save('m2', { m: new Map([[{ obj: true }, 1]]) });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('非 string');
    }
  });

  it('设计判断 2 补 · Map 数字键 → ok:false（数字键 1 与 "1" 类型信息必丢，拒绝优于静默变形）', () => {
    const { persistence } = build('mapnumkey');
    const bad = persistence.save('m3', { m: new Map([[1, 'one']]) });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.detail).toContain('非 string');
    }
  });

  it('补充 · 循环引用 → ok:false（encode 层明确拒绝，不栈溢出不依赖 stringify 报错）', () => {
    const { persistence } = build('circular');
    const circular: Record<string, unknown> = { name: 'root' };
    circular.self = circular;
    const bad = persistence.save('c1', circular);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('循环引用');
    }
  });
});
