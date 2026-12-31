import { describe, expect, it } from 'vitest';
import { GameEngine, createCombatState, createPhysicsBody } from '../../src/engine/core';
import { castHitscan, castWeaponHitscan, rayAabbEntry } from '../../src/combat';
import {
  DEC_ENGINE_VERSION, createWeaponState, vec3,
  type HitProperty, type Hurtbox, type IsoAABB, type WeaponDefinition,
} from '../../src/types';
import { input, testLevel } from '../fixtures';
import { payloadOf, withPayload } from '../envelope-helpers.js';

const bodyHurtbox: Hurtbox = {
  id: 'body', offset: vec3(0, 0, 16), size: vec3(24, 24, 32),
  invulnerable: false, armor: 0, properties: ['body'],
};

function setup(enemyPos = vec3(128, 64, 32), weapon: Partial<WeaponDefinition> = {}) {
  const engine = new GameEngine(testLevel({ spawnPoints: [
    { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
    { id: 'e', type: 'enemy', pos: enemyPos },
  ] }), 1 /* W-138 保原值: 原默认 seed=1 */);
  const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
  enemy.ai = undefined;
  engine.step(input());
  engine.equipWeapon(1, { hitPause: 0, ...weapon });
  return { engine, enemy: engine.state.entities.find(entity => entity.id === enemy.id)! };
}

function current(engine: GameEngine, id: number) {
  return engine.state.entities.find(entity => entity.id === id)!;
}

function target(id: number, x: number, hurtboxes: Hurtbox[] = [bodyHurtbox]) {
  return { id, pos: vec3(x, 50, 0), hurtboxes };
}

describe('December hitscan 几何', () => {
  it('射线使用 slab 入口，并从内部包围盒取出口', () => {
    const box: IsoAABB = { min: vec3(20, 0, 0), max: vec3(30, 20, 20) };
    expect(rayAabbEntry(vec3(0, 10, 10), vec3(1, 0, 0), 100, box)?.distance).toBe(20);
    expect(rayAabbEntry(vec3(25, 10, 10), vec3(1, 0, 0), 100, box)?.distance).toBe(0);
    expect(rayAabbEntry(vec3(25, 10, 10), vec3(1, 0, 0), 100, box, true)?.distance).toBe(5);
    expect(rayAabbEntry(vec3(0, 30, 10), vec3(1, 0, 0), 100, box)).toBeNull();
  });

  it('选择最近有效目标，墙体与边界在等距时优先', () => {
    const weapon = createWeaponState({ hitPause: 0 }).definition;
    const bounds: IsoAABB = { min: vec3(0, 0, 0), max: vec3(200, 100, 100) };
    const base = {
      origin: vec3(0, 50, 16), direction: vec3(1, 0, 0), range: 300,
      bounds, occluders: [] as IsoAABB[], weapon,
    };
    const nearest = castHitscan({ ...base, targets: [target(1, 80), target(2, 40)] });
    expect(nearest.hit?.defenderId).toBe(2);
    expect(nearest.distance).toBe(28);

    const wall: IsoAABB = { min: vec3(30, 0, 0), max: vec3(40, 100, 100) };
    const blocked = castHitscan({ ...base, occluders: [wall], targets: [target(4, 42), target(3, 80)] });
    expect(blocked.hit).toBeNull();
    expect(blocked.distance).toBe(30);

    const boundary = castHitscan({ ...base, targets: [] });
    expect(boundary.hit).toBeNull();
    expect(boundary.distance).toBe(200);
  });

  it('跳过无敌与投射物免疫 hurtbox', () => {
    const weapon = createWeaponState().definition;
    const bounds: IsoAABB = { min: vec3(0, 0, 0), max: vec3(200, 100, 100) };
    const invulnerable = { ...bodyHurtbox, id: 'invulnerable', invulnerable: true };
    const immune = { ...bodyHurtbox, id: 'immune', properties: ['projectile-immune' as const] };
    const result = castHitscan({
      origin: vec3(0, 50, 16), direction: vec3(1, 0, 0), range: 200,
      bounds, occluders: [], weapon, targets: [target(1, 40, [invulnerable, immune])],
    });
    expect(result.hit).toBeNull();
  });
});

describe('December 武器与同管线输入', () => {
  it('装备武器后 attack 走 hitscan，未装备仍走近战', () => {
    const armed = setup();
    armed.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(armed.engine, armed.enemy.id).combat?.hp).toBe(30);
    expect(current(armed.engine, 1).anim.currentClip).toBe('shoot');

    const melee = new GameEngine(testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
      { id: 'e', type: 'enemy', pos: vec3(64, 40, 32) },
    ] }), 1 /* W-138 保原值: 原默认 seed=1 */);
    melee.state.entities.find(entity => entity.type === 'enemy')!.ai = undefined;
    for (let i = 0; i < 20; i++) melee.step(input({ attack: i % 8 === 0 }));
    expect(melee.state.entities.find(entity => entity.type === 'enemy')?.combat?.hp).toBe(35);
  });

  it('最近目标无敌时射线继续命中后方有效目标', () => {
    const { engine, enemy } = setup();
    enemy.combat!.invulnTimer = 10;
    const far = engine.spawnEntity({
      type: 'enemy', pos: vec3(192, 64, 32), physics: createPhysicsBody({ pos: vec3(192, 64, 32) }),
      combat: createCombatState(50), hurtboxes: [bodyHurtbox], team: 1,
    });
    engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(engine, enemy.id).combat?.hp).toBe(50);
    expect(current(engine, far.id).combat?.hp).toBe(30);
  });

  it('高空射线仍被关卡水平边界截断', () => {
    const level = testLevel({
      tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 3 })),
      spawnPoints: [
        { id: 'p', type: 'player', pos: vec3(64, 64, 128) },
        { id: 'e', type: 'enemy', pos: vec3(560, 64, 128) },
      ],
    });
    const engine = new GameEngine(level, 1 /* W-138 保原值: 原默认 seed=1 */);
    const attacker = current(engine, 1);
    engine.equipWeapon(1, { hitPause: 0 });
    const result = castWeaponHitscan(attacker, engine.state, vec3(1, 0, 0), attacker.weapon!);
    expect(result.hit).toBeNull();
    expect(result.distance).toBe(448);
    expect(result.point.x).toBe(512);
  });

  it('墙体遮挡射线，未被遮挡时只命中最近目标', () => {
    const blocked = setup(vec3(224, 64, 32));
    const wallIndex = 1 * blocked.engine.state.level.width + 2;
    blocked.engine.state.level.tiles[wallIndex] = { type: 'wall', height: 0 };
    blocked.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(blocked.engine, blocked.enemy.id).combat?.hp).toBe(50);

    const nearest = setup();
    const second = nearest.engine.spawnEntity({
      type: 'enemy', pos: vec3(160, 64, 32), physics: createPhysicsBody({ pos: vec3(160, 64, 32) }),
      combat: createCombatState(50), hurtboxes: [bodyHurtbox], team: 1,
    });
    nearest.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(nearest.engine, nearest.enemy.id).combat?.hp).toBe(30);
    expect(current(nearest.engine, second.id).combat?.hp).toBe(50);
  });

  it.each([
    [{ x: 0, y: -1 }, 0], [{ x: 1, y: -1 }, 1], [{ x: 1, y: 0 }, 2], [{ x: 1, y: 1 }, 3],
    [{ x: 0, y: 1 }, 4], [{ x: -1, y: 1 }, 5], [{ x: -1, y: 0 }, 6], [{ x: -1, y: -1 }, 7],
  ])('八向移动瞄准 %j', (move, facing8) => {
    const pos = vec3(64 + move.x * Math.SQRT1_2 * 64, 64 + move.y * Math.SQRT1_2 * 64, 32);
    const { engine, enemy } = setup(pos);
    engine.step(input({ move, attack: true }));
    expect(engine.state.entities[0]?.facing8).toBe(facing8);
    expect(current(engine, enemy.id).combat?.hp).toBe(30);
  });

  it('格挡按实际射线来向判定，而非攻击者朝向', () => {
    const guarded = setup();
    guarded.enemy.facing8 = 6;
    guarded.enemy.aiInput = input({ guard: true });
    guarded.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(guarded.engine, guarded.enemy.id).combat?.hp).toBe(48);
    expect(current(guarded.engine, guarded.enemy.id).combat?.guard).toBe(30.5);

    const wrongWay = setup();
    wrongWay.enemy.facing8 = 0;
    wrongWay.enemy.aiInput = input({ guard: true });
    wrongWay.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(current(wrongWay.engine, wrongWay.enemy.id).combat?.hp).toBe(30);
  });

  it('hitscan 击退沿实际瞄准方向旋转', () => {
    const { engine, enemy } = setup(vec3(64, 16, 32));
    engine.step(input({ move: { x: 0, y: -1 }, attack: true }));
    expect(current(engine, enemy.id).combat?.hp).toBe(30);
    expect(current(engine, enemy.id).physics?.vel.x).toBeLessThan(0);
    expect(current(engine, enemy.id).physics?.vel.y).toBeLessThan(0);
  });

  it('射速、弹匣、换弹时序与弹药守恒正确', () => {
    const { engine } = setup(vec3(320, 320, 32), { fireInterval: 3, magazineSize: 2, reserveAmmo: 3, reloadFrames: 2 });
    const weapon = () => engine.state.entities[0]!.weapon!;
    engine.step(input({ attack: true }));
    expect(weapon()).toMatchObject({ ammo: 1, shotsFired: 1, cooldownFrames: 3 });
    engine.step(input({ attack: true }));
    expect(weapon().shotsFired).toBe(1);
    engine.step(input());
    engine.step(input({ attack: true }));
    expect(weapon()).toMatchObject({ ammo: 0, shotsFired: 2, cooldownFrames: 3 });
    engine.step(input({ attack: true, reload: true }));
    expect(weapon()).toMatchObject({ ammo: 0, reserveAmmo: 3, reloadFramesRemaining: 2 });
    engine.step(input());
    expect(weapon().reloadFramesRemaining).toBe(1);
    engine.step(input());
    expect(weapon()).toMatchObject({ ammo: 2, reserveAmmo: 1, reloadFramesRemaining: 0 });
    engine.step(input({ attack: true }));
    expect(weapon()).toMatchObject({ ammo: 1, shotsFired: 3 });
  });

  it('满弹匣与无备用弹药拒绝换弹', () => {
    const { engine } = setup(vec3(320, 320, 32), { magazineSize: 2, reserveAmmo: 0 });
    engine.step(input({ reload: true }));
    expect(engine.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(0);
    engine.state.entities[0]!.weapon!.ammo = 0;
    engine.step(input({ reload: true }));
    expect(engine.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(0);
  });

  it('每枪强制重置 shoot 动画，冻结与硬直禁止操作', () => {
    const rapid = setup(vec3(320, 320, 32), { fireInterval: 1 });
    rapid.engine.step(input({ attack: true }));
    const serial = rapid.engine.state.entities[0]!.anim.eventSerial;
    rapid.engine.step(input({ attack: true }));
    expect(rapid.engine.state.entities[0]!.weapon!.shotsFired).toBe(2);
    expect(rapid.engine.state.entities[0]!.anim.eventSerial).toBeGreaterThan(serial);

    const frozen = setup();
    frozen.engine.state.entities[0]!.combat!.statusEffects.push({ id: 'freeze', type: 'freeze', stacks: 1, duration: 10, tickRate: 30, sourceId: 2 });
    frozen.engine.step(input({ attack: true, reload: true, guard: true }));
    expect(frozen.engine.state.entities[0]!.weapon!.shotsFired).toBe(0);
    expect(frozen.engine.state.entities[0]!.combat!.guarding).toBe(false);
  });

  it('队友、友伤和碰撞过滤共同限制目标', () => {
    const friendly = setup();
    const enemy = () => current(friendly.engine, friendly.enemy.id);
    enemy().team = 0;
    friendly.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(enemy().combat?.hp).toBe(50);
    enemy().team = 1;
    enemy().physics!.collisionFilter.mask = 0;
    current(friendly.engine, 1).weapon!.cooldownFrames = 0;
    friendly.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(enemy().combat?.hp).toBe(50);
    enemy().physics!.collisionFilter.mask = 0xFFFF;
    current(friendly.engine, 1).friendlyFire = true;
    current(friendly.engine, 1).weapon!.cooldownFrames = 0;
    enemy().team = 0;
    friendly.engine.step(input({ move: { x: 1, y: 0 }, attack: true }));
    expect(enemy().combat?.hp).toBe(30);
  });

  it('武器状态纳入快照与本地回放，旧版本被拒绝', () => {
    const { engine } = setup(vec3(320, 320, 32), { fireInterval: 1, magazineSize: 2, reserveAmmo: 2, reloadFrames: 2 });
    engine.startReplayRecording();
    for (let i = 0; i < 6; i++) engine.step(input({ attack: i === 0 || i === 1 || i === 4, reload: i === 2 }));
    const replay = engine.stopRecording();
    const restored = new GameEngine(testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
      { id: 'e', type: 'enemy', pos: vec3(320, 320, 32) },
    ] }), 1 /* W-138 保原值: 原默认 seed=1 */);
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
    expect(restored.state.entities[0]!.weapon).toEqual(engine.state.entities[0]!.weapon);
    expect(() => restored.restoreSnapshot({ ...restored.createSnapshot(), version: '0.4.0' })).toThrow(/快照版本/);
    expect(() => restored.replay(withPayload(replay, { ...payloadOf(replay), version: '0.4.0' }))).toThrow(/回放版本/);
    expect(DEC_ENGINE_VERSION).toBe('0.9.0');
  });

  it('通过正常输入执行攻击与换弹；武器观察走引擎状态（W-126-B：原透传观察与 reset 段删，reset 语义由适配器承担）', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.equipWeapon(1, { fireInterval: 1, magazineSize: 1, reserveAmmo: 1, reloadFrames: 1, hitPause: 0 });
    // 这条在验什么：攻击消耗弹药、换弹边沿经输入管线补满——原 snapshot() 武器观察换
    // state.entities[0].weapon 等价读取，ammo/reserve/reloading 三项强度不减。
    const weapon = () => engine.state.entities[0]!.weapon!;
    engine.setAIGameInput(input({ attack: true }));
    engine.step();
    expect(weapon().ammo).toBe(0);
    expect(weapon().reloadFramesRemaining).toBe(0);
    engine.setAIGameInput(input({ reload: true }));
    engine.step();
    engine.step();
    expect(weapon().ammo).toBe(1);
    expect(weapon().reserveAmmo).toBe(0);
    expect(weapon().reloadFramesRemaining).toBe(0);
  });

  it('武器工厂校验数值并复制可变配置', () => {
    const flags: HitProperty[] = ['projectile'];
    const knockback = { x: 10, y: 20, z: 30 };
    const weapon = createWeaponState({ magazineSize: 3, reserveAmmo: 6, flags, knockback });
    flags.length = 0;
    knockback.x = 999;
    expect(weapon.definition.flags).toEqual(['projectile']);
    expect(weapon.definition.knockback.x).toBe(10);
    expect(weapon.ammo).toBe(3);
    expect(() => createWeaponState({ fireInterval: 0 })).toThrow();
    expect(() => createWeaponState({ magazineSize: 0 })).toThrow();
    expect(() => createWeaponState({ damage: Number.NaN })).toThrow();
    expect(() => createWeaponState({ knockback: { x: Infinity, y: 0, z: 0 } })).toThrow();
  });
});
