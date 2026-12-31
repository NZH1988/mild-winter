import { describe, expect, it } from 'vitest';
import { GameEngine, createCombatState, createPhysicsBody } from '../../src/engine/core';
import { type FrameEvent, type Hitbox, type IsoEntity } from '../../src/index';
import { hitbox, input, testLevel } from '../fixtures';
import { payloadOf } from '../envelope-helpers.js';

function spawnTarget(engine: GameEngine, x: number, y: number, hp = 100): IsoEntity {
  const pos = { x, y, z: 32 };
  return engine.spawnEntity({
    type: 'enemy', pos, team: 1,
    physics: createPhysicsBody({ pos }),
    combat: createCombatState(hp),
    hurtboxes: [{ id: 'body', offset: { x: 0, y: 0, z: 16 }, size: { x: 24, y: 24, z: 32 }, invulnerable: false, armor: 0, properties: ['body'] }],
  });
}

function areaHitbox(damage = 20): Hitbox {
  return hitbox({ id: 'area', offset: { x: 0, y: 0, z: 0 }, size: { x: 1, y: 1, z: 64 }, damage, knockback: { x: 0, y: 0, z: 0 }, hitPause: 0, hitStun: 0 });
}

describe('December 范围攻击与技能输入', () => {
  it('圆形 AoE 只命中半径内敌人并按实际伤害结算', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const near = spawnTarget(engine, 64, 64);
    const edge = spawnTarget(engine, 100, 64);
    const outside = spawnTarget(engine, 130, 64);
    const damage = engine.resolveAreaAttack(engine.state.playerId, {
      id: 'fireball:1', shape: { kind: 'circle', center: { x: 64, y: 64, z: 32 }, radius: 50 }, hitbox: areaHitbox(),
    });
    expect(damage).toBe(40);
    expect(engine.state.entities.find(entity => entity.id === near.id)?.combat?.hp).toBe(80);
    expect(engine.state.entities.find(entity => entity.id === edge.id)?.combat?.hp).toBe(80);
    expect(engine.state.entities.find(entity => entity.id === outside.id)?.combat?.hp).toBe(100);
  });

  it('线性 AoE 按朝向、长度和宽度裁切目标', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const ahead = spawnTarget(engine, 164, 64);
    const side = spawnTarget(engine, 114, 104);
    const behind = spawnTarget(engine, -70, 64);
    engine.resolveAreaAttack(engine.state.playerId, {
      id: 'rift:1', shape: { kind: 'line', center: { x: 64, y: 64, z: 32 }, direction: { x: 1, y: 0 }, width: 72, length: 240 },
      hitbox: areaHitbox(30),
    });
    expect(engine.state.entities.find(entity => entity.id === ahead.id)?.combat?.hp).toBe(70);
    expect(engine.state.entities.find(entity => entity.id === side.id)?.combat?.hp).toBe(100);
    expect(engine.state.entities.find(entity => entity.id === behind.id)?.combat?.hp).toBe(100);
  });

  it('damage-reduction 状态按百分比减伤且可自然到期', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const player = engine.state.entities[0]!;
    player.combat!.invulnTimer = 0;
    player.combat!.statusEffects.push({ id: 'holy-shield', type: 'damage-reduction', stacks: 60, duration: 1, tickRate: 1, sourceId: player.id });
    const attacker = spawnTarget(engine, 64, 64);
    engine.resolveAreaAttack(attacker.id, {
      id: 'hit:1', shape: { kind: 'circle', center: player.pos, radius: 20 }, hitbox: areaHitbox(100),
    });
    expect(engine.state.entities.find(entity => entity.id === player.id)?.combat?.hp).toBe(60);
    expect(engine.state.stats.damageTaken).toBe(40);
    engine.step(input());
    expect(engine.state.entities.find(entity => entity.id === player.id)?.combat?.statusEffects.some(effect => effect.id === 'holy-shield')).toBe(false);
  });

  it('暴击与吸血进入确定性战斗结算和伤害事件', () => {
    const events: FrameEvent[] = [];
    const engine = new GameEngine(testLevel(), 1, {}, { onFrameEvent: (_entity, event) => events.push(event) });
    const player = engine.state.entities[0]!;
    player.combat!.hp = 50;
    player.combat!.critChance = 100;
    player.combat!.lifestealPercent = 10;
    const target = spawnTarget(engine, 64, 64);
    engine.resolveAreaAttack(player.id, {
      id: 'crit:1', shape: { kind: 'circle', center: target.pos, radius: 20 }, hitbox: areaHitbox(20),
    });
    expect(engine.state.entities.find(entity => entity.id === target.id)?.combat?.hp).toBe(70);
    expect(engine.state.entities.find(entity => entity.id === player.id)?.combat?.hp).toBe(53);
    expect(events.find(event => event.type === 'damage-float')?.data).toMatchObject({ value: 30, critical: true });
  });

  it('skillId 只消费一次 MP 与冷却并进入回放输入', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.registerAnimation('cast', { name: 'cast', frames: 1, fps: 1, loop: false, events: [] });
    const player = engine.state.entities[0]!;
    player.skills = { fireball: { animation: 'cast', mp: 10, cooldown: 2 } };
    engine.startReplayRecording();
    engine.step(input({ skillId: 'fireball' }));
    engine.step(input({ skillId: 'fireball' }));
    const current = engine.state.entities.find(entity => entity.id === player.id)!;
    expect(current.combat?.mp).toBe(90);
    expect(current.combat?.cooldowns.fireball).toBeCloseTo(2 - 2 / 60);
    const replay = payloadOf(engine.stopRecording());
    expect(replay.inputs[0]?.skillId).toBe('fireball');
  });

  it('动态注册物品后可走共享 RPG 购买与装备流程', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.registerItem({ id: 'test-weapon', name: '测试锤', slot: 'weapon', price: 25, maxStack: 1, attack: 7 });
    engine.addCurrency(25);
    expect(engine.buyItem('test-weapon').accepted).toBe(true);
    expect(engine.equipItem('test-weapon').accepted).toBe(true);
    expect(engine.state.rpg.equipment.weapon).toBe('test-weapon');
    expect(engine.state.entities[0]?.combat?.attackBonus).toBe(engine.progression.derivedStats.attack);
  });

  it('拒绝无效范围、方向与伤害定义', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const base = { id: 'bad', shape: { kind: 'circle' as const, center: { x: 0, y: 0, z: 0 }, radius: 10 }, hitbox: areaHitbox() };
    expect(() => engine.resolveAreaAttack(engine.state.playerId, { ...base, shape: { ...base.shape, radius: 0 } })).toThrow();
    expect(() => engine.resolveAreaAttack(engine.state.playerId, { ...base, hitbox: areaHitbox(-1) })).toThrow();
    expect(() => engine.resolveAreaAttack(999, base)).toThrow();
  });
});
