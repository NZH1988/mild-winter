/**
 * W-152 · November 投影单位字段「名与值同单位」可执行断言。
 *
 * 每条：已知输入 → 期望输出（字段名声明什么单位，值就必须是那个单位）。
 * 覆盖：像素尺寸/坐标、像素每帧速度、全部 *Frames、冷却表（帧）、AI 计时器（帧）、playTimeFrames。
 */

import { describe, expect, it } from 'vitest';
import { createNovemberEnsoProvider } from '../../src/enso/index.js';
import { GameEngine } from '../../src/engine/core.js';
import type { LevelConfig } from '../../src/types.js';

const DT = 1 / 60;

function makeLevel(spawnPoints: LevelConfig['spawnPoints']): LevelConfig {
  return {
    id: 'enso',
    name: 'enso',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints,
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

const PLAYER = { id: 'player', pos: { x: 300, y: 100 }, type: 'player' as const };
const enemyAt = (id: string, x: number) => ({ id, pos: { x, y: 100 }, type: 'enemy' as const, enemyId: 'grunt' });

function buildEngine(spawns: LevelConfig['spawnPoints'] = [PLAYER], seed = 7): GameEngine {
  return new GameEngine({ level: makeLevel(spawns), seed });
}

function playerOf(engine: GameEngine) {
  return [...engine.state.entities.values()].find((entity) => entity.type === 'player')!;
}

const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (acc, key) => (acc as Record<string, unknown> | undefined)?.[key],
    root,
  );

describe('W-152 · November 单位字段名实一致（已知输入 → 期望输出）', () => {
  it('level.widthPx / heightPx 是像素（关卡设 2000×600 → 投影 2000/600）', () => {
    const engine = buildEngine();
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    expect(at(state, 'level.widthPx')).toBe(2000);
    expect(at(state, 'level.heightPx')).toBe(600);
  });

  it('player.position（像素）与 velocity（像素/帧）原样对应引擎物理量', () => {
    const engine = buildEngine();
    const player = playerOf(engine);
    player.physics.pos = { x: 123, y: 45 };
    player.physics.vel = { x: 3, y: -2 };
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.position')).toEqual({ x: 123, y: 45 });
    expect(at(state, 'player.velocity')).toEqual({ x: 3, y: -2 });
  });

  it('player.feel.*Frames 逐项 = 引擎帧数（帧设 4/3/12/6/5/7/8/9/10/11 → 投影同值）', () => {
    const engine = buildEngine();
    const player = playerOf(engine);
    const combat = player.combat!;
    player.physics.coyoteFrames = 4;
    player.physics.jumpBufferFrames = 3;
    combat.invincFrames = 12;
    combat.armorFrames = 6;
    combat.hitstunFrames = 5;
    combat.hitstopFrames = 7;
    combat.guardStunFrames = 8;
    combat.parryWindowFrames = 9;
    combat.counterWindowFrames = 10;
    combat.parryFailFrames = 11;
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.feel')).toMatchObject({
      coyoteFrames: 4,
      jumpBufferFrames: 3,
      invulnerableFrames: 12,
      armorFrames: 6,
      hitstunFrames: 5,
      hitstopFrames: 7,
      guardStunFrames: 8,
      parryWindowFrames: 9,
      counterWindowFrames: 10,
      parryFailFrames: 11,
    });
  });

  it('player.cooldowns（技能冷却帧）与 weapon 的 *FramesRemaining（帧）', () => {
    const engine = buildEngine();
    const player = playerOf(engine);
    player.combat!.cooldowns = { 'skill-b': 5, 'skill-a': 17 };
    engine.equipWeapon('player');
    player.weapon!.cooldownFrames = 17;
    player.weapon!.reloadFramesRemaining = 9;
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.cooldowns')).toEqual({ 'skill-a': 17, 'skill-b': 5 });
    expect(Object.keys(at(state, 'player.cooldowns') as object)).toEqual(['skill-a', 'skill-b']);
    expect(at(state, 'player.weapon.cooldownFramesRemaining')).toBe(17);
    expect(at(state, 'player.weapon.reloadFramesRemaining')).toBe(9);
  });

  it('entities[] 的 position / velocity / *Frames 与 AI（aggroRangePx / loseRangePx / lastSeenFrame / timers 帧）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 400)]);
    const enemy = [...engine.state.entities.values()].find((entity) => entity.type === 'enemy')!;
    enemy.physics.pos = { x: 412, y: 68 };
    enemy.physics.vel = { x: 1.5, y: 0 };
    enemy.combat!.invincFrames = 3;
    enemy.combat!.hitstunFrames = 4;
    enemy.ai!.aggroRange = 123;
    enemy.ai!.loseRange = 456;
    enemy.ai!.lastSeenFrame = 77;
    enemy.ai!.timers = { attackCooldown: 11 };
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    const entity = (at(state, 'entities') as Array<Record<string, unknown>>).find((item) => item['id'] === enemy.id)!;
    expect(entity['position']).toEqual({ x: 412, y: 68 });
    expect(entity['velocity']).toEqual({ x: 1.5, y: 0 });
    expect(entity['invulnerableFrames']).toBe(3);
    expect(entity['hitstunFrames']).toBe(4);
    expect(entity['ai']).toMatchObject({
      aggroRangePx: 123,
      loseRangePx: 456,
      lastSeenFrame: 77,
      timers: { attackCooldown: 11 },
    });
  });

  it('timing.hitPauseRemainingFrames / progress.playTimeFrames 是帧（4 / 123 → 同值）', () => {
    const engine = buildEngine();
    (engine as unknown as { hitPause: unknown }).hitPause = {
      active: true, timer: 4, totalFrames: 6, intensity: 1, attackerId: 'player', defenderId: 'e-1',
    };
    engine.state.stats.playTime = 123;
    const state = createNovemberEnsoProvider(engine).snapshot().state;
    expect(at(state, 'timing.hitPauseRemainingFrames')).toBe(4);
    expect(at(state, 'progress.playTimeFrames')).toBe(123);
  });

  it('snapshot().frame 是引擎逻辑帧号（帧设 9 → 投影 9）', () => {
    const engine = buildEngine();
    engine.state.frame = 9;
    expect(createNovemberEnsoProvider(engine).snapshot().frame).toBe(9);
  });
});
