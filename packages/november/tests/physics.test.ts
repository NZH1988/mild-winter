/** 物理层数值测试：自由落体、AABB 分离、确定性、边界钳制 */

import { describe, it, expect } from 'vitest';
import { integrateBody, applyGroundFriction, GRAVITY, TERMINAL_VELOCITY } from '../src/physics/integrate';
import { aabbIntersect, broadPhaseSimple, getWorldAABB } from '../src/physics/aabb';
import { collideBodies, aabbAABB } from '../src/physics/narrow';
import { resolveContacts, resolveBoundaries } from '../src/physics/resolve';
import type { PhysicsBody } from '../src/types';

function makeBody(overrides: Partial<PhysicsBody> = {}): PhysicsBody {
  return {
    id: 'test',
    pos: { x: 0, y: 0 },
    prevPos: { x: 0, y: 0 },
    vel: { x: 0, y: 0 },
    acc: { x: 0, y: 0 },
    aabb: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
    localAABB: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
    mass: 1,
    invMass: 1,
    restitution: 0,
    friction: 0.8,
    grounded: false,
    wasGrounded: false,
    coyoteFrames: 0,
    jumpBufferFrames: 0,
    ignorePlatforms: [],
    collisionFilter: { category: 0x0001, mask: 0xFFFF, group: 0 },
    ...overrides,
  };
}

describe('物理 - 积分', () => {
  it('自由落体 N 帧位移 ≈ 理论值（计入空气阻力略小）', () => {
    const body = makeBody({ pos: { x: 0, y: 0 } });
    const dt = 1 / 60;
    let b = body;
    const N = 60; // 1 秒
    for (let i = 0; i < N; i++) {
      b = integrateBody(b, dt, { x: 0, y: GRAVITY });
    }
    // 半隐式欧拉 + 空气阻力：位移 < ½gt²=750，但应 > 500
    expect(b.pos.y).toBeGreaterThan(500);
    expect(b.pos.y).toBeLessThan(800);
    // 速度应接近 g*t = 1500（终端速度 800 会限制）
    expect(b.vel.y).toBeLessThanOrEqual(TERMINAL_VELOCITY + 1);
  });

  it('终端速度限制生效', () => {
    let b = makeBody({ vel: { x: 0, y: 10000 } });
    b = integrateBody(b, 1 / 60, { x: 0, y: GRAVITY });
    const speed = Math.hypot(b.vel.x, b.vel.y);
    expect(speed).toBeLessThanOrEqual(TERMINAL_VELOCITY + 1);
  });

  it('静态体（mass=0）不积分', () => {
    const b = makeBody({ mass: 0, invMass: 0, pos: { x: 5, y: 5 } });
    const next = integrateBody(b, 1 / 60, { x: 0, y: GRAVITY });
    expect(next.pos.x).toBe(5);
    expect(next.pos.y).toBe(5);
  });

  it('地面摩擦让水平速度衰减', () => {
    const b = makeBody({ grounded: true, vel: { x: 100, y: 0 } });
    const next = applyGroundFriction(b, 1 / 60);
    expect(Math.abs(next.vel.x)).toBeLessThan(100);
  });
});

describe('物理 - AABB', () => {
  it('相交检测', () => {
    const a = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const b = { min: { x: 5, y: 5 }, max: { x: 15, y: 15 } };
    expect(aabbIntersect(a, b)).toBe(true);
  });

  it('分离检测', () => {
    const a = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const b = { min: { x: 20, y: 20 }, max: { x: 30, y: 30 } };
    expect(aabbIntersect(a, b)).toBe(false);
  });

  it('getWorldAABB 正确加 pos 偏移', () => {
    const body = makeBody({ pos: { x: 100, y: 200 } });
    const w = getWorldAABB(body);
    expect(w.min.x).toBe(90);
    expect(w.max.y).toBe(210);
  });

  it('broadPhaseSimple 返回所有相交对', () => {
    const bodies = [
      { id: 'a', pos: { x: 0, y: 0 }, aabb: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } },
      { id: 'b', pos: { x: 5, y: 5 }, aabb: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } },
      { id: 'c', pos: { x: 100, y: 100 }, aabb: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } },
      { id: 'd', pos: { x: 1000, y: 1000 }, aabb: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } },
    ];
    const pairs = broadPhaseSimple(bodies);
    expect(pairs).toContainEqual(['a', 'b']);
    expect(pairs.length).toBe(1); // 只有 a-b 相交
  });
});

describe('物理 - 窄相位', () => {
  it('AABB-AABB 碰撞返回接触信息', () => {
    const a = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const b = { min: { x: 8, y: 0 }, max: { x: 18, y: 10 } };
    const result = aabbAABB(a, b);
    expect(result).not.toBeNull();
    expect(result!.collided).toBe(true);
    expect(result!.depth).toBeCloseTo(2, 5);
  });

  it('分离的 AABB 不碰撞', () => {
    const a = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const b = { min: { x: 20, y: 0 }, max: { x: 30, y: 10 } };
    expect(aabbAABB(a, b)).toBeNull();
  });

  it('collideBodies 填充 body ID', () => {
    const a = makeBody({ id: 'A', pos: { x: 0, y: 0 } });
    const b = makeBody({ id: 'B', pos: { x: 5, y: 0 } });
    const result = collideBodies(a, b);
    expect(result).not.toBeNull();
    expect(result!.contacts[0]!.a).toBe('A');
    expect(result!.contacts[0]!.b).toBe('B');
  });
});

describe('物理 - 碰撞解决', () => {
  it('resolveContacts 分离重叠的物体', () => {
    const a = makeBody({ id: 'a', pos: { x: 0, y: 0 } });
    const b = makeBody({ id: 'b', pos: { x: 5, y: 0 } }); // 重叠 15px
    const bodies = new Map([['a', a], ['b', b]]);
    const contacts = [{
      a: 'a', b: 'b',
      normal: { x: 1, y: 0 },
      depth: 15,
      point: { x: 10, y: 0 },
      tangent: { x: 0, y: 1 },
      friction: 0.8,
      restitution: 0,
    }];
    const resolved = resolveContacts(bodies, contacts, 1 / 60, 10);
    const ra = resolved.get('a')!;
    const rb = resolved.get('b')!;
    // 分离后重叠应 < SLOP（0.05 允许微小穿透防抖动）
    const wa = getWorldAABB(ra);
    const wb = getWorldAABB(rb);
    const overlap = Math.min(wa.max.x, wb.max.x) - Math.max(wa.min.x, wb.min.x);
    expect(overlap).toBeLessThanOrEqual(0.1);
  });

  it('resolveBoundaries 钳制到边界内', () => {
    const b = makeBody({ id: 'b', pos: { x: -100, y: 500 } });
    const bodies = new Map([['b', b]]);
    const bounds = { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } };
    const resolved = resolveBoundaries(bodies, bounds);
    const rb = resolved.get('b')!;
    expect(rb.pos.x + rb.aabb.min.x).toBeGreaterThanOrEqual(0);
  });
});

describe('物理 - 确定性', () => {
  it('同输入同输出', () => {
    const run = () => {
      let b = makeBody({ pos: { x: 0, y: 0 }, vel: { x: 50, y: -100 } });
      for (let i = 0; i < 120; i++) {
        b = integrateBody(b, 1 / 60, { x: 0, y: GRAVITY });
      }
      return { x: b.pos.x, y: b.pos.y, vx: b.vel.x, vy: b.vel.y };
    };
    const r1 = run();
    const r2 = run();
    expect(r1).toEqual(r2);
  });
});
