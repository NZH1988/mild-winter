/** 静态碰撞网格：均匀网格 + AABB 树 */

import type { StaticCollider, AABB, Vec2 } from '../types';

export interface CollisionGrid {
  cellSize: number;
  cols: number;
  rows: number;
  worldMin: Vec2;
  worldMax: Vec2;
  cells: Map<string, StaticCollider[]>; // cellKey -> collider[]
}

/** 创建碰撞网格 */
export function createCollisionGrid(
  colliders: StaticCollider[],
  worldBounds: { min: Vec2; max: Vec2 },
  cellSize = 256
): CollisionGrid {
  const worldMin = { x: Math.floor(colliders[0]?.aabb.min.x ?? 0), y: Math.floor(colliders[0]?.aabb.min.y ?? 0) };
  const worldMax = { x: 0, y: 0 };
  
  // 计算世界边界
  for (const c of colliders) {
    if (c.aabb.min.x < worldMin.x) worldMin.x = c.aabb.min.x;
    if (c.aabb.min.y < worldMin.y) worldMin.y = c.aabb.min.y;
    if (c.aabb.max.x > worldMax.x) worldMax.x = c.aabb.max.x;
    if (c.aabb.max.y > worldMax.y) worldMax.y = c.aabb.max.y;
  }
  
  const cols = Math.ceil((worldMax.x - worldMin.x) / cellSize);
  const rows = Math.ceil((worldMax.y - worldMin.y) / cellSize);
  
  const grid: CollisionGrid = {
    cellSize,
    cols,
    rows,
    worldMin,
    worldMax,
    cells: new Map(),
  };
  
  // 插入碰撞体
  for (const collider of colliders) {
    insertCollider(grid, collider);
  }
  
  return grid;
}

function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

function getCellRange(grid: CollisionGrid, aabb: { min: { x: number; y: number }; max: { x: number; y: number } }): { minCol: number; maxCol: number; minRow: number; maxRow: number } {
  const minCol = Math.max(0, Math.floor((aabb.min.x - grid.worldMin.x) / grid.cellSize));
  const maxCol = Math.min(grid.cols - 1, Math.floor((aabb.max.x - grid.worldMin.x) / grid.cellSize));
  const minRow = Math.max(0, Math.floor((aabb.min.y - grid.worldMin.y) / grid.cellSize));
  const maxRow = Math.min(grid.rows - 1, Math.floor((aabb.max.y - grid.worldMin.y) / grid.cellSize));
  return { minCol, maxCol, minRow, maxRow };
}

/** 插入碰撞体到网格 */
export function insertCollider(grid: CollisionGrid, collider: { aabb: { min: { x: number; y: number }; max: { x: number; y: number } } }): void {
  const range = getCellRange(grid, collider.aabb);
  for (let col = range.minCol; col <= range.maxCol; col++) {
    for (let row = range.minRow; row <= range.maxRow; row++) {
      const key = `${col},${row}`;
      const cell = grid.cells.get(key) || [];
      cell.push(collider as any);
      grid.cells.set(key, cell);
    }
  }
}

/** 查询潜在碰撞体 */
export function queryColliders(grid: CollisionGrid, aabb: { min: { x: number; y: number }; max: { x: number; y: number } }): any[] {
  const range = getCellRange(grid, aabb);
  const results = new Set<any>();
  
  for (let col = range.minCol; col <= range.maxCol; col++) {
    for (let row = range.minRow; row <= range.maxRow; row++) {
      const key = `${col},${row}`;
      const cell = grid.cells.get(key);
      if (cell) {
        for (const c of cell) results.add(c);
      }
    }
  }
  
  return Array.from(results);
}

/** 射线检测（简化：网格遍历） */
export function raycastGrid(
  grid: CollisionGrid,
  origin: { x: number; y: number },
  dir: { x: number; y: number },
  maxDist: number,
  filter?: (c: any) => boolean
): { collider: any; point: { x: number; y: number }; normal: { x: number; y: number }; distance: number } | null {
  // 简化：DDA 算法遍历网格
  const cellSize = grid.cellSize;
  let x = origin.x;
  let y = origin.y;
  const dx = dir.x > 0 ? 1 : dir.x < 0 ? -1 : 0;
  const dy = dir.y > 0 ? 1 : dir.y < 0 ? -1 : 0;
  
  let col = Math.floor((origin.x - grid.worldMin.x) / grid.cellSize);
  let row = Math.floor((origin.y - grid.worldMin.y) / grid.cellSize);
  
  let tMaxX = dx !== 0 ? ((col + (dx > 0 ? 1 : 0)) * grid.cellSize + grid.worldMin.x - origin.x) / dir.x : Infinity;
  let tMaxY = dy !== 0 ? ((row + (dy > 0 ? 1 : 0)) * grid.cellSize + grid.worldMin.y - origin.y) / dir.y : Infinity;
  const tDeltaX = dx !== 0 ? grid.cellSize / Math.abs(dir.x) : Infinity;
  const tDeltaY = dy !== 0 ? grid.cellSize / Math.abs(dir.y) : Infinity;
  
  let distance = 0;
  
  while (distance < maxDist) {
    if (col < 0 || col >= grid.cols || row < 0 || row >= grid.rows) break;
    
    const key = `${col},${row}`;
    const cell = grid.cells.get(key);
    if (cell) {
      for (const collider of cell) {
        if (filter && !filter(collider)) continue;
        // 简化：AABB 射线检测
        const hit = rayAABB({ x, y }, dir, collider.aabb);
        if (hit && hit.enter >= 0 && hit.enter <= maxDist) {
          return {
            collider,
            point: { x: origin.x + dir.x * hit.enter, y: origin.y + dir.y * hit.enter },
            normal: hit.enter === tMaxX ? { x: -dx, y: 0 } : { x: 0, y: -dy },
            distance: hit.enter,
          };
        }
      }
    }
    
    if (tMaxX < tMaxY) {
      tMaxX += tDeltaX;
      col += dx;
      distance = tMaxX;
    } else {
      tMaxY += tDeltaY;
      row += dy;
      distance = tMaxY;
    }
  }
  
  return null;
}

function rayAABB(origin: { x: number; y: number }, dir: { x: number; y: number }, aabb: { min: { x: number; y: number }; max: { x: number; y: number } }): { enter: number; exit: number } | null {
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