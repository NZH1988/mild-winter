import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { tickStatusEffects, calculateDamage, applyStatusEffect } from '../src/combat/damage';
import { AnimationStateMachine } from '../src/animation/state-machine';
import { ANIM_PRESETS, anim, frame } from '../src/animation/frame-data';
import { PHYSICS_DT } from '../src/physics';
import type { Hitbox, InputFrame, LevelConfig } from '../src/types';

function makeLevel(overrides: Partial<LevelConfig> = {}): LevelConfig {
  return {
    id: 'capabilities',
    name: 'Runtime Capabilities',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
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
    music: 'bgm-test',
    ...overrides,
  };
}

function input(buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame: 0, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function projectileHitbox(): Hitbox {
  return {
    id: 'test-projectile',
    shape: 'circle',
    offset: { x: 20, y: -10 },
    size: { x: 8, y: 8 },
    damage: 12,
    knockback: { x: 120, y: -30 },
    hitstun: 8,
    hitpause: 3,
    properties: ['projectile', 'burn'],
  };
}

describe('November 运行时能力', () => {
  it('使用关卡重力而不是全局默认重力', () => {
    const engine = new GameEngine({ level: makeLevel({ gravity: { x: 0, y: 0 } }), seed: 1 });
    for (let i = 0; i < 60; i++) engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.physics.pos.y).toBe(100);
  });

  it('移动平台推进并承载玩家，且关卡状态按实例隔离', () => {
    const level = makeLevel({
      platforms: [{
        id: 'lift',
        aabb: { min: { x: 200, y: 300 }, max: { x: 420, y: 320 } },
        path: [{ x: 0, y: 0 }, { x: 200, y: 0 }],
        speed: 60,
        loop: true,
        waitTime: 0,
      }],
    });
    const first = new GameEngine({ level, seed: 2 });
    const second = new GameEngine({ level, seed: 2 });
    for (let i = 0; i < 120; i++) first.update(PHYSICS_DT);

    const player = first.state.entities.get('player')!;
    expect(player.physics.grounded).toBe(true);
    expect(player.physics.platformId).toBe('lift');
    expect(player.physics.pos.x).toBeGreaterThan(310);
    expect(first.state.level.platforms[0]!.currentPos!.x).toBeGreaterThan(0);
    expect(second.state.level.platforms[0]!.currentPos).toBeUndefined();

    const snapshot = first.createSnapshot();
    second.restoreSnapshot(snapshot);
    expect(second.state.level.platforms[0]!.currentPos).toEqual(first.state.level.platforms[0]!.currentPos);
  });

  it('AI 以可用速度追击，并映射到真实轻攻击动画', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 400, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 600, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 3 });
    const enemyId = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!.id;
    for (let i = 0; i < 20; i++) engine.update(PHYSICS_DT);
    const enemy = engine.state.entities.get(enemyId)!;
    expect(enemy.physics.pos.x).toBeLessThan(580);

    enemy.physics.pos.x = 430;
    enemy.physics.grounded = true;
    enemy.ai!.state = 'chase';
    engine.update(PHYSICS_DT);
    expect(enemy.anim.current).toBe('attack-light-1');
  });

  it('静态墙体会阻断 AI 视线', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 400, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 600, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
      staticColliders: [
        {
          id: 'wall',
          aabb: { min: { x: 480, y: 0 }, max: { x: 520, y: 600 } },
          friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'wall',
        },
      ],
    });
    const engine = new GameEngine({ level, seed: 4 });
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    engine.update(PHYSICS_DT);
    expect(enemy.ai!.state).toBe('patrol');
    expect(enemy.ai!.targetId).toBeUndefined();
  });

  it('按压触发器生成敌人并写入旗帜、对话和震动', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 300, y: 496 }, type: 'player' },
        { id: 'spawned', pos: { x: 800, y: 496 }, type: 'enemy', enemyId: 'slime', conditions: [{ type: 'flag', flag: 'opened', value: true }] },
      ],
      triggers: [{
        id: 'switch',
        aabb: { min: { x: 270, y: 450 }, max: { x: 330, y: 530 } },
        type: 'once',
        condition: { type: 'press', button: 'attack' },
        actions: [
          { type: 'spawn', spawnPointId: 'spawned' },
          { type: 'set-flag', flag: 'opened', value: true },
          { type: 'dialogue', id: 'hello' },
          { type: 'camera-shake', intensity: 4, duration: 8 },
        ],
        cooldown: 0,
      }],
    });
    const engine = new GameEngine({ level, seed: 5 });
    engine.injectInput(input({ attack: { pressed: true, released: false, held: true, heldFrames: 1 } }));
    engine.update(PHYSICS_DT);

    expect(engine.state.entities.has('enemy_slime_0')).toBe(true);
    expect(engine.state.flags.get('opened')).toBe(true);
    expect(engine.createSnapshot().pendingDialogue).toBe('hello');
    expect(engine.createSnapshot().screenShakes.length).toBeGreaterThan(0);
    expect(engine.createSnapshot().triggerStates.find(state => state.id === 'switch')!.active).toBe(false);

    engine.update(PHYSICS_DT);
    engine.injectInput(input({ attack: { pressed: true, released: false, held: true, heldFrames: 1 } }));
    engine.update(PHYSICS_DT);
    expect(Array.from(engine.state.entities.values()).filter(e => e.type === 'enemy')).toHaveLength(1);
  });

  it('投射物命中一次、施加燃烧并销毁', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 400, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 500, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 6 });
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    delete enemy.ai;
    const projectileId = engine.spawnProjectile('player', projectileHitbox(), { x: 360, y: 0 });
    for (let i = 0; i < 30; i++) engine.update(PHYSICS_DT);

    const hurtEnemy = engine.state.entities.get(enemy.id)!;
    expect(hurtEnemy.combat!.hp).toBeLessThan(hurtEnemy.combat!.maxHp);
    expect(hurtEnemy.combat!.statusEffects.some(effect => effect.type === 'burn')).toBe(true);
    expect(engine.state.entities.get(projectileId)!.active).toBe(false);
    expect(hurtEnemy.combat!.comboCount).toBe(1);
    expect(engine.state.entities.get('player')!.anim.hitTargets.has(enemy.id)).toBe(false);
    expect(engine.state.entities.get(projectileId)!.projectile!.hitTargets.has(enemy.id)).toBe(true);
  });

  it('零 hitpause 投射物格挡不会制造全局停顿', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 400, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 500, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 6 });
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    enemy.facing = -1;
    enemy.combat!.guarding = true;
    enemy.data.blocking = true;
    engine.spawnProjectile('player', { ...projectileHitbox(), hitpause: 0 }, { x: 0, y: 0 }, {
      pos: { x: 500, y: 480 }, lifetime: 10,
    });

    engine.update(PHYSICS_DT);

    const hurt = engine.state.entities.get(enemy.id)!;
    expect(hurt.combat!.hp).toBe(hurt.combat!.maxHp - 1);
    expect(hurt.combat!.guard).toBeLessThan(50);
    expect(engine.isHitPauseActive()).toBe(false);
  });

  it('多边形投射物从顶点生成有限局部边界', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 6 });
    const projectileId = engine.spawnProjectile('player', {
      ...projectileHitbox(),
      shape: 'polygon',
      size: [{ x: -5, y: -2 }, { x: 7, y: -3 }, { x: 3, y: 9 }],
    }, { x: 0, y: 0 });
    const body = engine.state.entities.get(projectileId)!.physics;
    expect(body.localAABB).toEqual({ min: { x: -5, y: -3 }, max: { x: 7, y: 9 } });
    expect(Object.values(body.aabb).flatMap(point => [point.x, point.y]).every(Number.isFinite)).toBe(true);
  });

  it('同一固定步多个投射物按步前无敌状态结算', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 300, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 500, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 6 });
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    const first = engine.spawnProjectile('player', projectileHitbox(), { x: 0, y: 0 }, {
      pos: { x: 500, y: 480 }, despawnOnHit: false, lifetime: 10,
    });
    const second = engine.spawnProjectile('player', projectileHitbox(), { x: 0, y: 0 }, {
      pos: { x: 500, y: 480 }, despawnOnHit: false, lifetime: 10,
    });

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get(enemy.id)!.combat!.comboCount).toBe(2);
    expect(engine.state.entities.get(first)!.projectile!.hitTargets.has(enemy.id)).toBe(true);
    expect(engine.state.entities.get(second)!.projectile!.hitTargets.has(enemy.id)).toBe(true);
  });

  it('同类型投射物遵循碰撞过滤并可互相伤害', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 300, y: 496 }, type: 'player' },
        { id: 'owner', pos: { x: 400, y: 496 }, type: 'enemy', enemyId: 'slime' },
        { id: 'target', pos: { x: 430, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 6 });
    const enemies = Array.from(engine.state.entities.values()).filter(entity => entity.type === 'enemy');
    for (const enemy of enemies) {
      delete enemy.ai;
      enemy.physics.collisionFilter = { category: 0x0002, mask: 0xFFFF, group: 0 };
    }
    const owner = enemies[0]!;
    const target = enemies[1]!;
    owner.facing = 1;
    const projectileId = engine.spawnProjectile(owner.id, projectileHitbox(), { x: 0, y: 0 }, {
      pos: { x: 430, y: 480 }, lifetime: 10,
    });
    engine.state.entities.get(projectileId)!.physics.collisionFilter = { category: 0x0004, mask: 0xFFFF, group: 0 };

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get(target.id)!.combat!.hp).toBeLessThan(target.combat!.maxHp);
    expect(engine.state.entities.get(target.id)!.combat!.comboCount).toBe(1);
    expect(engine.state.entities.get(owner.id)!.combat!.hp).toBe(owner.combat!.maxHp);
  });

  it('技能按钮消耗 MP 并发射配置的投射物', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    engine.registerAnimation('skill-cast', { ...ANIM_PRESETS.idle!, name: 'skill-cast', loop: false });
    const player = engine.state.entities.get('player')!;
    player.data.skills = {
      skill1: { mpCost: 10, animation: 'skill-cast', projectile: { hitbox: projectileHitbox(), velocity: { x: 300, y: 0 }, lifetime: 60 } },
    };
    engine.injectInput(input({ skill1: { pressed: true, released: false, held: true, heldFrames: 1 } }));
    engine.update(PHYSICS_DT);
    expect(player.combat!.mp).toBe(40);
    expect(engine.state.entities.get('player')!.anim.current).toBe('skill-cast');
    expect(Array.from(engine.state.entities.values()).some(e => e.type === 'projectile')).toBe(true);
  });

  it('技能冷却按固定步递减并阻止重复释放', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    engine.registerAnimation('skill-cast', { ...ANIM_PRESETS.idle!, name: 'skill-cast', loop: false });
    const player = engine.state.entities.get('player')!;
    player.data.skills = { skill1: { mpCost: 10, cooldown: 3, animation: 'skill-cast' } };
    const pressSkill = () => engine.injectInput(input({ skill1: { pressed: true, released: false, held: true, heldFrames: 1 } }));

    pressSkill();
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.combat!.mp).toBe(40);
    expect(engine.state.entities.get('player')!.combat!.cooldowns.skill1).toBe(2);

    pressSkill();
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.combat!.mp).toBe(40);
    expect(engine.state.entities.get('player')!.combat!.cooldowns.skill1).toBe(1);

    pressSkill();
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.combat!.mp).toBe(40);
    expect(engine.state.entities.get('player')!.combat!.cooldowns.skill1).toBe(0);

    pressSkill();
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.combat!.mp).toBe(30);
  });

  it('受击动画同帧生成的投射物不会丢，且同类全局事件按数据去重', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 300, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 330, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 11 });
    const sounds: string[] = [];
    engine.setAudio({ playMusic: () => {}, playSfx: (name: string) => sounds.push(name) });
    const spawnEvent = {
      type: 'spawn' as const,
      data: { projectile: { hitbox: projectileHitbox(), velocity: { x: 180, y: 0 }, lifetime: 60 } },
      once: true,
    };
    engine.registerAnimation('hurt', anim('hurt', [
      frame(1, [], [], [], [spawnEvent]),
    ], false, 1, {
      0: [
        { type: 'sfx', data: { name: 'hurt-a', volume: 1 }, once: true },
        { type: 'sfx', data: { name: 'hurt-b', volume: 1 }, once: true },
      ],
    }));
    const player = engine.state.entities.get('player')!;
    const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    enemy.anim.current = 'attack-light-1';
    enemy.anim.frameIndex = 1;
    enemy.facing = -1;

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get(player.id)!.combat!.hp).toBeLessThan(player.combat!.maxHp);
    expect(Array.from(engine.state.entities.values()).some(entity => entity.type === 'projectile')).toBe(true);
    expect(sounds.filter(name => name.startsWith('hurt-'))).toEqual(['hurt-a', 'hurt-b']);
  });

  it('状态效果按帧持续时间结算 DOT', () => {
    const combat = {
      hp: 100,
      maxHp: 100,
      statusEffects: [{ id: 'burn', type: 'burn', stacks: 1, duration: 10, tickRate: 5, sourceId: 'player' }],
    };
    const first = tickStatusEffects(combat, 5);
    expect(first.hp).toBe(95);
    expect(first.statusEffects[0].duration).toBe(5);
    const second = tickStatusEffects(first, 5);
    expect(second.hp).toBe(90);
    expect(second.statusEffects).toHaveLength(0);
  });

  it('属性免疫不会被最小伤害覆盖', () => {
    const result = calculateDamage({
      attacker: { stats: { atk: 10, critRate: 0, critDmg: 1.5, elementAtk: {} }, buffs: new Map() },
      defender: { stats: { def: 5, mdef: 5, elementRes: {}, maxHp: 50 }, debuffs: new Map(), armor: 0 },
      damageInfo: { amount: 10, type: 'physical', knockback: { x: 0, y: 0 }, hitstun: 0, hitpause: 0, properties: ['projectile'], sourceId: 'player', sourceAnim: 'attack-light-1', sourceFrame: 0 },
      hitboxProps: ['projectile'],
      hurtboxProps: ['projectile-immune'],
      critRoll: 0.99,
    });
    expect(result.damage).toBe(0);
    expect(result.details.some(detail => detail.stage === 'immune')).toBe(true);
  });

  it('状态效果叠加不修改原战斗状态', () => {
    const original = {
      statusEffects: [{ id: 'burn', type: 'burn', stacks: 1, duration: 10, sourceId: 'player' }],
    };
    const next = applyStatusEffect(original, { id: 'burn', type: 'burn', stacks: 2, duration: 20, sourceId: 'player' });
    expect(next.statusEffects[0].stacks).toBe(3);
    expect(next.statusEffects[0].duration).toBe(20);
    expect(original.statusEffects[0]!.stacks).toBe(1);
    expect(original.statusEffects[0]!.duration).toBe(10);
  });

  it('DOT 死亡只累计一次击杀', () => {
    const level = makeLevel({
      spawnPoints: [
        { id: 'player', pos: { x: 300, y: 496 }, type: 'player' },
        { id: 'enemy', pos: { x: 600, y: 496 }, type: 'enemy', enemyId: 'slime' },
      ],
    });
    const engine = new GameEngine({ level, seed: 9 });
    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    delete enemy.ai;
    enemy.combat!.hp = 5;
    enemy.combat!.lastHitBy = 'player';
    enemy.combat!.statusEffects = [{ id: 'burn', type: 'burn', stacks: 1, duration: 1, tickRate: 1, sourceId: 'player' }];
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get(enemy.id)!.active).toBe(false);
    expect(engine.state.stats.kills).toBe(1);
  });

  it('动画取消条件真实检查命中、白打和能量', () => {
    const machine = new AnimationStateMachine({
      initial: 'attack-light-1',
      states: { 'attack-light-1': ANIM_PRESETS['attack-light-1']! },
      cancelRules: [],
      globalTransitions: [],
    });
    const ctx = { state: { lastAttackResult: 'hit' }, combat: { meter: 25 } } as any;
    expect(machine.checkCondition({ type: 'on-hit' }, ctx)).toBe(true);
    expect(machine.checkCondition({ type: 'on-whiff' }, ctx)).toBe(false);
    expect(machine.checkCondition({ type: 'meter', min: 20 }, ctx)).toBe(true);
    expect(machine.checkCondition({ type: 'meter', min: 30 }, ctx)).toBe(false);
  });

  it('包含移动平台运行时状态的快照可以逐帧回放', () => {
    const level = makeLevel({
      platforms: [{
        id: 'lift',
        aabb: { min: { x: 200, y: 300 }, max: { x: 420, y: 320 } },
        path: [{ x: 0, y: 0 }, { x: 200, y: 0 }],
        speed: 60,
        loop: true,
        waitTime: 0,
      }],
    });
    const original = new GameEngine({ level, seed: 8 });
    original.startReplayRecording();
    for (let i = 0; i < 90; i++) {
      original.injectInput(input());
      original.update(PHYSICS_DT);
    }
    const replay = original.stopRecording();
    const restored = new GameEngine({ level, seed: 8 });
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
  });
});
