/**
 * W-113 M3 修复 · 迭代化 vs 递归版等价性测试（小美裁定强加，开工令 §三）。
 *
 * 「补 case 只证明这几条路对了，等价性测试证明没漏其他路」——
 * 本文件内嵌一个参考递归实现（照 W-108 递归版逐字转录，只为测试用、
 * 不进产品代码），对同一批结构分别跑迭代化版与递归版，断言：
 *   encode：ok 一致 + encoded 逐字段相同（fail 时 detail 逐字相同）；
 *   decode：同一递归版编码产物，两版解码结果逐字段相同。
 *
 * 【样本矩阵（开工令 §三清单）】纯树（链/分叉）/ DAG（两层/三层/数组内重复/
 * Map 值重复）/ 真环 + 间接环（两版都必须拒绝）/ Set/Map 混合 + 空容器 /
 * 拒绝类（undefined/BigInt/Date/RegExp/Map 非 string 键/symbol 键）/
 * 深嵌套浅版（oracle 递归版不炸的深度内对比；5000 层契约行为由 depth.test 覆盖）。
 *
 * 【判据（小甜修复令 §四）】DAG 与环的唯一区别：这个节点是否在自己的
 * 祖先链上；跨路径重复 ≠ 环——合法 DAG 必须编码成功（两处独立副本），
 * 只有祖先链上的重复才拒绝。
 */

import { describe, expect, it } from 'vitest';
import {
  TAG_KEY,
  decodeSaveValue,
  encodeSaveValue,
  type EncodeResult,
} from '../../src/persistence/tagged-codec';

/* ─────────────────── 参考递归实现（只进测试，W-108 递归版转录） ─────────────────── */

function keyLabel(key: string): string {
  return /^[A-Za-z0-9_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function recursiveEncode(
  value: unknown,
  path: string,
  seen: Set<object>,
): EncodeResult {
  if (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return { ok: false, detail: `${path} 为 undefined/function/symbol——JSON 会静默省略或变形为 null（假成功）` };
  }
  if (typeof value === 'bigint') {
    return { ok: false, detail: `${path} 为 BigInt——JSON.stringify 会抛 TypeError，且 JSON 无法无损表示 BigInt（请显式转字符串或数字后存储）` };
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return { ok: false, detail: `${path} 为 NaN/Infinity——JSON.stringify 会静默变形为 null（假成功）` };
  }
  if (value instanceof Date) {
    return { ok: false, detail: `${path} 为 Date——JSON.stringify 会静默转为字符串（类型丢失，读回不等于原值，属更隐蔽的假成功）；如需存储请显式存 ISO 字符串` };
  }
  if (value instanceof RegExp) {
    return { ok: false, detail: `${path} 为 RegExp——JSON.stringify 会静默变为空对象 {}（假成功）；请显式存 source/flags 字符串` };
  }
  if (value === null || typeof value !== 'object') {
    return { ok: true, encoded: value };
  }
  if (seen.has(value)) {
    return { ok: false, detail: `${path} 存在循环引用——无法 JSON 序列化，拒绝保存` };
  }
  seen.add(value);
  try {
    if (value instanceof Set) {
      const values: unknown[] = [];
      let index = 0;
      for (const item of value) {
        const r = recursiveEncode(item, `${path}（Set 元素 [${index}]）`, seen);
        if (!r.ok) return r;
        values.push(r.encoded);
        index += 1;
      }
      return { ok: true, encoded: { [TAG_KEY]: 'Set', values } };
    }
    if (value instanceof Map) {
      const entries: [string, unknown][] = [];
      for (const [key, item] of value.entries()) {
        if (typeof key !== 'string') {
          return { ok: false, detail: `${path} 的 Map 键 ${String(key)} 非 string（${typeof key}）——JSON 键域只有字符串，非 string 键的类型信息序列化后必然丢失（读回 get(原键) 失效，静默变形），已拒绝；请改用字符串键` };
        }
        const r = recursiveEncode(item, `${path}（Map 值 key=${key}）`, seen);
        if (!r.ok) return r;
        entries.push([key, r.encoded]);
      }
      return { ok: true, encoded: { [TAG_KEY]: 'Map', entries } };
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      let index = 0;
      for (const item of value) {
        const r = recursiveEncode(item, `${path}[${index}]`, seen);
        if (!r.ok) return r;
        out.push(r.encoded);
        index += 1;
      }
      return { ok: true, encoded: out };
    }
    const obj: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const r = recursiveEncode(item, `${path}.${keyLabel(key)}`, seen);
      if (!r.ok) return r;
      obj[key] = r.encoded;
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return { ok: false, detail: `${path} 含 symbol 键属性——JSON.stringify 会静默丢弃该属性（假成功），已拒绝` };
    }
    return { ok: true, encoded: obj };
  } finally {
    seen.delete(value);
  }
}

function isEntry(entry: unknown): entry is [string, unknown] {
  return Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string';
}

function recursiveDecode(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => recursiveDecode(item));
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const tag =
    keys.length === 2 && keys.includes(TAG_KEY) ? record[TAG_KEY] : undefined;
  if (tag === 'Set' && keys.includes('values')) {
    const values = record.values;
    if (Array.isArray(values)) return new Set(values.map((item) => recursiveDecode(item)));
    return value;
  }
  if (tag === 'Map' && keys.includes('entries')) {
    const entries = record.entries;
    if (Array.isArray(entries)) {
      const restored = new Map<string, unknown>();
      for (const entry of entries) {
        if (!isEntry(entry)) return value;
        restored.set(entry[0], recursiveDecode(entry[1]));
      }
      return restored;
    }
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    out[key] = recursiveDecode(item);
  }
  return out;
}

/* ─────────────────── 等价性断言引擎 ─────────────────── */

/**
 * 对同一构造器产出的两份独立同构图，分别跑迭代版/递归版 encode，
 * 断言 ok/detail/encoded 三者一致；encode 成功时再对同一产物跑两版
 * decode，断言解码结果一致。
 */
function assertEquivalent(name: string, make: () => unknown): void {
  const iterEnc = encodeSaveValue(make(), 'data', new Set<object>());
  const recEnc = recursiveEncode(make(), 'data', new Set<object>());

  expect(iterEnc.ok).toBe(recEnc.ok);

  if (iterEnc.ok && recEnc.ok) {
    expect(iterEnc.encoded).toEqual(recEnc.encoded);
    // decode 等价：同一编码产物，两版解码结果一致
    const iterDec = decodeSaveValue(recEnc.encoded);
    const recDec = recursiveDecode(recEnc.encoded);
    expect(iterDec).toEqual(recDec);
  }
  if (!iterEnc.ok && !recEnc.ok) {
    expect(iterEnc.detail).toBe(recEnc.detail);
  }
}

/** 链式深构造（循环，测试自身不重演递归） */
function makeDeep(depth: number, leaf: unknown = 1): Record<string, unknown> {
  let deep: Record<string, unknown> = { leaf };
  for (let i = 0; i < depth; i++) deep = { child: deep };
  return deep;
}

describe('W-113 M3 修复 · 迭代化 vs 递归版等价性', () => {
  it('纯树：链 / 分叉对象 / 数组树', () => {
    assertEquivalent('树-链', () => makeDeep(6));
    assertEquivalent('树-分叉', () => ({
      a: { x: 1, deeper: { y: [true, null, 's'] } },
      b: { y: 2 },
      c: [1, { z: 3 }, [4, 5]],
    }));
    assertEquivalent('树-数组树', () => [1, [2, [3, [4]], 5], { k: [6] }]);
  });

  it('Set/Map 混合 + 空容器', () => {
    assertEquivalent('混合', () => ({
      tags: new Set(['a', 'b', new Set([1, 2])]),
      meta: new Map<string, unknown>([
        ['nested', new Map([['inner', 42]])],
        ['list', [1, new Set(['x'])]],
      ]),
    }));
    assertEquivalent('空容器', () => ({
      s: new Set(),
      m: new Map(),
      a: [] as unknown[],
      o: {},
      nest: { s: new Set(), a: [[]] },
    }));
    assertEquivalent('Set装对象', () => new Set([{ p: 1 }, new Set([{ q: 2 }])]));
    assertEquivalent('Map装数组', () => new Map([['k', [1, { v: 2 }]]]));
  });

  it('DAG：两层 / 三层 / 数组内重复 / Map 值重复——合法共享引用必须编码成功', () => {
    assertEquivalent('DAG两层', () => {
      const s = new Set(['x', 'y']);
      return { a: s, b: s };
    });
    assertEquivalent('DAG三层', () => {
      const s = new Set(['shared']);
      return { a: s, b: s, c: { d: s, e: [s] } };
    });
    assertEquivalent('数组内重复', () => {
      const s = new Map([['k', 1]]);
      return [s, s, s];
    });
    assertEquivalent('Map值重复', () => {
      const s = new Set(['v']);
      return new Map([['p', s], ['q', s]]);
    });
    assertEquivalent('对象重复引用', () => {
      const shared = { deep: { leaf: 'L' } };
      return { one: shared, two: shared, three: { ref: shared } };
    });
  });

  it('真环 / 间接环 / Set 内环——两版都必须拒绝且 detail 一致', () => {
    assertEquivalent('自引用环', () => {
      const obj: Record<string, unknown> = { name: 'loop' };
      obj.self = obj;
      return obj;
    });
    assertEquivalent('间接环', () => {
      const a: Record<string, unknown> = {};
      const b: Record<string, unknown> = {};
      a.next = b;
      b.next = a;
      return a;
    });
    assertEquivalent('Set内间接环', () => {
      const inner: Record<string, unknown> = { v: 1 };
      const s = new Set([inner]);
      inner.loop = s;
      return { bag: s };
    });
    assertEquivalent('数组自引用', () => {
      const arr: unknown[] = [1, 2];
      arr.push(arr);
      return arr;
    });
  });

  it('拒绝类：undefined/BigInt/Date/RegExp/Map非string键/symbol键——两版 fail 且 detail 一致', () => {
    assertEquivalent('嵌套undefined', () => ({ a: { b: undefined } }));
    assertEquivalent('BigInt', () => ({ n: 123n }));
    assertEquivalent('NaN', () => ({ n: Number.NaN }));
    assertEquivalent('Date', () => ({ d: new Date('2026-12-11T00:00:00Z') }));
    assertEquivalent('RegExp', () => ({ re: /mw+/g }));
    assertEquivalent('Map非string键', () => new Map<unknown, unknown>([[1, 'one']]));
    assertEquivalent('symbol键', () => {
      const o: Record<PropertyKey, unknown> = { ok: 1 };
      o[Symbol('hidden')] = 'x';
      return o;
    });
    assertEquivalent('Set内undefined', () => new Set([undefined, 1]));
  });

  it('深嵌套浅版（300/500 层，oracle 递归版不炸的深度内逐字段对比）', () => {
    assertEquivalent('深链300', () => makeDeep(300));
    assertEquivalent('深Set链500', () => {
      let nested: unknown = 1;
      for (let i = 0; i < 500; i++) nested = new Set([nested]);
      return nested;
    });
    assertEquivalent('深Map链200', () => {
      let nested: unknown = 'leaf';
      for (let i = 0; i < 200; i++) nested = new Map([['n', nested]]);
      return nested;
    });
  });
});
