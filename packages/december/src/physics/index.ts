/** December 物理：等距瓦片、AABB、重力、跳跃与实体分离 */

import type { IsoAABB, IsoPhysicsBody, IsoTile, Vec3, EngineConfig } from '../types.js';
import { PHYSICS_DT, WORLD_TILE_SIZE, WORLD_Z_STEP, shouldCollide } from '../types.js';

export function aabbFromBody(body: IsoPhysicsBody): IsoAABB {
  return {
    min: { x: body.pos.x + body.aabb.min.x, y: body.pos.y + body.aabb.min.y, z: body.pos.z + body.aabb.min.z },
    max: { x: body.pos.x + body.aabb.max.x, y: body.pos.y + body.aabb.max.y, z: body.pos.z + body.aabb.max.z },
  };
}

export function aabbOverlap(a: IsoAABB, b: IsoAABB): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x &&
    a.min.y < b.max.y && a.max.y > b.min.y &&
    a.min.z < b.max.z && a.max.z > b.min.z;
}

export function aabbOverlapXY(a: IsoAABB, b: IsoAABB): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
}

export function segmentAabbEntry(start: Vec3, end: Vec3, min: Vec3, max: Vec3): number | null {
  let entry = 0;
  let exit = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const delta = end[axis] - start[axis];
    if (Math.abs(delta) < 1e-9) {
      if (start[axis] < min[axis] || start[axis] > max[axis]) return null;
      continue;
    }
    const a = (min[axis] - start[axis]) / delta;
    const b = (max[axis] - start[axis]) / delta;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (entry > exit) return null;
  }
  return entry <= 1 && exit >= 0 ? entry : null;
}

export function sweptAabbOverlap(start: IsoAABB, end: IsoAABB, target: IsoAABB): boolean {
  const center = (box: IsoAABB): Vec3 => ({
    x: (box.min.x + box.max.x) / 2,
    y: (box.min.y + box.max.y) / 2,
    z: (box.min.z + box.max.z) / 2,
  });
  const half = {
    x: (end.max.x - end.min.x) / 2,
    y: (end.max.y - end.min.y) / 2,
    z: (end.max.z - end.min.z) / 2,
  };
  return segmentAabbEntry(center(start), center(end), {
    x: target.min.x - half.x, y: target.min.y - half.y, z: target.min.z - half.z,
  }, {
    x: target.max.x + half.x, y: target.max.y + half.y, z: target.max.z + half.z,
  }) !== null;
}

export function sweepProjectile(
  start: Vec3,
  end: Vec3,
  halfSize: Vec3,
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize = WORLD_TILE_SIZE,
  covers: readonly IsoAABB[] = []
): { pos: Vec3; hit: boolean } {
  const minTx = Math.max(0, Math.floor((Math.min(start.x, end.x) - halfSize.x) / tileSize));
  const maxTx = Math.min(width - 1, Math.floor((Math.max(start.x, end.x) + halfSize.x) / tileSize));
  const minTy = Math.max(0, Math.floor((Math.min(start.y, end.y) - halfSize.y) / tileSize));
  const maxTy = Math.min(height - 1, Math.floor((Math.max(start.y, end.y) + halfSize.y) / tileSize));
  let nearest = Infinity;
  for (const box of covers) {
    const entry = segmentAabbEntry(start, end, {
      x: box.min.x - halfSize.x, y: box.min.y - halfSize.y, z: box.min.z - halfSize.z,
    }, {
      x: box.max.x + halfSize.x, y: box.max.y + halfSize.y, z: box.max.z + halfSize.z,
    });
    if (entry !== null) nearest = Math.min(nearest, entry);
  }
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const tile = getTileAt(tiles, width, height, tx, ty);
      if (!tile || tile.type === 'empty' || tile.type === 'ladder' || tile.type === 'water') continue;
      if (tile.type === 'wall') {
        const box = tileAABB(tx, ty, tile, tileSize);
        const entry = segmentAabbEntry(start, end, {
          x: box.min.x - halfSize.x, y: box.min.y - halfSize.y, z: box.min.z - halfSize.z,
        }, {
          x: box.max.x + halfSize.x, y: box.max.y + halfSize.y, z: box.max.z + halfSize.z,
        });
        if (entry !== null) nearest = Math.min(nearest, entry);
        continue;
      }
      if (end.z - halfSize.z > start.z - halfSize.z) continue;
      const bottomAt = (t: number): number => {
        const x = start.x + (end.x - start.x) * t;
        const y = start.y + (end.y - start.y) * t;
        const z = start.z + (end.z - start.z) * t;
        return z - halfSize.z - tileSurfaceHeight(tx, ty, tile, x, y, tileSize);
      };
      if (bottomAt(0) < -0.1 || bottomAt(1) > 0.1) continue;
      let low = 0;
      let high = 1;
      for (let i = 0; i < 8; i++) {
        const mid = (low + high) / 2;
        if (bottomAt(mid) > 0) low = mid;
        else high = mid;
      }
      nearest = Math.min(nearest, high);
    }
  }
  if (!Number.isFinite(nearest)) return { pos: end, hit: false };
  return {
    pos: { x: start.x + (end.x - start.x) * nearest, y: start.y + (end.y - start.y) * nearest, z: start.z + (end.z - start.z) * nearest },
    hit: true,
  };
}

export function aabbSeparation(a: IsoAABB, b: IsoAABB): Vec3 | null {
  const dx1 = b.max.x - a.min.x;
  const dx2 = a.max.x - b.min.x;
  const dy1 = b.max.y - a.min.y;
  const dy2 = a.max.y - b.min.y;
  const dz1 = b.max.z - a.min.z;
  const dz2 = a.max.z - b.min.z;
  if (dx1 <= 0 || dx2 <= 0 || dy1 <= 0 || dy2 <= 0 || dz1 <= 0 || dz2 <= 0) return null;
  const values: Vec3[] = [
    { x: dx1 < dx2 ? dx1 : -dx2, y: 0, z: 0 },
    { x: 0, y: dy1 < dy2 ? dy1 : -dy2, z: 0 },
    { x: 0, y: 0, z: dz1 < dz2 ? dz1 : -dz2 },
  ];
  return values.reduce((best, value) =>
    Math.abs(value.x) + Math.abs(value.y) + Math.abs(value.z) <
    Math.abs(best.x) + Math.abs(best.y) + Math.abs(best.z) ? value : best);
}

export function getTileAt(tiles: IsoTile[], width: number, height: number, tx: number, ty: number): IsoTile | null {
  if (tx < 0 || ty < 0 || tx >= width || ty >= height) return null;
  return tiles[ty * width + tx] ?? null;
}

export function tileAABB(tx: number, ty: number, tile: IsoTile, tileSize = WORLD_TILE_SIZE): IsoAABB {
  const wx = tx * tileSize;
  const wy = ty * tileSize;
  const baseZ = tile.height * WORLD_Z_STEP;
  const h = tile.type === 'wall' ? tileSize : tile.type === 'slope' && tile.slope ? tile.slope.steepness * WORLD_Z_STEP : WORLD_Z_STEP;
  return { min: { x: wx, y: wy, z: baseZ }, max: { x: wx + tileSize, y: wy + tileSize, z: baseZ + h } };
}

export function tileSurfaceHeight(
  tx: number,
  ty: number,
  tile: IsoTile,
  x: number,
  y: number,
  tileSize = WORLD_TILE_SIZE
): number {
  const base = tile.height * WORLD_Z_STEP;
  if (tile.type !== 'slope' || !tile.slope) return base + (tile.type === 'wall' ? tileSize : WORLD_Z_STEP);
  const localX = Math.max(0, Math.min(1, (x - tx * tileSize) / tileSize));
  const localY = Math.max(0, Math.min(1, (y - ty * tileSize) / tileSize));
  let t = tile.slope.dir === 0 || tile.slope.dir === 2 ? localY : localX;
  if (tile.slope.dir === 0 || tile.slope.dir === 3) t = 1 - t;
  return base + tile.slope.steepness * WORLD_Z_STEP * t;
}

export function broadphaseTiles(
  body: IsoPhysicsBody,
  tiles: IsoTile[],
  width: number,
  height: number,
  nextPos: Vec3,
  tileSize = WORLD_TILE_SIZE
): Array<{ tx: number; ty: number; tile: IsoTile }> {
  const box = aabbFromBody({ ...body, pos: nextPos });
  const minTx = Math.max(0, Math.floor(box.min.x / tileSize));
  const maxTx = Math.min(width - 1, Math.floor(box.max.x / tileSize));
  const minTy = Math.max(0, Math.floor(box.min.y / tileSize));
  const maxTy = Math.min(height - 1, Math.floor(box.max.y / tileSize));
  const results: Array<{ tx: number; ty: number; tile: IsoTile }> = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const tile = getTileAt(tiles, width, height, tx, ty);
      if (tile && tile.type !== 'empty') results.push({ tx, ty, tile });
    }
  }
  return results;
}

function resolveHorizontal(
  body: IsoPhysicsBody,
  from: Vec3,
  to: Vec3,
  axis: 'x' | 'y',
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize: number
): Vec3 {
  const next = { ...from };

  // 候选池取「上一帧位置」与「目标位置」两处的并集。
  // 只查目标位置会漏掉一帧跨过的墙：一步走超过一格时直接穿过去。
  // 保留方形碰撞盒不变——菱形虽与视觉一致，但会把 64 宽走廊挤成菱形通道，
  // 贴墙走功感发涩；这里只修穿透，不动手感。
  const candidates: Array<{ tx: number; ty: number; tile: IsoTile }> = [];
  {
    // 必须扫「上一帧包围盒 ∪ 目标包围盒」的整段区间。
    // 只把两个端点各自查一遍仍然会漏：起点覆盖格0、终点覆盖格3，
    // 中间被跨过的格1/格2 两边都不是，于是直接穿过去。
    const origin = aabbFromBody({ ...body, pos: from });
    const target = aabbFromBody({ ...body, pos: to });
    const loX = Math.min(origin.min.x, target.min.x);
    const hiX = Math.max(origin.max.x, target.max.x);
    const loY = Math.min(origin.min.y, target.min.y);
    const hiY = Math.max(origin.max.y, target.max.y);
    const minTx = Math.max(0, Math.floor(loX / tileSize));
    const maxTx = Math.min(width - 1, Math.floor(hiX / tileSize));
    const minTy = Math.max(0, Math.floor(loY / tileSize));
    const maxTy = Math.min(height - 1, Math.floor(hiY / tileSize));
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const tile = getTileAt(tiles, width, height, tx, ty);
        if (tile && tile.type !== 'empty') candidates.push({ tx, ty, tile });
      }
    }
  }

  const bodyMin = axis === 'x' ? body.aabb.min.x : body.aabb.min.y;
  const bodyMax = axis === 'x' ? body.aabb.max.x : body.aabb.max.y;
  const previous = from[axis];
  const wanted = to[axis];
  next[axis] = wanted;

  // 从低侧来就推回低侧、从高侧来就推回高侧，而不是用这一帧的速度符号：
  // 速度为 0 或多墙相邻时符号给不出正确方向，会把角色弹到墙的另一侧（瞬移）。
  // 多块墙时取「最靠前的那个边界」，不能让最后遍历到的一块覆盖结果。
  let pushLow = Infinity;   // 顶在墙低侧的候选值，取最小
  let pushHigh = -Infinity; // 顶在墙高侧的候选值，取最大

  for (const { tx, ty, tile } of candidates) {
    if (tile.type !== 'wall') continue;

    const otherAxis: 'x' | 'y' = axis === 'x' ? 'y' : 'x';
    const bodyOtherMin = otherAxis === 'x' ? body.aabb.min.x : body.aabb.min.y;
    const bodyOtherMax = otherAxis === 'x' ? body.aabb.max.x : body.aabb.max.y;
    const otherNow = from[otherAxis];

    // 世界里的 64×64 方块投影到屏幕本来就是菱形（方块四角即菱形四顶点），
    // 所以方形 AABB 就是正确的碰撞形状。曾误以为"方形伸出菱形之外"改成
    // 菱形判定，结果把阻挡面积缩小一半，玩家能走进墙格里。
    const box = tileAABB(tx, ty, tile, tileSize);
    const wallMin = axis === 'x' ? box.min.x : box.min.y;
    const wallMax = axis === 'x' ? box.max.x : box.max.y;
    const otherMin = otherAxis === 'x' ? box.min.x : box.min.y;
    const otherMax = otherAxis === 'x' ? box.max.x : box.max.y;
    // 另一轴必须真正重叠，否则贴墙平行走会被误判成碰撞。
    if (otherNow + bodyOtherMax <= otherMin + 1e-6 || otherNow + bodyOtherMin >= otherMax - 1e-6) continue;

    const spanMin = previous + bodyMin;
    const spanMax = previous + bodyMax;
    const targetMin = wanted + bodyMin;
    const targetMax = wanted + bodyMax;

    const overlapsNow = targetMax > wallMin && targetMin < wallMax;
    const cameFromLow = spanMax <= wallMin + 1e-6;
    const cameFromHigh = spanMin >= wallMax - 1e-6;
    const crossed = (cameFromLow && targetMax > wallMin) || (cameFromHigh && targetMin < wallMax);
    if (!overlapsNow && !crossed) continue;

    const toLow = wallMin - bodyMax;
    const toHigh = wallMax - bodyMin;
    if (cameFromLow) pushLow = Math.min(pushLow, toLow);
    else if (cameFromHigh) pushHigh = Math.max(pushHigh, toHigh);
    else {
      // 已嵌在墙里（出生重叠或被上一帧推进去）：向更近的一侧退出，避免卡死。
      if (Math.abs(toLow - wanted) <= Math.abs(toHigh - wanted)) pushLow = Math.min(pushLow, toLow);
      else pushHigh = Math.max(pushHigh, toHigh);
    }
  }

  // 优先采用「与上一帧同侧」的限制；两侧都有时按位移方向选。
  if (pushLow < Infinity && pushHigh > -Infinity) {
    next[axis] = wanted - previous >= 0 ? Math.min(wanted, pushLow) : Math.max(wanted, pushHigh);
  } else if (pushLow < Infinity) {
    next[axis] = Math.min(wanted, pushLow);
  } else if (pushHigh > -Infinity) {
    next[axis] = Math.max(wanted, pushHigh);
  }
  return next;
}

function slideHorizontal(
  body: IsoPhysicsBody,
  from: Vec3,
  to: Vec3,
  first: 'x' | 'y',
  second: 'x' | 'y',
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize: number
): Vec3 {
  let pos = { ...from };
  pos = resolveHorizontal(body, pos, { ...pos, [first]: to[first] }, first, tiles, width, height, tileSize);
  pos = resolveHorizontal(body, pos, { ...pos, [second]: to[second] }, second, tiles, width, height, tileSize);
  return pos;
}

function distanceSquared(a: Vec3, b: Vec3): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
}

/**
 * 在合法候选里取离目标最近的一个——两个轴序里谁滑得更远就取谁。
 * 不能按「离上一帧最近」选：那等于优先选位移更小的结果，
 * 只要有一个轴序被墙挡住就会压过另一个能滑进空隙的结果，角色在门口拐角处走不动。
 * 并列时取平均，保证 x/y 转置下结果仍然对称。
 */
function selectCandidate(candidates: Vec3[], wanted: Vec3): Vec3 {
  // 完全相同的候选先去重：并列时取平均会引入浮点误差，
  // 让无墙时的 pos 与目标差出 1e-13，触发 collideBodyVsTiles 里的 vel 清零。
  const unique = Array.from(
    new Map(candidates.map(candidate => [`${candidate.x},${candidate.y},${candidate.z}`, candidate])).values(),
  );
  const nearestWanted = Math.min(...unique.map(candidate => distanceSquared(candidate, wanted)));
  const pool = unique.filter(candidate => Math.abs(distanceSquared(candidate, wanted) - nearestWanted) <= 1e-9);
  if (pool.length === 1) return pool[0]!;
  return {
    x: pool.reduce((sum, candidate) => sum + candidate.x, 0) / pool.length,
    y: pool.reduce((sum, candidate) => sum + candidate.y, 0) / pool.length,
    z: wanted.z,
  };
}

/**
 * 收尾推出：若实体仍压在墙体内，沿穿透最浅的一侧把它挤出去。
 *
 * 为什么需要：resolveHorizontal 依次解 x、y，先解的那一轴用的是尚未修正的
 * 另一轴位置，所以斜向高速冲进墙角时仍可能落在墙内（表现为卡死）。
 * 这一步只做兜底，不改变正常行走时的任何行为。
 */
function overlapsAnyWall(
  pos: Vec3,
  body: IsoPhysicsBody,
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize: number
): boolean {
  const minTx = Math.max(0, Math.floor((pos.x + body.aabb.min.x) / tileSize));
  const maxTx = Math.min(width - 1, Math.floor((pos.x + body.aabb.max.x) / tileSize));
  const minTy = Math.max(0, Math.floor((pos.y + body.aabb.min.y) / tileSize));
  const maxTy = Math.min(height - 1, Math.floor((pos.y + body.aabb.max.y) / tileSize));
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const tile = getTileAt(tiles, width, height, tx, ty);
      if (!tile || tile.type !== 'wall') continue;
      const box = tileAABB(tx, ty, tile, tileSize);
      if (pos.x + body.aabb.max.x > box.min.x && pos.x + body.aabb.min.x < box.max.x
        && pos.y + body.aabb.max.y > box.min.y && pos.y + body.aabb.min.y < box.max.y) return true;
    }
  }
  return false;
}
function ejectFromWalls(
  body: IsoPhysicsBody,
  pos: Vec3,
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize: number,
  /** 穿透小于该值视为贴合接触，不推——否则贴墙走会一帧一顶，手感发卡。 */
  skin = 0
): Vec3 {
  const next = { ...pos };
  for (let pass = 0; pass < 4; pass++) {
    const minTx = Math.max(0, Math.floor((next.x + body.aabb.min.x) / tileSize));
    const maxTx = Math.min(width - 1, Math.floor((next.x + body.aabb.max.x) / tileSize));
    const minTy = Math.max(0, Math.floor((next.y + body.aabb.min.y) / tileSize));
    const maxTy = Math.min(height - 1, Math.floor((next.y + body.aabb.max.y) / tileSize));
    let pushed = false;
    for (let ty = minTy; ty <= maxTy && !pushed; ty++) {
      for (let tx = minTx; tx <= maxTx && !pushed; tx++) {
        const tile = getTileAt(tiles, width, height, tx, ty);
        if (!tile || tile.type !== 'wall') continue;
        // 与 resolveHorizontal 用同一套方形区间（世界方块投影就是屏幕菱形）。
        const box = tileAABB(tx, ty, tile, tileSize);
        const overlapLeft = (next.x + body.aabb.max.x) - box.min.x;
        const overlapRight = box.max.x - (next.x + body.aabb.min.x);
        const overlapTop = (next.y + body.aabb.max.y) - box.min.y;
        const overlapBottom = box.max.y - (next.y + body.aabb.min.y);
        if (overlapLeft <= skin || overlapRight <= skin || overlapTop <= skin || overlapBottom <= skin) continue;
        // 试四个出口，选「推完不再压任何墙」的那个；都不行就取穿透最浅的。
        // 只按当前这块墙的穿透深度推，在 2×2 墙块里会被相邻墙接住推不出去。
        const candidatesPos: Vec3[] = [
          { ...next, x: box.min.x - body.aabb.max.x },
          { ...next, x: box.max.x - body.aabb.min.x },
          { ...next, y: box.min.y - body.aabb.max.y },
          { ...next, y: box.max.y - body.aabb.min.y },
        ];
        let chosen: Vec3 | null = null;
        let fallback: Vec3 = candidatesPos[0]!;
        let fallbackDepth = Infinity;
        for (const candidatePos of candidatesPos) {
          const depth = Math.min(overlapLeft, overlapRight, overlapTop, overlapBottom);
          if (!overlapsAnyWall(candidatePos, body, tiles, width, height, tileSize)) {
            chosen = candidatePos;
            break;
          }
          if (depth < fallbackDepth) {
            fallbackDepth = depth;
            fallback = candidatePos;
          }
        }
        const settled = chosen ?? fallback;
        next.x = settled.x;
        next.y = settled.y;
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return next;
}
export function collideBodyVsTiles(
  body: IsoPhysicsBody,
  tiles: IsoTile[],
  width: number,
  height: number,
  nextPos: Vec3,
  tileSize = WORLD_TILE_SIZE,
  dt = 0
): { pos: Vec3; vel: Vec3; grounded: boolean } {
  const from = { ...body.pos, z: nextPos.z };
  const vel = { ...body.vel };
  // 两种轴序都求一次。单独固定 x→y 或 y→x 会在墙角产生方向偏置，
  // 两个结果再按「合法且离目标最近」选，x/y 转置下保持完全对称。
  const xThenY = slideHorizontal(body, from, nextPos, 'x', 'y', tiles, width, height, tileSize);
  const yThenX = slideHorizontal(body, from, nextPos, 'y', 'x', tiles, width, height, tileSize);
  const valid = [xThenY, yThenX]
    .filter(candidate => !overlapsAnyWall(candidate, body, tiles, width, height, tileSize));
  let pos: Vec3;
  if (valid.length > 0) {
    pos = selectCandidate(valid, nextPos);
  } else {
    // 两个轴序都还压在墙里（出生重叠或被挤进去）：按零位移再解一次，
    // 走 resolveHorizontal 里「已嵌入→向最近一侧退出」的分支，避免卡死。
    pos = selectCandidate([
      slideHorizontal(body, from, from, 'x', 'y', tiles, width, height, tileSize),
      slideHorizontal(body, from, from, 'y', 'x', tiles, width, height, tileSize),
    ], from);
  }
  // 兜底：只有在真的嵌进墙里（穿透超过 1 单位）时才挤出，
  // 微小的浮点接触不算——否则贴墙走会一帧一顶，手感发卡。
  pos = ejectFromWalls(body, pos, tiles, width, height, tileSize, 1);
  if (pos.x !== nextPos.x) vel.x = 0;
  if (pos.y !== nextPos.y) vel.y = 0;

  const previous = aabbFromBody(body);
  const moved = aabbFromBody({ ...body, pos });
  const candidates = broadphaseTiles(body, tiles, width, height, pos, tileSize);
  for (const { tx, ty, tile } of candidates) {
    if (tile.type === 'empty' || tile.type === 'wall' || tile.type === 'ladder' || tile.type === 'water') continue;
    const box = tileAABB(tx, ty, tile, tileSize);
    const oneWay = tile.type === 'oneway' || tile.oneway === true;
    if (!oneWay && tile.type !== 'slope' && vel.z > 0 && previous.max.z <= box.min.z + 0.1 && moved.max.z >= box.min.z) {
      pos.z = box.min.z - body.aabb.max.z;
      vel.z = 0;
    }
  }

  const feet = [
    { x: pos.x + body.aabb.min.x + 1, y: pos.y + body.aabb.min.y + 1 },
    { x: pos.x + body.aabb.max.x - 1, y: pos.y + body.aabb.min.y + 1 },
    { x: pos.x + body.aabb.min.x + 1, y: pos.y + body.aabb.max.y - 1 },
    { x: pos.x + body.aabb.max.x - 1, y: pos.y + body.aabb.max.y - 1 },
    { x: pos.x, y: pos.y },
  ];
  let support = -Infinity;
  const stepTolerance = Math.max(0.25, Math.hypot(vel.x, vel.y) * dt);
  for (const point of feet) {
    const tx = Math.floor(point.x / tileSize);
    const ty = Math.floor(point.y / tileSize);
    const tile = getTileAt(tiles, width, height, tx, ty);
    if (!tile || tile.type === 'empty' || tile.type === 'wall' || tile.type === 'ladder' || tile.type === 'water') continue;
    const surface = tileSurfaceHeight(tx, ty, tile, point.x, point.y, tileSize);
    if (tile.type === 'slope' && tile.slope) {
      const previousPoint = { x: body.pos.x + point.x - pos.x, y: body.pos.y + point.y - pos.y };
      const previousTx = Math.floor(previousPoint.x / tileSize);
      const previousTy = Math.floor(previousPoint.y / tileSize);
      const previousSurface = previousTx === tx && previousTy === ty
        ? tileSurfaceHeight(tx, ty, tile, previousPoint.x, previousPoint.y, tileSize)
        : surface;
      const travel = Math.max(
        0.25,
        Math.hypot(vel.x, vel.y) * dt * tile.slope.steepness,
        Math.abs(moved.min.z - previous.min.z),
      );
      if (previousSurface <= body.pos.z + travel && surface >= moved.min.z - travel && surface <= moved.min.z + travel) {
        support = Math.max(support, surface);
      }
    } else {
      const oneWay = tile.type === 'oneway' || tile.oneway === true;
      const upwardTolerance = body.grounded ? stepTolerance : 0.15;
      if (!oneWay || vel.z <= 0) {
        if (surface <= previous.min.z + upwardTolerance && surface >= moved.min.z - stepTolerance) support = Math.max(support, surface);
      }
    }
  }
  const grounded = support > -Infinity;
  if (grounded) {
    pos.z = support - body.aabb.min.z;
    vel.z = 0;
  }
  return { pos, vel, grounded };
}

export function integrate(
  body: IsoPhysicsBody,
  dt: number,
  config: EngineConfig,
  tiles: IsoTile[],
  width: number,
  height: number,
  tileSize = WORLD_TILE_SIZE,
  dashActive = false
): IsoPhysicsBody {
  const move = Math.hypot(body.moveInput.x, body.moveInput.y);
  const scale = move > 1 ? 1 / move : 1;
  const targetX = body.moveInput.x * scale * config.moveSpeed;
  const targetY = body.moveInput.y * scale * config.moveSpeed;
  const blend = Math.min(1, config.acceleration * dt / Math.max(config.moveSpeed, 1));
  const vel = {
    x: dashActive ? body.vel.x : body.vel.x + (targetX - body.vel.x) * blend,
    y: dashActive ? body.vel.y : body.vel.y + (targetY - body.vel.y) * blend,
    z: body.vel.z,
  };
  const jumpBuffer = body.jumpPressed ? config.jumpBufferFrames : Math.max(0, body.jumpBufferFrames - 1);
  const coyote = body.grounded ? config.coyoteFrames : Math.max(0, body.coyoteFrames - 1);
  const nextPos = {
    x: body.pos.x + vel.x * dt,
    y: body.pos.y + vel.y * dt,
    z: body.pos.z + vel.z * dt,
  };
  const onLadder = broadphaseTiles(body, tiles, width, height, nextPos, tileSize).some(({ tx, ty, tile }) =>
    tile.type === 'ladder' && aabbOverlap(aabbFromBody({ ...body, pos: nextPos }), tileAABB(tx, ty, tile, tileSize)));
  if (onLadder) vel.z = -body.moveInput.y * config.moveSpeed;
  else if (!body.grounded) vel.z = Math.max(-config.terminalVelocity, vel.z - config.gravity * dt);
  else if (jumpBuffer === 0) vel.z = 0;
  if (jumpBuffer > 0 && coyote > 0) vel.z = config.jumpSpeed;
  nextPos.z = body.pos.z + vel.z * dt;
  const resolved = collideBodyVsTiles({ ...body, vel }, tiles, width, height, nextPos, tileSize, dt);
  return {
    ...body,
    prevPos: { ...body.pos },
    pos: resolved.pos,
    vel: resolved.vel,
    grounded: resolved.grounded,
    wasGrounded: body.grounded,
    coyoteFrames: resolved.grounded ? config.coyoteFrames : coyote,
    jumpBufferFrames: jumpBuffer > 0 && coyote > 0 ? 0 : jumpBuffer,
    moveInput: { x: 0, y: 0 },
    jumpPressed: false,
  };
}

export function resolveEntityEntity(
  a: IsoPhysicsBody,
  b: IsoPhysicsBody,
  restitution = 0.2
): { a: IsoPhysicsBody; b: IsoPhysicsBody } {
  if (!shouldCollide(a.collisionFilter, b.collisionFilter)) return { a, b };
  const sep = aabbSeparation(aabbFromBody(a), aabbFromBody(b));
  if (!sep) return { a, b };
  const invA = Math.max(0, a.invMass);
  const invB = Math.max(0, b.invMass);
  const total = invA + invB;
  if (total === 0) return { a, b };
  const newA = { ...a, pos: { ...a.pos }, vel: { ...a.vel } };
  const newB = { ...b, pos: { ...b.pos }, vel: { ...b.vel } };
  newA.pos = addVec3(a.pos, mulVec3(sep, sepShare(invA, total)));
  newB.pos = addVec3(b.pos, mulVec3(sep, -sepShare(invB, total)));
  const length = Math.hypot(sep.x, sep.y, sep.z) || 1;
  const normal = mulVec3(sep, -1 / length);
  const relative = subVec3(b.vel, a.vel);
  const along = dotVec3(relative, normal);
  if (along < 0) {
    const impulse = -(1 + restitution) * along / total;
    newA.vel = subVec3(a.vel, mulVec3(normal, impulse * invA));
    newB.vel = addVec3(b.vel, mulVec3(normal, impulse * invB));
  }
  return { a: newA, b: newB };
}

function sepShare(value: number, total: number): number { return value / total }
function addVec3(a: Vec3, b: Vec3): Vec3 { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z } }
function subVec3(a: Vec3, b: Vec3): Vec3 { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z } }
function mulVec3(v: Vec3, s: number): Vec3 { return { x: v.x * s, y: v.y * s, z: v.z * s } }
function dotVec3(a: Vec3, b: Vec3): number { return a.x * b.x + a.y * b.y + a.z * b.z }

/* ───────── 04 §3.2 CharacterMotion（W-184 / D-039） ───────── */

export interface CharacterMotionDesired {
  x: number;
  y: number;
}

export interface CharacterMotionResult {
  moved: { x: number; y: number };
  blocked: { x: boolean; y: boolean };
  onGround: boolean;
}

export interface CharacterMotion {
  move(desired: CharacterMotionDesired): CharacterMotionResult;
}

export interface CharacterMotionSource {
  body: IsoPhysicsBody;
  tiles: IsoTile[];
  width: number;
  height: number;
  tileSize?: number;
  /** 与真实步进一致的步长；只影响坡度容差，不改变碰撞规则。 */
  dt?: number;
}

const CHARACTER_MOTION_EPSILON = 1e-6;

function isCharacterMotionAxisBlocked(desired: number, moved: number): boolean {
  if (Math.abs(desired) <= CHARACTER_MOTION_EPSILON) return false;
  if (Math.abs(moved) <= CHARACTER_MOTION_EPSILON) return true;
  if (Math.sign(desired) !== Math.sign(moved)) return true;
  return Math.abs(moved) + CHARACTER_MOTION_EPSILON < Math.abs(desired);
}

/**
 * December 的 04 §3.2 薄适配：把 desired 当成本步目标位移，交给既有的
 * `collideBodyVsTiles` 求真实的分轴滑动/受阻结果。
 *
 * 只读查询——不推进固定步、不改 body、不复制物理规则；真正推进模拟仍走
 * `integrate()` / 引擎 fixedStep。`moved` 可以与 desired 不同，`blocked.x/y`
 * 逐轴表达被墙/边界截断，`onGround` 来自既有落地判定。
 *
 * 失败语义：desired 非有限数 → RangeError，校验先于任何读取/状态变化。
 */
export function createCharacterMotion(source: CharacterMotionSource): CharacterMotion {
  return {
    move(desired: CharacterMotionDesired): CharacterMotionResult {
      if (!desired || typeof desired !== 'object') {
        throw new RangeError('desired 必须是 { x, y } 有限数');
      }
      if (!Number.isFinite(desired.x) || !Number.isFinite(desired.y)) {
        throw new RangeError(`desired 必须是有限数，收到 { x: ${String(desired.x)}, y: ${String(desired.y)} }`);
      }
      const body = source.body;
      const nextPos = {
        x: body.pos.x + desired.x,
        y: body.pos.y + desired.y,
        z: body.pos.z,
      };
      const resolved = collideBodyVsTiles(
        body,
        source.tiles,
        source.width,
        source.height,
        nextPos,
        source.tileSize ?? WORLD_TILE_SIZE,
        source.dt ?? PHYSICS_DT,
      );
      const moved = {
        x: resolved.pos.x - body.pos.x,
        y: resolved.pos.y - body.pos.y,
      };
      return {
        moved,
        blocked: {
          x: isCharacterMotionAxisBlocked(desired.x, moved.x),
          y: isCharacterMotionAxisBlocked(desired.y, moved.y),
        },
        onGround: resolved.grounded,
      };
    },
  };
}
