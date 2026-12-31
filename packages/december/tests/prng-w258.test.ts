/**
 * W-258 · December PRNG 适配层：金标 / 边界 / 无偏统计 / 跨引擎同源 / 静态约束。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPRNG, shuffle } from '../src/prng.js';
import { createPRNG as createNovember } from '../../november/src/prng.js';
import { createPRNG as createJanuary } from '../../january/src/prng.js';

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

describe('W-258 · December PRNG 金标与边界', () => {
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

  it('闭区间 [min,max] 边界：min=max、负区间、2^32 宽度恒等快速路径', () => {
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
    expect(full).toBeGreaterThanOrEqual(0);
    expect(full).toBeLessThanOrEqual(0xffffffff);
  });

  it('非法参数统一 RangeError：min>max、非整数/非有限、非安全整数、宽度 >2^32', () => {
    const cases: Array<[number, number]> = [
      [9, 0],
      [0.5, 2],
      [0, 2.5],
      [Number.NaN, 2],
      [0, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 0],
      [2 ** 53, 2 ** 53],
      [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 2],
      [0, 0x100000000], // 闭区间宽度 2^32+1
      [-1, 0xffffffff], // 闭区间宽度 2^32+1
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

  it('nextFloat 保持 [0,1)，getState/setState 往返且非法状态 RangeError', () => {
    const a = createPRNG(99);
    const b = createPRNG(99);
    for (let i = 0; i < 20; i++) {
      const f = a.nextFloat();
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      expect(f).toBe(b.next());
    }
    const rng = createPRNG(42);
    for (let i = 0; i < 3; i++) rng.next();
    const state = rng.getState();
    const expected: number[] = [];
    for (let i = 0; i < 4; i++) expected.push(rng.next());
    rng.setState(state);
    const actual: number[] = [];
    for (let i = 0; i < 4; i++) actual.push(rng.next());
    expect(actual).toEqual(expected);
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

  it('shuffle 仍用闭区间 nextInt(0,i)，同种子确定且为原排列', () => {
    const make = () => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const a = shuffle(make(), createPRNG(111));
    const b = shuffle(make(), createPRNG(111));
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(make());
  });

  it('跨引擎同 seed 同调用序列：三家 next() 与整数映射都同源', () => {
    for (const seed of [0, 1, 7, 42, 0xffffffff]) {
      const d = createPRNG(seed);
      const n = createNovember(seed);
      const j = createJanuary(seed);
      for (let i = 0; i < 20; i++) {
        const dNext = d.next();
        const nNext = n.next();
        const jNext = j.next();
        expect(dNext, `next seed=${seed} #${i}`).toBe(nNext);
        expect(jNext, `next seed=${seed} #${i}`).toBe(nNext);
        expect(d.getState()).toBe(n.getState());
        expect(j.getState()).toBe(n.getState());
        const dv = d.nextInt(0, 9);
        const jv = j.nextInt(0, 9);
        const nv = n.nextInt(10);
        expect(dv, `int seed=${seed} #${i}`).toBe(jv);
        expect(jv).toBe(nv);
        expect(d.getState()).toBe(j.getState());
        expect(j.getState()).toBe(n.getState());
      }
    }
  });

  it('静态约束：三家适配层只从公开出口 @mildwinter/shared/prng 导入 createRandom，无深路径/无内联 mulberry', () => {
    const sources = [
      readFileSync(new URL('../src/prng.ts', import.meta.url), 'utf8'),
      readFileSync(new URL('../../november/src/prng.ts', import.meta.url), 'utf8'),
      readFileSync(new URL('../../january/src/prng.ts', import.meta.url), 'utf8'),
    ];
    for (const source of sources) {
      expect(source).toContain("from '@mildwinter/shared/prng'");
      expect(source).not.toMatch(/@mildwinter\/shared\/prng\//);
      expect(source).not.toMatch(/shared\/src\/prng/);
      expect(source).not.toMatch(/6d2b79f5/i);
      expect(source).not.toContain('export function mulberry32');
    }
  });
});