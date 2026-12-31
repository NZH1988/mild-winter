import { describe, expect, it } from 'vitest';
import { DEFAULT_ENGINE_CONFIG, GameEngine, createPhysicsBody } from '../../src/engine/core';
import {
  aabbFromBody,
  aabbOverlap,
  collideBodyVsTiles,
  integrate,
  resolveEntityEntity,
  sweepProjectile,
  tileAABB,
} from '../../src/physics';
import type { IsoTile } from '../../src/types';
import { dt, floorTile, input, testLevel } from '../fixtures';

const flatTiles = (width: number, height: number): IsoTile[] =>
  Array.from({ length: width * height }, floorTile);

describe('December 物理修复回归', () => {
  it.each([
    { side: '左侧', x: 70, expectedX: 52 },
    { side: '右侧', x: 122, expectedX: 140 },
  ])('零速度墙体重叠时选择最近的$side', ({ x, expectedX }) => {
    const tiles = flatTiles(3, 1);
    tiles[1] = { type: 'wall', height: 0 };
    const body = createPhysicsBody({ pos: { x, y: 32, z: 32 } });

    const result = collideBodyVsTiles(body, tiles, 3, 1, { ...body.pos });

    expect(result).toEqual({
      pos: { x: expectedX, y: 32, z: 32 },
      vel: { x: 0, y: 0, z: 0 },
      grounded: true,
    });
    expect(aabbOverlap(aabbFromBody({ ...body, pos: result.pos }), tileAABB(1, 0, tiles[1]!))).toBe(false);
  });

  it.each([
    {
      direction: '上坡',
      moveY: -1,
      startY: 160,
      startZ: 32,
      samples: [
        { frame: 20, y: 100, z: 51.5 },
        { frame: 21, y: 97, z: 53 },
        { frame: 28, y: 76, z: 63.5 },
        { frame: 34, y: 58, z: 64 },
        { frame: 40, y: 40, z: 64 },
      ],
      endY: 28,
      endZ: 64,
    },
    {
      direction: '下坡',
      moveY: 1,
      startY: 32,
      startZ: 64,
      samples: [
        { frame: 20, y: 92, z: 55.5 },
        { frame: 34, y: 134, z: 34.5 },
        { frame: 35, y: 137, z: 33 },
        { frame: 40, y: 152, z: 32 },
      ],
      endY: 164,
      endZ: 32,
    },
  ] as const)('$direction全程行走时斜坡脚样本始终接地', ({ moveY, startY, startZ, samples, endY, endZ }) => {
    const tiles = flatTiles(1, 3);
    tiles[0] = { type: 'floor', height: 1 };
    tiles[1] = { type: 'slope', height: 1, slope: { dir: 0, steepness: 1 } };
    let body = createPhysicsBody({
      pos: { x: 32, y: startY, z: startZ },
      vel: { x: 0, y: moveY * DEFAULT_ENGINE_CONFIG.moveSpeed, z: 0 },
      grounded: true,
      coyoteFrames: DEFAULT_ENGINE_CONFIG.coyoteFrames,
    });
    const stepY = DEFAULT_ENGINE_CONFIG.moveSpeed * dt;
    const lostGroundFrames: number[] = [];

    for (let frame = 1; frame <= 44; frame++) {
      body = integrate(
        { ...body, moveInput: { x: 0, y: moveY } },
        dt,
        DEFAULT_ENGINE_CONFIG,
        tiles,
        1,
        3,
      );
      if (!body.grounded) lostGroundFrames.push(frame);
      expect(body.pos.y).toBeCloseTo(startY + moveY * stepY * frame, 10);
      const sample = samples.find(item => item.frame === frame);
      if (sample) expect(body.pos).toEqual({ x: 32, y: sample.y, z: sample.z });
    }

    expect(lostGroundFrames).toEqual([]);
    expect(body.pos).toEqual({ x: 32, y: endY, z: endZ });
    expect(body.vel).toEqual({ x: 0, y: moveY * DEFAULT_ENGINE_CONFIG.moveSpeed, z: 0 });
  });

  it.each([
    { action: '上爬', moveY: -1, expectedZ: 51 },
    { action: '静止', moveY: 0, expectedZ: 48 },
    { action: '下降', moveY: 1, expectedZ: 45 },
  ])('梯子重叠时禁用重力，moveInput.y 控制$action', ({ moveY, expectedZ }) => {
    const tiles = flatTiles(2, 1);
    tiles[1] = { type: 'ladder', height: 1 };
    const body = createPhysicsBody({
      pos: { x: 96, y: 32, z: 48 },
      vel: { x: 0, y: moveY * DEFAULT_ENGINE_CONFIG.moveSpeed, z: -480 },
      moveInput: { x: 0, y: moveY },
    });

    const result = integrate(body, dt, DEFAULT_ENGINE_CONFIG, tiles, 2, 1);

    expect(result.pos).toEqual({
      x: 96,
      y: 32 + moveY * DEFAULT_ENGINE_CONFIG.moveSpeed * dt,
      z: expectedZ,
    });
    expect(result.vel).toEqual({
      x: 0,
      y: moveY * DEFAULT_ENGINE_CONFIG.moveSpeed,
      z: -moveY * DEFAULT_ENGINE_CONFIG.moveSpeed,
    });
    expect(result.grounded).toBe(false);
    expect(result.moveInput).toEqual({ x: 0, y: 0 });
    expect(aabbOverlap(aabbFromBody(result), tileAABB(1, 0, tiles[1]!))).toBe(true);
  });

  it('高速投射物在墙前停止而不是穿透', () => {
    const tiles = flatTiles(3, 1);
    tiles[1] = { type: 'wall', height: 0 };
    const halfSize = { x: 2, y: 2, z: 2 };

    const result = sweepProjectile(
      { x: 16, y: 32, z: 32 },
      { x: 160, y: 32, z: 32 },
      halfSize,
      tiles,
      3,
      1,
    );

    expect(result).toEqual({ pos: { x: 62, y: 32, z: 32 }, hit: true });
    expect(result.pos.x + halfSize.x).toBe(64);
  });

  it('实体分离尊重 invMass=0，静态体不发生位移或冲量', () => {
    const aabb = { min: { x: -2, y: -2, z: 0 }, max: { x: 2, y: 2, z: 4 } };
    const immovable = createPhysicsBody({
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 5, y: 0, z: 0 },
      aabb,
      mass: 0,
      invMass: 0,
    });
    const dynamic = createPhysicsBody({
      pos: { x: 3, y: 0, z: 0 },
      aabb,
    });

    const result = resolveEntityEntity(immovable, dynamic);

    expect(result.a).toEqual(immovable);
    expect(result.b.pos).toEqual({ x: 4, y: 0, z: 0 });
    expect(result.b.vel).toEqual({ x: 6, y: 0, z: 0 });

    const alsoImmovable = createPhysicsBody({
      pos: { x: 3, y: 0, z: 0 },
      aabb,
      mass: 0,
      invMass: 0,
    });
    expect(resolveEntityEntity(immovable, alsoImmovable)).toEqual({ a: immovable, b: alsoImmovable });
  });

  it('GameEngine 在实体分离后重新约束墙体，物理体不留在墙内', () => {
    const tiles = flatTiles(2, 1);
    tiles[1] = { type: 'wall', height: 0 };
    const engine = new GameEngine(testLevel({
      width: 2,
      height: 1,
      tiles,
      spawnPoints: [{ id: 'player', type: 'player', pos: { x: 52, y: 32, z: 32 } }],
    }), 1 /* W-138 保原值: 原默认 seed=1 */);
    const player = engine.state.entities[0]!;
    const prop = engine.spawnEntity({
      type: 'prop',
      pos: { x: 30, y: 32, z: 32 },
      physics: createPhysicsBody({ pos: { x: 30, y: 32, z: 32 } }),
    });
    const wall = tileAABB(1, 0, tiles[1]!);

    engine.step(input());

    expect(player.pos).toEqual({ x: 52, y: 32, z: 32 });
    expect(player.physics!.pos).toEqual(player.pos);
    expect(player.physics!.grounded).toBe(true);
    expect(prop.pos).toEqual({ x: 29, y: 32, z: 32 });
    expect(prop.physics!.pos).toEqual(prop.pos);
    expect(aabbFromBody(player.physics!)).toEqual({
      min: { x: 40, y: 20, z: 32 },
      max: { x: 64, y: 44, z: 64 },
    });
    expect(aabbOverlap(aabbFromBody(player.physics!), wall)).toBe(false);
  });
});
