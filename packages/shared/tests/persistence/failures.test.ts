/**
 * W-103 · persistence 三种失败分支——工单 §七 断言 2 / 3 / 4 / 5 / 9 / 10
 *        （9/10 为 2026-12-10 P0-1 补：save 假成功防护，工单 §六·五）。
 *
 * 【断言 3/4 前置】写入非法 JSON / 错误版本前，必须先断言该 slot 确实存在
 * （直接经后端 get 原始 key），排除 not-found 干扰——工单 §七前置要求。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-103-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, MemoryBackend } from '../../src/persistence';

/** key 契约（index.ts 头注释写死）：mw.persistence.<namespace>.<slot> */
const keyOf = (namespace: string, slot: string): string =>
  `mw.persistence.${namespace}.${slot}`;

describe('W-103 · 三种失败分支（failures）', () => {
  it('断言 2 · 未存的 slot → reason === "not-found"（不得给默认值）', () => {
    const persistence = createPersistence({
      namespace: 'notfound',
      version: 1,
      backend: new MemoryBackend(),
    });

    const result = persistence.load('never-saved');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('not-found');
      expect(result.detail.length).toBeGreaterThan(0);
    }
    // 造红对照：若实现返回 { ok:true, data:{} } 之类的默认值，上面第一行即红
  });

  it('断言 3 · 写入非法 JSON → reason === "corrupt"（前置：slot 确实存在）', () => {
    const backend = new MemoryBackend();
    const persistence = createPersistence({
      namespace: 'corruptns',
      version: 1,
      backend,
    });

    // 直写后端模拟「手改 localStorage / 写入中断 / JSON 坏了」
    backend.set(keyOf('corruptns', 'broken'), '{ "hp": 100,,, ');

    // 前置：该 slot 确实存在（排除 not-found 干扰）
    expect(backend.get(keyOf('corruptns', 'broken'))).not.toBeNull();

    const result = persistence.load('broken');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('corrupt');
      // 造红对照：静默返回默认值 / 当 not-found / 自动修复，均在 reason 与 ok 上转红
    }
  });

  it('断言 4 · 写入版本号不符的合法 JSON → reason === "version-mismatch"（前置：slot 确实存在）', () => {
    const backend = new MemoryBackend();
    const persistence = createPersistence({
      namespace: 'versionns',
      version: 2,
      backend,
    });

    // 合法 JSON + 合法信封形状 + 版本号不符（旧档场景）
    backend.set(
      keyOf('versionns', 'oldsave'),
      JSON.stringify({ version: 1, data: { hp: 42 } }),
    );

    // 前置：该 slot 确实存在
    expect(backend.get(keyOf('versionns', 'oldsave'))).not.toBeNull();

    const result = persistence.load('oldsave');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('version-mismatch');
      expect(result.detail).toContain('1');
      expect(result.detail).toContain('2');
      // 造红对照：当 corrupt（划界错）或当有效数据（不验版本），均在 reason / ok 上转红
    }
  });

  it('断言 5 · 三种 reason 互不混淆（同一测试内分别构造，两两不同）', () => {
    const backend = new MemoryBackend();
    const persistence = createPersistence({
      namespace: 'triage',
      version: 3,
      backend,
    });

    // ① not-found：从未存过
    const notFound = persistence.load('slot-notfound');
    // ② corrupt：存在但 JSON 坏（前置：先确认存在）
    backend.set(keyOf('triage', 'slot-corrupt'), 'not-json{{{');
    expect(backend.get(keyOf('triage', 'slot-corrupt'))).not.toBeNull();
    const corrupt = persistence.load('slot-corrupt');
    // ③ version-mismatch：合法信封、版本不符（前置：先确认存在）
    backend.set(
      keyOf('triage', 'slot-mismatch'),
      JSON.stringify({ version: 999, data: { x: 1 } }),
    );
    expect(backend.get(keyOf('triage', 'slot-mismatch'))).not.toBeNull();
    const mismatch = persistence.load('slot-mismatch');

    // 三个结果都是失败分支
    expect(notFound.ok).toBe(false);
    expect(corrupt.ok).toBe(false);
    expect(mismatch.ok).toBe(false);
    if (!notFound.ok && !corrupt.ok && !mismatch.ok) {
      const reasons = [notFound.reason, corrupt.reason, mismatch.reason];
      expect(new Set(reasons).size).toBe(3); // 两两不同
      expect(reasons).toContain('not-found');
      expect(reasons).toContain('corrupt');
      expect(reasons).toContain('version-mismatch');
    }
  });

  it('划界补充 · 信封形状非法归 corrupt，不冒充 version-mismatch（划界规则见自检报告 §二）', () => {
    const backend = new MemoryBackend();
    const persistence = createPersistence({
      namespace: 'boundaryns',
      version: 1,
      backend,
    });

    // 合法 JSON 但信封非对象 → corrupt（连信封都读不成）
    backend.set(keyOf('boundaryns', 'not-object'), '123');
    expect(backend.get(keyOf('boundaryns', 'not-object'))).not.toBeNull();
    const nonObject = persistence.load('not-object');
    if (!nonObject.ok) expect(nonObject.reason).toBe('corrupt');

    // 合法 JSON 对象但缺 version 字段 → corrupt
    backend.set(keyOf('boundaryns', 'no-version'), JSON.stringify({ data: 1 }));
    expect(backend.get(keyOf('boundaryns', 'no-version'))).not.toBeNull();
    const noVersion = persistence.load('no-version');
    if (!noVersion.ok) expect(noVersion.reason).toBe('corrupt');

    // version 可读且不符 → version-mismatch（即使 data 缺失）
    backend.set(keyOf('boundaryns', 'v-only'), JSON.stringify({ version: 777 }));
    expect(backend.get(keyOf('boundaryns', 'v-only'))).not.toBeNull();
    const vOnly = persistence.load('v-only');
    if (!vOnly.ok) expect(vOnly.reason).toBe('version-mismatch');
  });

  it('断言 9 · save(slot, undefined) 必须失败（不得返回 ok:true，工单 §六·五）', () => {
    const persistence = createPersistence({
      namespace: 'savens',
      version: 1,
      backend: new MemoryBackend(),
    });

    const bad = persistence.save('undef', undefined);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
    }

    // 且不得留下半成品：save 失败后该 slot 仍是 not-found
    // （P0-3 修法：先把 load() 结果存变量再收窄，同一表达式调两次 TS 无法收窄）
    const reloaded = persistence.load('undef');
    expect(reloaded.ok).toBe(false);
    if (!reloaded.ok) {
      expect(reloaded.reason).toBe('not-found');
    }
    // 造红对照：假成功（ok:true）→ 第一行红；写入半成品信封 → reloaded.reason 断言红
  });

  it('断言 10 · save(slot, {a: undefined}) 必须失败（嵌套字段被 JSON 省略，假成功源）', () => {
    const persistence = createPersistence({
      namespace: 'nestedsavens',
      version: 1,
      backend: new MemoryBackend(),
    });

    // P0-1 根因（小美亲验）：JSON.stringify({version:1, data:{a:undefined}})
    // → '{"version":1,"data":{}}' —— 字符串合法、data 键还在，但 a 已被静默省略，
    // typeof 守卫拦不住 → 旧实现假成功写入一条永远缺字段的档
    const bad = persistence.save('nested', { a: undefined });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.reason).toBe('serialize-failed');
      expect(bad.detail).toContain('data.a');
    }

    // 深层嵌套同罪：{x:{y:undefined}} → y 被省略
    const deepBad = persistence.save('deep', { x: { y: undefined } });
    expect(deepBad.ok).toBe(false);
    if (!deepBad.ok) {
      expect(deepBad.reason).toBe('serialize-failed');
      expect(deepBad.detail).toContain('data.x.y');
    }

    // 数组元素 undefined 同罪：JSON 会把数组里的 undefined 静默变形为 null
    const arrBad = persistence.save('arr', [1, undefined, 3]);
    expect(arrBad.ok).toBe(false);
    if (!arrBad.ok) {
      expect(arrBad.reason).toBe('serialize-failed');
      expect(arrBad.detail).toContain('data[1]');
    }

    // function / symbol 同罪（对象字段被静默省略——同一假成功类）
    const fnBad = persistence.save('fn', { fn: () => 1 });
    expect(fnBad.ok).toBe(false);
    if (!fnBad.ok) {
      expect(fnBad.reason).toBe('serialize-failed');
      expect(fnBad.detail).toContain('data.fn');
    }
    const symBad = persistence.save('sym', { s: Symbol('x') });
    expect(symBad.ok).toBe(false);
    if (!symBad.ok) {
      expect(symBad.reason).toBe('serialize-failed');
      expect(symBad.detail).toContain('data.s');
    }

    // 全部失败后不得留下任何半成品
    expect(persistence.list()).toEqual([]);
    // 造红对照：深扫漏掉嵌套/数组/函数 → 对应行 ok 断言红；detail 路径错 → contains 红
  });
});
