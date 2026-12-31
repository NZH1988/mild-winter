/**
 * W-275 · 阶段十八 Wave A · K-14 蜕变关系（Metamorphic Relation, MR）纯 Vitest 测试集
 *
 * 【本文件是什么】
 * 一组**固定种子、零依赖**的蜕变关系测试：每条 MR 断言一个**性质**（两个输入之间的关系），
 * 而不是逐个例子断言某条具体输出。性质一旦被生产代码破坏，关系即刻变红——比例子断言更早
 * 抓到「改了实现但例子没覆盖」的漂移。
 *
 * 【工单锁死的 7 条 MR 与被测纯函数】
 * | # | MR | 被测函数 |
 * |---|---|---|
 * | 1 | 对象键插入顺序置换不改变输出 | `stableStringify`（shared/canonicalize） |
 * | 2 | 幂等：`f(f(x))` ＝ `f(x)` | `canonicalize`（shared/canonicalize） |
 * | 3 | JSON parse/stringify 往返不改变规整输出 | `stableStringify`（shared/canonicalize） |
 * | 4 | `structuredClone` 深拷贝前后规整结果相同 | `canonicalize`（shared/canonicalize） |
 * | 5 | 非负整数移位等变 `f(x+k) === f(x)+k` | `remainingFrames`（Dec/Nov/Jan ＋ shared 权威实现） |
 * | 6 | 同一 `code` 不同 message/name 的 Error → canonical 相同 | `canonicalEngineErrorCode`（shared/errors） |
 * | 7 | 合法快照的顶层/status/state 键序置换不改变 `ok===true` | `checkSnapshot`（enso/validate） |
 *
 * 【每条 MR 的两条断言】
 * - **正向**：真实生产函数在固定样本上**满足**该关系；
 * - **对照**：一个**故意写坏**的镜像函数**不满足**同一关系 —— 证明这条断言不是恒真、
 *   真的能区分 bug（对照镜像只存在于本测试文件内，永不进生产路径）。
 *
 * 【造红锚点】
 * `TARGET` 表是唯一的「被测函数入口」；造红时只需把表里某一项换成同名的坏镜像，
 * 对应 MR 的正向断言即红；还原后全绿。生产源码一律不动。
 *
 * 【诚实边界】
 * MR **不替代**例子断言、回放比对与端到端回放验证；7 条关系覆盖的是「已选纯函数的部分性质」，
 * **不宣称完备**。业务级 MR 不在本卡门槛内。
 *
 * 【零新依赖】只用 vitest 断言 + Node 内建（`structuredClone`/`JSON`/Math），不引 fast-check。
 */

import { describe, expect, it } from 'vitest';
import { canonicalize, stableStringify } from '@mildwinter/shared/canonicalize';
import { canonicalEngineErrorCode } from '@mildwinter/shared/errors';
import { remainingFrames as sharedRemainingFrames } from '@mildwinter/shared/projection-guards';
import { checkSnapshot } from '@mildwinter/enso';
import { remainingFrames as decRemainingFrames } from '@mildwinter/december/enso';
import { remainingFrames as janRemainingFrames } from '@mildwinter/january/enso';
import { remainingFrames as novRemainingFrames } from '@mildwinter/november/enso';

// ---------------------------------------------------------------------------
// 0 · 固定种子 PRNG（mulberry32）：样本生成完全可复现，不依赖 Math.random
//     ——门禁 5「禁裸随机」也要求生产/测试面不出现裸随机调用。
// ---------------------------------------------------------------------------

const SEED = 0x5eed275;

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const rng = mulberry32(SEED);

/** 递归重排对象键的插入顺序（数组元素顺序不动）。 */
function permuteKeys(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) return value.map((item) => permuteKeys(item, random));
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>);
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = entries[i]!;
    const b = entries[j]!;
    entries[i] = b;
    entries[j] = a;
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of entries) out[key] = permuteKeys(child, random);
  return out;
}

/** 结构等价比较（canonicalize 的产物是纯 JSON 安全结构；`-0` 与 `0` 视作相同）。 */
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// 1 · 固定 fixture（种子生成 + 手工固定样本）
// ---------------------------------------------------------------------------

/** MR1/MR3 用：纯 JSON 安全样本（可 JSON 往返）。 */
const JSON_SAMPLES: readonly unknown[] = [
  { b: 2, a: 1, c: 3 },
  { outer: { z: 1, y: { n: 0, m: 'x' } }, list: [3, 1, 2] },
  { unicode: '霜道·☃', escaped: 'a"b\\c\n\t', empty: '' },
  { zero: 0, negZero: -0, big: 1e21, maxSafe: Number.MAX_SAFE_INTEGER, tiny: 5e-324 },
  { boolTrue: true, boolFalse: false, nul: null, arr: [], obj: {} },
  { nested: [{ k: 1 }, { k: 2 }], flag: false },
  ...Array.from({ length: 6 }, () => {
    const keys = ['alpha', 'beta', 'gamma', 'delta'];
    const picked = keys.filter(() => rng() > 0.35);
    const out: Record<string, unknown> = {};
    for (const key of picked) out[key] = Math.floor(rng() * 1000);
    return out;
  }),
];

/** MR2/MR4 用：canonicalize 的坏值/容器样本（无函数、无环 —— structuredClone 要求）。 */
class SampleBox {
  constructor(readonly label: string, readonly weight: number) {}
  get doubled(): number {
    return this.weight * 2;
  }
}

const CANONICAL_SAMPLES: readonly unknown[] = [
  { a: 1, b: { c: [1, 2, { d: 'e' }] } },
  { keepUndefined: undefined, plain: 1 },
  { nan: Number.NaN, posInf: Infinity, negInf: -Infinity },
  { big: 9007199254740993n },
  { set: new Set([3, 1, 2]), map: new Map([['b', 2], ['a', 1]]) },
  { boxed: new SampleBox('box', 21), when: new Date(0) },
  { protoLess: Object.assign(Object.create(null) as Record<string, unknown>, { k: 'v' }) },
  [1, 'two', { three: 3 }],
  'plain string',
  42,
];

/** MR5 用：`(x, k)` 移位对（x ≥ 0，k 为非负整数，x+k 在安全整数内）。 */
const SHIFT_PAIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 1],
  [7, 13],
  [59, 1],
  [60, 60],
  [120, 59],
  [3599, 1],
  [1800, 1800],
  [3.7, 2],
  [12.5, 7],
  ...Array.from({ length: 8 }, () => {
    const x = Math.floor(rng() * 100000);
    const k = Math.floor(rng() * 600);
    return [x, k] as const;
  }),
];

/** MR6 用：同一 `code`、不同 message/name 的 Error 对。 */
const codedError = (code: string, message: string, Ctor: ErrorConstructor = Error): Error =>
  Object.assign(new Ctor(message), { code });

const ERROR_PAIRS: readonly (readonly [unknown, unknown])[] = [
  // 旧码 → 公共码（映射查表，映射与 message/name 无关）
  [codedError('serialize-failed', '落盘失败：磁盘满'), codedError('serialize-failed', 'persist failed', TypeError)],
  [codedError('backend-write-failed', 'A'), codedError('backend-write-failed', 'B')],
  // 已是公共码 → 原样返回
  [codedError('invalid-seed', 'seed 非法：-1'), codedError('invalid-seed', 'bad seed', RangeError)],
  // 引擎专属码 → 两侧同为 undefined（不静默归默认码）
  [codedError('turn-blocked-tile-invalid', 'x'), codedError('turn-blocked-tile-invalid', 'y')],
];

/** MR7 用：合法快照与其键序置换版。 */
const SNAPSHOT_SAMPLES: readonly unknown[] = [
  { frame: 0, status: { phase: 'playing' }, state: { hp: 100, x: 40, lane: 0 } },
  { frame: 60, status: { phase: 'playing' }, state: { a: 1, b: [1, 2], c: { d: 'e' } } },
  { frame: 3600, status: { phase: 'lost', reason: 'time-limit' }, state: { remainingFrames: 0, outcome: 'lost-time' } },
  { frame: 7, status: { phase: 'won' }, state: { litCount: 3, beacons: [{ id: 'b1', lit: true }] } },
];

const SNAPSHOT_PAIRS: readonly (readonly [unknown, unknown])[] = SNAPSHOT_SAMPLES.map((snapshot) => [
  snapshot,
  permuteKeys(snapshot, rng),
]);

/**
 * MR1 用：固定的「原对象 / 键序置换版」对。
 * 在模块加载时用**固定种子**一次性生成（不再在断言里现生成），
 * 保证每次运行的置换结果逐字一致、可被审计复算。
 */
const KEY_ORDER_PAIRS: readonly (readonly [unknown, unknown])[] = (() => {
  const keyOrderRng = mulberry32(SEED + 1);
  return JSON_SAMPLES.map((sample) => [sample, permuteKeys(sample, keyOrderRng)] as const);
})();

// ---------------------------------------------------------------------------
// 2 · 关系判定器：给一个候选函数，判断它是否满足该 MR
// ---------------------------------------------------------------------------

const mr1Holds = (f: (value: unknown) => string): boolean =>
  KEY_ORDER_PAIRS.every(([sample, permuted]) => f(sample) === f(permuted));

const mr2Holds = (f: (value: unknown) => unknown): boolean =>
  CANONICAL_SAMPLES.every((sample) => sameJson(f(f(sample)), f(sample)));

const mr3Holds = (f: (value: unknown) => string): boolean =>
  JSON_SAMPLES.every((sample) => {
    const roundTripped = JSON.parse(JSON.stringify(sample)) as unknown;
    return f(sample) === f(roundTripped);
  });

const mr4Holds = (f: (value: unknown) => unknown): boolean =>
  CANONICAL_SAMPLES.every((sample) => sameJson(f(sample), f(structuredClone(sample))));

const mr5Holds = (f: (value: number) => number): boolean =>
  SHIFT_PAIRS.every(([x, k]) => f(x + k) === f(x) + k);

const mr6Holds = (f: (value: unknown) => string | undefined): boolean =>
  ERROR_PAIRS.every(([left, right]) => f(left) === f(right));

const mr7Holds = (f: (snapshot: never) => { readonly ok: boolean }): boolean =>
  SNAPSHOT_PAIRS.every(([, permuted]) => f(permuted as never).ok === true);

// ---------------------------------------------------------------------------
// 3 · 故意写坏的镜像（仅用于「对照样本」：证明断言能区分 bug；永不入生产路径）
// ---------------------------------------------------------------------------

/** 坏镜像 1 · 依赖对象键插入顺序（JSON.stringify 不排序）→ 违反 MR1。 */
const buggyStableStringifyInsertionOrder = (value: unknown): string => JSON.stringify(value);

/** 坏镜像 2 · 非幂等（对普通对象多包一层）→ 违反 MR2。 */
const buggyCanonicalizeNonIdempotent = (value: unknown): unknown => {
  const canonical = canonicalize(value);
  if (canonical !== null && typeof canonical === 'object' && !Array.isArray(canonical)) {
    return { wrapped: canonical };
  }
  return canonical;
};

/** 坏镜像 3 · 区分 `-0` 与 `0`（JSON 往返会把 -0 变成 0）→ 违反 MR3。 */
const containsNegativeZero = (value: unknown): boolean => {
  if (typeof value === 'number') return Object.is(value, -0);
  if (Array.isArray(value)) return value.some(containsNegativeZero);
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(containsNegativeZero);
  }
  return false;
};

const buggyStableStringifyMinusZeroSensitive = (value: unknown): string =>
  `${JSON.stringify(canonicalize(value))}#${containsNegativeZero(value) ? 'neg' : 'pos'}`;

/**
 * 坏镜像 4 · 依赖**任意层级**的原型/容器身份（`structuredClone` 会把类实例与无原型对象
 * 摊成普通对象）→ 违反 MR4。
 */
const deviantKinds = (value: unknown, out: string[] = []): string[] => {
  if (Array.isArray(value)) {
    for (const item of value) deviantKinds(item, out);
    return out;
  }
  if (value === null || typeof value !== 'object') return out;
  const prototype = Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null;
  if (prototype === null) {
    out.push('null-proto');
  } else if (prototype !== Object.prototype) {
    out.push(prototype.constructor?.name ?? 'other');
  }
  for (const child of Object.values(value as Record<string, unknown>)) deviantKinds(child, out);
  return out;
};

const buggyCanonicalizePrototypeSensitive = (value: unknown): unknown => ({
  canonical: canonicalize(value),
  kinds: deviantKinds(value).sort().join(','),
});

/** 坏镜像 5 · 奇偶依赖的平移泄漏 → 违反 MR5。 */
const buggyRemainingFramesParityLeak = (value: number): number => {
  const base = Math.max(0, Math.floor(value));
  return base + (base % 2 === 0 ? 1 : 0);
};

/** 坏镜像 6 · canonical 码依赖 message 长度 → 违反 MR6。 */
const buggyCanonicalErrorCodeMessageDependent = (value: unknown): string | undefined => {
  const code =
    value !== null && typeof value === 'object'
      ? (value as { code?: unknown }).code
      : undefined;
  if (typeof code !== 'string') return undefined;
  const message = value instanceof Error ? value.message : '';
  return `${code}::${message.length}`;
};

/** 坏镜像 7 · 对顶层键序敏感 → 违反 MR7。 */
const buggyCheckSnapshotKeyOrderSensitive = (snapshot: unknown): { readonly ok: boolean } => ({
  ok: Object.keys(snapshot as object).join(',') === 'frame,status,state',
});

// ---------------------------------------------------------------------------
// 4 · TARGET 表 —— 唯一的「被测函数入口」，也是造红的唯一改动点
// ---------------------------------------------------------------------------

const TARGET = {
  mr1StableStringify: stableStringify,
  mr2Canonicalize: canonicalize,
  mr3StableStringify: stableStringify,
  mr4Canonicalize: canonicalize,
  mr5RemainingFrames: sharedRemainingFrames,
  mr6CanonicalEngineErrorCode: canonicalEngineErrorCode,
  mr7CheckSnapshot: checkSnapshot,
};

// ---------------------------------------------------------------------------
// 5 · 断言
// ---------------------------------------------------------------------------

describe('W-275 K-14 · 蜕变关系 MR 测试集（7 条 · 固定种子 · 零新依赖）', () => {
  it('MR1 · stableStringify：对象键插入顺序置换不改变输出', () => {
    expect(mr1Holds(TARGET.mr1StableStringify)).toBe(true);
    // 造红对照：把 TARGET.mr1StableStringify 换成坏镜像 1 → 本行即红
    expect(mr1Holds(buggyStableStringifyInsertionOrder)).toBe(false);
  });

  it('MR2 · canonicalize：幂等 f(f(x)) ＝ f(x)', () => {
    expect(mr2Holds(TARGET.mr2Canonicalize)).toBe(true);
    // 造红对照：换成坏镜像 2（非幂等）→ 本行即红
    expect(mr2Holds(buggyCanonicalizeNonIdempotent)).toBe(false);
  });

  it('MR3 · stableStringify：JSON parse/stringify 往返不改变规整输出', () => {
    expect(mr3Holds(TARGET.mr3StableStringify)).toBe(true);
    // 造红对照：换成坏镜像 3（区分 -0）→ 本行即红
    expect(mr3Holds(buggyStableStringifyMinusZeroSensitive)).toBe(false);
  });

  it('MR4 · canonicalize：structuredClone 深拷贝前后规整结果相同', () => {
    expect(mr4Holds(TARGET.mr4Canonicalize)).toBe(true);
    // 造红对照：换成坏镜像 4（依赖原型）→ 本行即红
    expect(mr4Holds(buggyCanonicalizePrototypeSensitive)).toBe(false);
  });

  it('MR5 · remainingFrames：非负整数移位等变 f(x+k) ＝ f(x)+k（shared 权威实现）', () => {
    expect(mr5Holds(TARGET.mr5RemainingFrames)).toBe(true);
    // 造红对照：换成坏镜像 5（奇偶平移泄漏）→ 本行即红
    expect(mr5Holds(buggyRemainingFramesParityLeak)).toBe(false);
  });

  it('MR5 · remainingFrames：December / January / November 三家导出同样满足移位等变', () => {
    for (const [name, fn] of [
      ['december', decRemainingFrames],
      ['january', janRemainingFrames],
      ['november', novRemainingFrames],
    ] as const) {
      expect(mr5Holds(fn), `${name} 的 remainingFrames 违反移位等变`).toBe(true);
    }
    // 造红对照：换成坏镜像 5 → 本行即红
    expect(mr5Holds(buggyRemainingFramesParityLeak)).toBe(false);
  });

  it('MR6 · canonicalEngineErrorCode：同一 code 不同 message/name 的 Error → canonical 相同', () => {
    expect(mr6Holds(TARGET.mr6CanonicalEngineErrorCode)).toBe(true);
    // 造红对照：换成坏镜像 6（依赖 message）→ 本行即红
    expect(mr6Holds(buggyCanonicalErrorCodeMessageDependent)).toBe(false);
  });

  it('MR7 · checkSnapshot：合法快照的顶层/status/state 键序置换不改变 ok===true', () => {
    expect(mr7Holds(TARGET.mr7CheckSnapshot as unknown as (snapshot: never) => { readonly ok: boolean })).toBe(true);
    // 造红对照：换成坏镜像 7（对键序敏感）→ 本行即红
    expect(
      mr7Holds(buggyCheckSnapshotKeyOrderSensitive as unknown as (snapshot: never) => { readonly ok: boolean }),
    ).toBe(false);
  });

  it('样本非空转自检：键序置换确实改变了插入顺序（否则 MR1/MR7 会恒真）', () => {
    const changedPairs = KEY_ORDER_PAIRS.filter(
      ([original, permuted]) =>
        JSON.stringify(Object.keys(original as object)) !== JSON.stringify(Object.keys(permuted as object)),
    );
    expect(changedPairs.length).toBeGreaterThan(0);

    const original = { b: 2, a: 1, c: 3 };
    const permuted = permuteKeys(original, mulberry32(SEED)) as Record<string, unknown>;
    expect(Object.keys(permuted)).not.toEqual(Object.keys(original));
    expect(Object.keys(permuted).sort()).toEqual(Object.keys(original).sort());

    const snapshot = SNAPSHOT_SAMPLES[0] as Record<string, unknown>;
    const permutedSnapshot = permuteKeys(snapshot, mulberry32(SEED)) as Record<string, unknown>;
    expect(Object.keys(permutedSnapshot).sort()).toEqual(Object.keys(snapshot).sort());
  });

  it('确定性自检：固定种子下样本生成可复现（同一 seed 两次生成逐字相同）', () => {
    const a = permuteKeys(JSON_SAMPLES[1], mulberry32(SEED));
    const b = permuteKeys(JSON_SAMPLES[1], mulberry32(SEED));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(JSON_SAMPLES[1]));
  });
});
