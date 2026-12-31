/**
 * W-280 · 阶段十八补测 · G-1～G-4 测试缺口锚点（仅测试；依据 W-276 审计 6512d96 确认的四条真实非等价缺口）
 *
 * 【为什么存在】W-276 K-15 自动微变异抓出 4 条「kill 层存活」＝真实测试缺口：
 *   G-1 checksumOf 无金值锚 → FNV 算法整体漂移（换哈希/错改乘子/错改循环界）现有测试全放行；
 *   G-2 Map 并列键序无锚 → 键不同但 canonical 文本相同的条目换位抓不到；
 *   G-3 readString 空串无锚 → 守卫 `||→&&` 后空串被放行抓不到；
 *   G-4 asArray 无任何锚 → 守卫取反后非数组放行/数组被拒抓不到。
 * 本文件只补精确锚（先在干净基线实跑核真值再硬编码，禁自证循环），不改任何生产实现。
 *
 * 【真值来源基线】`5f954ba`（＝24d0240 之后 packages/shared/src 零差异，见 W-280 报告）；
 * 算法口径：`shared-canonicalize FNV-1a`（0x811c9dc5 起始 + 0x01000193 乘子）。
 * 注意：`checksumOf` 输入**先经 canonicalize 序列化**再进 FNV——同一字面内容不同输入形状
 * （字符串 vs `Uint8Array`）金值不同，勿混（G-1 形状对照例专钉这一点）。
 *
 * 【G-2 口径如实记录】Map 键排序比较器对相等文本返回 1（非 0）——并列条目次序**取决于插入序**：
 * 同一构造序输出确定（多次跑一致），不同插入序输出不同。本锚钉「固定构造序下的现行输出常量」
 * 并验证确定性；是否改 comparator（返回 0/显式声明不稳定）另报小月裁定，本单不改生产。
 *
 * 【造红对照】见 W-280 施工报告 §造红（4 组变异各自真红→sha256 还原→复绿）。
 */

import { describe, expect, it } from 'vitest';
import { checksumOf, canonicalize } from '../src/canonicalize/index.js';
import { asArray, readOptionalString, readString } from '../src/projection-guards/index.js';

/** 与三家 projection 注入工厂同构的最小错误工厂（品牌无关；W-280 只锁 shared 行为与 message 文本）。 */
const errorFactory = (path: string, detail: string) => new Error(`${path}: ${detail}`);

// ---------------------------------------------------------------------------
// G-1 · checksumOf 金值锚（最高优先：防 FNV 算法整体漂移）
// 真值在基线 5f954ba 干净态实跑采集（vitest 内真实实现）；硬编码字面量，非运行时现算。
// ---------------------------------------------------------------------------

describe('W-280 G-1 · checksumOf 金值锚（基线 5f954ba · shared-canonicalize FNV-1a）', () => {
  it('字符串输入金值（输入经 canonicalize 序列化，非原始串 FNV）', () => {
    expect(checksumOf('mildwinter')).toBe(3771846084);
    expect(checksumOf('')).toBe(4291472005);
    expect(checksumOf('abc')).toBe(3057728235);
  });

  it('对象/数组/坏值金值（覆盖 canonicalize 各分支：显式标记、undefined 键保留、容器）', () => {
    expect(checksumOf({ a: 1 })).toBe(2342405393);
    expect(checksumOf([1, 2, 3])).toBe(3774440921);
    expect(checksumOf({ v: Number.NaN })).toBe(2872293537);
    expect(checksumOf({ v: Number.POSITIVE_INFINITY })).toBe(1833823890);
    expect(checksumOf({ a: 1, b: undefined })).toBe(588656591);
    expect(checksumOf({ n: 42n })).toBe(3684314554);
    expect(checksumOf(new Map([['k', new Set([2])]]))).toBe(2340667120);
  });

  it('形状对照：同字面内容不同输入形状金值不同（证明锚钉的是 canonicalize 全链，不是裸 FNV）', () => {
    // 'mildwinter' 作为字符串 → canonicalize 原样返回字符串；
    // 作为 Uint8Array → canonicalize 走数组分支序列化为 {"0":109,...}——两者必不同。
    expect(checksumOf('mildwinter')).toBe(3771846084);
    expect(checksumOf(new TextEncoder().encode('mildwinter'))).toBe(2317074417);
    expect(checksumOf('mildwinter')).not.toBe(checksumOf(new TextEncoder().encode('mildwinter')));
  });
});

// ---------------------------------------------------------------------------
// G-3 · readString 空串锚（空串/非串必抛注入错误；非空串原样返回）
// 同批：readOptionalString 空串按现行语义合法（返回空串），与 readString 口径分明。
// ---------------------------------------------------------------------------

describe('W-280 G-3 · readString 空串锚（现行语义：空串抛注入 errorFactory 错误）', () => {
  it('空串抛、非空串原样返回、非字符串抛（message 原文钉死）', () => {
    expect(() => readString({ k: '' }, 'k', 'p', errorFactory)).toThrowError('p.k: 应为非空字符串，收到 ');
    expect(readString({ k: 'v' }, 'k', 'p', errorFactory)).toBe('v');
    expect(() => readString({ k: 42 }, 'k', 'p', errorFactory)).toThrowError('p.k: 应为非空字符串，收到 42');
    expect(() => readString({}, 'k', 'p', errorFactory)).toThrowError('p.k: 应为非空字符串，收到 undefined');
  });

  it('错误经注入工厂产生（throw 的就是工厂返回对象）', () => {
    const sentinel = new Error('custom-brand');
    const spyFactory = () => sentinel;
    let caught: unknown;
    try {
      readString({ k: '' }, 'k', 'p', spyFactory);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(sentinel);
  });

  it('readOptionalString：空串合法（原样返回空串）、缺失/null → undefined、非串抛', () => {
    expect(readOptionalString({ k: '' }, 'k', 'p', errorFactory)).toBe('');
    expect(readOptionalString({}, 'k', 'p', errorFactory)).toBeUndefined();
    expect(readOptionalString({ k: null }, 'k', 'p', errorFactory)).toBeUndefined();
    expect(() => readOptionalString({ k: 42 }, 'k', 'p', errorFactory)).toThrowError('p.k: 应为字符串或缺失，收到 42');
  });
});

// ---------------------------------------------------------------------------
// G-2 · Map 并列键序锚（钉确定性稳定性 + 固定构造序下现行输出常量）
// 已知观察（如实记录，不改 comparator）：键文本并列时 comparator 返回 1（非 0），
// 并列条目次序取决于插入序 → canonical 文本对插入序敏感。锚钉「同构造序确定性」+「常量」。
// ---------------------------------------------------------------------------

describe('W-280 G-2 · Map 并列键（同形状不同引用）序锚', () => {
  it('固定构造序（k1 先）输出常量钉死', () => {
    const k1 = { a: 1 }, k2 = { a: 1 };
    expect(JSON.stringify(canonicalize(new Map([[k1, 'first'], [k2, 'second']]))))
      .toBe('["map",[[{"a":1},"first"],[{"a":1},"second"]]]');
  });

  it('确定性稳定性：同一构造多次跑输出一致（不同 Map 实例、重建）', () => {
    const pin = () => JSON.stringify(canonicalize(new Map([[{ a: 1 }, 'first'], [{ a: 1 }, 'second']])));
    const first = pin();
    expect(pin()).toBe(first);
    expect(pin()).toBe(first);
    const k1 = { a: 1 }, k2 = { a: 1 };
    expect(JSON.stringify(canonicalize(new Map([[k1, 'first'], [k2, 'second']])))).toBe(first);
  });

  it('并列 + 非并列混合：非并列键仍按文本升序，并列组内按插入序（H1 观察钉死）', () => {
    const k1 = { a: 1 }, k2 = { a: 1 };
    expect(JSON.stringify(canonicalize(new Map<object, string>([[{ z: 9 }, 'z'], [k1, 'first'], [k2, 'second']]))))
      .toBe('["map",[[{"a":1},"first"],[{"a":1},"second"],[{"z":9},"z"]]]');
  });

  it('对照记录：不同插入序输出不同（comparator 对相等键返回非 0 的可观测后果，如实钉住现行行为）', () => {
    const k1 = { a: 1 }, k2 = { a: 1 };
    const k1First = JSON.stringify(canonicalize(new Map([[k1, 'first'], [k2, 'second']])));
    const k2First = JSON.stringify(canonicalize(new Map([[k2, 'second'], [k1, 'first']])));
    expect(k1First).toBe('["map",[[{"a":1},"first"],[{"a":1},"second"]]]');
    expect(k2First).toBe('["map",[[{"a":1},"second"],[{"a":1},"first"]]]');
    expect(k1First).not.toBe(k2First);
  });
});

// ---------------------------------------------------------------------------
// G-4 · asArray 锚（数组原样返回同一引用；非数组/缺失/null/undefined/对象/串/数全拒）
// ---------------------------------------------------------------------------

describe('W-280 G-4 · asArray 拒绝形态锚（现行行为锁死，不改实现）', () => {
  it('数组原样返回（同一引用）', () => {
    const arr = [1, 2];
    expect(asArray(arr, 'p', errorFactory)).toBe(arr);
    expect(asArray([], 'p', errorFactory)).toEqual([]);
  });

  it('非数组全拒：null/undefined/对象/字符串/数字（message 原文钉死）', () => {
    expect(() => asArray(null, 'p', errorFactory)).toThrowError('p: 应为数组，收到 object');
    expect(() => asArray(undefined, 'p', errorFactory)).toThrowError('p: 应为数组，收到 undefined');
    expect(() => asArray({ 0: 1, length: 1 }, 'p', errorFactory)).toThrowError('p: 应为数组，收到 object');
    expect(() => asArray('ab', 'p', errorFactory)).toThrowError('p: 应为数组，收到 string');
    expect(() => asArray(42, 'p', errorFactory)).toThrowError('p: 应为数组，收到 number');
  });

  it('错误经注入工厂产生（throw 的就是工厂返回对象）', () => {
    const sentinel = new Error('custom-brand');
    let caught: unknown;
    try {
      asArray('nope', 'p', () => sentinel);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(sentinel);
  });
});
