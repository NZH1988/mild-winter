import type { AABB, LevelConfig, Vec2 } from '../types';

const EPSILON = 1e-6;
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export interface NavigationBakeOptions {
  cellSize?: number;
  agentHalfWidth?: number;
  agentHeight?: number;
  includePlatforms?: boolean;
}

export interface FindPathOptions {
  maxRise?: number;
  maxDrop?: number;
  maxEndpointDistance?: number;
}

export interface NavigationNode {
  index: number;
  cellX: number;
  cellY: number;
  pos: Vec2;
}

export interface NavigationGrid {
  cellSize: number;
  cols: number;
  rows: number;
  bounds: AABB;
  agentHalfWidth: number;
  agentHeight: number;
  nodes: NavigationNode[];
  cellNodes: number[][];
}

interface Support {
  aabb: AABB;
  oneWay: boolean;
  oneWayDir: 'up' | 'down' | 'left' | 'right';
}

function positive(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result <= 0) throw new RangeError(`${name} must be a positive finite number`);
  return result;
}

function overlaps(a: AABB, b: AABB): boolean {
  return a.min.x < b.max.x - EPSILON
    && a.max.x > b.min.x + EPSILON
    && a.min.y < b.max.y - EPSILON
    && a.max.y > b.min.y + EPSILON;
}

function supports(level: LevelConfig, includePlatforms: boolean): Support[] {
  const result: Support[] = level.staticColliders.map(collider => ({
    aabb: collider.aabb,
    oneWay: collider.oneWay,
    oneWayDir: collider.oneWayDir,
  }));
  if (includePlatforms) {
    for (const platform of level.platforms) {
      const offset = platform.currentPos ?? { x: 0, y: 0 };
      result.push({
        aabb: {
          min: { x: platform.aabb.min.x + offset.x, y: platform.aabb.min.y + offset.y },
          max: { x: platform.aabb.max.x + offset.x, y: platform.aabb.max.y + offset.y },
        },
        oneWay: true,
        oneWayDir: 'up',
      });
    }
  }
  return result;
}

function cellBounds(grid: Pick<NavigationGrid, 'bounds' | 'cellSize'>, cellX: number, cellY: number): AABB {
  const minX = Math.max(grid.bounds.min.x, grid.bounds.min.x + cellX * grid.cellSize);
  const maxX = Math.min(grid.bounds.max.x, grid.bounds.min.x + (cellX + 1) * grid.cellSize);
  const minY = Math.max(grid.bounds.min.y, grid.bounds.min.y + cellY * grid.cellSize);
  const maxY = Math.min(grid.bounds.max.y, grid.bounds.min.y + (cellY + 1) * grid.cellSize);
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

function hasClearance(x: number, surface: number, grid: Pick<NavigationGrid, 'bounds' | 'agentHalfWidth' | 'agentHeight'>, obstacles: Support[]): boolean {
  const left = x - grid.agentHalfWidth;
  const right = x + grid.agentHalfWidth;
  const top = surface - grid.agentHeight;
  if (left < grid.bounds.min.x - EPSILON || right > grid.bounds.max.x + EPSILON || top < grid.bounds.min.y - EPSILON) return false;
  const body: AABB = {
    min: { x: left, y: top },
    max: { x: right, y: surface - EPSILON },
  };
  return !obstacles.some(obstacle => !obstacle.oneWay && overlaps(body, obstacle.aabb));
}

/** Bake deterministic walkable surface nodes without inventing unsupported ground. */
export function bakeNavigationGrid(level: LevelConfig, options: NavigationBakeOptions = {}): NavigationGrid {
  const cellSize = positive(options.cellSize, 32, 'cellSize');
  const agentHalfWidth = positive(options.agentHalfWidth, 12, 'agentHalfWidth');
  const agentHeight = positive(options.agentHeight, 32, 'agentHeight');
  const bounds = level.cameraBounds;
  if (![bounds.min.x, bounds.min.y, bounds.max.x, bounds.max.y].every(Number.isFinite)
    || bounds.max.x <= bounds.min.x || bounds.max.y <= bounds.min.y) {
    throw new RangeError('cameraBounds must be finite and ordered');
  }
  const cols = Math.ceil((bounds.max.x - bounds.min.x) / cellSize);
  const rows = Math.ceil((bounds.max.y - bounds.min.y) / cellSize);
  if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols * rows > 0xFFFFFF) {
    throw new RangeError('navigation grid is too large');
  }
  const surfaces = supports(level, options.includePlatforms ?? false);
  const grid: NavigationGrid = {
    cellSize,
    cols,
    rows,
    bounds: { min: { ...bounds.min }, max: { ...bounds.max } },
    agentHalfWidth,
    agentHeight,
    nodes: [],
    cellNodes: Array.from({ length: cols * rows }, () => []),
  };

  for (let cellY = 0; cellY < rows; cellY++) {
    for (let cellX = 0; cellX < cols; cellX++) {
      const cell = cellBounds(grid, cellX, cellY);
      const x = (cell.min.x + cell.max.x) * 0.5;
      const candidates = new Set<number>();
      for (const surface of surfaces) {
        if (x < surface.aabb.min.x || x > surface.aabb.max.x) continue;
        if (surface.oneWay && surface.oneWayDir !== 'up') continue;
        const y = surface.aabb.min.y;
        if (y < bounds.min.y || y > bounds.max.y || y - agentHeight < bounds.min.y - EPSILON) continue;
        candidates.add(y);
      }
      for (const y of Array.from(candidates).sort((a, b) => a - b)) {
        if (!hasClearance(x, y, grid, surfaces)) continue;
        const index = grid.nodes.length;
        grid.nodes.push({ index, cellX, cellY, pos: { x, y } });
        grid.cellNodes[cellY * cols + cellX]!.push(index);
      }
    }
  }
  return grid;
}

export function worldToNavigationCell(pos: Vec2, grid: NavigationGrid): { x: number; y: number } {
  return {
    x: Math.floor((pos.x - grid.bounds.min.x) / grid.cellSize),
    y: Math.floor((pos.y - grid.bounds.min.y) / grid.cellSize),
  };
}

function nearestNodeIndex(pos: Vec2, grid: NavigationGrid): number | undefined {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return undefined;
  let best: number | undefined;
  let bestDistance = Infinity;
  for (const node of grid.nodes) {
    const dx = node.pos.x - pos.x;
    const dy = node.pos.y - pos.y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance || (distance === bestDistance && (best === undefined || node.index < best))) {
      best = node.index;
      bestDistance = distance;
    }
  }
  return best;
}

export function nearestWalkable(pos: Vec2, grid: NavigationGrid): Vec2 | undefined {
  const index = nearestNodeIndex(pos, grid);
  return index === undefined ? undefined : { ...grid.nodes[index]!.pos };
}

interface PathNode {
  index: number;
  g: number;
  f: number;
  h: number;
  order: number;
}

function before(a: PathNode, b: PathNode): boolean {
  if (a.f !== b.f) return a.f < b.f;
  if (a.h !== b.h) return a.h < b.h;
  if (a.order !== b.order) return a.order < b.order;
  return a.index < b.index;
}

function push(heap: PathNode[], node: PathNode): void {
  let index = heap.length;
  heap.push(node);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (!before(node, heap[parent]!)) break;
    heap[index] = heap[parent]!;
    index = parent;
  }
  heap[index] = node;
}

function pop(heap: PathNode[]): PathNode | undefined {
  const first = heap[0];
  const last = heap.pop();
  if (!first || !last || heap.length === 0) return first;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    let child = left;
    if (right < heap.length && before(heap[right]!, heap[left]!)) child = right;
    if (!before(heap[child]!, last)) break;
    heap[index] = heap[child]!;
    index = child;
  }
  heap[index] = last;
  return first;
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function heuristic(from: NavigationNode, to: NavigationNode): number {
  return distance(from.pos, to.pos);
}

/** Deterministic four-neighbor A* over baked surfaces; the returned path contains walkable node centers. */
export function findPath(start: Vec2, end: Vec2, grid: NavigationGrid, options: FindPathOptions = {}): Vec2[] {
  if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) return [];
  const maxRise = options.maxRise ?? 96;
  const maxDrop = options.maxDrop ?? 96;
  const maxEndpointDistance = options.maxEndpointDistance ?? grid.cellSize;
  if (![maxRise, maxDrop, maxEndpointDistance].every(Number.isFinite)
    || maxRise < 0 || maxDrop < 0 || maxEndpointDistance < 0) return [];
  const startIndex = nearestNodeIndex(start, grid);
  const endIndex = nearestNodeIndex(end, grid);
  if (startIndex === undefined || endIndex === undefined) return [];
  const startNode = grid.nodes[startIndex]!;
  const endNode = grid.nodes[endIndex]!;
  if (distance(startNode.pos, start) > maxEndpointDistance || distance(endNode.pos, end) > maxEndpointDistance) return [];
  if (startIndex === endIndex) return [{ ...startNode.pos }];

  const bestG = new Float64Array(grid.nodes.length);
  bestG.fill(Infinity);
  const parents = new Int32Array(grid.nodes.length);
  parents.fill(-1);
  const closed = new Uint8Array(grid.nodes.length);
  const open: PathNode[] = [];
  let order = 0;
  const startH = heuristic(startNode, endNode);
  bestG[startIndex] = 0;
  push(open, { index: startIndex, g: 0, f: startH, h: startH, order: order++ });

  while (open.length > 0) {
    const current = pop(open);
    if (!current || closed[current.index] || current.g !== bestG[current.index]) continue;
    if (current.index === endIndex) {
      const path: Vec2[] = [];
      let index = current.index;
      while (index >= 0) {
        path.push({ ...grid.nodes[index]!.pos });
        index = parents[index]!;
      }
      path.reverse();
      return path;
    }
    closed[current.index] = 1;
    const node = grid.nodes[current.index]!;
    for (const [dx, dy] of DIRECTIONS) {
      const cellX = node.cellX + dx;
      const cellY = node.cellY + dy;
      if (cellX < 0 || cellY < 0 || cellX >= grid.cols || cellY >= grid.rows) continue;
      for (const nextIndex of grid.cellNodes[cellY * grid.cols + cellX]!) {
        if (closed[nextIndex]) continue;
        const next = grid.nodes[nextIndex]!;
        if (node.pos.y - next.pos.y > maxRise || next.pos.y - node.pos.y > maxDrop) continue;
        const g = current.g + Math.hypot(dx * grid.cellSize, node.pos.y - next.pos.y);
        if (g >= bestG[nextIndex]!) continue;
        bestG[nextIndex] = g;
        parents[nextIndex] = current.index;
        const h = heuristic(next, endNode);
        push(open, { index: nextIndex, g, f: g + h, h, order: order++ });
      }
    }
  }
  return [];
}
