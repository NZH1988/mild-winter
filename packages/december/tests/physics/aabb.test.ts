import { describe, expect, it } from 'vitest';
import { aabbFromBody, aabbOverlap, aabbSeparation, collideBodyVsTiles, integrate, resolveEntityEntity, sweepProjectile } from '../../src/physics';
import { DEFAULT_ENGINE_CONFIG, createPhysicsBody } from '../../src/engine/core';
import { bakeLevel, hasLOS } from '../../src/level';
import { DEFAULT_FILTER, PHYSICS_DT, WORLD_Z_STEP, worldToScreen, type IsoAABB, type IsoTile } from '../../src/types';
import { floorTile, testLevel } from '../fixtures';

const flat = (width = 4, height = 4): IsoTile[] => Array.from({ length: width * height }, floorTile);

describe('等距投影', () => {
  it('世界高度只按像素扣除一次', () => {
    expect(worldToScreen({ x: 0, y: 0, z: WORLD_Z_STEP })).toEqual({ x: 0, y: -WORLD_Z_STEP });
    expect(worldToScreen({ x: 64, y: 64, z: 32 })).toEqual({ x: 0, y: 2784 });
  });
});

describe('AABB 与实体分离', () => {
  it('边界接触不重叠并返回最小分离轴', () => {
    const a = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };
    expect(aabbOverlap(a, { min: { x: 10, y: 0, z: 0 }, max: { x: 20, y: 10, z: 10 } })).toBe(false);
    expect(aabbSeparation(a, { min: { x: 8, y: 0, z: 0 }, max: { x: 18, y: 10, z: 10 } })).toEqual({ x: -2, y: 0, z: 0 });
  });

  it('body AABB 使用世界坐标', () => {
    const box = aabbFromBody(createPhysicsBody({ pos: { x: 100, y: 50, z: 32 } }));
    expect(box.min).toEqual({ x: 88, y: 38, z: 32 });
    expect(box.max).toEqual({ x: 112, y: 62, z: 64 });
  });

  it('质量加权分离并尊重碰撞过滤器', () => {
    const a = createPhysicsBody({ pos: { x: 0, y: 0, z: 0 }, mass: 3 });
    const b = createPhysicsBody({ pos: { x: 10, y: 0, z: 0 }, mass: 1 });
    const result = resolveEntityEntity(a, b);
    expect(result.a.pos.x).toBeCloseTo(-3.5);
    expect(result.b.pos.x).toBeCloseTo(20.5);
    b.collisionFilter = { ...DEFAULT_FILTER, category: 0x8000, mask: 0 };
    expect(resolveEntityEntity(a, b)).toEqual({ a, b });
  });

  it('静态覆盖体只推开动态实体', () => {
    const dynamic = createPhysicsBody({ pos: { x: 25, y: 32, z: 32 } });
    const fixed = createPhysicsBody({ pos: { x: 40, y: 32, z: 32 }, invMass: 0 });
    const result = resolveEntityEntity(dynamic, fixed);
    expect(result.a.pos.x).toBeCloseTo(16);
    expect(result.b.pos).toEqual(fixed.pos);
  });

  it('覆盖盒阻挡视线与投射物', () => {
    const cover: IsoAABB = { min: { x: 30, y: 0, z: 0 }, max: { x: 66, y: 64, z: 64 } };
    const level = testLevel({ width: 4, height: 4, covers: [cover] });
    const baked = bakeLevel(level);
    expect(baked.walkable[0]).toBe(0);
    expect(baked.walkable[1]).toBe(0);
    expect(baked.walkable[4]).toBe(1);
    expect(hasLOS(baked, { x: 0, y: 32, z: 32 }, { x: 128, y: 32, z: 32 })).toBe(false);
    expect(hasLOS(baked, { x: 0, y: 32, z: 80 }, { x: 128, y: 32, z: 80 })).toBe(true);
    const swept = sweepProjectile({ x: 0, y: 32, z: 32 }, { x: 128, y: 32, z: 32 }, { x: 1, y: 1, z: 1 }, level.tiles, 4, 4, 64, [cover]);
    expect(swept.hit).toBe(true);
    expect(swept.pos.x).toBeLessThan(30);
  });
});

describe('瓦片物理', () => {
  it('地面支撑并消耗一次跳跃边沿', () => {
    let body = createPhysicsBody({ pos: { x: 32, y: 32, z: 32 }, grounded: true, coyoteFrames: 6, moveInput: { x: 1, y: 0 }, jumpPressed: true });
    body = integrate(body, PHYSICS_DT, DEFAULT_ENGINE_CONFIG, flat(), 4, 4);
    expect(body.pos.z).toBeGreaterThan(32);
    expect(body.jumpPressed).toBe(false);
    expect(body.jumpBufferFrames).toBe(0);
    expect(body.prevPos.z).toBe(32);
  });

  it('墙体阻挡水平移动', () => {
    const tiles = flat();
    tiles[1] = { type: 'wall', height: 1 };
    const result = collideBodyVsTiles(createPhysicsBody({ pos: { x: 60, y: 32, z: 32 }, vel: { x: 180, y: 0, z: 0 } }), tiles, 4, 4, { x: 66, y: 32, z: 32 });
    expect(result.pos.x).toBeLessThanOrEqual(52);
    expect(result.vel.x).toBe(0);
  });

  it('单向平台允许上穿并阻挡下落', () => {
    const tiles = flat();
    tiles[0] = { type: 'oneway', height: 1, oneway: true };
    const body = createPhysicsBody({ pos: { x: 32, y: 32, z: 50 } });
    const up = collideBodyVsTiles({ ...body, vel: { x: 0, y: 0, z: 200 } }, tiles, 4, 4, { x: 32, y: 32, z: 58 });
    expect(up.pos.z).toBe(58);
    const down = collideBodyVsTiles({ ...body, pos: { x: 32, y: 32, z: 102 }, vel: { x: 0, y: 0, z: -200 } }, tiles, 4, 4, { x: 32, y: 32, z: 60 });
    expect(down.pos.z).toBe(64);
    expect(down.grounded).toBe(true);
  });

  it('斜坡按世界位置计算表面高度', () => {
    const tiles = flat();
    tiles[0] = { type: 'slope', height: 0, slope: { dir: 0, steepness: 1 } };
    const result = collideBodyVsTiles(createPhysicsBody({ pos: { x: 48, y: 48, z: 12 }, vel: { x: 0, y: 0, z: -200 } }), tiles, 4, 4, { x: 48, y: 48, z: 8 });
    expect(result.grounded).toBe(true);
    expect(result.pos.z).toBeCloseTo(8);
  });
});
