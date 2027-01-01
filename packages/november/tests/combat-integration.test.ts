/** 战斗集成测试：两个相向实体 step N 帧，断言攻击盒命中触发伤害/击退/硬直 */

import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/core';
import type { LevelConfig } from '../src/types';
import { PHYSICS_DT } from '../src/physics';

function makeTestLevel(): LevelConfig {
  return {
    id: 1,
    name: 'Combat Test',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p1', pos: { x: 400, y: 300 }, type: 'player' },
      { id: 'e1', pos: { x: 600, y: 300 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [
      {
        id: 'ground',
        aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
        friction: 0.8,
        restitution: 0,
        oneWay: false,
        oneWayDir: 'up',
        surfaceType: 'ground',
      },
    ],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-test',
  };
}

describe('November 引擎（Nov.）- 战斗集成测试', () => {
  it('引擎 update 循环能连续跑 100 帧无异常', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    for (let i = 0; i < 100; i++) {
      engine.update(1 / 60);
    }
    expect(engine.state.frame).toBeGreaterThan(0);
    // 玩家应该因重力下落并落地
    const player = engine.state.entities.get('player');
    expect(player).toBeDefined();
    expect(player!.physics.pos.y).toBeGreaterThan(300); // 下落了
  });

  it('玩家攻击动画帧推进后能产生攻击盒', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;

    // 切到攻击动画
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1; // 第 2 帧有攻击盒
    player.anim.frameTime = 0;

    // 把敌人放到攻击范围内
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    enemy.physics.pos = { x: player.physics.pos.x + 30, y: player.physics.pos.y };

    // 跑几帧让战斗判定生效
    const enemyHpBefore = enemy.combat!.hp;
    for (let i = 0; i < 10; i++) {
      engine.update(1 / 60);
    }

    const enemyAfter = engine.state.entities.get(enemy.id);
    // 敌人应该受到伤害（hp 减少）或至少有 hitstun
    if (enemyAfter?.combat) {
      expect(
        enemyAfter.combat.hp < enemyHpBefore ||
        enemyAfter.combat.hitstunFrames > 0 ||
        enemyAfter.combat.lastHitBy === 'player'
      ).toBe(true);
    }
  });

  it('detectCombatCollisions 在攻击帧能检测到命中', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;

    // 玩家攻击帧（第 2 帧有 light 攻击盒，offset x:20, size x:30 → 范围 [pos.x-10, pos.x+50]）
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.facing = 1;
    player.physics.pos = { x: 500, y: 400 };

    // 敌人放在攻击范围内（body hurtbox offset y:-10, size 20x35）
    enemy.physics.pos = { x: 530, y: 400 };
    enemy.anim.current = 'idle';
    enemy.anim.frameIndex = 0;

    // 直接调用私有方法不可行，改为跑 update 触发 resolveCombat
    // 先手动推进到战斗判定：跑 1 帧
    engine.update(1 / 60);

    // 验证敌人受伤或进入硬直
    const enemyAfter = engine.state.entities.get(enemy.id)!;
    expect(enemyAfter.combat!.hp).toBeLessThan(enemyAfter.combat!.maxHp);
  });

  it('确定性：同 seed 同输入 → 同末态', () => {
    const level = makeTestLevel();
    const e1 = new GameEngine({ level, seed: 12345 });
    const e2 = new GameEngine({ level, seed: 12345 });

    for (let i = 0; i < 60; i++) {
      e1.update(1 / 60);
      e2.update(1 / 60);
    }

    const p1 = e1.state.entities.get('player')!;
    const p2 = e2.state.entities.get('player')!;
    expect(p1.physics.pos.x).toBe(p2.physics.pos.x);
    expect(p1.physics.pos.y).toBe(p2.physics.pos.y);
    expect(p1.physics.vel.x).toBe(p2.physics.vel.x);
    expect(p1.physics.vel.y).toBe(p2.physics.vel.y);
  });

  it('同一攻击实例对同一目标只结算一次', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    delete enemy.ai;
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.anim.frameTime = 0;
    player.facing = 1;

    for (let i = 0; i < 24; i++) {
      player.physics.pos = { x: 500, y: 400 };
      player.physics.vel = { x: 0, y: 0 };
      player.physics.grounded = true;
      enemy.physics.pos = { x: 530, y: 400 };
      enemy.physics.vel = { x: 0, y: 0 };
      enemy.anim.current = 'idle';
      enemy.anim.frameIndex = 0;
      enemy.combat!.invincFrames = 0;
      engine.update(PHYSICS_DT);
    }

    const enemyAfter = engine.state.entities.get(enemy.id)!;
    expect(enemyAfter.combat!.comboCount).toBe(1);
    expect(engine.state.stats.damageDealt).toBeGreaterThan(0);
  });

  it('无敌帧期间攻击盒命中不会造成伤害', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    delete enemy.ai;
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.facing = 1;

    for (let i = 0; i < 8; i++) {
      player.physics.pos = { x: 500, y: 400 };
      enemy.physics.pos = { x: 530, y: 400 };
      enemy.combat!.invincFrames = 60;
      engine.update(PHYSICS_DT);
    }

    const enemyAfter = engine.state.entities.get(enemy.id)!;
    expect(enemyAfter.combat!.hp).toBe(enemyAfter.combat!.maxHp);
    expect(enemyAfter.combat!.comboCount).toBe(0);
  });

  it('非循环动作结束后回到地面待机并清空动作状态', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    delete enemy.ai;
    player.physics.pos = { x: 400, y: 496 };
    player.physics.prevPos = { x: 400, y: 496 };
    player.physics.grounded = true;
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 3;
    player.anim.frameTime = 4 / 60;
    player.anim.eventsFired.add('old-event');
    player.anim.hitTargets.add('old-target');

    engine.update(PHYSICS_DT);

    const playerAfter = engine.state.entities.get('player')!;
    expect(playerAfter.anim.current).toBe('idle');
    expect(playerAfter.anim.eventsFired.size).toBe(0);
    expect(playerAfter.anim.hitTargets.size).toBe(0);
  });

  it('切换攻击动作会清空上一动作的事件与命中记录', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    player.physics.grounded = true;
    player.anim.eventsFired.add('old-event');
    player.anim.hitTargets.add('old-target');
    engine.injectInput({
      frame: 0,
      buttons: { attack: { pressed: true, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const playerAfter = engine.state.entities.get('player')!;
    expect(playerAfter.anim.current).toBe('attack-light-1');
    expect(playerAfter.anim.eventsFired.size).toBe(0);
    expect(playerAfter.anim.hitTargets.size).toBe(0);
  });

  it('动画无敌事件会写入并在生命周期中递减', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    player.anim.current = 'dash';
    player.anim.frameIndex = 0;
    player.anim.frameTime = 0;

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get('player')!.combat!.invincFrames).toBe(29);
  });

  it('同一固定步内多个攻击者的命中不会被首个无敌帧吞掉', () => {
    const level = makeTestLevel();
    level.spawnPoints.push({ id: 'e2', pos: { x: 470, y: 496 }, type: 'enemy', enemyId: 'slime' });
    const engine = new GameEngine({ level, seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemies = Array.from(engine.state.entities.values()).filter(entity => entity.type === 'enemy');
    player.physics.pos = { x: 500, y: 496 };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    player.combat!.invincFrames = 0;

    for (const [index, enemy] of enemies.entries()) {
      delete enemy.ai;
      enemy.physics.pos = { x: index === 0 ? 530 : 470, y: 496 };
      enemy.physics.vel = { x: 0, y: 0 };
      enemy.physics.grounded = true;
      enemy.anim.current = 'attack-light-1';
      enemy.anim.frameIndex = 1;
      enemy.anim.frameTime = 0;
      enemy.facing = index === 0 ? -1 : 1;
    }

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get('player')!.combat!.comboCount).toBe(2);
    expect(engine.state.entities.get('player')!.combat!.hp).toBeLessThan(100);
  });

  it('同帧先受击会清空格挡，后续攻击不能借旧格挡状态减伤', () => {
    const level = makeTestLevel();
    level.spawnPoints.push({ id: 'e2', pos: { x: 470, y: 496 }, type: 'enemy', enemyId: 'slime' });
    const engine = new GameEngine({ level, seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemies = Array.from(engine.state.entities.values()).filter(entity => entity.type === 'enemy');
    player.physics.pos = { x: 500, y: 496 };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    player.facing = 1;
    for (const [index, enemy] of enemies.entries()) {
      delete enemy.ai;
      enemy.physics.pos = { x: index === 0 ? 470 : 530, y: 496 };
      enemy.physics.vel = { x: 0, y: 0 };
      enemy.physics.grounded = true;
      enemy.anim.current = 'attack-light-1';
      enemy.anim.frameIndex = 1;
      enemy.anim.frameTime = 0;
      enemy.facing = index === 0 ? 1 : -1;
    }
    engine.injectInput({
      frame: 0,
      buttons: { guard: { pressed: false, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const hurt = engine.state.entities.get('player')!;
    expect(hurt.combat!.comboCount).toBe(2);
    expect(hurt.combat!.hp).toBeLessThan(99);
    expect(hurt.combat!.guarding).toBe(false);
    expect(hurt.data.blocking).toBe(false);
  });

  it('近战过滤同时尊重双向掩码与碰撞组', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.facing = 1;
    player.physics.pos = { x: 500, y: 400 };
    enemy.physics.pos = { x: 530, y: 400 };
    enemy.physics.collisionFilter = { category: 0x0002, mask: 0, group: 0 };

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get(enemy.id)!.combat!.hp).toBe(enemy.combat!.maxHp);
  });

  it('受击最后一帧先触发无敌结束事件再退出动作', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    enemy.physics.pos = { x: 600, y: 496 };
    enemy.physics.prevPos = { x: 600, y: 496 };
    enemy.physics.grounded = true;
    enemy.anim.current = 'hurt';
    enemy.anim.frameIndex = 2;
    enemy.anim.frameTime = 0;
    enemy.combat!.hitstunFrames = 0;
    enemy.combat!.invincFrames = 5;

    engine.update(PHYSICS_DT);

    const enemyAfter = engine.state.entities.get(enemy.id)!;
    expect(enemyAfter.combat!.invincFrames).toBe(0);
    expect(enemyAfter.anim.current).toBe('idle');
  });

  it('跳跃循环动画着地后进入落地动作', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    player.physics.pos = { x: 400, y: 496 };
    player.physics.prevPos = { x: 400, y: 496 };
    player.physics.grounded = true;
    player.anim.current = 'jump-fall';

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get('player')!.anim.current).toBe('jump-land');
  });

  it('输入取消受击末帧动作前先触发无敌结束事件', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    player.physics.pos = { x: 400, y: 496 };
    player.physics.prevPos = { x: 400, y: 496 };
    player.physics.grounded = true;
    player.anim.current = 'hurt';
    player.anim.frameIndex = 2;
    player.anim.frameTime = 0;
    player.combat!.hitstunFrames = 0;
    player.combat!.invincFrames = 30;

    engine.injectInput({
      frame: 0,
      buttons: { attack: { pressed: true, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });
    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get('player')!.anim.current).toBe('attack-light-1');
    expect(engine.state.entities.get('player')!.combat!.invincFrames).toBe(0);
  });

  it('同类型近战遵循碰撞过滤并可互相伤害', () => {
    const level = makeTestLevel();
    level.spawnPoints.push({ id: 'e2', pos: { x: 530, y: 496 }, type: 'enemy', enemyId: 'slime' });
    const engine = new GameEngine({ level, seed: 42 });
    const enemies = Array.from(engine.state.entities.values()).filter(entity => entity.type === 'enemy');
    const attacker = enemies[0]!;
    const defender = enemies[1]!;
    for (const enemy of enemies) {
      delete enemy.ai;
      enemy.physics.collisionFilter = { category: 0x0002, mask: 0xFFFF, group: 0 };
      enemy.physics.pos = { x: enemy === attacker ? 500 : 530, y: 496 };
      enemy.physics.prevPos = { ...enemy.physics.pos };
      enemy.physics.grounded = true;
    }
    attacker.anim.current = 'attack-light-1';
    attacker.anim.frameIndex = 1;
    attacker.facing = 1;

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get(defender.id)!.combat!.hp).toBeLessThan(defender.combat!.maxHp);
    expect(engine.state.entities.get(defender.id)!.combat!.comboCount).toBe(1);
  });

  it('面向攻击方向防御时只受削减伤害并消耗削韧', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    player.physics.pos = { x: 500, y: 496 };
    player.physics.prevPos = { ...player.physics.pos };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    player.facing = 1;
    player.combat!.guard = 50;
    enemy.physics.pos = { x: 530, y: 496 };
    enemy.physics.prevPos = { ...enemy.physics.pos };
    enemy.physics.vel = { x: 0, y: 0 };
    enemy.physics.grounded = true;
    enemy.anim.current = 'attack-light-1';
    enemy.anim.frameIndex = 1;
    enemy.anim.frameTime = 0;
    enemy.facing = -1;
    engine.injectInput({
      frame: 0,
      buttons: { guard: { pressed: false, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const guarded = engine.state.entities.get('player')!;
    expect(guarded.combat!.hp).toBe(99);
    expect(guarded.combat!.guard).toBeLessThan(50);
    expect(guarded.combat!.guardStunFrames).toBeGreaterThan(0);
    expect(guarded.combat!.comboCount).toBe(0);
    expect(guarded.anim.current).not.toBe('hurt');
  });

  it('背向攻击方向防御不生效，仍按完整伤害受击', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    player.physics.pos = { x: 500, y: 496 };
    player.physics.prevPos = { ...player.physics.pos };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    player.facing = -1;
    enemy.physics.pos = { x: 530, y: 496 };
    enemy.physics.prevPos = { ...enemy.physics.pos };
    enemy.physics.vel = { x: 0, y: 0 };
    enemy.physics.grounded = true;
    enemy.anim.current = 'attack-light-1';
    enemy.anim.frameIndex = 1;
    enemy.anim.frameTime = 0;
    enemy.facing = -1;
    engine.injectInput({
      frame: 0,
      buttons: { guard: { pressed: false, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const hurt = engine.state.entities.get('player')!;
    expect(hurt.combat!.hp).toBeLessThan(99);
    expect(hurt.combat!.comboCount).toBe(1);
    expect(hurt.anim.current).toBe('hurt');
  });

  it('W-149：攻击者 facing = -1 时击退方向按 -1 向左（非默认值，不兜底成 +1）', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    player.physics.pos = { x: 500, y: 496 };
    player.physics.prevPos = { ...player.physics.pos };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    player.facing = 1;
    enemy.physics.pos = { x: 530, y: 496 };
    enemy.physics.prevPos = { ...enemy.physics.pos };
    enemy.physics.vel = { x: 0, y: 0 };
    enemy.physics.grounded = true;
    enemy.anim.current = 'attack-light-1';
    enemy.anim.frameIndex = 1;
    enemy.anim.frameTime = 0;
    enemy.facing = -1;

    engine.update(PHYSICS_DT);

    const hurt = engine.state.entities.get('player')!;
    expect(hurt.combat!.hp).toBeLessThan(100);
    expect(hurt.physics.vel.x).toBeLessThan(0);
  });

  it.each(['hitstun', 'hitstop', 'freeze', 'stun'] as const)('%s 控制锁定会清空格挡状态', effect => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    player.combat!.guarding = true;
    player.data.blocking = true;
    if (effect === 'hitstun') player.combat!.hitstunFrames = 5;
    if (effect === 'hitstop') player.combat!.hitstopFrames = 5;
    if (effect === 'freeze' || effect === 'stun') {
      player.combat!.statusEffects.push({ id: effect, type: effect, stacks: 1, duration: 10, sourceId: 'enemy' });
    }
    engine.injectInput({
      frame: 0,
      buttons: { guard: { pressed: false, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const controlled = engine.state.entities.get('player')!;
    expect(controlled.combat!.guarding).toBe(false);
    expect(controlled.data.blocking).toBe(false);
  });

  it('动画定义的速度在进入动作时写入动画状态', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    engine.registerAnimation('slow-skill', {
      name: 'slow-skill', speed: 0.5, loop: true, events: {},
      frames: [{ duration: 1 / 60, hitboxes: [], hurtboxes: [], pushboxes: [], events: [], cancelable: false }],
    });
    const player = engine.state.entities.get('player')!;
    player.physics.grounded = true;
    player.data.skills = { skill1: { animation: 'slow-skill' } };
    engine.injectInput({
      frame: 0,
      buttons: { skill1: { pressed: true, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const animated = engine.state.entities.get('player')!;
    expect(animated.anim.current).toBe('slow-skill');
    expect(animated.anim.speed).toBe(0.5);
    expect(animated.anim.frameTime).toBeCloseTo(PHYSICS_DT * 0.5);
    expect(animated.anim.frameIndex).toBe(0);
  });

  it('零击中停顿的格挡命中不会制造全局停顿', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    engine.registerAnimation('zero-pause-attack', {
      name: 'zero-pause-attack', speed: 1, loop: false, events: {},
      frames: [{
        duration: 1,
        hitboxes: [{
          id: 'zero-pause', shape: 'aabb', offset: { x: 20, y: -10 }, size: { x: 45, y: 20 },
          damage: 10, knockback: { x: 30, y: -5 }, hitstun: 4, hitpause: 0, properties: [],
        }],
        hurtboxes: [], pushboxes: [], events: [], cancelable: false,
      }],
    });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    for (const [entity, x] of [[player, 500], [enemy, 480]] as const) {
      entity.physics.pos = { x, y: 496 };
      entity.physics.prevPos = { x, y: 496 };
      entity.physics.vel = { x: 0, y: 0 };
      entity.physics.grounded = true;
    }
    player.facing = -1;
    player.combat!.guard = 50;
    enemy.anim.current = 'zero-pause-attack';
    enemy.anim.frameIndex = 0;
    enemy.anim.frameTime = 0;
    enemy.facing = -1;
    engine.injectInput({
      frame: 0,
      buttons: { guard: { pressed: false, released: false, held: true, heldFrames: 1 } } as any,
      stick: { x: 0, y: 0 },
    });

    engine.update(PHYSICS_DT);

    const guarded = engine.state.entities.get('player')!;
    expect(guarded.combat!.hp).toBe(99);
    expect(guarded.combat!.guard).toBeLessThan(50);
    expect(engine.isHitPauseActive()).toBe(false);
  });

  it('玩家死亡后 active 变 false', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;

    // 直接把 hp 打到 0
    player.combat!.hp = 0;

    // 跑几帧让生命周期清理生效
    for (let i = 0; i < 5; i++) {
      engine.update(1 / 60);
    }

    const playerAfter = engine.state.entities.get('player')!;
    expect(playerAfter.active).toBe(false);
  });

  it('无横向输入时待机与完整跳跃始终保持玩家朝向', () => {
    const engine = new GameEngine({ level: makeTestLevel(), seed: 42 });
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    player.facing = 1;
    player.physics.pos = { x: 400, y: 496 };
    player.physics.prevPos = { x: 400, y: 496 };
    player.physics.vel = { x: 0, y: 0 };
    player.physics.grounded = true;
    const states = new Set<string>();

    for (let frame = 0; frame < 90; frame++) {
      if (frame === 0) {
        engine.injectInput({
          frame: 0,
          buttons: { jump: { pressed: true, released: false, held: true, heldFrames: 1 } } as any,
          stick: { x: 0, y: 0 },
        });
      }
      engine.update(PHYSICS_DT);
      expect(engine.state.entities.get('player')!.facing).toBe(1);
      states.add(engine.state.entities.get('player')!.anim.current);
    }

    expect([...states]).toEqual(expect.arrayContaining(['idle', 'jump-start', 'jump-rise', 'jump-fall', 'jump-land']));
  });
});
