/**
 * W-184 · 04 §3.2 CharacterMotion —— December 薄适配测试。
 *
 * 适配层只调用既有 `collideBodyVsTiles` 内核求 moved/blocked/onGround；
 * 不推进固定步、不改 body、不复制物理规则。
 */

import { describe, expect, it } from 'vitest';
import { createCharacterMotion, createPhysicsBody, GameEngine } from '../../src/index';
import type { IsoTile } from '../../src/types';
import { floorTile, testLevel } from '../fixtures';

function flat(width = 8, height = 8): IsoTile[] {
  return Array.from({ length: width * height }, floorTile);
}

// December 地板顶面在 z=WORLD_Z_STEP（32）；body.pos.z=32 才是真实落地姿态。
function bodyAt(x: number, y: number, z = 32) {
  return createPhysicsBody({ pos: { x, y, z } });
}

describe('December CharacterMotion（W-184 · D-039）', () => {
  it('自由移动：moved 等于 desired、blocked 双轴 false、onGround 来自真实落地判定', () => {
    const body = bodyAt(64, 64);
    const motion = createCharacterMotion({ body, tiles: flat(), width: 8, height: 8 });

    const result = motion.move({ x: 8, y: 0 });

    expect(result.moved).toEqual({ x: 8, y: 0 });
    expect(result.blocked).toEqual({ x: false, y: false });
    expect(result.onGround).toBe(true);
    // 薄适配是只读查询：body 一根毫毛不动。
    expect(body.pos).toEqual({ x: 64, y: 64, z: 32 });
  });

  it('单轴受阻：撞墙时 moved.x ≠ desired.x，blocked.x=true 而 blocked.y=false', () => {
    const tiles = flat();
    tiles[10] = { type: 'wall', height: 1 };
    const body = bodyAt(64, 64);
    const motion = createCharacterMotion({ body, tiles, width: 8, height: 8 });

    const result = motion.move({ x: 60, y: 0 });

    expect(result.moved.x).toBeLessThan(60);
    expect(result.moved.x).toBeGreaterThan(0);
    expect(result.blocked).toEqual({ x: true, y: false });
    expect(result.onGround).toBe(true);
  });

  it('沿墙滑动：x 被墙挡住，y 仍按 collideBodyVsTiles 的分轴滑动继续移动', () => {
    const tiles = flat();
    tiles[10] = { type: 'wall', height: 1 };
    const body = bodyAt(64, 64);
    const motion = createCharacterMotion({ body, tiles, width: 8, height: 8 });

    const result = motion.move({ x: 60, y: 20 });

    expect(result.blocked.x).toBe(true);
    expect(result.blocked.y).toBe(false);
    expect(result.moved.x).toBeLessThan(60);
    expect(result.moved.y).toBeCloseTo(20, 6);
  });

  it('空中角色 onGround=false', () => {
    const body = bodyAt(64, 64, 120);
    const motion = createCharacterMotion({ body, tiles: flat(), width: 8, height: 8 });

    const result = motion.move({ x: 0, y: 0 });

    expect(result.moved).toEqual({ x: 0, y: 0 });
    expect(result.onGround).toBe(false);
  });

  it('desired 非有限数抛 RangeError，且不读取/修改 body', () => {
    const body = bodyAt(64, 64);
    const motion = createCharacterMotion({ body, tiles: flat(), width: 8, height: 8 });
    const before = { ...body.pos };

    expect(() => motion.move({ x: Number.NaN, y: 0 })).toThrow(RangeError);
    expect(() => motion.move({ x: 0, y: Number.NEGATIVE_INFINITY })).toThrow(RangeError);
    expect(body.pos).toEqual(before);
  });

  it('引擎公开面：GameEngine.getCharacterMotion 复用同一内核', () => {
    const level = testLevel();
    level.tiles[10] = { type: 'wall', height: 1 };
    const engine = new GameEngine(level, 7);
    const motion = engine.getCharacterMotion();

    const result = motion.move({ x: 60, y: 0 });

    expect(result.blocked.x).toBe(true);
    expect(result.moved.x).toBeLessThan(60);
    // 只读查询不推进固定步。
    expect(engine.state.time).toBe(0);
  });
});
