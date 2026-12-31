import { describe, expect, it } from 'vitest';
import { bakeNavigationGrid, findPath, nearestWalkable, worldToNavigationCell } from '../index';
import type { LevelConfig, StaticCollider, Vec2 } from '../src/types';

function collider(id: string, min: Vec2, max: Vec2, overrides: Partial<StaticCollider> = {}): StaticCollider {
  return {
    id,
    aabb: { min, max },
    friction: 0.8,
    restitution: 0,
    oneWay: false,
    oneWayDir: 'up',
    surfaceType: 'ground',
    ...overrides,
  };
}

function makeLevel(overrides: Partial<LevelConfig> = {}): LevelConfig {
  return {
    id: 'navigation',
    name: 'Navigation',
    width: 640,
    height: 320,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [],
    staticColliders: [collider('ground', { x: 0, y: 280 }, { x: 640, y: 320 })],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 640, y: 320 } },
    cameraLerp: 0.1,
    music: 'bgm-test',
    ...overrides,
  };
}

describe('November A* navigation', () => {
  it('绕过可翻越墙体并返回确定性路径', () => {
    const level = makeLevel({
      staticColliders: [
        collider('ground', { x: 0, y: 280 }, { x: 640, y: 320 }),
        collider('wall', { x: 288, y: 200 }, { x: 352, y: 280 }, { surfaceType: 'wall' }),
      ],
    });
    const grid = bakeNavigationGrid(level);
    const path = findPath({ x: 80, y: 280 }, { x: 560, y: 280 }, grid);

    expect(path.length).toBeGreaterThan(10);
    expect(path[0]).toEqual({ x: 80, y: 280 });
    expect(path.at(-1)).toEqual({ x: 560, y: 280 });
    expect(path.some(point => point.y === 200)).toBe(true);
    expect(findPath({ x: 80, y: 280 }, { x: 560, y: 280 }, grid)).toEqual(path);
  });

  it('超过攀升能力时返回不可达而不是穿墙', () => {
    const level = makeLevel({
      staticColliders: [
        collider('ground', { x: 0, y: 280 }, { x: 640, y: 320 }),
        collider('wall', { x: 288, y: 200 }, { x: 352, y: 280 }, { surfaceType: 'wall' }),
      ],
    });
    const grid = bakeNavigationGrid(level);
    expect(findPath({ x: 80, y: 280 }, { x: 560, y: 280 }, grid, { maxRise: 10 })).toEqual([]);
  });

  it('按身体宽度排除过窄通道', () => {
    const level = makeLevel({
      staticColliders: [
        collider('ground', { x: 0, y: 280 }, { x: 640, y: 320 }),
        collider('left', { x: 200, y: 200 }, { x: 220, y: 280 }, { surfaceType: 'wall' }),
        collider('right', { x: 240, y: 200 }, { x: 260, y: 280 }, { surfaceType: 'wall' }),
      ],
    });
    const grid = bakeNavigationGrid(level, { cellSize: 10, agentHalfWidth: 12, agentHeight: 32 });
    expect(grid.nodes.some(node => node.pos.x === 230 && node.pos.y === 280)).toBe(false);
  });

  it('支持静态单向平台且不会把平台当作侧向障碍', () => {
    const level = makeLevel({
      staticColliders: [
        collider('ground', { x: 0, y: 280 }, { x: 640, y: 320 }),
        collider('platform', { x: 0, y: 200 }, { x: 640, y: 208 }, { oneWay: true }),
      ],
    });
    const grid = bakeNavigationGrid(level);
    expect(nearestWalkable({ x: 80, y: 200 }, grid)).toEqual({ x: 80, y: 200 });
    expect(findPath({ x: 80, y: 200 }, { x: 560, y: 200 }, grid).every(point => point.y === 200)).toBe(true);
  });

  it('可显式纳入移动平台当前位置进行导航烘焙', () => {
    const level = makeLevel({
      platforms: [{
        id: 'lift',
        aabb: { min: { x: 64, y: 180 }, max: { x: 256, y: 192 } },
        path: [{ x: 0, y: 0 }, { x: 0, y: -80 }],
        currentPos: { x: 32, y: -20 },
        speed: 60,
        loop: true,
        waitTime: 0,
      }],
    });
    expect(nearestWalkable({ x: 144, y: 172 }, bakeNavigationGrid(level))).toEqual({ x: 144, y: 280 });
    expect(nearestWalkable({ x: 144, y: 160 }, bakeNavigationGrid(level, { includePlatforms: true }))).toEqual({ x: 144, y: 160 });
  });

  it('没有碰撞体时不会虚构地面', () => {
    const grid = bakeNavigationGrid(makeLevel({ staticColliders: [] }));
    expect(grid.nodes).toHaveLength(0);
    expect(findPath({ x: 80, y: 280 }, { x: 560, y: 280 }, grid)).toEqual([]);
  });

  it('世界坐标转换与最近可行点保持稳定', () => {
    const grid = bakeNavigationGrid(makeLevel());
    expect(worldToNavigationCell({ x: 47, y: 281 }, grid)).toEqual({ x: 1, y: 8 });
    expect(nearestWalkable({ x: 47, y: 281 }, grid)).toEqual({ x: 48, y: 280 });
    expect(nearestWalkable({ x: Number.NaN, y: 0 }, grid)).toBeUndefined();
  });

  it('非法参数与远离导航面的端点返回空路径', () => {
    const grid = bakeNavigationGrid(makeLevel());
    expect(findPath({ x: 80, y: 280 }, { x: 560, y: 280 }, grid, { maxDrop: -1 })).toEqual([]);
    expect(findPath({ x: 80, y: 280 }, { x: 80, y: 20 }, grid)).toEqual([]);
    expect(() => bakeNavigationGrid(makeLevel(), { cellSize: 0 })).toThrow(RangeError);
  });
});
