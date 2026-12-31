import { describe, expect, it } from 'vitest';
import { createArenaLevel } from '../../src/engine/core.js';
import { bakeLevel, cellToWorld, findPath, hasLineOfSight, nearestWalkable, worldToCell } from '../../src/level/index.js';
import { vec3 } from '../../src/types.js';
import { makeBox, makeLevel } from '../helpers.js';

function makeGround(id: number, minX: number, minZ: number, maxX: number, maxZ: number) {
  return makeBox(id, vec3(minX, -1, minZ), vec3(maxX, 0, maxZ));
}

describe('January level baking', () => {
  it('uses ceil-sized XZ cells and clipped centers without mutating config', () => {
    const config = makeLevel({
      bounds: { min: vec3(-2, 0, -1), max: vec3(1.9, 5, 2.2) },
      navCellSize: 1,
      colliders: [makeGround(1, -2, -1, 1.9, 2.2)],
    });
    const before = structuredClone(config);
    const baked = bakeLevel(config);
    expect(baked.walkable).toHaveLength(16);
    expect(worldToCell(vec3(-1.2, 0, 0.1), config)).toEqual({ x: 0, z: 1 });
    expect(cellToWorld({ x: 3, z: 2 }, config)).toEqual({ x: 1.45, y: 0, z: 1.5 });
    expect(Array.from(baked.navGrid)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    expect(config).toEqual(before);
  });

  it('resolves the arena player cell to the solid floor top', () => {
    const config = createArenaLevel();
    const player = config.spawnPoints.find(point => point.id === 'player')!;
    const cell = worldToCell(player.pos, config);
    expect(cell).toEqual({ x: 30, z: 30 });
    expect(cellToWorld(cell, config)).toEqual(vec3(0.5, 0, 0.5));
    expect(nearestWalkable(player.pos, bakeLevel(config))).toEqual(vec3(-0.5, 0, -0.5));
  });

  it('chooses a clear platform top and blocks it when body headroom is occupied', () => {
    const platform = makeBox(2, vec3(2, 0.4, 0), vec3(3, 1, 1), 'platform');
    const config = makeLevel({ colliders: [makeGround(1, 0, 0, 8, 8), platform] });
    const baked = bakeLevel(config);
    expect(baked.walkable[2]).toBe(1);
    expect(cellToWorld({ x: 2, z: 0 }, config).y).toBe(1);

    const roofed = makeLevel({
      colliders: [makeGround(1, 0, 0, 8, 8), platform, makeBox(3, vec3(2, 1.2, 0), vec3(3, 1.6, 1))],
    });
    const blocked = bakeLevel(roofed);
    expect(blocked.walkable[2]).toBe(0);
    expect(blocked.navGrid[2]).toBe(0);
  });

  it('uses low solid tops as ledges and keeps taller stacked obstacles blocked', () => {
    const baked = bakeLevel(makeLevel({
      colliders: [
        makeGround(1, 0, 0, 8, 8),
        makeBox(2, vec3(1, 0, 0), vec3(2, 3, 1)),
        makeBox(3, vec3(2, 0, 0), vec3(3, 0.5, 1)),
      ],
    }));
    expect(baked.walkable[1]).toBe(0);
    expect(baked.walkable[0]).toBe(1);
    expect(baked.walkable[2]).toBe(1);
    expect(cellToWorld({ x: 2, z: 0 }, baked.config).y).toBe(0.5);
  });

  it('does not invent walkable ground at the bounds minimum', () => {
    const config = makeLevel({ bounds: { min: vec3(0, -8, 0), max: vec3(2, 4, 2) } });
    const baked = bakeLevel(config);
    expect(Array.from(baked.walkable)).toEqual([0, 0, 0, 0]);
    expect(Number.isNaN(cellToWorld({ x: 0, z: 0 }, config).y)).toBe(true);
    expect(nearestWalkable(vec3(0.5, -8, 0.5), baked)).toBeUndefined();
    expect(findPath(vec3(0.5, -8, 0.5), vec3(1.5, -8, 1.5), baked)).toEqual([]);
  });
});

describe('January A* navigation', () => {
  it('returns exact endpoints and cell centers for a straight route', () => {
    const baked = bakeLevel(makeLevel({
      bounds: { min: vec3(), max: vec3(5, 4, 1) },
      colliders: [makeGround(1, 0, 0, 5, 1)],
    }));
    const start = vec3(0.2, 0, 0.5);
    const end = vec3(4.8, 0, 0.5);
    const navBefore = baked.navGrid.slice();
    const path = findPath(start, end, baked);
    expect(path).toEqual([start, vec3(1.5, 0, 0.5), vec3(2.5, 0, 0.5), vec3(3.5, 0, 0.5), end]);
    expect(findPath(start, end, baked)).toEqual(path);
    expect(baked.navGrid).toEqual(navBefore);
  });

  it('uses diagonal neighbors on an open grid', () => {
    const baked = bakeLevel(makeLevel({
      bounds: { min: vec3(), max: vec3(3, 4, 3) },
      colliders: [makeGround(1, 0, 0, 3, 3)],
    }));
    expect(findPath(vec3(0.2, 0, 0.2), vec3(2.8, 0, 2.8), baked)).toEqual([
      vec3(0.2, 0, 0.2), vec3(1.5, 0, 1.5), vec3(2.8, 0, 2.8),
    ]);
  });

  it('does not cut a blocked diagonal corner', () => {
    const baked = bakeLevel(makeLevel({
      bounds: { min: vec3(), max: vec3(4, 4, 4) },
      colliders: [
        makeGround(3, 0, 0, 4, 4),
        makeBox(1, vec3(2, 0, 1), vec3(3, 3, 2)),
        makeBox(2, vec3(1, 0, 2), vec3(2, 3, 3)),
      ],
    }));
    const path = findPath(vec3(1.5, 0, 1.5), vec3(2.5, 0, 2.5), baked);
    expect(path.length).toBeGreaterThan(2);
    expect(path[1]).not.toEqual(vec3(2.5, 0, 2.5));
    expect(path.every(point => baked.walkable[Math.floor(point.z) * 4 + Math.floor(point.x)] === 1)).toBe(true);
  });

  it('returns no path across disconnected regions or excessive height changes', () => {
    const wall = Array.from({ length: 5 }, (_, z) => makeBox(z + 1, vec3(2, 0, z), vec3(3, 3, z + 1)));
    const divided = bakeLevel(makeLevel({
      bounds: { min: vec3(), max: vec3(5, 4, 5) },
      colliders: [makeGround(10, 0, 0, 5, 5), ...wall],
    }));
    expect(findPath(vec3(0.5, 0, 0.5), vec3(4.5, 0, 0.5), divided)).toEqual([]);

    const raised = bakeLevel(makeLevel({
      bounds: { min: vec3(), max: vec3(4, 4, 1) },
      colliders: [makeGround(1, 0, 0, 4, 1), makeBox(2, vec3(2, 0, 0), vec3(3, 1, 1), 'platform')],
    }));
    expect(findPath(vec3(0.5, 0, 0.5), vec3(2.5, 1, 0.5), raised)).toEqual([]);
  });

  it('does not bridge a gap in solid ground', () => {
    const baked = bakeLevel(makeLevel({
      bounds: { min: vec3(0, -1, 0), max: vec3(5, 4, 1) },
      colliders: [
        makeBox(1, vec3(0, -1, 0), vec3(2, 0, 1)),
        makeBox(2, vec3(3, -1, 0), vec3(5, 0, 1)),
      ],
    }));
    expect(Array.from(baked.walkable)).toEqual([1, 1, 0, 1, 1]);
    expect(findPath(vec3(0.5, 0, 0.5), vec3(4.5, 0, 0.5), baked)).toEqual([]);
  });

  it('snaps invalid endpoints to the nearest walkable cell deterministically', () => {
    const baked = bakeLevel(makeLevel({
      colliders: [makeGround(2, 0, 0, 8, 8), makeBox(1, vec3(1, 0, 0), vec3(2, 3, 1))],
    }));
    expect(nearestWalkable(vec3(1.5, 0, 0.5), baked)).toEqual(vec3(0.5, 0, 0.5));
    expect(findPath(vec3(1.5, 0, 0.5), vec3(3.5, 0, 0.5), baked)[0]).toEqual(vec3(0.5, 0, 0.5));
  });
});

describe('January line of sight', () => {
  const wall = makeBox(1, vec3(2, 0, 0), vec3(2.2, 3, 1));

  it('rejects rays through an obstacle and accepts a clear segment', () => {
    expect(hasLineOfSight(vec3(1, 1, 0.5), vec3(3, 1, 0.5), [wall])).toBe(false);
    expect(hasLineOfSight(vec3(1, 1, 1.5), vec3(3, 1, 1.5), [wall])).toBe(true);
    expect(hasLineOfSight(vec3(2.1, 1, 0.5), vec3(2.1, 1, 0.5), [wall])).toBe(false);
  });

  it('conservatively accounts for body clearance near an obstacle', () => {
    const a = vec3(1, 1, 1.1);
    const b = vec3(3, 1, 1.1);
    expect(hasLineOfSight(a, b, [wall], 0)).toBe(true);
    expect(hasLineOfSight(a, b, [wall], 0.2)).toBe(false);
  });
});
