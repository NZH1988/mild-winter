/**
 * W-139 验收 1/2 · 跨引擎归一化同源「直接可比」（补 W-136 A 级观察 2）。
 *
 * W-136 只有三方（shared / January / December 回合制）能喂任意值直接比字符串；
 * November 与 December 即时制的 canonicalize 当时是模块私有，证据只能靠「单行转发源码 +
 * 字面量 checksum 未变」——诚实但不是直接可比，且会随代码演化失效。
 *
 * 本单采甲案：把三处私有转发入口显式导出为 __*ForTest（仅测试用，非公开 API；函数体仍是
 * return shared*(value)，不写第五套），五方全部能喂任意值、对同一逻辑状态产出逐字相同的
 * 归一化字符串。
 */

import { describe, expect, it } from 'vitest';
import { stableStringify as sharedStringify } from '@mildwinter/shared/canonicalize';
import { stableStringify as januaryStringify } from '../../../january/src/prng.js';
import { __stableSerializeForTest as turnStringify } from '../../src/engine/turn-battle.js';
import { __canonicalizeForTest as novemberCanonicalize } from '../../../november/src/engine/core.js';
import { __canonicalizeForTest as decemberCanonicalize } from '../../src/engine/core.js';

/** 五方统一到「归一化字符串」形状：返回 string 的直接取，返回 JS 值的走 JSON.stringify。 */
const FIVE: ReadonlyArray<readonly [string, (value: unknown) => string]> = [
  ['shared', (v) => sharedStringify(v)],
  ['January', (v) => januaryStringify(v)],
  ['December 回合制', (v) => turnStringify(v)],
  ['November', (v) => JSON.stringify(novemberCanonicalize(v))],
  ['December 即时制', (v) => JSON.stringify(decemberCanonicalize(v))],
];

/** 同一份逻辑状态：干净值、坏值、容器、bigint、undefined 键、键序。 */
const LOGICAL_STATES: ReadonlyArray<readonly [string, unknown]> = [
  ['干净标量', 42],
  ['null', null],
  ['字符串', 'hello'],
  ['-0', -0],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['-Infinity', Number.NEGATIVE_INFINITY],
  ['NaN', Number.NaN],
  ['undefined 值', undefined],
  ['bigint', 10n],
  ['含坏值的对象', { a: 1, b: undefined, c: Number.POSITIVE_INFINITY, d: null }],
  ['undefined 键', { v: undefined }],
  ['键序不同', { b: 2, a: 1 }],
  ['数组', { a: [1, 2] }],
  ['Set', new Set(['b', 'a'])],
  ['Map', new Map([['b', 2], ['a', 1]])],
  ['嵌套容器 + 坏值', { s: new Set([Number.POSITIVE_INFINITY]), m: new Map([['k', undefined]]), n: Number.NaN }],
  ['深层结构', { a: { b: { c: [1, { d: Number.NaN }] } } }],
];

describe('W-139 · 五方同源归一化直接可比', () => {
  it('验收 1：五方全部能接收任意测试值并返回字符串', () => {
    for (const [label, value] of LOGICAL_STATES) {
      for (const [name, fn] of FIVE) {
        expect(typeof fn(value), `${name} · ${label}`).toBe('string');
      }
    }
  });

  it('验收 2：同一逻辑状态喂五方，字符串逐字相同', () => {
    for (const [label, value] of LOGICAL_STATES) {
      const baseline = sharedStringify(value);
      for (const [name, fn] of FIVE) {
        expect(fn(value), `${name} · ${label}`).toBe(baseline);
      }
    }
  });

  it('验收 2 补强：五方对坏值有分辨力（Infinity ≠ null ≠ NaN ≠ undefined）', () => {
    for (const [name, fn] of FIVE) {
      const inf = fn(Number.POSITIVE_INFINITY);
      expect(fn(null), `${name} · null≠Infinity`).not.toBe(inf);
      expect(fn(Number.NaN), `${name} · NaN≠Infinity`).not.toBe(inf);
      expect(fn(undefined), `${name} · undefined≠Infinity`).not.toBe(inf);
    }
  });
});
