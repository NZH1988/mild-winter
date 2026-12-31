/**
 * W-137 R-1 · 元用例：`checkSerializable` 的通过集合 **必须等于** 标准 codec 的可往返集合。
 *
 * 【为什么这条用例放 `_eval` 而不是 `enso`】
 * `packages/enso` 的 `dependencies` 是**空的**——ENSO 协议层刻意不依赖任何包，这是它的设计。
 * 而这条等价性需要**同时看到两边**：`checkSerializable`（enso）与 `encodeSaveValue`（shared）。
 * 全仓只有 `packages/_eval` 同时依赖 enso / shared / runtime，故落在这里。
 *
 * > **这个"没有正式的契约测试位置"本身是个结构缺口**：协议层与实现层的等价性，
 * > 目前只能借 `_eval` 这个评估包来验。若将来要把它变成一等契约，应另立单给它一个正式落点。
 *
 * 【这条用例守的是什么】
 * R-1 的红点是「检查过 / codec 不过」（假绿）。它的根因不是"漏了某几个类型"，
 * 而是"检查侧和 codec 侧的拒收集合根本不是同一份"。
 * 所以真正该守的不是逐个类型，而是**两边结论一致**这一点本身。
 *
 * 将来 codec 扩了拒收面（新人加一种编码），这条会直接红——**不需要有人记得回来改清单**。
 */

import { describe, expect, it } from 'vitest';

import { checkSerializable } from '@mildwinter/enso';
import { saveValueCodec } from '@mildwinter/shared/persistence';

/**
 * 把「codec 能不能往返这个值」化成布尔，与 `checkSerializable().ok` 同构。
 *
 * 用公开面 `saveValueCodec.encode`（失败即抛），以 try/catch 化成布尔。
 */
function codecAccepts(value: unknown): boolean {
  // `persistence` 的公开面是 `saveValueCodec`（`encodeSaveValue` 未 re-export）。
  // 它失败即抛（见 index.ts 的「失败语义」注释），故用 try/catch 化成布尔。
  try {
    saveValueCodec.encode(value);
    return true;
  } catch {
    return false;
  }
}

/** 一组覆盖面广的样本：既有应被拒的，也有必须放行的（防误伤）。 */
const SAMPLES: ReadonlyArray<readonly [string, unknown]> = [
  // ── 应当被拒（两侧都应 false）──
  ['undefined 值', { a: undefined }],
  ['NaN', { a: Number.NaN }],
  ['Infinity', { a: Number.POSITIVE_INFINITY }],
  ['-Infinity', { a: Number.NEGATIVE_INFINITY }],
  ['BigInt', { a: 1n }],
  ['Symbol 值', { a: Symbol('x') }],
  ['Symbol 键', { [Symbol('k')]: 1 }],
  ['函数', { f: () => 1 }],
  ['Date', { d: new Date(0) }],
  ['RegExp', { r: /x/g }],
  ['稀疏数组', new Array(2)],
  ['Map 非 string 键', new Map<unknown, unknown>([[1, 'a']])],
  ['Map 内含 BigInt', new Map([['n', 1n]])],
  ['Map 内含 Symbol', new Map([['s', Symbol('x')]])],
  ['Set 内含 BigInt', new Set([1n])],
  ['Set 内含 Symbol', new Set([Symbol('x')])],
  ['Map 值对象带 Symbol 键', new Map([['o', { [Symbol('x')]: 1 }]])],
  ['Set 成员稀疏数组', new Set([new Array(1)])],
  ['嵌套 Map 里的 Infinity', { outer: new Map([['mid', new Map([['deep', Number.POSITIVE_INFINITY]])]]) }],

  // ── 必须放行（两侧都应 true，防"检查拒 codec 过"的误伤）──
  ['普通对象', { hp: 10, name: 'ok' }],
  ['数组', [1, 2, 3]],
  ['空对象', {}],
  ['null', { a: null }],
  ['负零', { z: -0 }],
  ['字符串 / 布尔', { s: 'x', b: true }],
  ['干净 Map', new Map<string, unknown>([['a', 1]])],
  ['空 Map', new Map()],
  ['干净 Set', new Set<unknown>([1, 'two'])],
  ['空 Set', new Set()],
  ['嵌套干净容器', { m: new Map([['s', new Set<unknown>([1])]]), arr: [1, { k: 2 }] }],
];

describe('W-137 R-1 · 元用例：checkSerializable 与 codec 的通过集合必须相等', () => {
  it.each(SAMPLES)('%s：两侧结论一致', (_label, value) => {
    const checker = checkSerializable(value).ok;
    const codec = codecAccepts(value);
    // 断言的是**相等**，不是单向蕴含——两个方向都要守：
    //   检查过而 codec 不过 = 假绿（R-1 本次的红）
    //   检查拒而 codec 过 = 误伤
    expect(checker, `checkSerializable 通过=${checker}，codec 可往返=${codec}`).toBe(codec);
  });

  it('样本表本身要有双向覆盖（防这份表退化成只有一边）', () => {
    const accepts = SAMPLES.filter(([, v]) => codecAccepts(v)).length;
    const rejects = SAMPLES.length - accepts;
    // 非空跑前置：两类都必须有，否则这条元用例是空转
    expect(accepts).toBeGreaterThan(0);
    expect(rejects).toBeGreaterThan(0);
  });

  it('已知的 6 例 R-1 样本全部落在「两侧都拒」', () => {
    const r1: ReadonlyArray<readonly [string, unknown]> = [
      ['Map+BigInt', new Map([['n', 1n]])],
      ['Set+BigInt', new Set([1n])],
      ['Map+Symbol', new Map([['s', Symbol('x')]])],
      ['Set+Symbol', new Set([Symbol('x')])],
      ['Map 值对象带 symbol 键', new Map([['o', { [Symbol('x')]: 1 }]])],
      ['Set 成员稀疏数组', new Set([new Array(1)])],
    ];
    for (const [label, value] of r1) {
      expect(checkSerializable(value).ok, `${label} 检查侧应拒`).toBe(false);
      expect(codecAccepts(value), `${label} codec 侧应拒`).toBe(false);
    }
  });
});
