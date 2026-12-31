/** December 关卡：导航网格、真实 A*、视线与纯函数触发器 */

import type { BakedLevel, InputFrame, IsoAABB, IsoEntity, IsoLevelConfig, IsoTile, LevelTrigger, LevelTriggerCondition, Vec2, Vec3 } from '../types.js';
import { WORLD_TILE_SIZE } from '../types.js';
import { segmentAabbEntry, tileAABB } from '../physics/index.js';

const DIRECTIONS: ReadonlyArray<readonly [number, number, number]> = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

export function tileAt(config: IsoLevelConfig, tx: number, ty: number): IsoTile | null {
  return tx >= 0 && ty >= 0 && tx < config.width && ty < config.height ? config.tiles[ty * config.width + tx] ?? null : null;
}

export function bakeLevel(config: IsoLevelConfig): BakedLevel {
  const walkable = new Uint8Array(config.width * config.height);
  for (let index = 0; index < config.tiles.length; index++) {
    const tile = config.tiles[index]!;
    walkable[index] = tile.type !== 'empty' && tile.type !== 'wall' && tile.type !== 'water' ? 1 : 0;
  }
  const size = config.tileSize || WORLD_TILE_SIZE;
  for (const cover of config.covers ?? []) {
    const minX = Math.max(0, Math.floor(cover.min.x / size));
    const maxX = Math.min(config.width - 1, Math.floor((cover.max.x - 1e-6) / size));
    const minY = Math.max(0, Math.floor(cover.min.y / size));
    const maxY = Math.min(config.height - 1, Math.floor((cover.max.y - 1e-6) / size));
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) walkable[ty * config.width + tx] = 0;
    }
  }
  const navGrid = new Uint16Array(walkable.length);
  let region = 1;
  for (let start = 0; start < walkable.length; start++) {
    if (!walkable[start] || navGrid[start]) continue;
    const queue = [start];
    navGrid[start] = region;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const index = queue[cursor]!;
      const x = index % config.width;
      const y = Math.floor(index / config.width);
      for (const [dx, dy] of DIRECTIONS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!tileAt(config, nx, ny) || !walkable[ny * config.width + nx] || navGrid[ny * config.width + nx]) continue;
        if (dx !== 0 && dy !== 0 && (!walkable[y * config.width + nx] || !walkable[ny * config.width + x])) continue;
        const next = ny * config.width + nx;
        navGrid[next] = region;
        queue.push(next);
      }
    }
    region++;
  }
  return { config, walkable, navGrid, covers: config.covers ?? [] };
}

interface PathNode { index: number; g: number; f: number; parent: number }

export function findPath(baked: BakedLevel, start: Vec2, goal: Vec2): Vec2[] {
  const { config, walkable } = baked;
  const size = config.tileSize || WORLD_TILE_SIZE;
  const sx = Math.floor(start.x / size);
  const sy = Math.floor(start.y / size);
  const gx = Math.floor(goal.x / size);
  const gy = Math.floor(goal.y / size);
  if (sx < 0 || sy < 0 || gx < 0 || gy < 0 || sx >= config.width || sy >= config.height || gx >= config.width || gy >= config.height) return [];
  const startIndex = sy * config.width + sx;
  const goalIndex = gy * config.width + gx;
  if (!walkable[startIndex] || !walkable[goalIndex]) return [];
  if (baked.navGrid[startIndex] !== baked.navGrid[goalIndex]) return [];

  const open: PathNode[] = [{ index: startIndex, g: 0, f: 0, parent: -1 }];
  const best = new Map<number, number>([[startIndex, 0]]);
  const parents = new Map<number, number>();
  const closed = new Set<number>();
  while (open.length) {
    let bestOpen = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.f < open[bestOpen]!.f) bestOpen = i;
    const current = open.splice(bestOpen, 1)[0]!;
    if (closed.has(current.index)) continue;
    if (current.index === goalIndex) {
      const indices = [goalIndex];
      let parent = parents.get(goalIndex);
      while (parent !== undefined && parent !== startIndex) { indices.push(parent); parent = parents.get(parent); }
      indices.reverse();
      return indices.map(index => ({ x: (index % config.width + 0.5) * size, y: (Math.floor(index / config.width) + 0.5) * size }));
    }
    closed.add(current.index);
    const x = current.index % config.width;
    const y = Math.floor(current.index / config.width);
    for (const [dx, dy, cost] of DIRECTIONS) {
      const nx = x + dx;
      const ny = y + dy;
      if (!tileAt(config, nx, ny)) continue;
      const index = ny * config.width + nx;
      if (!walkable[index] || closed.has(index)) continue;
      if (dx !== 0 && dy !== 0 && (!walkable[y * config.width + nx] || !walkable[ny * config.width + x])) continue;
      const g = current.g + cost;
      if (g >= (best.get(index) ?? Infinity)) continue;
      best.set(index, g);
      parents.set(index, current.index);
      const h = Math.hypot(gx - nx, gy - ny);
      open.push({ index, g, f: g + h, parent: current.index });
    }
  }
  return [];
}

export function hasLOS(baked: BakedLevel, from: Vec3, to: Vec3): boolean {
  const { config } = baked;
  const size = config.tileSize || WORLD_TILE_SIZE;
  const minX = Math.max(0, Math.floor(Math.min(from.x, to.x) / size));
  const maxX = Math.min(config.width - 1, Math.floor(Math.max(from.x, to.x) / size));
  const minY = Math.max(0, Math.floor(Math.min(from.y, to.y) / size));
  const maxY = Math.min(config.height - 1, Math.floor(Math.max(from.y, to.y) / size));
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      const tile = tileAt(config, tx, ty);
      if (tile?.type !== 'wall') continue;
      const box = tileAABB(tx, ty, tile, size);
      if (segmentAabbEntry(from, to, {
        x: box.min.x - 1e-6, y: box.min.y - 1e-6, z: box.min.z - 1e-6,
      }, {
        x: box.max.x + 1e-6, y: box.max.y + 1e-6, z: box.max.z + 1e-6,
      }) !== null) return false;
    }
  }
  return !baked.covers.some(box => segmentAabbEntry(from, to, {
    x: box.min.x - 1e-6, y: box.min.y - 1e-6, z: box.min.z - 1e-6,
  }, {
    x: box.max.x + 1e-6, y: box.max.y + 1e-6, z: box.max.z + 1e-6,
  }) !== null);
}

export function pointInside(pos: Vec3, bounds: IsoAABB): boolean {
  return pos.x >= bounds.min.x && pos.x <= bounds.max.x && pos.y >= bounds.min.y && pos.y <= bounds.max.y && pos.z >= bounds.min.z && pos.z <= bounds.max.z;
}

export function triggerConditionMatches(condition: LevelTriggerCondition, entity: IsoEntity, flags: Record<string, boolean>, input: InputFrame): boolean {
  switch (condition.type) {
    case 'enter': return condition.tags.some(tag => entity.tags.includes(tag));
    case 'leave': return condition.tags.some(tag => entity.tags.includes(tag));
    case 'press': return !!input[condition.button];
    case 'flag': return flags[condition.flag] === condition.value;
  }
}

export interface TriggerDecision { trigger: LevelTrigger; entered: boolean }

export function decideTriggers(
  triggers: readonly LevelTrigger[],
  entity: IsoEntity,
  flags: Record<string, boolean>,
  input: InputFrame,
  runtime: Record<string, { inside: boolean; fired: boolean; cooldown: number }>
): TriggerDecision[] {
  const decisions: TriggerDecision[] = [];
  for (const trigger of triggers) {
    const state = runtime[trigger.id] ?? { inside: false, fired: false, cooldown: 0 };
    const inside = pointInside(entity.pos, trigger.bounds);
    const entered = inside && !state.inside;
    const active = trigger.type !== 'once' || !state.fired;
    let shouldFire = false;
    if (trigger.condition.type === 'press') shouldFire = inside && !!input[trigger.condition.button];
    else if (trigger.condition.type === 'leave') shouldFire = !inside && state.inside;
    else if (trigger.condition.type === 'enter') shouldFire = entered;
    else if (trigger.condition.type === 'flag') shouldFire = inside && flags[trigger.condition.flag] === trigger.condition.value;
    else shouldFire = false;
    if (shouldFire && active && state.cooldown <= 0 && triggerConditionMatches(trigger.condition, entity, flags, input)) decisions.push({ trigger, entered });
  }
  return decisions;
}
