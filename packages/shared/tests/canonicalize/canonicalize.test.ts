/**
 * W-136（D-026 三）· shared 归一化单一实现 · 验收 2 / 3 用例。
 *
 * 【为什么这个文件存在】合并前有四套各自为政的实现，其中两套对坏值瞎（January `stableStringify`、
 * December 回合制 `stableSerialize`），一套对容器瞎（December 即时制 `canonicalize` 无 Set/Map 分支）。
 * 本文件钉住**合并后唯一实现**的语义：坏值显式标记、与 `null` 可区分、容器表示已定。
 *
 * 【验收 2】`norm(Infinity)` / `norm(NaN)` / `norm(undefined)` 均不等于 `norm(null)`。
 * 【验收 3】`Set` / `Map` 的表示已定并有用例（不能沿用 January 的"没处理"）。
 */

import { describe, expect, it } from 'vitest';
import { canonicalize, checksumOf, stableStringify } from '../../src/canonicalize/index.js';

describe('W-136 验收 2 · 坏值显式标记，与 null 可区分', () => {
  it('非有限数 / undefined 与 null 归一化后互不相同', () => {
    expect(stableStringify(Number.POSITIVE_INFINITY)).not.toBe(stableStringify(null));
    expect(stableStringify(Number.NEGATIVE_INFINITY)).not.toBe(stableStringify(null));
    expect(stableStringify(Number.NaN)).not.toBe(stableStringify(null));
    expect(stableStringify(undefined)).not.toBe(stableStringify(null));
  });

  it('三种非有限数彼此可区分（旧口径下与 null 一起塌成同一串）', () => {
    const inf = stableStringify(Number.POSITIVE_INFINITY);
    const ninf = stableStringify(Number.NEGATIVE_INFINITY);
    const nan = stableStringify(Number.NaN);
    expect(inf).not.toBe(ninf);
    expect(inf).not.toBe(nan);
    expect(ninf).not.toBe(nan);
    expect(inf).toBe('["number","Infinity"]');
    expect(ninf).toBe('["number","-Infinity"]');
    expect(nan).toBe('["number","NaN"]');
  });

  it('undefined 显式标记；「键存在但值为 undefined」与「键不存在」可区分', () => {
    expect(stableStringify(undefined)).toBe('["undefined"]');
    // W-126-A（D-025 采甲）：canonicalize 区分两者；脏键在构造点治，不在指纹口径里抹平
    expect(stableStringify({ v: undefined })).not.toBe(stableStringify({}));
    expect(stableStringify({ v: undefined })).toBe('{"v":["undefined"]}');
  });

  it('对象内部的坏值同样显式标记（旧口径 January 会把 undefined 键 filter 掉）', () => {
    const norm = stableStringify({ a: 1, b: undefined, c: Number.POSITIVE_INFINITY, d: null });
    expect(norm).toBe('{"a":1,"b":["undefined"],"c":["number","Infinity"],"d":null}');
    // 旧口径下 b 键整个消失、c 塌成 null，两者与 d 不可区分
    expect(norm).not.toBe('{"a":1,"c":null,"d":null}');
  });

  it('checksum 层同样可区分（W-133 实测旧口径下 Infinity 与 null 同为 1307797536）', () => {
    expect(checksumOf({ v: Number.POSITIVE_INFINITY })).not.toBe(checksumOf({ v: null }));
    expect(checksumOf({ v: Number.NaN })).not.toBe(checksumOf({ v: null }));
    expect(checksumOf({ v: undefined })).not.toBe(checksumOf({ v: null }));
    expect(checksumOf({ v: undefined })).not.toBe(checksumOf({}));
  });

  it('bigint 显式标记（旧口径三套会在 JSON.stringify 抛异常）', () => {
    expect(stableStringify(10n)).toBe('["bigint","10"]');
    expect(stableStringify({ v: 10n })).toBe('{"v":["bigint","10"]}');
    expect(() => stableStringify({ v: 10n })).not.toThrow();
    expect(stableStringify(10n)).not.toBe(stableStringify(10));
  });
});

describe('W-136 验收 3 · Set / Map 表示已定', () => {
  it('Set → ["set", 按归一化后 JSON 文本升序]，与空对象 / 数组可区分', () => {
    expect(stableStringify(new Set(['b', 'a']))).toBe('["set",["a","b"]]');
    // 顺序无关：插入顺序不同，归一化后相同
    expect(stableStringify(new Set(['a', 'b']))).toBe(stableStringify(new Set(['b', 'a'])));
    // 旧口径 January / December core / turn-battle 都会塌成 {}
    expect(stableStringify(new Set(['a']))).not.toBe('{}');
    expect(stableStringify(new Set(['a']))).not.toBe('["a"]');
  });

  it('Map → ["map", 按 key 归一化后 JSON 文本升序的 [k,v] 对]', () => {
    expect(stableStringify(new Map([['b', 2], ['a', 1]]))).toBe('["map",[["a",1],["b",2]]]');
    expect(stableStringify(new Map([['a', 1], ['b', 2]]))).toBe(stableStringify(new Map([['b', 2], ['a', 1]])));
    expect(stableStringify(new Map([['a', 1]]))).not.toBe('{}');
  });

  it('Set / Map 内部的坏值同样显式标记', () => {
    expect(stableStringify(new Set([Number.POSITIVE_INFINITY]))).toBe('["set",[["number","Infinity"]]]');
    expect(stableStringify(new Map([['k', undefined]]))).toBe('["map",[["k",["undefined"]]]]');
  });

  it('嵌套容器递归归一化', () => {
    const value = { s: new Set([1]), m: new Map([['k', new Set([2])]]) };
    expect(stableStringify(value)).toBe('{"m":["map",[["k",["set",[2]]]]],"s":["set",[1]]}');
  });
});

describe('W-136 · 不变项（旧口径已有、合并后必须保持）', () => {
  it('键升序稳定', () => {
    expect(stableStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });

  it('-0 与 0 同值', () => {
    expect(stableStringify(-0)).toBe(stableStringify(0));
    expect(checksumOf({ x: -0 })).toBe(checksumOf({ x: 0 }));
  });

  it('数组顺序敏感（不排序数组）', () => {
    expect(checksumOf({ a: [1, 2] })).not.toBe(checksumOf({ a: [2, 1] }));
  });

  it('干净值逐字不变（合并前后一致，是 January 指纹不变的部分）', () => {
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify(1)).toBe('1');
    expect(stableStringify('s')).toBe('"s"');
    expect(stableStringify(true)).toBe('true');
    expect(stableStringify([1, 'a', null])).toBe('[1,"a",null]');
    expect(stableStringify({ a: { b: [1, 2] } })).toBe('{"a":{"b":[1,2]}}');
  });

  it('canonicalize 返回 JS 值，stableStringify = JSON.stringify(canonicalize)', () => {
    expect(canonicalize(undefined)).toEqual(['undefined']);
    expect(canonicalize(Number.NaN)).toEqual(['number', 'NaN']);
    expect(stableStringify({ a: 1 })).toBe(JSON.stringify(canonicalize({ a: 1 })));
  });
});
