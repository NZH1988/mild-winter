import { describe, expect, it } from 'vitest';
import { bakeLevel, decideTriggers, findPath, hasLOS, pointInside, triggerConditionMatches } from '../../src/level';
import { createEntity } from '../../src/engine/core';
import { vec3, type IsoTile, type LevelTrigger } from '../../src/types';
import { floorTile, input, testLevel } from '../fixtures';

function obstacleLevel(): IsoTile[] {
  const tiles = Array.from({ length: 25 }, floorTile);
  tiles[2] = { type: 'wall', height: 1 };
  tiles[7] = { type: 'wall', height: 1 };
  tiles[12] = { type: 'wall', height: 1 };
  tiles[17] = { type: 'wall', height: 1 };
  return tiles;
}

describe('导航与视线', () => {
  it('A* 绕开整面墙并抵达目标格中心', () => {
    const baked = bakeLevel(testLevel({ width: 5, height: 5, tiles: obstacleLevel() }));
    const path = findPath(baked, { x: 32, y: 32 }, { x: 288, y: 96 });
    expect(path.length).toBeGreaterThanOrEqual(6);
    expect(path.at(-1)).toEqual({ x: 288, y: 96 });
    expect(path.some(point => point.y > 96)).toBe(true);
    expect(path.every(point => baked.walkable[Math.floor(point.y / 64) * 5 + Math.floor(point.x / 64)] === 1)).toBe(true);
  });

  it('不穿越墙且不斜切墙角的相邻障碍', () => {
    const tiles = obstacleLevel();
    tiles[2] = { type: 'wall', height: 1 };
    tiles[6] = { type: 'wall', height: 1 };
    const baked = bakeLevel(testLevel({ width: 5, height: 5, tiles }));
    expect(hasLOS(baked, vec3(32, 64, 32), vec3(288, 64, 32))).toBe(false);
    expect(hasLOS(baked, vec3(96, 96, 32), vec3(160, 32, 32))).toBe(false);
    expect(findPath(baked, { x: 96, y: 32 }, { x: 160, y: 96 })).not.toEqual([{ x: 160, y: 96 }]);
  });

  it('不连通区域与不可走目标返回空路径', () => {
    const disconnected = Array.from({ length: 25 }, floorTile);
    for (let y = 0; y < 5; y++) disconnected[y * 5 + 2] = { type: 'wall', height: 1 };
    const baked = bakeLevel(testLevel({ width: 5, height: 5, tiles: disconnected }));
    const sealed = bakeLevel(testLevel({ width: 5, height: 5, tiles: disconnected }));
    expect(findPath(sealed, { x: 32, y: 32 }, { x: 288, y: 288 })).toEqual([]);
    expect(findPath(baked, { x: 32, y: 32 }, { x: 288, y: 64 })).toEqual([]);
  });
});

describe('纯函数触发器', () => {
  const trigger: LevelTrigger = {
    id: 'gate', bounds: { min: vec3(0, 0, 0), max: vec3(64, 64, 64) }, type: 'once',
    condition: { type: 'flag', flag: 'open', value: true }, actions: [], cooldown: 0,
  };

  it('enter/leave/press/flag 条件互不混淆', () => {
    const tagged = createEntity(1, { tags: ['player'] });
    expect(triggerConditionMatches({ type: 'enter', tags: ['player'] }, tagged, {}, input())).toBe(true);
    expect(triggerConditionMatches({ type: 'press', button: 'jump' }, tagged, {}, input({ jump: true }))).toBe(true);
    expect(triggerConditionMatches(trigger.condition, tagged, { open: true }, input())).toBe(true);
    expect(triggerConditionMatches(trigger.condition, tagged, { open: false }, input())).toBe(false);
  });

  it('enter 只触发进入边沿，leave 只触发离开边沿', () => {
    const entity = createEntity(1, { pos: vec3(32, 32, 32), tags: ['player'] });
    const bounds = trigger.bounds;
    const enter = { ...trigger, condition: { type: 'enter', tags: ['player'] } } as LevelTrigger;
    const leave = { ...trigger, condition: { type: 'leave', tags: ['player'] } } as LevelTrigger;
    const runtime: Record<string, { inside: boolean; fired: boolean; cooldown: number }> = { gate: { inside: false, fired: false, cooldown: 0 } };
    expect(decideTriggers([enter], entity, {}, input(), runtime)).toHaveLength(1);
    runtime.gate!.inside = true;
    expect(decideTriggers([enter], entity, {}, input(), runtime)).toHaveLength(0);
    expect(decideTriggers([leave], entity, {}, input(), runtime)).toHaveLength(0);
    entity.pos = vec3(128, 128, 32);
    expect(decideTriggers([leave], entity, {}, input(), runtime)).toHaveLength(1);
    expect(pointInside(entity.pos, bounds)).toBe(false);
  });
});
