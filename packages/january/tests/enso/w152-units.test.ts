/**
 * W-152 · January 投影单位字段「名与值同单位」可执行断言。
 *
 * 覆盖：3D 坐标/速度、弧度（facingRadians / aim 两个视角弧度）、全部 *Frames、
 * 技能冷却（帧）、武器 *FramesRemaining（帧）、AI 距离米 / 计时器帧、hitPause 帧与总帧。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';
import { chase, attack, idle } from '../../src/ai/index.js';
import { createWeaponState } from '../../src/combat/index.js';
import { createJanuaryEnsoProvider } from '../../src/enso/index.js';
import type { LevelConfig } from '../../src/types.js';

const DT = 1 / 60;

function makeLevel(spawnPoints: LevelConfig['spawnPoints']): LevelConfig {
  return {
    id: 1,
    name: 'enso',
    seed: 1,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 12, z: 40 } },
    navCellSize: 1,
    gravity: 20,
    timeLimit: 600,
    spawnPoints,
    colliders: [
      { id: 1, kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 0.5, z: 40 } },
    ],
    triggers: [],
    ambientColor: [0.2, 0.2, 0.2, 1],
    fogColor: [0.1, 0.1, 0.1, 1],
    fogNear: 1,
    fogFar: 200,
  } as unknown as LevelConfig;
}

const PLAYER = { id: 'p', type: 'player' as const, pos: { x: 10, y: 1, z: 10 } };
const enemyAt = (id: string, x: number) => ({ id, type: 'enemy' as const, enemyId: 'grunt', pos: { x, y: 1, z: 10 } });

function buildEngine(spawns: LevelConfig['spawnPoints'] = [PLAYER], seed = 7): GameEngine {
  return new GameEngine(makeLevel(spawns), {
    seed,
    fixedDt: DT,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  } as never);
}

const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (acc, key) => (acc as Record<string, unknown> | undefined)?.[key],
    root,
  );

describe('W-152 · January 单位字段名实一致（已知输入 → 期望输出）', () => {
  it('snapshot().frame 是引擎逻辑帧号（帧设 7 → 投影 7）', () => {
    const engine = buildEngine();
    engine.state.frame = 7;
    expect(createJanuaryEnsoProvider(engine).snapshot().frame).toBe(7);
  });

  it('player.position / velocity 是三维游戏单位原值；facingRadians 是弧度（1.234 → 1.23）', () => {
    const engine = buildEngine();
    const player = engine.player!;
    player.pos = { x: 3, y: 4, z: 5 };
    player.physics!.vel = { x: 2, y: 0, z: -1 };
    player.facing = 1.234;
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.position')).toEqual({ x: 3, y: 4, z: 5 });
    expect(at(state, 'player.velocity')).toEqual({ x: 2, y: 0, z: -1 });
    expect(at(state, 'player.facingRadians')).toBe(1.23);
  });

  it('aim：rayOrigin / rayDirection 为向量原值，viewYawRadians / viewPitchRadians 为弧度', () => {
    const engine = buildEngine();
    const camera = engine.state.camera;
    camera.yaw = 0.5;
    camera.pitch = 0.25;
    camera.aimOrigin = { x: 10, y: 2, z: 10 };
    camera.aimDirection = { x: 0, y: 0, z: 1 };
    camera.firstPerson = true;
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.aim')).toMatchObject({
      rayOrigin: { x: 10, y: 2, z: 10 },
      rayDirection: { x: 0, y: 0, z: 1 },
      viewYawRadians: 0.5,
      viewPitchRadians: 0.25,
      eyeMode: 'first-person',
    });
  });

  it('player.feel.*Frames = 引擎帧数（4/3/5/12/2 → 同值）', () => {
    const engine = buildEngine();
    const player = engine.player!;
    player.physics!.coyoteFrames = 4;
    player.physics!.jumpBufferFrames = 3;
    player.physics!.controlLockFrames = 2;
    player.combat!.stunTimer = 5;
    player.combat!.invulnTimer = 12;
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.feel')).toMatchObject({
      coyoteFrames: 4,
      jumpBufferFrames: 3,
      stunFrames: 5,
      invulnerableFrames: 12,
      controlLockFrames: 2,
    });
  });

  it('player.cooldowns（帧）与 weapon 的 reloadFramesRemaining / cooldownFramesRemaining（帧）', () => {
    const engine = buildEngine();
    const player = engine.player!;
    player.combat!.cooldowns = { dash: 7, parry: 3 };
    player.weapon = createWeaponState();
    player.weapon.cooldown = 17;
    player.weapon.reloadTimer = 9;
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    expect(at(state, 'player.cooldowns')).toEqual({ dash: 7, parry: 3 });
    expect(at(state, 'player.weapon')).toMatchObject({
      reloading: true,
      reloadFramesRemaining: 9,
      cooldownFramesRemaining: 17,
    });
  });

  it('entities[]：position / facingRadians / *Frames / AI 距离（米）与 timers（帧）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e1', 15)]);
    const enemy = engine.state.entities.find((entity) => entity.type === 'enemy')!;
    enemy.pos = { x: 15, y: 1, z: 12 };
    enemy.facing = 0.789;
    enemy.combat!.invulnTimer = 6;
    enemy.combat!.stunTimer = 4;
    enemy.ai = {
      home: { x: 15, y: 1, z: 12 },
      patrolPoints: [],
      patrolIndex: 0,
      aggroRange: 12,
      attackRange: 3,
      fleeThreshold: 20,
      timers: { attack: 5 },
    };
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    const entity = (at(state, 'entities') as Array<Record<string, unknown>>).find((item) => item['id'] === enemy.id)!;
    expect(entity['position']).toEqual({ x: 15, y: 1, z: 12 });
    expect(entity['facingRadians']).toBe(0.79);
    expect(entity['invulnerableFrames']).toBe(6);
    expect(entity['stunFrames']).toBe(4);
    expect(entity['ai']).toMatchObject({
      aggroRangeMeters: 12,
      attackRangeMeters: 3,
      timers: { attack: 5 },
    });
  });

  it('timing：hitPauseRemainingFrames=4 / hitPauseTotalFrames=6（帧）', () => {
    const engine = buildEngine();
    engine.state.hitPause = { timer: 4, totalFrames: 6, intensity: 1, attackerId: 0, defenderId: 1 };
    const state = createJanuaryEnsoProvider(engine).snapshot().state;
    expect(at(state, 'timing')).toMatchObject({
      hitPauseRemainingFrames: 4,
      hitPauseTotalFrames: 6,
    });
  });
});
