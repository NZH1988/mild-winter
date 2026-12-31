/**
 * W-282 · 阶段十九 Wave A · SB-06 相邻 box 地板齐平隐形墙（纯栈回归）
 *
 * 来源：`games/voxel-shelter/tests/stack-probes.test.ts` SB-06 组 5 组探针（思路升格，不改冻结游戏文件）。
 * 症状：相邻逐格实心 `box` 地板，玩家脚底与地板顶严格齐平时，水平走过格交界被「隐形墙」挡在 x≈0.7。
 * 根因（工单）：`sweepMotion` 的 Minkowski 外扩盒 + `sweepAabb` 对 `|delta|<1e-12` 平行轴用
 *   `start > box.max` 严格比较：脚底 y 恰等外扩 box.max.y 时被当作「盒内」，水平进入点误落相邻砖侧面。
 *
 * 本文件只覆盖 SB-06（及保语义回归）；不涉 SB-01（rayAabb 尺度/NaN）。
 */

import { describe, expect, it } from 'vitest';
import type { Collider } from '../../src/types.js';
import { createPhysicsBody, integrateBody, resolveBodyColliders, sweepAabb, type PhysicsTuning } from '../../src/physics/index.js';
import { vec3 } from '../../src/types.js';

/** 与 voxel-shelter 同一套物理参数（终端速度 50、重力 24）。 */
const TUNING: PhysicsTuning = {
  moveSpeed: 4.5,
  acceleration: 40,
  airAcceleration: 12,
  gravity: 24,
  terminalVelocity: 50,
  jumpSpeed: 8.2,
  coyoteFrames: 6,
  jumpBufferFrames: 6,
};

const DT = 1 / 60;
const BODY_AABB = { min: { x: -0.3, y: 0, z: -0.3 }, max: { x: 0.3, y: 1.8, z: 0.3 } };

let nextId = 1;
function box(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, kind: Collider['kind'] = 'box'): Collider {
  return { id: nextId++, kind, min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

/** 1×1×1 实心 box 地板格：顶面 y=0，占 x∈[cx,cx+1]、z∈[cz,cz+1]。 */
function floorCell(cx: number, cz: number, top = 0): Collider {
  return box(cx, -1, cz, cx + 1, top, cz + 1);
}

interface WalkResult {
  x: number;
  y: number;
  z: number;
  grounded: boolean;
  groundedEveryTick: boolean;
  minY: number;
  maxAbsY: number;
  trace: Array<{ x: number; y: number; z: number }>;
}

/** 脚底与地板顶严格齐平（y=0）出生，按 moveInput 走 ticks 帧，逐帧 integrate + resolve。 */
function walk(
  colliders: Collider[],
  start: { x: number; y: number; z: number },
  move: { x: number; z: number },
  ticks: number,
  options: { jumpBufferFrames?: number } = {},
): WalkResult {
  const body = createPhysicsBody({
    pos: { ...start },
    aabb: BODY_AABB,
    ...(options.jumpBufferFrames !== undefined ? { jumpBufferFrames: options.jumpBufferFrames } : {}),
  });
  let minY = body.pos.y;
  let maxAbsY = Math.abs(body.pos.y);
  let groundedEveryTick = true;
  const trace: Array<{ x: number; y: number; z: number }> = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    body.moveInput = { x: move.x, y: 0, z: move.z };
    integrateBody(body, colliders, TUNING, DT);
    resolveBodyColliders(body, colliders);
    minY = Math.min(minY, body.pos.y);
    maxAbsY = Math.max(maxAbsY, Math.abs(body.pos.y));
    if (!body.grounded) groundedEveryTick = false;
    trace.push({ x: body.pos.x, y: body.pos.y, z: body.pos.z });
  }
  return { x: body.pos.x, y: body.pos.y, z: body.pos.z, grounded: body.grounded, groundedEveryTick, minY, maxAbsY, trace };
}

describe('W-282 SB-06 · 相邻 box 地板齐平隐形墙（原问题复现与方向覆盖）', () => {
  it('原问题：两格相邻逐格 box 地板，脚底齐平沿 +x 走过交界（不再停在 x≈0.7）', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 20);
    // 旧行为停在 x≈0.7（隐形墙）；修后应跨过 x=1 交界。
    expect(result.x).toBeGreaterThan(1.3);
    expect(result.grounded).toBe(true);
    expect(result.y).toBeCloseTo(0, 9);
    expect(result.minY).toBeGreaterThanOrEqual(-1e-9);
  });

  it('两格相邻沿 +z 方向：跨过 z=1 交界，不卡在 z≈0.7', () => {
    const colliders = [floorCell(0, 0), floorCell(0, 1)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 0, z: 1 }, 20);
    expect(result.z).toBeGreaterThan(1.3);
    expect(result.grounded).toBe(true);
    expect(result.y).toBeCloseTo(0, 9);
  });

  it('五格连排：连续跨 3 道交界全程贴地、不抖动、不穿地', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0), floorCell(2, 0), floorCell(3, 0), floorCell(4, 0)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 40);
    expect(result.x).toBeGreaterThan(3.0);
    expect(result.groundedEveryTick).toBe(true);
    expect(result.maxAbsY).toBeLessThanOrEqual(1e-9);
    expect(result.minY).toBeGreaterThanOrEqual(-1e-9);
  });

  it('L 形地面：沿两个方向各自跨过 L 的两道交界', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0), floorCell(0, 1)];
    const alongX = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 20);
    expect(alongX.x).toBeGreaterThan(1.3);
    expect(alongX.y).toBeCloseTo(0, 9);
    expect(alongX.grounded).toBe(true);
    const alongZ = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 0, z: 1 }, 20);
    expect(alongZ.z).toBeGreaterThan(1.3);
    expect(alongZ.y).toBeCloseTo(0, 9);
    expect(alongZ.grounded).toBe(true);
  });

  it('带洞地面（3×3 缺中心）：沿洞边实心环走，跨过拼接交界不被隐形墙挡', () => {
    const colliders: Collider[] = [];
    for (let cx = 0; cx < 3; cx += 1) {
      for (let cz = 0; cz < 3; cz += 1) {
        if (cx === 1 && cz === 1) continue;
        colliders.push(floorCell(cx, cz));
      }
    }
    const alongX = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 35);
    expect(alongX.x).toBeGreaterThan(2.5);
    expect(alongX.y).toBeCloseTo(0, 9);
    expect(alongX.grounded).toBe(true);
    const alongZ = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 0, z: 1 }, 35);
    expect(alongZ.z).toBeGreaterThan(2.5);
    expect(alongZ.y).toBeCloseTo(0, 9);
    expect(alongZ.grounded).toBe(true);
  });

  it('不同拼接：四格逐格地板与两条 1×2 合并长条，走过交界的轨迹一致', () => {
    const fourCells = [floorCell(0, 0), floorCell(1, 0), floorCell(0, 1), floorCell(1, 1)];
    const twoStrips = [box(0, -1, 0, 1, 0, 2), box(1, -1, 0, 2, 0, 2)];
    const a = walk(fourCells, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 20);
    const b = walk(twoStrips, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 20);
    expect(a.x).toBeGreaterThan(1.3);
    expect(b.x).toBeGreaterThan(1.3);
    expect(a.x).toBeCloseTo(b.x, 9);
    expect(a.y).toBeCloseTo(0, 9);
    expect(b.y).toBeCloseTo(0, 9);
  });

  it('真缺口不被吞：中间缺一格的地板，走过去仍掉进洞（不放宽容差吞真实缺口）', () => {
    const colliders = [floorCell(0, 0), floorCell(2, 0)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 60);
    expect(result.y).toBeLessThan(-0.5);
  });

  it('从空中落到两格地板交界后继续走：落位残差不会让隐形墙复发', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0)];
    const body = createPhysicsBody({ pos: { x: 0.5, y: 1.5, z: 0.5 }, aabb: BODY_AABB });
    for (let tick = 0; tick < 60; tick += 1) {
      integrateBody(body, colliders, TUNING, DT);
      resolveBodyColliders(body, colliders);
    }
    expect(body.grounded).toBe(true);
    expect(body.pos.y).toBeCloseTo(0, 9);
    for (let tick = 0; tick < 20; tick += 1) {
      body.moveInput = { x: 1, y: 0, z: 0 };
      integrateBody(body, colliders, TUNING, DT);
      resolveBodyColliders(body, colliders);
    }
    expect(body.pos.x).toBeGreaterThan(1.3);
    expect(body.pos.y).toBeCloseTo(0, 9);
    expect(body.grounded).toBe(true);
  });

  it('确定性：同一输入序列跑两遍逐帧位置完全一致', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0), floorCell(2, 0)];
    const a = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 30);
    const b = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 30);
    expect(a.trace).toEqual(b.trace);
  });
});

describe('W-282 SB-06 · 保语义：真实墙／矮台阶／天花板／单向平台仍正常', () => {
  it('高墙：跨过地板交界后照常被墙挡在 x=1.7（不穿墙）', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0), box(2, 0, 0, 3, 3, 1)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 60);
    expect(result.x).toBeCloseTo(1.7, 3);
    expect(result.y).toBeCloseTo(0, 9);
    expect(result.grounded).toBe(true);
  });

  it('矮台阶（顶面高 0.3）：仍水平阻挡，不误登阶', () => {
    const colliders = [floorCell(0, 0), box(1, -1, 0, 2, 0.3, 1)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 1, z: 0 }, 30);
    expect(result.x).toBeCloseTo(0.7, 3);
    expect(result.y).toBeCloseTo(0, 9);
    expect(result.grounded).toBe(true);
  });

  it('薄天花板：从下往上跳不穿（实心 box 竖直阻挡仍在）', () => {
    const colliders = [floorCell(0, 0), floorCell(1, 0), box(-2, 2, -2, 2, 3, 2)];
    const result = walk(colliders, { x: 0.5, y: 0, z: 0.5 }, { x: 0, z: 0 }, 120, { jumpBufferFrames: 6 });
    // 头顶板底面 y=2、身高 1.8 → 脚底最高只能贴到 0.2。
    const highest = Math.max(...result.trace.map((p) => p.y));
    expect(highest).toBeLessThanOrEqual(0.2 + 1e-6);
    expect(result.y).toBeCloseTo(0, 9);
    expect(result.grounded).toBe(true);
  });

  it('单向 platform 语义保持：从下穿过、从上承托（站上后可水平走）', () => {
    const platform: Collider = box(-2, 1.0, -2, 2, 1.2, 2, 'platform');
    const body = createPhysicsBody({ pos: { x: 0.5, y: 0, z: 0.5 }, aabb: BODY_AABB, grounded: true, jumpBufferFrames: 6 });
    let passed = false;
    let highest = 0;
    for (let tick = 0; tick < 120; tick += 1) {
      integrateBody(body, [platform], TUNING, DT);
      resolveBodyColliders(body, [platform]);
      if (body.pos.y > 1.2) passed = true;
      highest = Math.max(highest, body.pos.y);
    }
    expect(passed).toBe(true);
    expect(highest).toBeGreaterThan(1.2);
    expect(body.grounded).toBe(true);
    expect(body.pos.y).toBeCloseTo(1.2, 9);
    // 站上平台后水平走不被平台挡。
    for (let tick = 0; tick < 20; tick += 1) {
      body.moveInput = { x: 1, y: 0, z: 0 };
      integrateBody(body, [platform], TUNING, DT);
      resolveBodyColliders(body, [platform]);
    }
    expect(body.pos.x).toBeGreaterThan(1.5);
    expect(body.pos.y).toBeCloseTo(1.2, 9);
  });
});

describe('W-282 SB-06 · sweepAabb 齐平 slab 边界判定（单元级）', () => {
  it('脚底恰等外扩盒 max.y、沿 +x 平行运动：贴合不算盒内，返回 null（无隐形墙）', () => {
    // 第二格地板 (1,-1,0)-(2,0,1) 按身体半宽 0.3 外扩后的 Minkowski 盒。
    const expanded = { min: vec3(0.7, -2.8, -0.3), max: vec3(2.3, 0, 1.3) };
    expect(sweepAabb(vec3(0.5, 0, 0.5), vec3(1.5, 0, 0.5), expanded)).toBeNull();
  });

  it('平行轴贴合 min 边（头顶贴天花板底面）同样不算盒内', () => {
    // 天花板底面 y=1.8 按身高 1.8 外扩后 min.y=0（脚底恰好贴合），从左侧水平走向它。
    const expanded = { min: vec3(0.7, 0, -0.3), max: vec3(2.3, 2.8, 1.3) };
    expect(sweepAabb(vec3(0.5, 0, 0.5), vec3(1.5, 0, 0.5), expanded)).toBeNull();
  });

  it('平行轴严格在盒内（脚底低于顶面 0.01）仍照常撞侧面（不放宽真实阻挡）', () => {
    const expanded = { min: vec3(0.7, -2.8, -0.3), max: vec3(2.3, 0, 1.3) };
    const hit = sweepAabb(vec3(0.5, -0.01, 0.5), vec3(1.5, -0.01, 0.5), expanded);
    expect(hit).not.toBeNull();
    expect(hit!.time).toBeCloseTo(0.2, 9);
    expect(hit!.normal).toEqual(vec3(-1, 0, 0));
  });

  it('数值噪声内（脚底在顶面上下 1e-10）仍按贴合处理', () => {
    const expanded = { min: vec3(0.7, -2.8, -0.3), max: vec3(2.3, 0, 1.3) };
    expect(sweepAabb(vec3(0.5, 1e-10, 0.5), vec3(1.5, 1e-10, 0.5), expanded)).toBeNull();
    expect(sweepAabb(vec3(0.5, -1e-10, 0.5), vec3(1.5, -1e-10, 0.5), expanded)).toBeNull();
  });
});
