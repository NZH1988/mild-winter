/**
 * W-136 验收 7 · 跨引擎可比性（本单存在理由）。
 *
 * 【为什么这条是存在理由】合并的目的不是"代码少一份"，是**让跨引擎的指纹真正可比**。
 * 合并前四套实现对同一份逻辑状态给出不同答案，其中两套对坏值瞎——
 * 任何"两个引擎 checksum 相同"的结论在合并前都不可靠。
 *
 * 【本文件能证明什么】对**同一份逻辑状态**，各引擎的公开归一化入口与 shared 单一实现
 * 产出**逐字相同**的字符串 / 指纹：
 *   - January  `stableStringify` / `checksum`（`january/src/prng.ts`，旧口径对坏值瞎）
 *   - December 回合制 `turnChecksum`（`turn-battle.ts`，旧口径对坏值瞎，且与同包即时制不一致）
 *   - shared   `stableStringify` / `checksumOf`（唯一实现）
 *
 * 【本文件不能直接证明什么 · 如实登记】November `canonicalize`（`november/src/engine/core.ts:36`）
 * 与 December 即时制 `canonicalize`（`december/src/engine/core.ts:152`）是**模块私有**函数，
 * 不接受任意值入参，只能经引擎的 `computeChecksum()`（绑内部 state）触达；给任意值做跨引擎比对
 * 需要导出它们，那超出本单「只碰 shared + 四处调用点」的边界。
 * 这两处的证据是：① 源码体为 `return sharedCanonicalize(value)`（单行转发，静态可核）；
 * ② November 的字面量 checksum 契约 `4275801620`（`snapshot-codec.test.ts:191`）合并后**未变**，
 *    December 即时制全部用例绿——说明转发后语义与旧实现等价（它们本来就是合并方向）。
 */

import { describe, expect, it } from 'vitest';
import { checksum as januaryChecksum, stableStringify as januaryStringify } from '../../../january/src/prng.js';
import { turnChecksum } from '../../src/engine/turn-battle.js';
import { checksumOf, stableStringify } from '@mildwinter/shared/canonicalize';

/** 同一份逻辑状态：覆盖干净值、坏值、容器、bigint、undefined 键。 */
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

describe('W-136 验收 7 · 跨引擎归一化字符串相同', () => {
  it('January stableStringify 与 shared 逐字相同（17 种逻辑状态）', () => {
    for (const [label, value] of LOGICAL_STATES) {
      expect(januaryStringify(value), label).toBe(stableStringify(value));
    }
  });

  it('January checksum、December 回合制 turnChecksum 与 shared checksumOf 三方相同', () => {
    for (const [label, value] of LOGICAL_STATES) {
      const shared = checksumOf(value);
      expect(januaryChecksum(value), `January · ${label}`).toBe(shared);
      expect(turnChecksum(value), `December 回合制 · ${label}`).toBe(shared);
    }
  });

  it('同包不一致已消除：December 回合制不再对坏值瞎（与 shared 同值即证）', () => {
    // 合并前：回合制 `stableSerialize` 把 Infinity / NaN / undefined / null 全塌成 'null'，
    // 与同包即时制（显式标记）行为不同——同一 december 包内两套口径。
    // 合并后：turnChecksum 与 shared 同值，坏值可区分。
    expect(turnChecksum({ v: Number.POSITIVE_INFINITY })).not.toBe(turnChecksum({ v: null }));
    expect(turnChecksum({ v: Number.NaN })).not.toBe(turnChecksum({ v: null }));
    expect(turnChecksum({ v: undefined })).not.toBe(turnChecksum({ v: null }));
    // 容器不再塌成 {}
    expect(turnChecksum(new Set(['a']))).not.toBe(turnChecksum({}));
    expect(turnChecksum(new Map([['a', 1]]))).not.toBe(turnChecksum({}));
  });

  it('跨引擎同 seed 双跑可比：同一状态两引擎指纹相等（旧口径下坏值场景必然不等）', () => {
    const state = { pos: [1, 2], hp: 100, aim: Number.POSITIVE_INFINITY, tags: new Set(['x']) };
    // 旧口径：January 把 Infinity 塌成 'null'、Set 塌成 {}，回合制同样 → 与显式标记不等
    expect(januaryChecksum(state)).toBe(turnChecksum(state));
    expect(januaryChecksum(state)).toBe(checksumOf(state));
    // 且与"没有坏值"的版本可区分（指纹对坏值有分辨力）
    expect(januaryChecksum(state)).not.toBe(januaryChecksum({ ...state, aim: null, tags: new Set<string>() }));
  });
});
