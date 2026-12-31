/**
 * W-283 · 阶段十九 Wave A · SB-01 `rayAabb` 必填米制射程与内部归一化（纯栈回归）
 *
 * 来源：`games/voxel-shelter/tests/stack-probes.test.ts` SB-01 组（`docs/发行版Q&A.md` Q10 / §六）。
 * 公开行为裁决：小月 `20261228-222116-ab87ed`（W-283 工单第一节逐条照录）——
 *  1. `maxDistance` 必填、仅有限非负合法；未传（undefined）/NaN/±Infinity/负数一律抛 RangeError（消息含实际值可读）；
 *     `0` 合法（零射程无长度 → 盒外自然返回 null，不抛错）。
 *  2. `direction` 只表朝向、内部归一化（非单位不抛错）：`maxDistance` 与返回 `time`/`point` 统一为米制世界长度；
 *     原本合规调用（有限 maxDistance＋单位方向）修前修后逐字段一致。
 *  3. 零长度方向（含 `{0,0,0}`）→ 返回 null（不抛异常炸宿主）；方向任一分量非有限（NaN/±Infinity）→ 抛 RangeError。
 *  4. 返回不变量：`u=direction/|direction|`、`end=origin+u*maxDistance`、调 `sweepAabb(origin,end,box)`；
 *     `time=t*maxDistance`（米），`0<=time<=maxDistance`（1e-9 容差），`point` 到 origin 欧氏距离在 1e-6 内等于 `time`。
 *
 * 本文件只钉 `rayAabb` 公开契约（不改 `sweepAabb`——W-282 SB-06 已修行为/其它物理语义零动）。
 */

import { describe, expect, it } from 'vitest';
import { rayAabb, sweepAabb } from '../../src/physics/index.js';
import type { SweepHit } from '../../src/physics/index.js';
import type { Aabb, Vec3 } from '../../src/types.js';

const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 };
/** 7~8 米外的方块（原 SB-01 冻结探针同一盒子）。 */
const BOX_7M: Aabb = { min: { x: 7, y: -0.5, z: -0.5 }, max: { x: 8, y: 0.5, z: 0.5 } };
/** 3.5~4.5 米处的方块（裁决第 4 条「反例转正」：dir{2,0,0}＋maxDistance=5 → time≈3.5）。 */
const BOX_3_5M: Aabb = { min: { x: 3.5, y: -0.5, z: -0.5 }, max: { x: 4.5, y: 0.5, z: 0.5 } };
const UNIT_X: Vec3 = { x: 1, y: 0, z: 0 };

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * 旧实现（基线 4f6de05 原文）——只用于「合规调用逐字段一致」对照：
 *   `sweepAabb(origin, origin + direction*maxDistance)` 且 `time = enter * maxDistance`。
 * 仅对「有限 maxDistance＋单位方向」的合规调用有意义；旧实现无任何输入校验。
 */
function legacyRayAabb(origin: Vec3, direction: Vec3, box: Aabb, maxDistance: number): SweepHit | null {
  const hit = sweepAabb(
    origin,
    {
      x: origin.x + direction.x * maxDistance,
      y: origin.y + direction.y * maxDistance,
      z: origin.z + direction.z * maxDistance,
    },
    box,
  );
  return hit ? { ...hit, time: hit.time * maxDistance } : null;
}

/** 捕获函数抛出的错误（不依赖 toThrowError(串) 的包含语义，直接核消息原文）。 */
function caughtError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('W-283 · SB-01 · maxDistance 必填且仅有限非负合法', () => {
  const invalid: Array<{ label: string; value: number; text: string }> = [
    { label: '未传（显式 undefined）', value: undefined as unknown as number, text: 'undefined' },
    { label: 'NaN', value: Number.NaN, text: 'NaN' },
    { label: '+Infinity', value: Number.POSITIVE_INFINITY, text: 'Infinity' },
    { label: '-Infinity', value: Number.NEGATIVE_INFINITY, text: '-Infinity' },
    { label: '负数 -1', value: -1, text: '-1' },
    { label: '负数 -0.25', value: -0.25, text: '-0.25' },
  ];

  for (const { label, value, text } of invalid) {
    it(`非法 maxDistance（${label}）→ 抛 RangeError，消息含实际值（不出 NaN 命中）`, () => {
      const error = caughtError(() => rayAabb(ORIGIN, UNIT_X, BOX_7M, value));
      expect(error).toBeInstanceOf(RangeError);
      const message = (error as Error).message;
      expect(message).toContain('maxDistance');
      expect(message).toContain(text);
    });
  }

  it('maxDistance = 0 合法：零射程无长度 → 盒外自然返回 null，不抛错', () => {
    expect(() => rayAabb(ORIGIN, UNIT_X, BOX_7M, 0)).not.toThrow();
    expect(rayAabb(ORIGIN, UNIT_X, BOX_7M, 0)).toBeNull();
    expect(rayAabb(ORIGIN, { x: 2, y: 0, z: 0 }, BOX_3_5M, 0)).toBeNull();
    expect(rayAabb({ x: 10, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, BOX_7M, 0)).toBeNull();
  });
});

describe('W-283 · SB-01 · direction 内部归一化（只表朝向，米制射程）', () => {
  it('原反例转正：dir{2,0,0}＋maxDistance=5，目标盒 7 米外 → null（不再被 |direction| 拉长到 10 米）', () => {
    expect(rayAabb(ORIGIN, { x: 2, y: 0, z: 0 }, BOX_7M, 5)).toBeNull();
    expect(rayAabb(ORIGIN, { x: 20, y: 0, z: 0 }, BOX_7M, 5)).toBeNull();
    expect(rayAabb(ORIGIN, { x: 0.5, y: 0, z: 0 }, BOX_7M, 5)).toBeNull();
  });

  it('原反例转正：dir{2,0,0}＋maxDistance=5，目标盒 3.5 米处 → 命中且 time≈3.5、point 距 origin≈3.5（同一米制）', () => {
    const hit = rayAabb(ORIGIN, { x: 2, y: 0, z: 0 }, BOX_3_5M, 5);
    expect(hit).not.toBeNull();
    expect(hit!.time).toBeCloseTo(3.5, 9);
    expect(hit!.point.x).toBeCloseTo(3.5, 9);
    expect(hit!.point.y).toBeCloseTo(0, 9);
    expect(hit!.point.z).toBeCloseTo(0, 9);
    expect(dist(hit!.point, ORIGIN)).toBeCloseTo(3.5, 9);
    expect(hit!.time).toBeCloseTo(dist(hit!.point, ORIGIN), 9);
    expect(hit!.normal).toEqual({ x: -1, y: 0, z: 0 });
  });

  it('方向长度不改变射程：{2,0,0} / {0.25,0,0} / {5,0,0} / {1000,0,0} 与单位方向 {1,0,0} 结果一致', () => {
    const unitHit = rayAabb(ORIGIN, UNIT_X, BOX_3_5M, 5);
    expect(unitHit).not.toBeNull();
    for (const scale of [2, 0.25, 5, 1000]) {
      const scaled = rayAabb(ORIGIN, { x: scale, y: 0, z: 0 }, BOX_3_5M, 5);
      expect(scaled).not.toBeNull();
      expect(scaled!.time).toBeCloseTo(unitHit!.time, 12);
      expect(scaled!.point.x).toBeCloseTo(unitHit!.point.x, 12);
      expect(scaled!.point.y).toBeCloseTo(unitHit!.point.y, 12);
      expect(scaled!.point.z).toBeCloseTo(unitHit!.point.z, 12);
      expect(scaled!.normal).toEqual(unitHit!.normal);
    }
    // 长度 2 是 2 的幂，归一化除 2 精确：逐字段全等
    expect(rayAabb(ORIGIN, { x: 2, y: 0, z: 0 }, BOX_3_5M, 5)).toEqual(unitHit);
  });

  it('非轴向：方向 {3,4,0}（长度 5）与单位方向 {0.6,0.8,0} 命中同一交点、同一米制 time', () => {
    const diagonalBox: Aabb = { min: { x: 5.5, y: 7.5, z: -0.5 }, max: { x: 6.5, y: 8.5, z: 0.5 } };
    const unit = rayAabb(ORIGIN, { x: 0.6, y: 0.8, z: 0 }, diagonalBox, 20);
    const scaled = rayAabb(ORIGIN, { x: 3, y: 4, z: 0 }, diagonalBox, 20);
    expect(unit).not.toBeNull();
    expect(scaled).not.toBeNull();
    expect(scaled!.time).toBeCloseTo(unit!.time, 12);
    expect(scaled!.point.x).toBeCloseTo(unit!.point.x, 12);
    expect(scaled!.point.y).toBeCloseTo(unit!.point.y, 12);
    expect(scaled!.point.z).toBeCloseTo(unit!.point.z, 12);
    expect(scaled!.normal).toEqual(unit!.normal);
    // 交点确实在米制距离 9.375 处（7.5 / 0.8 = 9.375）
    expect(scaled!.time).toBeCloseTo(9.375, 9);
    expect(dist(scaled!.point, ORIGIN)).toBeCloseTo(9.375, 9);
  });

  it('极短方向长度（1e-300）仍按朝向归一（Math.hypot 不溢出/不塌缩为 0）', () => {
    const hit = rayAabb(ORIGIN, { x: 1e-300, y: 0, z: 0 }, BOX_7M, 10);
    expect(hit).not.toBeNull();
    expect(hit!.time).toBeCloseTo(7, 6);
    expect(dist(hit!.point, ORIGIN)).toBeCloseTo(7, 6);
  });
});

describe('W-283 · SB-01 · 零方向返回 null；非有限方向抛 RangeError', () => {
  it('零长度方向 {0,0,0} → null（盒外起点）', () => {
    expect(rayAabb(ORIGIN, { x: 0, y: 0, z: 0 }, BOX_7M, 10)).toBeNull();
    expect(rayAabb(ORIGIN, { x: 0, y: 0, z: 0 }, BOX_3_5M, 5)).toBeNull();
  });

  it('零长度方向 {0,0,0} → null（即使起点在盒内，也不返回 time=0 的伪命中）', () => {
    expect(rayAabb({ x: 7.5, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, BOX_7M, 10)).toBeNull();
  });

  it('零长度方向 + maxDistance=0 → null', () => {
    expect(rayAabb(ORIGIN, { x: 0, y: 0, z: 0 }, BOX_7M, 0)).toBeNull();
  });

  const badDirections: Array<{ label: string; direction: Vec3; text: string }> = [
    { label: 'x=NaN', direction: { x: Number.NaN, y: 0, z: 0 }, text: 'NaN' },
    { label: 'y=+Infinity', direction: { x: 1, y: Number.POSITIVE_INFINITY, z: 0 }, text: 'Infinity' },
    { label: 'z=-Infinity', direction: { x: 0, y: 1, z: Number.NEGATIVE_INFINITY }, text: '-Infinity' },
  ];

  for (const { label, direction, text } of badDirections) {
    it(`direction 分量非有限（${label}）→ 抛 RangeError，消息含实际分量`, () => {
      const error = caughtError(() => rayAabb(ORIGIN, direction, BOX_7M, 10));
      expect(error).toBeInstanceOf(RangeError);
      const message = (error as Error).message;
      expect(message).toContain('direction');
      expect(message).toContain(text);
    });
  }

  it('direction 不是 {x,y,z} 向量（显式 undefined/null）→ 抛 RangeError，不炸宿主 TypeError', () => {
    const bad = undefined as unknown as Vec3;
    const error = caughtError(() => rayAabb(ORIGIN, bad, BOX_7M, 10));
    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).toContain('direction');
    const nullError = caughtError(() => rayAabb(ORIGIN, null as unknown as Vec3, BOX_7M, 10));
    expect(nullError).toBeInstanceOf(RangeError);
  });
});

describe('W-283 · SB-01 · 返回不变量（米制 time / point / normal）', () => {
  const cases: Array<{ label: string; origin: Vec3; direction: Vec3; box: Aabb; maxDistance: number }> = [
    { label: '轴向命中', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 10 },
    { label: '非单位方向命中', origin: ORIGIN, direction: { x: 2, y: 0, z: 0 }, box: BOX_3_5M, maxDistance: 5 },
    { label: '斜向命中', origin: ORIGIN, direction: { x: 3, y: 4, z: 0 }, box: { min: { x: 5.5, y: 7.5, z: -0.5 }, max: { x: 6.5, y: 8.5, z: 0.5 } }, maxDistance: 20 },
    { label: '反向命中', origin: { x: 10, y: 0, z: 0 }, direction: { x: -1, y: 0, z: 0 }, box: BOX_7M, maxDistance: 5 },
    { label: '起点在盒内', origin: { x: 7.5, y: 0, z: 0 }, direction: UNIT_X, box: BOX_7M, maxDistance: 10 },
    { label: '起点在盒内（非单位方向）', origin: { x: 7.5, y: 0, z: 0 }, direction: { x: 1, y: 1, z: 0 }, box: BOX_7M, maxDistance: 5 },
    { label: '恰在射程末端命中', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 7 },
  ];

  for (const { label, origin, direction, box, maxDistance } of cases) {
    it(`${label}：0<=time<=maxDistance、|point-origin|≈time、point=origin+u*time、normal 轴对齐单位`, () => {
      const hit = rayAabb(origin, direction, box, maxDistance);
      expect(hit).not.toBeNull();
      const len = Math.hypot(direction.x, direction.y, direction.z);
      const u = { x: direction.x / len, y: direction.y / len, z: direction.z / len };
      expect(hit!.time).toBeGreaterThanOrEqual(0);
      expect(hit!.time).toBeLessThanOrEqual(maxDistance + 1e-9);
      expect(Math.abs(dist(hit!.point, origin) - hit!.time)).toBeLessThanOrEqual(1e-6);
      expect(hit!.point.x).toBeCloseTo(origin.x + u.x * hit!.time, 9);
      expect(hit!.point.y).toBeCloseTo(origin.y + u.y * hit!.time, 9);
      expect(hit!.point.z).toBeCloseTo(origin.z + u.z * hit!.time, 9);
      const nonZeroAxes = [hit!.normal.x, hit!.normal.y, hit!.normal.z].filter(component => component !== 0).length;
      expect(nonZeroAxes).toBe(1);
      for (const component of [hit!.normal.x, hit!.normal.y, hit!.normal.z]) {
        expect([-1, 0, 1]).toContain(component);
      }
    });
  }

  it('未命中路径：方向背离盒子 / 平行掠过 → null（不抛错）', () => {
    expect(rayAabb(ORIGIN, { x: -1, y: 0, z: 0 }, BOX_7M, 10)).toBeNull();
    expect(rayAabb({ x: 0, y: 5, z: 0 }, UNIT_X, BOX_7M, 10)).toBeNull();
    expect(rayAabb(ORIGIN, { x: 0, y: 1, z: 0 }, BOX_7M, 10)).toBeNull();
    // 射程不足：7 米盒，射程 6.9
    expect(rayAabb(ORIGIN, UNIT_X, BOX_7M, 6.9)).toBeNull();
  });

  it('命中数值锚（非单位方向）：dir{2,0,0}＋maxDistance=10＋盒 7~8 米 → time≈7 米、point≈{7,0,0}、normal={-1,0,0}', () => {
    const hit = rayAabb(ORIGIN, { x: 2, y: 0, z: 0 }, BOX_7M, 10);
    expect(hit).not.toBeNull();
    // 0.7*10 在 IEEE 双精度下是 7.000000000000001（与旧实现单位方向同一条算式），按 12 位小数对齐
    expect(hit!.time).toBeCloseTo(7, 12);
    expect(hit!.point.x).toBeCloseTo(7, 12);
    expect(hit!.point.y).toBe(0);
    expect(hit!.point.z).toBe(0);
    expect(hit!.normal).toEqual({ x: -1, y: 0, z: 0 });
  });
});

describe('W-283 · SB-01 · 合规调用（有限 maxDistance＋单位方向）与旧实现逐字段一致', () => {
  const unitCases: Array<{ label: string; origin: Vec3; direction: Vec3; box: Aabb; maxDistance: number }> = [
    { label: '轴向：5 米打不到 7 米外', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 5 },
    { label: '轴向：10 米打到 7 米外', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 10 },
    { label: '轴向：恰在射程末端 (max=7)', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 7 },
    { label: '反向命中远侧面', origin: { x: 10, y: 0, z: 0 }, direction: { x: -1, y: 0, z: 0 }, box: BOX_7M, maxDistance: 5 },
    { label: '竖直向上命中', origin: ORIGIN, direction: { x: 0, y: 1, z: 0 }, box: { min: { x: -0.5, y: 4, z: -0.5 }, max: { x: 0.5, y: 5, z: 0.5 } }, maxDistance: 10 },
    { label: 'z 轴负向命中', origin: ORIGIN, direction: { x: 0, y: 0, z: -1 }, box: { min: { x: -0.5, y: -0.5, z: -9 }, max: { x: 0.5, y: 0.5, z: -8 } }, maxDistance: 10 },
    { label: '起点在盒内（time=0）', origin: { x: 7.5, y: 0, z: 0 }, direction: UNIT_X, box: BOX_7M, maxDistance: 5 },
    // 说明：非单位方向 {1,1,0} 起点在盒内不在「合规调用逐字段一致」清单内（方向长度 √2，旧实现把它当射程放大）；
    // 其「命中 time=0、法线轴对齐单位向量」由返回不变量组覆盖（起点在盒内、normal 轴对齐）。
    { label: '未命中（错位）', origin: ORIGIN, direction: UNIT_X, box: { min: { x: 3, y: 2, z: -1 }, max: { x: 4, y: 3, z: 1 } }, maxDistance: 10 },
    { label: '未命中（长度不足）', origin: ORIGIN, direction: UNIT_X, box: BOX_7M, maxDistance: 6.9 },
  ];

  for (const { label, origin, direction, box, maxDistance } of unitCases) {
    it(`单位方向：${label} → 与旧实现逐字段全等`, () => {
      const expected = legacyRayAabb(origin, direction, box, maxDistance);
      expect(rayAabb(origin, direction, box, maxDistance)).toEqual(expected);
    });
  }

  it('近似单位方向（{1/√2,1/√2,0}）：与旧实现仅差浮点舍入（time/point ≤1e-12），结论与 normal 一致', () => {
    const direction: Vec3 = { x: 1 / Math.SQRT2, y: 1 / Math.SQRT2, z: 0 };
    const diagonalBox: Aabb = { min: { x: 4.95, y: 4.95, z: -0.5 }, max: { x: 5.05, y: 5.05, z: 0.5 } };
    const expected = legacyRayAabb(ORIGIN, direction, diagonalBox, 10);
    const actual = rayAabb(ORIGIN, direction, diagonalBox, 10);
    expect(expected).not.toBeNull();
    expect(actual).not.toBeNull();
    expect(Math.abs(actual!.time - expected!.time)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(actual!.point.x - expected!.point.x)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(actual!.point.y - expected!.point.y)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(actual!.point.z - expected!.point.z)).toBeLessThanOrEqual(1e-12);
    expect(actual!.normal).toEqual(expected!.normal);
  });
});

/** 仅供类型自检：rayAabb 的返回类型仍是物理层 SweepHit（与既有导出一致）。 */
const typeProbe: SweepHit | null = rayAabb(ORIGIN, UNIT_X, BOX_7M, 1);
void typeProbe;
