import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { castHitscan } from '../src/combat/shooting';
import { PHYSICS_DT } from '../src/physics';
import { createWeaponState, DEFAULT_WEAPON, NOV_ENGINE_VERSION } from '../src/types';
import type { Hurtbox, InputFrame, LevelConfig, Vec2 } from '../src/types';
import { payloadOf, withPayload } from './envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function makeLevel(withEnemy = true): LevelConfig {
  return {
    id: 'shooting',
    name: 'Shooting',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 400, y: 496 }, type: 'player' },
      ...(withEnemy ? [{ id: 'e', pos: { x: 650, y: 496 }, type: 'enemy' as const, enemyId: 'slime' }] : []),
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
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
    music: 'bgm-shooting',
  };
}

function input(buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame: 0, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function press(engine: GameEngine, name: 'attack' | 'reload'): void {
  engine.injectInput(input({ [name]: { pressed: true, released: false, held: true, heldFrames: 1 } }));
  engine.update(PHYSICS_DT);
}

function idle(engine: GameEngine, frames: number): void {
  for (let i = 0; i < frames; i++) {
    engine.injectInput(input());
    engine.update(PHYSICS_DT);
  }
}

function enemy(engine: GameEngine) {
  return Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
}

describe('November 确定性射击', () => {
  it('装备武器后 attack 走 hitscan，未装备时仍保留近战', () => {
    const level = makeLevel();
    level.spawnPoints[1]!.pos.x = 500;
    const armed = new GameEngine({ level, seed: 1 });
    const unarmed = new GameEngine({ level, seed: 1 });
    delete enemy(armed).ai;
    delete enemy(unarmed).ai;
    armed.equipWeapon('player', { damage: 10 });

    press(armed, 'attack');
    for (let i = 0; i < 10; i++) {
      unarmed.injectInput(input(i === 0 ? { attack: { pressed: true, released: false, held: true, heldFrames: 1 } } : {}));
      unarmed.update(PHYSICS_DT);
    }

    expect(enemy(armed).combat!.hp).toBeLessThan(enemy(armed).combat!.maxHp);
    expect(enemy(unarmed).combat!.hp).toBe(enemy(unarmed).combat!.maxHp);
    expect(armed.state.entities.get('player')!.anim.current).toBe('shoot');
  });

  it('墙体遮挡先于目标命中，射程边界之外不造成伤害', () => {
    const blockedLevel = makeLevel();
    blockedLevel.staticColliders.push({
      id: 'wall',
      aabb: { min: { x: 500, y: 450 }, max: { x: 520, y: 500 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'wall',
    });
    const blocked = new GameEngine({ level: blockedLevel, seed: 1 });
    delete enemy(blocked).ai;
    blocked.equipWeapon('player');
    press(blocked, 'attack');
    expect(enemy(blocked).combat!.hp).toBe(enemy(blocked).combat!.maxHp);
    expect(blocked.state.entities.get('player')!.weapon!.ammo).toBe(11);

    const shortRange = new GameEngine({ level: makeLevel(), seed: 1 });
    delete enemy(shortRange).ai;
    shortRange.equipWeapon('player', { range: 100 });
    press(shortRange, 'attack');
    expect(enemy(shortRange).combat!.hp).toBe(enemy(shortRange).combat!.maxHp);
  });

  it('只命中射线上最近的有效目标', () => {
    const level = makeLevel();
    level.spawnPoints.push({ id: 'near', pos: { x: 530, y: 496 }, type: 'enemy', enemyId: 'slime' });
    const engine = new GameEngine({ level, seed: 1 });
    const enemies = Array.from(engine.state.entities.values()).filter(entity => entity.type === 'enemy');
    for (const target of enemies) delete target.ai;
    engine.equipWeapon('player', { damage: 10 });
    press(engine, 'attack');

    const near = enemies.find(target => target.physics.pos.x === 530)!;
    const far = enemies.find(target => target.physics.pos.x === 650)!;
    expect(engine.state.entities.get(near.id)!.combat!.hp).toBeLessThan(near.combat!.maxHp);
    expect(engine.state.entities.get(far.id)!.combat!.hp).toBe(far.combat!.maxHp);
  });

  it('持有方向键时按八向瞄准，命中后复用方向格挡', () => {
    const verticalLevel = makeLevel();
    verticalLevel.spawnPoints[1]!.pos = { x: 400, y: 300 };
    const vertical = new GameEngine({ level: verticalLevel, seed: 1 });
    delete enemy(vertical).ai;
    vertical.equipWeapon('player', { damage: 10 });
    vertical.injectInput(input({
      up: { pressed: false, released: false, held: true, heldFrames: 1 },
      attack: { pressed: true, released: false, held: true, heldFrames: 1 },
    }));
    vertical.update(PHYSICS_DT);
    expect(enemy(vertical).combat!.hp).toBeLessThan(enemy(vertical).combat!.maxHp);

    const guardLevel = makeLevel();
    guardLevel.spawnPoints[1]!.pos.x = 530;
    const guarded = new GameEngine({ level: guardLevel, seed: 1 });
    const defender = enemy(guarded);
    delete defender.ai;
    defender.facing = -1;
    defender.combat!.guarding = true;
    guarded.equipWeapon('player', { damage: 10 });
    const defenderId = defender.id;
    press(guarded, 'attack');

    const guardedDefender = guarded.state.entities.get(defenderId)!;
    expect(guardedDefender.combat!.hp).toBe(guardedDefender.combat!.maxHp - 1);
    expect(guardedDefender.combat!.guard).toBeLessThan(50);
    expect(guardedDefender.combat!.guardStunFrames).toBeGreaterThan(0);
    expect(guardedDefender.combat!.comboCount).toBe(0);
    expect(guardedDefender.anim.current).not.toBe('hurt');
  });

  it('无敌受击盒与投射物免疫目标不会被射线命中', () => {
    const invulnerable = new GameEngine({ level: makeLevel(), seed: 1 });
    const first = enemy(invulnerable);
    delete first.ai;
    invulnerable.registerAnimation('invulnerable-test', {
      name: 'invulnerable-test', loop: true, speed: 1, events: {},
      frames: [{ duration: 1, hitboxes: [], hurtboxes: [{
        id: 'immune', shape: 'aabb', offset: { x: 0, y: -10 }, size: { x: 20, y: 35 },
        invulnerable: true, armor: 0, properties: [],
      }], pushboxes: [], events: [], cancelable: false }],
    });
    first.anim.current = 'invulnerable-test';
    invulnerable.equipWeapon('player');
    press(invulnerable, 'attack');
    expect(first.combat!.hp).toBe(first.combat!.maxHp);

    const immune = new GameEngine({ level: makeLevel(), seed: 1 });
    const second = enemy(immune);
    delete second.ai;
    immune.registerAnimation('projectile-immune-test', {
      name: 'projectile-immune-test', loop: true, speed: 1, events: {},
      frames: [{ duration: 1, hitboxes: [], hurtboxes: [{
        id: 'immune', shape: 'aabb', offset: { x: 0, y: -10 }, size: { x: 20, y: 35 },
        invulnerable: false, armor: 0, properties: ['projectile-immune'],
      }], pushboxes: [], events: [], cancelable: false }],
    });
    second.anim.current = 'projectile-immune-test';
    immune.equipWeapon('player');
    press(immune, 'attack');
    expect(second.combat!.hp).toBe(second.combat!.maxHp);
  });

  it('射击间隔、弹匣与换弹计时按固定步推进', () => {
    const engine = new GameEngine({ level: makeLevel(false), seed: 1 });
    const weapon = engine.equipWeapon('player', {
      damage: 10, fireInterval: 4, magazineSize: 2, reserveAmmo: 3, reloadFrames: 5,
    });
    press(engine, 'attack');
    expect(weapon.ammo).toBe(1);
    expect(weapon.cooldownFrames).toBe(4);
    idle(engine, 3);
    press(engine, 'attack');
    expect(weapon.ammo).toBe(0);
    expect(weapon.shotsFired).toBe(2);

    press(engine, 'attack');
    expect(weapon.shotsFired).toBe(2);
    press(engine, 'reload');
    expect(weapon.reloadFramesRemaining).toBe(5);
    press(engine, 'attack');
    expect(weapon.shotsFired).toBe(2);
    idle(engine, 5);
    expect(weapon.ammo).toBe(2);
    expect(weapon.reserveAmmo).toBe(1);
    expect(weapon.reloadFramesRemaining).toBe(0);
  });

  it('快速连射每发都重置射击动画与命中记录', () => {
    const level = makeLevel();
    level.spawnPoints[1]!.pos.x = 500;
    const engine = new GameEngine({ level, seed: 1 });
    const target = enemy(engine);
    delete target.ai;
    const weapon = engine.equipWeapon('player', {
      damage: 10, fireInterval: 1, hitpause: 0, knockback: { x: 0, y: 0 },
    });

    press(engine, 'attack');
    const hpAfterFirst = enemy(engine).combat!.hp;
    const targetBeforeSecond = enemy(engine);
    targetBeforeSecond.combat!.invincFrames = 0;
    targetBeforeSecond.anim.current = 'idle';
    targetBeforeSecond.anim.frameIndex = 0;
    press(engine, 'attack');

    expect(weapon.shotsFired).toBe(2);
    expect(enemy(engine).combat!.hp).toBeLessThan(hpAfterFirst);
  });

  it('射线击退沿瞄准方向而不是角色左右朝向', () => {
    const level = makeLevel();
    level.spawnPoints[1]!.pos = { x: 400, y: 300 };
    const engine = new GameEngine({ level, seed: 1 });
    delete enemy(engine).ai;
    engine.equipWeapon('player', { damage: 10, hitpause: 0, knockback: { x: 100, y: 0 } });
    engine.injectInput(input({
      up: { pressed: false, released: false, held: true, heldFrames: 1 },
      attack: { pressed: true, released: false, held: true, heldFrames: 1 },
    }));

    engine.update(PHYSICS_DT);

    const velocity = enemy(engine).physics.vel;
    expect(velocity.x).toBe(0);
    expect(velocity.y).toBeLessThan(0);
  });

  it('冻结或眩晕状态封锁玩家射击与换弹', () => {
    const engine = new GameEngine({ level: makeLevel(false), seed: 1 });
    const weapon = engine.equipWeapon('player');
    const player = engine.state.entities.get('player')!;
    player.combat!.statusEffects.push({ id: 'freeze-test', type: 'freeze', stacks: 1, duration: 10, sourceId: 'test' });
    weapon.ammo = 0;

    press(engine, 'attack');
    press(engine, 'reload');

    expect(weapon.shotsFired).toBe(0);
    expect(weapon.reloadFramesRemaining).toBe(0);
  });

  it('满弹匣或无备弹时换弹不会启动', () => {
    const engine = new GameEngine({ level: makeLevel(false), seed: 1 });
    const weapon = engine.equipWeapon('player');
    press(engine, 'reload');
    expect(weapon.reloadFramesRemaining).toBe(0);
    weapon.ammo = 0;
    weapon.reserveAmmo = 0;
    press(engine, 'reload');
    expect(weapon.reloadFramesRemaining).toBe(0);
  });

  it('武器状态进入快照与回放，旧回放版本被拒绝', () => {
    const original = new GameEngine({ level: makeLevel(false), seed: 7 });
    original.equipWeapon('player', { damage: 10, fireInterval: 2, magazineSize: 2, reserveAmmo: 3, reloadFrames: 5 });
    original.startReplayRecording();
    for (let frame = 0; frame < 11; frame++) {
      const buttons: Partial<InputFrame['buttons']> = {};
      if (frame === 0 || frame === 2 || frame === 9) buttons.attack = { pressed: true, released: false, held: true, heldFrames: 1 };
      if (frame === 3) buttons.reload = { pressed: true, released: false, held: true, heldFrames: 1 };
      original.injectInput(input(buttons));
      original.update(PHYSICS_DT);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.version).toBe(NOV_ENGINE_VERSION);
    const restored = new GameEngine({ level: makeLevel(false), seed: 7 });
    restored.replay(envelope);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state.entities.get('player')!.weapon).toEqual(original.state.entities.get('player')!.weapon);

    expectErrorCode(() => restored.replay(withPayload(envelope, { ...replay, version: '0.4.0' })), 'replay-version-unsupported');
  });

  it('射线模块支持圆形、凸多边形和最近遮挡体', () => {
    const circle: Hurtbox = {
      id: 'circle', shape: 'circle', offset: { x: 60, y: 0 }, size: { x: 10, y: 10 },
      invulnerable: false, armor: 0, properties: ['body'],
    };
    const base = {
      origin: { x: 0, y: 0 }, direction: { x: 1, y: 0 }, range: 100,
      bounds: { min: { x: -100, y: -100 }, max: { x: 200, y: 100 } },
      occluders: [] as Array<{ min: Vec2; max: Vec2 }>,
      damage: 10, knockback: { x: 0, y: 0 }, hitstun: 1, hitpause: 1, properties: [],
    };
    expect(castHitscan({ ...base, targets: [{ id: 'circle', pos: { x: 0, y: 0 }, facing: 1, hurtboxes: [circle] }] }).hit?.distance).toBe(50);

    const polygon = {
      ...circle, id: 'polygon', shape: 'polygon', offset: { x: 60, y: 0 },
      size: [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }],
    } as unknown as Hurtbox;
    expect(castHitscan({ ...base, targets: [{ id: 'polygon', pos: { x: 0, y: 0 }, facing: 1, hurtboxes: [polygon] }] }).hit?.distance).toBe(50);
    const blocked = castHitscan({
      ...base,
      occluders: [{ min: { x: 30, y: -20 }, max: { x: 40, y: 20 } }],
      targets: [{ id: 'polygon', pos: { x: 0, y: 0 }, facing: 1, hurtboxes: [polygon] }],
    });
    expect(blocked.hit).toBeNull();
    expect(blocked.distance).toBe(30);
  });

  it('武器工厂校验配置并复制可变向量与属性', () => {
    const knockback = { x: 10, y: -5 };
    const properties = [] as Array<'heavy'>;
    const weapon = createWeaponState({ knockback, properties });
    knockback.x = 999;
    properties.push('heavy');
    expect(weapon.definition.knockback.x).toBe(10);
    expect(weapon.definition.properties).toEqual([]);
    expect(DEFAULT_WEAPON.properties).toEqual(['projectile']);
    expectErrorCode(() => createWeaponState({ fireInterval: 0 }), 'weapon-definition-invalid');
    expectErrorCode(() => createWeaponState({ range: Number.NaN }), 'weapon-definition-invalid');
  });
});
