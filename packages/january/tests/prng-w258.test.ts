/**
 * W-258 · January PRNG 适配层：金标 / 闭区间边界 / 删除静默 Math.max / 无偏统计 / 状态。
 */
import { describe, expect, it } from 'vitest';
import { createPRNG } from '../src/prng.js';

interface GoldenRow {
  seed: number;
  next5: number[];
  nextStates5: number[];
  ints5: number[];
  intStates5: number[];
}

const GOLDEN: readonly GoldenRow[] = [
  { seed: 0, next5: [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197, 0.1462021479383111, 0.46732782293111086], nextStates5: [1831565813, 3663131626, 1199730143, 3031295956, 567894473], ints5: [5, 6, 6, 4, 5], intStates5: [2399460286, 4231026099, 1767624616, 3599190429, 1135788946] },
  { seed: 1, next5: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741, 0.9683778982143849], nextStates5: [1831565814, 3663131627, 1199730144, 3031295957, 567894474], ints5: [2, 6, 7, 4, 9], intStates5: [2399460287, 4231026100, 1767624617, 3599190430, 1135788947] },
  { seed: 7, next5: [0.011704753153026104, 0.06195825757458806, 0.97690763277933, 0.6990287057124078, 0.5214452685322613], nextStates5: [1831565820, 3663131633, 1199730150, 3031295963, 567894480], ints5: [4, 4, 2, 5, 7], intStates5: [2399460293, 4231026106, 1767624623, 3599190436, 1135788953] },
  { seed: 42, next5: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099, 0.6697340414393693, 0.17481389874592423], nextStates5: [1831565855, 3663131668, 1199730185, 3031295998, 567894515], ints5: [5, 2, 6, 8, 4], intStates5: [2399460328, 4231026141, 1767624658, 3599190471, 1135788988] },
  { seed: 0xffffffff, next5: [0.8964226141106337, 0.189478256739676, 0.7156526781618595, 0.9440599093213677, 0.8452364315744489], nextStates5: [1831565812, 3663131625, 1199730142, 3031295955, 567894472], ints5: [5, 6, 4, 1, 9], intStates5: [2399460285, 4231026098, 1767624615, 3599190428, 1135788945] },
];

describe('W-258 · January PRNG 金标与边界', () => {
  it('金标：每 seed 5×next() 与 5×nextInt(0,9) 及逐步骤 getState 精确匹配', () => {
    for (const row of GOLDEN) {
      const rng = createPRNG(row.seed);
      const next5: number[] = [];
      const nextStates: number[] = [];
      for (let i = 0; i < 5; i++) {
        next5.push(rng.next());
        nextStates.push(rng.getState());
      }
      expect(next5, `seed=${row.seed} next5`).toEqual(row.next5);
      expect(nextStates, `seed=${row.seed} nextStates5`).toEqual(row.nextStates5);
      const ints: number[] = [];
      const intStates: number[] = [];
      for (let i = 0; i < 5; i++) {
        ints.push(rng.nextInt(0, 9));
        intStates.push(rng.getState());
      }
      expect(ints, `seed=${row.seed} ints5`).toEqual(row.ints5);
      expect(intStates, `seed=${row.seed} intStates5`).toEqual(row.intStates5);
    }
  });

  it('拒绝采样与旧 floor 取整可区分：seed=0, range=2^31+1 必须跳过拒绝候选', () => {
    const rng = createPRNG(0);
    expect(rng.nextInt(0, 0x80000000)).toBe(708123);
    expect(rng.getState()).toBe(3663131626);
    const floorProbe = createPRNG(0);
    expect(Math.floor(floorProbe.next() * 0x80000001)).toBe(572152369);
  });

  it('闭区间 [min,max] 正确，min=max 与 2^32 宽度边界可用', () => {
    const rng = createPRNG(7);
    expect(rng.nextInt(5, 5)).toBe(5);
    expect(rng.nextInt(-3, -3)).toBe(-3);

    const bounded = createPRNG(11);
    for (let i = 0; i < 200; i++) {
      const v = bounded.nextInt(-3, 3);
      expect(v).toBeGreaterThanOrEqual(-3);
      expect(v).toBeLessThanOrEqual(3);
      expect(Number.isInteger(v)).toBe(true);
    }

    const fullRng = createPRNG(42);
    const full = fullRng.nextInt(0, 0xffffffff);
    const probe = createPRNG(42);
    expect(full).toBe(Math.floor(probe.next() * 0x100000000));
  });

  it('删除旧 Math.max 静默处理：min>max 抛 RangeError 且不消耗状态', () => {
    const rng = createPRNG(123);
    rng.next();
    const before = rng.getState();
    expect(() => rng.nextInt(9, 0)).toThrow(RangeError);
    expect(() => rng.nextInt(0, -1)).toThrow(RangeError);
    expect(rng.getState()).toBe(before);
  });

  it('非法参数统一 RangeError：非整数/非有限、非安全整数、宽度 >2^32', () => {
    const cases: Array<[number, number]> = [
      [0.5, 2],
      [0, 2.5],
      [Number.NaN, 2],
      [0, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 0],
      [2 ** 53, 2 ** 53],
      [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 2],
      [0, 0x100000000],
      [-1, 0xffffffff],
    ];
    for (const [min, max] of cases) {
      expect(() => createPRNG(1).nextInt(min, max), `nextInt(${String(min)}, ${String(max)})`).toThrow(RangeError);
    }
  });

  it('对外 seed 契约保持 W-140：任意安全整数按旧行为折叠 u32', () => {
    expect(createPRNG(-1).next()).toBe(createPRNG(0xffffffff).next());
    expect(createPRNG(2 ** 32).next()).toBe(createPRNG(0).next());
    expect(createPRNG(Number.MAX_SAFE_INTEGER).next()).toBe(createPRNG(Number.MAX_SAFE_INTEGER >>> 0).next());
  });

  it('nextFloat 保留 random.next()*2-1，区间 [-1,1)', () => {
    const a = createPRNG(99);
    const b = createPRNG(99);
    for (let i = 0; i < 50; i++) {
      const f = a.nextFloat();
      expect(f).toBeGreaterThanOrEqual(-1);
      expect(f).toBeLessThan(1);
      expect(f).toBe(b.next() * 2 - 1);
    }
  });

  it('状态往返与非法状态 RangeError', () => {
    const rng = createPRNG(42);
    rng.next();
    rng.nextInt(-2, 2);
    const state = rng.getState();
    const expected = [rng.next(), rng.next(), rng.nextInt(0, 100)];
    rng.setState(state);
    expect([rng.next(), rng.next(), rng.nextInt(0, 100)]).toEqual(expected);
    for (const bad of [-1, 0x100000000, 1.5, Number.NaN]) {
      expect(() => createPRNG(1).setState(bad)).toThrow(RangeError);
    }
  });

  it('无偏性：固定种子 100000 次 nextInt(0,9) 卡方检定（df=9, p=0.001 临界 27.88）', () => {
    const rng = createPRNG(0x5eed1234);
    const counts = new Array<number>(10).fill(0);
    const samples = 100000;
    for (let i = 0; i < samples; i++) counts[rng.nextInt(0, 9)]! += 1;
    const expected = samples / 10;
    const chi2 = counts.reduce((sum, count) => sum + ((count - expected) ** 2) / expected, 0);
    expect(chi2).toBeLessThan(27.88);
  });
});