import { describe, expect, it } from 'vitest';
import {
  GameEngine, RpgProfile, addStatus, applyDamage, applyEnvironmentalDamage,
  checksum, createArenaLevel, createCombatState, createWeaponState, emptyInput,
  tickCombatState, vec3,
  type GameEventHooks, type Hitbox, type RpgConfigOptions,
} from '../src/index.js';
import { payloadOf, withPayload } from './envelope-helpers.js';

function rpgOptions(): RpgConfigOptions {
  return {
    maxLevel: 4,
    xpBase: 100,
    xpGrowth: 1,
    inventoryLimit: 3,
    startingCurrency: 50,
    items: {
      sword: {
        id: 'sword', name: '练习剑', slot: 'weapon', price: 30, maxStack: 1,
        requiredLevel: 3, attack: 6, maxHp: 10, attributes: { strength: 2 },
        weapon: { damage: 30, range: 20, magazineSize: 6, reserveAmmo: 12 },
      },
      armor: {
        id: 'armor', name: '皮甲', slot: 'armor', price: 40, maxStack: 1,
        requiredLevel: 2, defense: 4, maxHp: 20,
      },
      potion: {
        id: 'potion', name: '药剂', slot: 'consumable', price: 10, maxStack: 5,
        consumable: { hp: 30, mp: 15, xp: 20 },
      },
    },
    rewards: {
      grunt: { xp: 40, currency: 15, items: [{ itemId: 'potion', quantity: 1 }] },
    },
  };
}

function setupEngine(options: RpgConfigOptions = rpgOptions(), hooks?: GameEventHooks): GameEngine {
  const level = createArenaLevel({
    spawnPoints: [
      { id: 'player', type: 'player', pos: vec3(0, 0.01, 0) },
      { id: 'enemy', type: 'enemy', pos: vec3(0, 0.01, 4), enemyId: 'grunt' },
    ],
  });
  const engine = new GameEngine(level, {
    seed: level.seed, // W-138 保原值: 原回落 level.seed
    aiBehaviors: [], winWhenEnemiesDefeated: false, rpg: options,
    ...(hooks !== undefined ? { hooks } : {}),
  });
  engine.state.camera.yaw = 0;
  engine.state.camera.pitch = 0;
  const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
  delete enemy.ai;
  enemy.combat = createCombatState({ hp: 60, maxHp: 60 });
  enemy.meta.rewardId = 'grunt';
  return engine;
}

const hitbox: Hitbox = {
  id: 'test-hit', offset: vec3(), size: vec3(1, 1, 1), damage: 20,
  knockback: vec3(), hitPause: 0, hitStun: 0, guardStun: 0, flags: [],
};

describe('January RPG progression', () => {
  it('uses finite zero defaults for per-level stat growth', () => {
    const profile = RpgProfile.create();
    expect(profile.config.perLevel).toMatchObject({ maxHp: 0, maxMp: 0, attack: 0, defense: 0, moveSpeed: 0 });
    expect(profile.derivedStats).toEqual({ maxHp: 100, maxMp: 100, attack: 0, defense: 0, moveSpeed: 1 });
  });

  it('processes multiple levels, attributes and the max-level cap', () => {
    const profile = RpgProfile.create({
      ...rpgOptions(),
      baseAttributes: { strength: 2, agility: 1, vitality: 3, intelligence: 4 },
      baseStats: { maxHp: 80, maxMp: 40, attack: 5, defense: 2, moveSpeed: 1 },
    });
    expect(profile.gainXp(700)).toEqual({ accepted: true, levelsGained: 3 });
    expect(profile.state).toMatchObject({
      level: 4, xp: 0, attributePoints: 9,
      attributes: { strength: 5, agility: 4, vitality: 6, intelligence: 7 },
    });
    expect(profile.xpToNext).toBe(0);
    expect(profile.derivedStats).toEqual({ maxHp: 128, maxMp: 82, attack: 17, defense: 8, moveSpeed: 1.04 });
    expect(profile.gainXp(99)).toEqual({ accepted: true, levelsGained: 0 });
    expect(profile.state.xp).toBe(0);
    expect(profile.gainXp(-1).accepted).toBe(false);
  });

  it('spends attribute points only when available', () => {
    const profile = RpgProfile.create(rpgOptions());
    expect(profile.spendAttribute('strength').accepted).toBe(false);
    profile.gainXp(100);
    expect(profile.spendAttribute('strength')).toEqual({ accepted: true });
    expect(profile.state.attributes.strength).toBe(2);
    expect(profile.state.attributePoints).toBe(2);
  });

  it('rejects invalid config and reward references', () => {
    expect(() => RpgProfile.create({ maxLevel: 0 })).toThrow(/等级上限/);
    expect(() => RpgProfile.create({ xpGrowth: 0.5 })).toThrow(/经验曲线/);
    expect(() => RpgProfile.create({ startingItems: { missing: 1 } })).toThrow(/初始物品不存在/);
    expect(() => RpgProfile.create({
      items: { sword: { id: 'other', name: '剑', slot: 'weapon', price: 1, maxStack: 1 } },
    })).toThrow(/ID 与配置键不一致/);
    expect(() => RpgProfile.create({
      rewards: { bad: { xp: 1, currency: 0, items: [{ itemId: 'missing', quantity: 1 }] } },
    })).toThrow(/掉落物品不存在/);
  });
});

describe('January RPG inventory and equipment', () => {
  it('stacks items and rejects additions that exceed capacity atomically', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), inventoryLimit: 2, startingItems: { potion: 2 } });
    expect(profile.addItem('potion', 3)).toEqual({ accepted: true });
    expect(profile.addItem('potion', 1).accepted).toBe(false);
    expect(profile.addItem('sword')).toEqual({ accepted: true });
    const before = checksum(profile.state);
    expect(profile.buyItem('armor').accepted).toBe(false);
    expect(profile.state.currency).toBe(50);
    expect(checksum(profile.state)).toBe(before);
  });

  it('checks funds and quantity before purchases', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), startingCurrency: 25 });
    expect(profile.buyItem('potion', 3).accepted).toBe(false);
    expect(profile.state.currency).toBe(25);
    expect(profile.state.inventory).toEqual([]);
    expect(profile.buyItem('potion', 2)).toEqual({ accepted: true });
    expect(profile.state.currency).toBe(5);
    expect(profile.state.inventory).toEqual([{ itemId: 'potion', quantity: 2 }]);
    expect(profile.buyItem('missing').accepted).toBe(false);
    expect(profile.buyItem('potion', 0).accepted).toBe(false);
  });

  it('enforces equipment level and prevents selling equipped items', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), startingItems: { sword: 1, armor: 1 } });
    expect(profile.equipItem('sword').accepted).toBe(false);
    profile.gainXp(200);
    expect(profile.equipItem('sword')).toEqual({ accepted: true });
    expect(profile.sellItem('sword').accepted).toBe(false);
    expect(profile.equipItem('armor')).toEqual({ accepted: true });
    const before = profile.derivedStats;
    expect(profile.unequipItem('armor')).toEqual({ accepted: true });
    expect(profile.derivedStats.defense).toBeLessThan(before.defense);
    expect(profile.sellItem('armor')).toEqual({ accepted: true });
    expect(profile.state.currency).toBe(90);
  });

  it('applies equipment modifiers to derived stats', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), startingItems: { sword: 1, armor: 1 } });
    const base = profile.derivedStats;
    profile.gainXp(200);
    const leveled = profile.derivedStats;
    profile.equipItem('sword');
    profile.equipItem('armor');
    expect(profile.derivedStats.maxHp).toBe(leveled.maxHp + 30);
    expect(profile.derivedStats.attack).toBe(leveled.attack + 10);
    expect(profile.derivedStats.defense).toBe(leveled.defense + 4);
    expect(base.maxHp).toBe(100);
  });

  it('synchronizes bare weapon equipment and prevents removing equipped items', () => {
    const engine = setupEngine({
      ...rpgOptions(),
      items: {
        ...rpgOptions().items,
        bare: { id: 'bare', name: '近战装备', slot: 'weapon', price: 1, maxStack: 1 },
      },
      startingItems: { sword: 1, bare: 1 },
    });
    engine.gainExperience(200);
    expect(engine.equipItem('sword')).toEqual({ accepted: true });
    const before = checksum(engine.progression.state);
    expect(engine.removeItem('sword').accepted).toBe(false);
    expect(checksum(engine.progression.state)).toBe(before);
    expect(engine.equipItem('bare')).toEqual({ accepted: true });
    expect(engine.player!.weapon).toBeUndefined();
    expect(engine.player!.meta.rpgWeaponItemId).toBe('bare');
    const snapshot = engine.getSnapshot();
    expect(() => engine.restoreSnapshot(snapshot)).not.toThrow();
    expect(engine.player!.weapon).toBeUndefined();
    expect(engine.player!.meta.rpgWeaponItemId).toBe('bare');
  });

  it('consumes healing items and rejects them when unavailable or ineffective', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), startingItems: { potion: 2 } });
    const combat = createCombatState({ hp: 50, mp: 50 });
    expect(profile.useItem('potion', combat)).toEqual({ accepted: true });
    expect(combat.hp).toBe(80);
    expect(combat.mp).toBe(65);
    expect(profile.state.xp).toBe(20);
    expect(profile.state.inventory[0]!.quantity).toBe(1);
    combat.hp = combat.maxHp;
    combat.mp = combat.maxMp;
    expect(profile.useItem('potion', combat)).toEqual({ accepted: true });
    expect(profile.state.xp).toBe(40);
    expect(profile.state.inventory).toEqual([]);
    expect(profile.useItem('potion', combat).accepted).toBe(false);
  });

  it('uses a combined consumable when any of its effects is still effective', () => {
    const profile = RpgProfile.create({
      ...rpgOptions(),
      items: {
        ...rpgOptions().items,
        restore: { id: 'restore', name: '复合恢复', slot: 'consumable', price: 1, maxStack: 2, consumable: { hp: 30, mp: 15 } },
      },
      startingItems: { restore: 2 },
    });
    const combat = createCombatState({ hp: 100, mp: 50 });
    expect(profile.useItem('restore', combat)).toEqual({ accepted: true });
    expect(combat.hp).toBe(100);
    expect(combat.mp).toBe(65);
    expect(profile.state.inventory[0]!.quantity).toBe(1);
    combat.mp = combat.maxMp;
    expect(profile.useItem('restore', combat).accepted).toBe(false);
    expect(profile.state.inventory[0]!.quantity).toBe(1);
  });

  it('keeps snapshots detached and rejects tampered state', () => {
    const profile = RpgProfile.create({ ...rpgOptions(), startingItems: { potion: 2 } });
    profile.gainXp(120);
    const snapshot = profile.createSnapshot();
    const restored = RpgProfile.fromSnapshot(snapshot);
    expect(restored.state).toEqual(profile.state);
    expect(restored.state).not.toBe(profile.state);
    profile.state.inventory[0]!.quantity = 99;
    expect(restored.state.inventory[0]!.quantity).toBe(2);
    const tampered = structuredClone(snapshot);
    tampered.state.currency = -1;
    expect(() => RpgProfile.fromSnapshot(tampered)).toThrow(/progression values/);
  });
});

describe('January RPG combat integration', () => {
  it('synchronizes derived stats, equipped weapons and unrelated progression without resetting ammo', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    const player = engine.player!;
    engine.gainExperience(200);
    expect(player.combat!.maxHp).toBe(116);
    expect(player.combat!.attackBonus).toBe(5);
    expect(engine.equipItem('sword')).toEqual({ accepted: true });
    expect(player.weapon?.definition.damage).toBe(30);
    expect(player.combat!.attackBonus).toBe(15);
    engine.step({ ...emptyInput(), attack: true });
    const ammo = player.weapon!.ammo;
    expect(ammo).toBe(5);
    engine.spendAttribute('strength');
    engine.gainExperience(20);
    expect(player.weapon!.ammo).toBe(ammo);
    expect(engine.unequipItem('weapon')).toEqual({ accepted: true });
    expect(engine.player!.weapon).toBeUndefined();
    expect(engine.player!.combat!.attackBonus).toBe(7);
  });

  it('does not replace a manually assigned weapon during unrelated stat synchronization', () => {
    const engine = setupEngine();
    const manual = createWeaponState({ damage: 7 });
    engine.player!.weapon = manual;
    engine.gainExperience(100);
    expect(engine.player!.weapon).toBe(manual);
  });

  it('uses attack and defense in direct damage and DOT', () => {
    const engine = setupEngine({ ...rpgOptions(), baseStats: { attack: 7, defense: 5 } });
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.combat!.defense = 4;
    const result = applyDamage(player, enemy, hitbox, undefined, engine.state);
    expect(result.damage).toBe(23);
    expect(enemy.combat!.hp).toBe(37);
    addStatus(enemy, { type: 'burn', stacks: 3, duration: 2, tickRate: 1, sourceId: player.id });
    expect(tickCombatState(enemy, 1 / 60, engine.state)).toBe(false);
    expect(enemy.combat!.hp).toBe(31);
  });

  it('routes environmental damage through the shared health mutation', () => {
    const engine = setupEngine();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    const hp = enemy.combat!.hp;
    expect(applyEnvironmentalDamage(enemy, engine.state)).toBe(true);
    expect(enemy.combat!.hp).toBe(0);
    expect(engine.state.stats.damageTaken).toBe(hp);
    expect(applyEnvironmentalDamage(enemy, engine.state)).toBe(false);
  });

  it('keeps engine RPG references valid when growth and rewards roll back', () => {
    const engine = setupEngine({
      ...rpgOptions(), maxLevel: 3, xpBase: 1, xpGrowth: 1,
      perLevel: { attributePoints: Number.MAX_SAFE_INTEGER },
    });
    const before = checksum(engine.state.rpg);
    expect(engine.gainExperience(2).accepted).toBe(false);
    expect(checksum(engine.state.rpg)).toBe(before);
    expect(engine.claimDeathReward('overflow', { xp: 2, currency: 5 }).accepted).toBe(false);
    expect(checksum(engine.state.rpg)).toBe(before);
    expect(engine.progression.state.handledDeaths).toEqual([]);
    expect(() => engine.validateSnapshot(engine.getSnapshot())).not.toThrow();
  });

  it('rolls back an overflowing XP consumable without consuming it or healing', () => {
    const engine = setupEngine({
      ...rpgOptions(), maxLevel: 2, xpBase: Number.MAX_SAFE_INTEGER, xpGrowth: 1, rewards: {},
      items: {
        tonic: { id: 'tonic', name: '经验药剂', slot: 'consumable', price: 1, maxStack: 1, consumable: { hp: 10, xp: 2 } },
      },
      startingItems: { tonic: 1 },
    });
    expect(engine.gainExperience(Number.MAX_SAFE_INTEGER - 1).accepted).toBe(true);
    engine.player!.combat!.hp = 50;
    const before = checksum(engine.state.rpg);
    expect(engine.useItem('tonic').accepted).toBe(false);
    expect(engine.player!.combat!.hp).toBe(50);
    expect(checksum(engine.state.rpg)).toBe(before);
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'tonic', quantity: 1 }]);
    expect(() => engine.validateSnapshot(engine.getSnapshot())).not.toThrow();
  });

  it.each(['direct', 'dot', 'fall'] as const)('grants %s death rewards exactly once', path => {
    const engine = setupEngine();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    if (path === 'direct') applyDamage(engine.player!, enemy, { ...hitbox, damage: 100 }, undefined, engine.state);
    if (path === 'dot') addStatus(enemy, { type: 'poison', stacks: 100, duration: 2, tickRate: 1, sourceId: engine.player!.id });
    if (path === 'fall') {
      delete enemy.physics;
      enemy.pos = vec3(0, -20, 4);
    }
    engine.step();
    engine.step();
    expect(engine.progression.state.level).toBe(1);
    expect(engine.progression.state.xp).toBe(40);
    expect(engine.progression.state.currency).toBe(65);
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
    expect(engine.progression.state.handledDeaths).toEqual([String(enemy.id)]);
    const before = checksum(engine.progression.state);
    expect(engine.progression.claimDeathReward(enemy.id, engine.progression.config.rewards.grunt).accepted).toBe(false);
    expect(checksum(engine.progression.state)).toBe(before);
  });

  it('keeps XP and currency when reward drops do not fit', () => {
    const profile = RpgProfile.create({
      ...rpgOptions(), inventoryLimit: 1, startingItems: { potion: 1 },
      items: { ...rpgOptions().items, potion: { ...rpgOptions().items!.potion!, maxStack: 1 } },
    });
    const result = profile.claimDeathReward('9', profile.config.rewards.grunt);
    expect(result.accepted).toBe(true);
    expect(result.items).toEqual({});
    expect(profile.state.xp).toBe(40);
    expect(profile.state.currency).toBe(65);
    expect(profile.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
  });

  it('restores RPG state and player combat stats together', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    engine.gainExperience(200);
    engine.equipItem('sword');
    engine.step({ ...emptyInput(), attack: true });
    const snapshot = engine.getSnapshot();
    const expectedAmmo = engine.player!.weapon!.ammo;
    engine.gainExperience(500);
    engine.player!.combat!.hp = 1;
    engine.restoreSnapshot(snapshot);
    expect(engine.progression.state.level).toBe(3);
    expect(engine.player!.combat!.hp).toBe(126);
    expect(engine.player!.weapon!.ammo).toBe(expectedAmmo);
    expect(checksum(engine.state.rpg)).toBe(checksum(snapshot.state.rpg));
    const tampered = structuredClone(snapshot);
    tampered.state.rpg.currency = -1;
    expect(() => engine.restoreSnapshot(tampered)).toThrow(/RPG state mismatch|progression values/);
  });

  it('rejects snapshots whose player stats or RPG weapon were tampered with', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    engine.gainExperience(200);
    engine.equipItem('sword');
    const snapshot = engine.getSnapshot();
    const player = snapshot.state.entities.find(entity => entity.id === snapshot.state.playerId)!;
    const statsTamper = structuredClone(snapshot);
    statsTamper.state.entities.find(entity => entity.id === statsTamper.state.playerId)!.combat!.attackBonus = 999;
    expect(() => engine.restoreSnapshot(statsTamper)).toThrow(/player RPG stats/);
    const weaponTamper = structuredClone(snapshot);
    weaponTamper.state.entities.find(entity => entity.id === weaponTamper.state.playerId)!.weapon!.definition.damage = 999;
    expect(() => engine.restoreSnapshot(weaponTamper)).toThrow(/RPG weapon definition/);
    expect(player.combat!.attackBonus).not.toBe(999);
  });

  it('exposes compact progression through the engine progression face (W-150: transparency face removed)', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { potion: 2 } });
    engine.gainExperience(120);
    // 这条在验什么：原透传 progression 观察换引擎面等价读取（progression.state + xpToNext），
    // level/xp/xpToNext/attributePoints/currency/inventory/equipment 全保留，强度不减。
    expect(engine.progression.state).toMatchObject({
      level: 2, xp: 20, attributePoints: 3, currency: 50,
      equipment: { weapon: null, armor: null, accessory: null },
    });
    expect(engine.progression.xpToNext).toBe(100);
    expect(engine.progression.state.inventory.reduce((sum, stack) => sum + stack.quantity, 0)).toBe(2);
  });
});

describe('January RPG replay', () => {
  it('replays economy, equipment, combat and death rewards deterministically', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.combat!.hp = 1;
    engine.startRecording();
    engine.gainExperience(200);
    engine.grantItem('potion', 2);
    engine.equipItem('sword');
    engine.spendAttribute('strength');
    engine.step({ ...emptyInput(), attack: true });
    engine.step();
    engine.step();
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const expected = engine.getSnapshot();
    expect((replay.operations ?? []).some(operation => operation.type === 'rpg')).toBe(true);
    engine.replay(envelope);
    expect(engine.getSnapshot()).toEqual(expected);
    expect(engine.progression.state.currency).toBe(65);
    expect(engine.progression.state.handledDeaths).toEqual([String(enemy.id)]);
  });

  it('records facade mutations while preventing direct state mutation', () => {
    const engine = setupEngine();
    engine.startRecording();
    const exposed = engine.progression.state;
    exposed.currency = 999;
    expect(engine.progression.state.currency).toBe(50);
    engine.progression.gainXp(100);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    expect((replay.operations ?? []).some(operation => operation.type === 'rpg' && operation.operation.type === 'gain-xp')).toBe(true);
    engine.replay(envelope);
    expect(engine.progression.state.level).toBe(2);
  });

  it('does not double-record RPG mutations invoked reentrantly from lifecycle hooks', () => {
    let engine: GameEngine;
    engine = setupEngine(rpgOptions(), { onDeath: () => { engine.gainExperience(10); } });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    delete enemy.physics;
    enemy.pos = vec3(0, -20, 4);
    delete enemy.meta.rewardId;
    engine.startRecording();
    for (let frame = 0; frame < 4; frame++) engine.step();
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    expect(engine.progression.state.xp).toBe(10);
    expect((replay.operations ?? []).some(operation => operation.type === 'rpg')).toBe(false);
    engine.replay(envelope);
    expect(engine.progression.state.xp).toBe(10);
  });

  it('detects tampered RPG replay operations', () => {
    const engine = setupEngine();
    engine.startRecording();
    engine.gainExperience(100);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const operation = (replay.operations ?? []).find(item => item.type === 'rpg');
    expect(operation?.type).toBe('rpg');
    if (operation?.type === 'rpg' && operation.operation.type === 'gain-xp') operation.operation.amount = 101;
    expect(() => engine.replay(withPayload(envelope, replay))).toThrow(/checksum mismatch/i);
  });
});
