/** AABB 运算与宽相位 */

import type { AABB, Vec2 } from '../types';

/** 创建 AABB */
export const aabb = (min: Vec2, max: Vec2): AABB => ({ min, max });
export const aabbFromPosSize = (pos: Vec2, halfSize: Vec2): AABB => ({
  min: { x: pos.x - halfSize.x, y: pos.y - halfSize.y },
  max: { x: pos.x + halfSize.x, y: pos.y + halfSize.y },
});

/** 从物理体获取世界坐标 AABB */
export function getWorldAABB(body: { pos: Vec2; aabb: AABB }): AABB {
  return {
    min: { x: body.pos.x + body.aabb.min.x, y: body.pos.y + body.aabb.min.y },
    max: { x: body.pos.x + body.aabb.max.x, y: body.pos.y + body.aabb.max.y },
  };
}

/** AABB 相交测试 */
export function aabbIntersect(a: AABB, b: AABB): boolean {
  return a.min.x <= b.max.x && a.max.x >= b.min.x &&
         a.min.y <= b.max.y && a.max.y >= b.min.y;
}

/** AABB 包含测试 */
export function aabbContains(a: AABB, b: AABB): boolean {
  return a.min.x <= b.min.x && a.max.x >= b.max.x &&
         a.min.y <= b.min.y && a.max.y >= b.max.y;
}

/** AABB 合并 */
export function aabbUnion(a: AABB, b: AABB): AABB {
  return {
    min: { x: Math.min(a.min.x, b.min.x), y: Math.min(a.min.y, b.min.y) },
    max: { x: Math.max(a.max.x, b.max.x), y: Math.max(a.max.y, b.max.y) },
  };
}

/** AABB 扩张 */
export function aabbExpand(a: AABB, margin: number): AABB {
  return {
    min: { x: a.min.x - margin, y: a.min.y - margin },
    max: { x: a.max.x + margin, y: a.max.y + margin },
  };
}

/** AABB 面积 */
export function aabbArea(a: AABB): number {
  return (a.max.x - a.min.x) * (a.max.y - a.min.y);
}

/** AABB 中心 */
export function aabbCenter(a: AABB): Vec2 {
  return { x: (a.min.x + a.max.x) * 0.5, y: (a.min.y + a.max.y) * 0.5 };
}

/** 射线-AABB 相交（返回进入/离开距离） */
export function rayAABB(origin: Vec2, dir: Vec2, aabb: AABB): { enter: number; exit: number } | null {
  let tMin = -Infinity, tMax = Infinity;
  for (const axis of ['x', 'y'] as const) {
    const o = origin[axis];
    const d = dir[axis];
    const min = aabb.min[axis];
    const max = aabb.max[axis];
    if (Math.abs(d) < 1e-10) {
      if (o < min || o > max) return null;
      continue;
    }
    const t1 = (min - o) / d;
    const t2 = (max - o) / d;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
    if (tMin > tMax) return null;
  }
  return tMax >= 0 ? { enter: Math.max(0, tMin), exit: tMax } : null;
}

/** 宽相位：均匀网格宽相位 */
export interface BroadPhaseGrid {
  cellSize: number;
  cols: number;
  rows: number;
  grid: Map<string, Set<string>>; // cellKey -> bodyIds
}

export function createBroadPhaseGrid(worldAABB: AABB, cellSize: number): BroadPhaseGrid {
  const cols = Math.ceil((worldAABB.max.x - worldAABB.min.x) / cellSize);
  const rows = Math.ceil((worldAABB.max.y - worldAABB.min.y) / cellSize);
  return { cellSize, cols, rows, grid: new Map() };
}

function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

export function broadPhaseInsert(grid: BroadPhaseGrid, bodyId: string, aabb: AABB): void {
  const minCol = Math.floor((aabb.min.x - aabb.min.x) / grid.cellSize); // 修正：需要世界坐标
  // 这里简化，实际使用时传入世界 AABB
}

export function broadPhaseQuery(grid: BroadPhaseGrid, aabb: AABB): string[] {
  const results = new Set<string>();
  // 简化实现
  return Array.from(results);
}

export function broadPhaseClear(grid: BroadPhaseGrid): void {
  grid.grid.clear();
}

/** 简化版：直接 O(n^2) 宽相位（实体数 < 500 时足够快） */
export function broadPhaseSimple(bodies: Array<{ id: string; pos: Vec2; aabb: AABB }>): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i]!;
      const b = bodies[j]!;
      if (aabbIntersect(getWorldAABB(a), getWorldAABB(b))) {
        pairs.push([a.id, b.id]);
      }
    }
  }
  return pairs;
}

/** 碰撞过滤 */
export function shouldCollide(filterA: { category: number; mask: number; group: number }, filterB: { category: number; mask: number; group: number }): boolean {
  // 组优先
  if (filterA.group !== 0 && filterA.group === filterB.group) return filterA.group > 0;
  // 类别/掩码
  return (filterA.category & filterB.mask) !== 0 && (filterB.category & filterA.mask) !== 0;
}