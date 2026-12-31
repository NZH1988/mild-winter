/**
 * W-152 · December 投影单位字段「名与值同单位」可执行断言。
 *
 * 覆盖：秒（timeLimitSeconds / cooldowns 单位秒）、帧（全部 *Frames + cooldownFramesRemaining）、
 * 像素坐标 / 像素每秒速度、千分比字段、boss 行为秒与冷却秒、hitPause 帧。
 * 同时钉住 W-152 §3.3：December 的 `*Frames` 出口统一走 `remainingFrames` 夹取（与另两引擎同形）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import { DecemberEnsoProvider, remainingFrames } from '../../src/enso/index.js';
import { PHYSICS_DT, vec3 } from '../../src/types.js';
import { testLevel } from '../fixtures.js';

const STEP = PHYSICS_DT;

/** player 在 (64,64)、敌人在正上方 24px、脚下有一堆金币。 */
const playableLevel = () => testLevel({
  spawnPoints: [
    { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
    { id: 'e', type: 'enemy', pos: vec3(64, 40, 32), enemyId: 'dummy' },
    { id: 'l', type: 'loot', pos: vec3(64, 64, 32), loot: { kind: 'gold', quantity: 3 } },
  ],
});

function setup(seed = 7, stepSeconds = STEP) {
  const engine = new GameEngine(playableLevel(), seed);
  const provider = new DecemberEnsoProvider(engine, { stepSeconds });
  return { engine, provider };
}

const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (acc, key) => (acc as Record<string, unknown> | undefined)?.[key],
    root,
  );

const playerOf = (engine: GameEngine) => engine.state.entities.find((entity) => entity.id === engine.state.playerId)!;
const enemyOf = (engine: GameEngine) => engine.state.entities.find((entity) => entity.type === 'enemy')!;

describe('W-152 · December 单位字段名实一致（已知输入 → 期望输出）', () => {
  it('level.timeLimitSeconds 是秒（设 120 → 投影 120）；frame 按整数步计数与 stepSeconds 折算', () => {
    // W-226 A-1：frame 改为整数逻辑步计数（不再从浮点 state.time 反推），
    // 这里用 fixedDt=0.5、stepSeconds=0.5 走 3 步得到 1.5s / frame=3。
    const engine = new GameEngine(playableLevel(), 7, { fixedDt: 0.5 });
    const provider = new DecemberEnsoProvider(engine, { stepSeconds: 0.5 });
    engine.state.timeLimit = 120;
    for (let i = 0; i < 3; i++) engine.step();
    const snap = provider.snapshot();
    expect(at(snap.state, 'level.timeLimitSeconds')).toBe(120);
    expect(snap.frame).toBe(3); // 3 步 × 0.5s / 0.5s = 3
    expect(engine.state.time).toBe(1.5); // state.time 由 frame × fixedDt 派生
  });

  it('player.position（像素）与 velocity（像素/秒）原样对应引擎物理量', () => {
    const { engine, provider } = setup();
    const player = playerOf(engine);
    player.pos = vec3(100, 50, 20);
    player.physics!.vel = vec3(60, 0, -30);
    const state = provider.snapshot().state;
    expect(at(state, 'player.position')).toEqual({ x: 100, y: 50, z: 20 });
    expect(at(state, 'player.velocity')).toEqual({ x: 60, y: 0, z: -30 });
  });

  it('player.feel.*Frames = 引擎帧数（12/5/8/4/3 → 同值）', () => {
    const { engine, provider } = setup();
    const player = playerOf(engine);
    const combat = player.combat!;
    player.physics!.coyoteFrames = 4;
    player.physics!.jumpBufferFrames = 3;
    combat.invulnTimer = 12;
    combat.stunTimer = 5;
    combat.guardStunTimer = 8;
    const state = provider.snapshot().state;
    expect(at(state, 'player.feel')).toMatchObject({
      invulnerableFrames: 12,
      stunFrames: 5,
      guardStunFrames: 8,
      coyoteFrames: 4,
      jumpBufferFrames: 3,
    });
  });

  it('statusEffects[].remainingFrames 是帧（duration 7 → remainingFrames 7）', () => {
    const { engine, provider } = setup();
    const player = playerOf(engine);
    player.combat!.statusEffects = [{ id: 'slow-1', type: 'slow', stacks: 1, duration: 7, tickRate: 0, sourceId: 2 }];
    const state = provider.snapshot().state;
    expect(at(state, 'player.statusEffects')).toEqual([{ type: 'slow', stacks: 1, remainingFrames: 7 }]);
  });

  it('player.cooldowns 是秒（2.5 秒 → 2.5）而 weapon.cooldownFramesRemaining 是帧（17 帧 → 17）', () => {
    const { engine, provider } = setup();
    const player = playerOf(engine);
    player.combat!.cooldowns = { dash: 2.5 };
    engine.equipWeapon(player.id, { fireInterval: 30, hitPause: 0 });
    player.weapon!.cooldownFrames = 17;
    const state = provider.snapshot().state;
    expect(at(state, 'player.cooldowns')).toEqual({ dash: 2.5 });
    expect(at(state, 'player.weapon.cooldownFramesRemaining')).toBe(17);
  });

  it('entities[].position / invulnerableFrames 与 boss 的 behaviorElapsedSeconds（秒）/cooldowns（秒）', () => {
    const { engine, provider } = setup();
    const enemy = enemyOf(engine);
    enemy.pos = vec3(10, 20, 30);
    enemy.combat!.invulnTimer = 6;
    enemy.meta['torchbearerBossState'] = {
      phase: 1,
      timelineIndex: 2,
      elapsedSeconds: 3.5,
      currentBehavior: null,
      cooldowns: { slam: 4 },
    };
    const state = provider.snapshot().state;
    const entity = (at(state, 'entities') as Array<Record<string, unknown>>).find((item) => item['id'] === enemy.id)!;
    expect(entity['position']).toEqual({ x: 10, y: 20, z: 30 });
    expect(entity['invulnerableFrames']).toBe(6);
    expect(entity['boss']).toMatchObject({ behaviorElapsedSeconds: 3.5, cooldowns: { slam: 4 } });
  });

  it('timing.hitPauseRemainingFrames（帧）与 player.attack.lifestealPercent（百分比）', () => {
    const { engine, provider } = setup();
    const player = playerOf(engine);
    engine.state.hitPause = { timer: 4, totalFrames: 6, intensity: 1, attackerId: 1, defenderId: 2 };
    player.combat!.lifestealPercent = 25;
    const state = provider.snapshot().state;
    expect(at(state, 'timing.hitPauseRemainingFrames')).toBe(4);
    expect(at(state, 'player.attack.lifestealPercent')).toBe(25);
  });

  it('W-152 §3.3：remainingFrames 夹取（与另两引擎同形），December *Frames 出口不再裸赋值', () => {
    expect(remainingFrames(17)).toBe(17);
    expect(remainingFrames(17.9)).toBe(17);
    expect(remainingFrames(-3)).toBe(0);
    expect(remainingFrames(Number.POSITIVE_INFINITY)).toBe(0);
    expect(remainingFrames(Number.NaN)).toBe(0);

    const { engine, provider } = setup();
    const player = playerOf(engine);
    engine.equipWeapon(player.id, { fireInterval: 30, hitPause: 0 });
    player.weapon!.cooldownFrames = 17.9;
    expect(at(provider.snapshot().state, 'player.weapon.cooldownFramesRemaining')).toBe(17);
  });
});
