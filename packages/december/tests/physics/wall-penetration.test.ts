import { describe, expect, it } from 'vitest';
import { collideBodyVsTiles } from '../../src/physics/index.js';
import type { IsoPhysicsBody, IsoTile } from '../../src/types.js';

/**
 * 墙体碰撞回归：覆盖「穿墙」「瞬移」「卡死」与斜向贴墙方向不对称。
 *
 * 背景：执炬者用来检验引擎。此前测试只断言「能不能通关」，自动玩家不贴墙走、
 * 不卡角落，所以这些问题一个都没被覆盖，直到手动操作才暴露。
 */

const SIZE = 64;
const W = 12;
const H = 12;

function grid(walls: Array<[number, number]> = []): IsoTile[] {
  const tiles: IsoTile[] = Array.from({ length: W * H }, () => ({ type: 'floor', height: 0 }) as IsoTile);
  for (const [x, y] of walls) tiles[y * W + x] = { type: 'wall', height: 0 };
  return tiles;
}

function body(x: number, y = 32, vx = 0, vy = 0): IsoPhysicsBody {
  return {
    pos: { x, y, z: 32 },
    vel: { x: vx, y: vy, z: 0 },
    aabb: { min: { x: -12, y: -12, z: 0 }, max: { x: 12, y: 12, z: 40 } },
    grounded: true,
    wasGrounded: true,
    coyoteFrames: 0,
    jumpBufferFrames: 0,
  } as IsoPhysicsBody;
}

function step(start: IsoPhysicsBody, target: { x: number; y: number }, tiles: IsoTile[]) {
  return collideBodyVsTiles(start, tiles, W, H, { ...target, z: 32 }, SIZE, 1 / 60);
}

function overlapsWall(x: number, y: number, tiles: IsoTile[]): boolean {
  for (let ty = 0; ty < H; ty++) {
    for (let tx = 0; tx < W; tx++) {
      if (tiles[ty * W + tx]?.type !== 'wall') continue;
      if (x + 12 > tx * SIZE && x - 12 < (tx + 1) * SIZE
        && y + 12 > ty * SIZE && y - 12 < (ty + 1) * SIZE) return true;
    }
  }
  return false;
}

function transpose(tiles: IsoTile[]): IsoTile[] {
  return Array.from({ length: W * H }, (_, index) => {
    const x = index % W;
    const y = Math.floor(index / W);
    return tiles[x * W + y]!;
  });
}

const wallRow: Array<[number, number]> = [[1, 1], [2, 1], [3, 1]];

describe('墙体碰撞回归', () => {
  it('不穿墙：一帧跨过整格也被挡住', () => {
    const result = step(body(32, 96, 3000, 0), { x: 260, y: 96 }, grid(wallRow));
    expect(result.pos.x).toBeLessThanOrEqual(52 + 0.001);
    expect(result.pos.x).toBeGreaterThan(40);
  });

  it('不瞬移：低侧逼近不会被弹到墙的另一侧', () => {
    const result = step(body(40, 96, 900, 0), { x: 70, y: 96 }, grid(wallRow));
    expect(result.pos.x).toBeLessThanOrEqual(52 + 0.001);
    expect(result.pos.x).toBeGreaterThan(45);
  });

  it('相邻多墙：不会被推进前一块墙里', () => {
    const result = step(body(40, 96, 900, 0), { x: 260, y: 96 }, grid(wallRow));
    expect(result.pos.x).toBeLessThanOrEqual(52 + 0.001);
  });

  it('撞墙后停在墙面上，不会停在墙体内', () => {
    const result = step(body(40, 96, 900, 0), { x: 70, y: 96 }, grid([[1, 1]]));
    expect(result.pos.x).toBeLessThanOrEqual(52 + 0.001);
    // 墙体 [64,128]，实体半宽 12 → 中心不得进入 [52, 140]
    expect(result.pos.x).toBeLessThanOrEqual(52 + 0.001);
  });

  it('贴墙平行走不被横向弹开（走廊宽度保持 64）', () => {
    const result = step(body(52, 20, 0, 40), { x: 52, y: 30 }, grid(wallRow));
    expect(Math.abs(result.pos.x - 52)).toBeLessThan(0.001);
    expect(result.pos.y).toBeGreaterThan(20);
  });

  it('已嵌在墙里时向最近一侧退出，不卡死', () => {
    const result = step(body(96, 96, 0, 0), { x: 96, y: 96 }, grid(wallRow));
    const outsideLow = result.pos.x <= 52 + 0.001;
    const outsideHigh = result.pos.x >= 140 - 0.001;
    expect(outsideLow || outsideHigh).toBe(true);
  });



  it('斜向贴横墙只保留平行分量，不把实体挤到墙块边缘', () => {
    const result = step(body(80, 140), { x: 83, y: 137 }, grid(wallRow));
    expect(result.pos.x).toBeCloseTo(83, 6);
    expect(result.pos.y).toBeCloseTo(140, 6);
  });

  it('跨相邻墙块接缝时不被内部接缝挡住', () => {
    const result = step(body(116, 140), { x: 119, y: 137 }, grid(wallRow));
    expect(result.pos.x).toBeCloseTo(119, 6);
    expect(result.pos.y).toBeCloseTo(140, 6);
  });

  it('横墙上下镜像的斜向结果一致', () => {
    const above = step(body(80, 140), { x: 83, y: 137 }, grid(wallRow));
    const below = step(body(80, 308), { x: 83, y: 311 }, grid([[1, 5], [2, 5], [3, 5]]));
    expect(above.pos.x).toBeCloseTo(below.pos.x, 6);
    expect(above.pos.y).toBeCloseTo(140, 6);
    expect(below.pos.y).toBeCloseTo(308, 6);
  });

  it('x/y 转置后的碰撞结果保持转置对称', () => {
    let state = 0x1234abcd;
    const random = (): number => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 0x100000000;
    };
    for (let sample = 0; sample < 300; sample++) {
      const tiles = grid(Array.from({ length: W * H }, () => random() < 0.3)
        .flatMap((wall, index) => wall ? [[index % W, Math.floor(index / W)] as [number, number]] : []));
      const x = 32 + random() * (W * SIZE - 64);
      const y = 32 + random() * (H * SIZE - 64);
      if (overlapsWall(x, y, tiles)) continue;
      const dx = Math.round((random() - 0.5) * 240);
      const dy = Math.round((random() - 0.5) * 240);
      const direct = step(body(x, y), { x: x + dx, y: y + dy }, tiles).pos;
      const mirrored = step(body(y, x), { x: y + dy, y: x + dx }, transpose(tiles)).pos;
      expect(direct.x).toBeCloseTo(mirrored.y, 9);
      expect(direct.y).toBeCloseTo(mirrored.x, 9);
      expect(overlapsWall(direct.x, direct.y, tiles)).toBe(false);
    }
  });

  it('没墙的地方正常通行', () => {
    const result = step(body(32, 320, 100, 0), { x: 40, y: 320 }, grid());
    expect(result.pos.x).toBeCloseTo(40, 3);
  });

  it('无墙时位置与目标逐位相等，速度不被清零', () => {
    const tiles = grid();
    const start = body(352, 544, 63.7054, 71.9465);
    const target = { x: 353.7869, y: 546.4159 };

    const result = step(start, target, tiles);

    // 候选并列时取平均会带出浮点误差，pos 与目标差 1e-13 就会把 vel 清零，
    // 表现为斜向行走时某一轴每隔几帧从零重新加速。
    expect(result.pos.x).toBe(target.x);
    expect(result.pos.y).toBe(target.y);
    expect(result.vel.x).toBe(start.vel.x);
    expect(result.vel.y).toBe(start.vel.y);
  });
});
