/** January 关卡：XZ 导航网格、表面烘焙、A* 与保守视线。 */

import { aabbCenter, aabbExtents, aabbFromCenter, aabbOverlap, pointInAabb, rayAabb } from '../physics/index.js';
import type { Aabb, BakedLevel, Collider, LevelConfig, Vec3 } from '../types.js';

const BODY_HEIGHT = 1.8;
const DEFAULT_MAX_STEP_HEIGHT = 0.55;
const EPSILON = 1e-9;
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];

export interface GridCell { x: number; z: number }
export interface FindPathOptions { maxStepHeight?: number }

const surfaceCache = new WeakMap<BakedLevel, Float32Array>();

interface GridDimensions { width: number; height: number; size: number }

function gridDimensions(config: LevelConfig): GridDimensions {
  const size = config.navCellSize;
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('navCellSize must be a positive finite number');
  const { min, max } = config.bounds;
  if (![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite) || max.x < min.x || max.z < min.z) {
    throw new RangeError('level bounds must be finite and ordered');
  }
  return {
    width: Math.ceil((max.x - min.x) / size),
    height: Math.ceil((max.z - min.z) / size),
    size,
  };
}

function cellIndex(cell: GridCell, width: number): number {
  return cell.z * width + cell.x;
}

function indexCell(index: number, width: number): GridCell {
  return { x: index % width, z: Math.floor(index / width) };
}

function cellBounds(config: LevelConfig, cell: GridCell): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const size = config.navCellSize;
  return {
    minX: Math.max(config.bounds.min.x, config.bounds.min.x + cell.x * size),
    maxX: Math.min(config.bounds.max.x, config.bounds.min.x + (cell.x + 1) * size),
    minZ: Math.max(config.bounds.min.z, config.bounds.min.z + cell.z * size),
    maxZ: Math.min(config.bounds.max.z, config.bounds.min.z + (cell.z + 1) * size),
  };
}

function cellCenter(config: LevelConfig, cell: GridCell): { x: number; z: number } {
  const bounds = cellBounds(config, cell);
  return { x: (bounds.minX + bounds.maxX) * 0.5, z: (bounds.minZ + bounds.maxZ) * 0.5 };
}

function bodyBox(config: LevelConfig, cell: GridCell, surface: number): Aabb {
  const center = cellCenter(config, cell);
  // A conservative approximation of the default 0.8-wide, 1.8-tall physics body.
  const radius = Math.min(0.4, config.navCellSize * 0.45);
  return aabbFromCenter(
    { x: center.x, y: surface + BODY_HEIGHT * 0.5 + EPSILON, z: center.z },
    { x: radius, y: BODY_HEIGHT * 0.5, z: radius },
  );
}

function surfaceHeight(config: LevelConfig, cell: GridCell): number {
  const center = cellCenter(config, cell);
  const candidates: number[] = [];
  const solidTops: number[] = [];

  for (const collider of config.colliders) {
    if (center.x < collider.min.x || center.x > collider.max.x || center.z < collider.min.z || center.z > collider.max.z) continue;
    if (!Number.isFinite(collider.max.y)) continue;
    if (collider.kind === 'platform' || collider.oneway === true) candidates.push(collider.max.y);
    else solidTops.push(collider.max.y);
  }

  if (solidTops.length > 0) {
    let base = Infinity;
    for (const top of solidTops) base = Math.min(base, top);
    // Solid boxes above one default step are obstacles rather than ledges.
    // Their lower supporting surface still participates in the clearance test.
    for (const top of solidTops) {
      if (top - base <= DEFAULT_MAX_STEP_HEIGHT + EPSILON) candidates.push(top);
    }
  }
  candidates.sort((a, b) => b - a);

  for (const surface of candidates) {
    const body = bodyBox(config, cell, surface);
    if (!config.colliders.some(collider => aabbOverlap(body, collider))) return surface;
  }
  return NaN;
}

/** Convert an XZ world position to a grid coordinate; outside positions keep their outside index. */
export function worldToCell(pos: Vec3, config: LevelConfig): GridCell {
  gridDimensions(config);
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.z)) throw new RangeError('position must be finite');
  return {
    x: Math.floor((pos.x - config.bounds.min.x) / config.navCellSize),
    z: Math.floor((pos.z - config.bounds.min.z) / config.navCellSize),
  };
}

/** Return the clipped cell center at its highest clear supported surface; y is NaN when blocked. */
export function cellToWorld(cell: GridCell, config: LevelConfig): Vec3 {
  const { width, height } = gridDimensions(config);
  if (!Number.isInteger(cell.x) || !Number.isInteger(cell.z) || cell.x < 0 || cell.z < 0 || cell.x >= width || cell.z >= height) {
    throw new RangeError('cell is outside the navigation grid');
  }
  const center = cellCenter(config, cell);
  const surface = surfaceHeight(config, cell);
  return { x: center.x, y: surface, z: center.z };
}

/** Bake walkability without changing the supplied level configuration. */
export function bakeLevel(config: LevelConfig): BakedLevel {
  const { width, height } = gridDimensions(config);
  const count = width * height;
  // The shared Uint16Array contract encodes cellIndex + 1.
  if (count > 0xFFFF) throw new RangeError('navigation grid exceeds the Uint16 navGrid capacity');
  const walkable = new Uint8Array(count);
  const navGrid = new Uint16Array(count);
  const surfaces = new Float32Array(count);
  surfaces.fill(NaN);

  for (let index = 0; index < count; index++) {
    const surface = surfaceHeight(config, indexCell(index, width));
    if (!Number.isFinite(surface)) continue;
    surfaces[index] = surface;
    walkable[index] = 1;
    navGrid[index] = index + 1;
  }
  const baked: BakedLevel = { config, walkable, navGrid };
  surfaceCache.set(baked, surfaces);
  return baked;
}

function cachedSurface(baked: BakedLevel, index: number, width: number): number {
  const cached = surfaceCache.get(baked);
  if (cached) return cached[index] ?? NaN;
  return surfaceHeight(baked.config, indexCell(index, width));
}

function nearestCellIndex(pos: Vec3, baked: BakedLevel, width: number): number | undefined {
  let bestIndex = -1;
  let bestDistance = Infinity;
  for (let index = 0; index < baked.walkable.length; index++) {
    if (baked.walkable[index] !== 1) continue;
    const center = cellCenter(baked.config, indexCell(index, width));
    const dx = center.x - pos.x;
    const dz = center.z - pos.z;
    const distance = dx * dx + dz * dz;
    if (distance < bestDistance || (distance === bestDistance && (bestIndex < 0 || index < bestIndex))) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex < 0 ? undefined : bestIndex;
}

/** Find the nearest walkable cell center in XZ, with cell-index tie-breaking. */
export function nearestWalkable(pos: Vec3, baked: BakedLevel): Vec3 | undefined {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return undefined;
  let dimensions: GridDimensions;
  try {
    dimensions = gridDimensions(baked.config);
  } catch {
    return undefined;
  }
  const index = nearestCellIndex(pos, baked, dimensions.width);
  if (index === undefined) return undefined;
  const center = cellCenter(baked.config, indexCell(index, dimensions.width));
  const surface = cachedSurface(baked, index, dimensions.width);
  return { x: center.x, y: surface, z: center.z };
}

interface PathNode { index: number; g: number; f: number; order: number }

function nodeBefore(a: PathNode, b: PathNode): boolean {
  if (a.f !== b.f) return a.f < b.f;
  if (a.order !== b.order) return a.order < b.order;
  return a.index < b.index;
}

function heapPush(heap: PathNode[], node: PathNode): void {
  let index = heap.length;
  heap.push(node);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (!nodeBefore(node, heap[parent]!)) break;
    heap[index] = heap[parent]!;
    index = parent;
  }
  heap[index] = node;
}

function heapPop(heap: PathNode[]): PathNode | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!first || !last || heap.length === 0) return first;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    let child = left;
    if (right < heap.length && nodeBefore(heap[right]!, heap[left]!)) child = right;
    if (!nodeBefore(heap[child]!, last)) break;
    heap[index] = heap[child]!;
    index = child;
  }
  heap[index] = last;
  return first;
}

function octile(dx: number, dz: number): number {
  const straight = Math.abs(dx);
  const diagonal = Math.abs(dz);
  return Math.max(straight, diagonal) + (Math.SQRT2 - 1) * Math.min(straight, diagonal);
}

interface Endpoint { index: number; position: Vec3 }

function resolveEndpoint(pos: Vec3, baked: BakedLevel, width: number, height: number): Endpoint | undefined {
  const cell = worldToCell(pos, baked.config);
  if (cell.x >= 0 && cell.z >= 0 && cell.x < width && cell.z < height) {
    const index = cellIndex(cell, width);
    if (baked.walkable[index] === 1) return { index, position: { ...pos } };
  }
  const index = nearestCellIndex(pos, baked, width);
  if (index === undefined) return undefined;
  const center = cellCenter(baked.config, indexCell(index, width));
  const surface = cachedSurface(baked, index, width);
  return {
    index,
    position: { x: center.x, y: surface, z: center.z },
  };
}

/** Deterministic 8-neighbor A*. The search is bounded by the finite grid, not an arbitrary node cap. */
export function findPath(start: Vec3, end: Vec3, baked: BakedLevel, options: FindPathOptions = {}): Vec3[] {
  if (![start.x, start.y, start.z, end.x, end.y, end.z].every(Number.isFinite)) return [];
  let width: number;
  let height: number;
  let size: number;
  try {
    ({ width, height, size } = gridDimensions(baked.config));
  } catch {
    return [];
  }
  const maxStepHeight = options.maxStepHeight ?? DEFAULT_MAX_STEP_HEIGHT;
  if (!Number.isFinite(maxStepHeight) || maxStepHeight < 0) return [];
  const startEndpoint = resolveEndpoint(start, baked, width, height);
  const endEndpoint = resolveEndpoint(end, baked, width, height);
  if (!startEndpoint || !endEndpoint || baked.walkable[startEndpoint.index] !== 1 || baked.walkable[endEndpoint.index] !== 1) return [];

  if (startEndpoint.index === endEndpoint.index) {
    const a = startEndpoint.position;
    const b = endEndpoint.position;
    return a.x === b.x && a.y === b.y && a.z === b.z ? [a] : [a, b];
  }

  const count = width * height;
  const bestG = new Float64Array(count);
  bestG.fill(Infinity);
  const parents = new Int32Array(count);
  parents.fill(-1);
  const closed = new Uint8Array(count);
  const open: PathNode[] = [];
  let insertion = 0;

  const goalCell = indexCell(endEndpoint.index, width);
  const startHeuristic = octile(startEndpoint.index % width - goalCell.x, Math.floor(startEndpoint.index / width) - goalCell.z) * size;
  bestG[startEndpoint.index] = 0;
  heapPush(open, { index: startEndpoint.index, g: 0, f: startHeuristic, order: insertion++ });

  while (open.length > 0) {
    const current = heapPop(open);
    if (!current || closed[current.index] || current.g !== bestG[current.index]) continue;
    if (current.index === endEndpoint.index) {
      const indices = [current.index];
      let parent = parents[current.index]!;
      while (parent >= 0) {
        indices.push(parent);
        parent = parents[parent]!;
      }
      indices.reverse();
      return indices.map((index, pathIndex) => {
        if (pathIndex === 0) return { ...startEndpoint.position };
        if (pathIndex === indices.length - 1) return { ...endEndpoint.position };
        const center = cellCenter(baked.config, indexCell(index, width));
        const surface = cachedSurface(baked, index, width);
        return { x: center.x, y: surface, z: center.z };
      });
    }
    closed[current.index] = 1;
    const cell = indexCell(current.index, width);
    const currentSurface = cachedSurface(baked, current.index, width);

    for (const [dx, dz] of DIRECTIONS) {
      const nx = cell.x + dx;
      const nz = cell.z + dz;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
      const next = nz * width + nx;
      if (baked.walkable[next] !== 1 || closed[next]) continue;
      const nextSurface = cachedSurface(baked, next, width);
      if (!Number.isFinite(currentSurface) || !Number.isFinite(nextSurface) || Math.abs(nextSurface - currentSurface) > maxStepHeight + EPSILON) continue;

      if (dx !== 0 && dz !== 0) {
        const sideA = cell.z * width + nx;
        const sideB = nz * width + cell.x;
        if (baked.walkable[sideA] !== 1 || baked.walkable[sideB] !== 1) continue;
        const surfaceA = cachedSurface(baked, sideA, width);
        const surfaceB = cachedSurface(baked, sideB, width);
        if (!Number.isFinite(surfaceA) || !Number.isFinite(surfaceB)) continue;
        if (Math.abs(surfaceA - currentSurface) > maxStepHeight + EPSILON
          || Math.abs(surfaceB - currentSurface) > maxStepHeight + EPSILON
          || Math.abs(nextSurface - surfaceA) > maxStepHeight + EPSILON
          || Math.abs(nextSurface - surfaceB) > maxStepHeight + EPSILON) continue;
      }

      const g = current.g + size * (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1);
      if (g >= bestG[next]!) continue;
      bestG[next] = g;
      parents[next] = current.index;
      const f = g + octile(nx - goalCell.x, nz - goalCell.z) * size;
      heapPush(open, { index: next, g, f, order: insertion++ });
    }
  }
  return [];
}

function expandedBox(box: Aabb, radius: number): Aabb {
  const extents = aabbExtents(box);
  return aabbFromCenter(aabbCenter(box), { x: extents.x + radius, y: extents.y + radius, z: extents.z + radius });
}

/** Conservative segment LOS: exact ray first, then clearance sampling/broad-phase for a body radius. */
export function hasLineOfSight(a: Vec3, b: Vec3, colliders: readonly Collider[], radius = 0): boolean {
  if (![a.x, a.y, a.z, b.x, b.y, b.z, radius].every(Number.isFinite) || radius < 0) return false;
  const delta = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const distance = Math.hypot(delta.x, delta.y, delta.z);
  if (distance <= EPSILON) {
    return !colliders.some(collider => pointInAabb(a, radius > 0 ? expandedBox(collider, radius) : collider));
  }
  const direction = { x: delta.x / distance, y: delta.y / distance, z: delta.z / distance };

  for (const collider of colliders) {
    if (rayAabb(a, direction, collider, distance)) return false;
    if (radius <= 0) continue;
    const clearanceBox = expandedBox(collider, radius);
    if (!rayAabb(a, direction, clearanceBox, distance)) continue;

    // Sample finely enough for body clearance. The expanded-box ray above is
    // retained as a conservative fallback for contacts between samples.
    const step = Math.max(0.05, Math.min(0.25, radius * 0.5));
    const steps = Math.max(1, Math.ceil(distance / step));
    for (let index = 0; index <= steps; index++) {
      const t = index / steps;
      if (pointInAabb({ x: a.x + delta.x * t, y: a.y + delta.y * t, z: a.z + delta.z * t }, clearanceBox)) return false;
    }
    return false;
  }
  return true;
}
