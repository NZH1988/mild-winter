import { describe, expect, it } from 'vitest';
import {
  GameEngine, RpgProfile, createCombatState, createWeaponState, resolveCombat,
  tickCombatState, vec3, type GameEventHooks, type RpgConfigOptions, type RpgWeaponFactory, type WeaponDefinition,
} from '../src/index.js';
import { hitbox, input, testLevel } from './fixtures.js';
import { payloadOf, withPayload } from './envelope-helpers.js';

function rpgOptions(): RpgConfigOptions {
  return {
    maxLevel: 4,
    xpBase: 100,
    xpGrowth: 1,
    inventoryLimit: 4,
    startingCurrency: 50,
    items: {
      sword: {
        id: 'sword', name: '练习剑', slot: 'weapon', price: 30, maxStack: 1,
        requiredLevel: 3, attack: 6, maxHp: 10, attributes: { strength: 2 },
        weapon: { damage: 30, range: 700, magazineSize: 6, reserveAmmo: 12 },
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
  const level = testLevel({ spawnPoints: [
    { id: 'player', type: 'player', pos: vec3(64, 64, 32) },
    { id: 'enemy', type: 'enemy', pos: vec3(128, 64, 32), enemyId: 'grunt' },
  ] });
  const engine = new GameEngine(level, 1, {}, hooks, options);
  const player = engine.state.entities.find(entity => entity.id === engine.state.playerId)!;
  const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
  player.facing8 = 2;
  enemy.ai = undefined;
  enemy.combat = createCombatState(100);
  enemy.meta.rewardId = 'grunt';
  return engine;
}

function enemyOf(engine: GameEngine) {
  return engine.state.entities.find(entity => entity.type === 'enemy')!;
}

function killDirect(engine: GameEngine): number {
  const enemy = enemyOf(engine);
  const player = engine.state.entities.find(entity => entity.id === engine.state.playerId)!;
  engine.state = resolveCombat(engine.state, [{
    attackerId: player.id,
    targetId: enemy.id,
    hurtboxId: 'body',
    hitbox: hitbox({ damage: 100, offset: vec3(), size: vec3(1, 1, 1), knockback: vec3(), hitStun: 0 }),
  }]);
  return enemy.id;
}

describe('December RPG profile and progression', () => {
  it('normalizes partial weapons through the December weapon factory', () => {
    const profile = RpgProfile.create({
      items: {
        sword: {
          id: 'sword', name: '剑', slot: 'weapon', price: 1, maxStack: 1,
          weapon: { damage: 7 },
        },
      },
    });
    expect(profile.config.items.sword?.weapon).toMatchObject({
      id: 'december-service-pistol', damage: 7, magazineSize: 12, reserveAmmo: 48,
    });
    expect(profile.config.items.sword?.weapon?.magazineSize).toBe(12);
    expect(profile.derivedStats).toEqual({ maxHp: 100, maxMp: 100, attack: 0, defense: 0, moveSpeed: 1 });
  });

  it('runs a non-idempotent weapon factory once for create, resolved config and snapshot restore', () => {
    let calls = 0;
    const factory: RpgWeaponFactory<WeaponDefinition> = weapon => {
      calls++;
      return { ...createWeaponState(weapon).definition, id: `forged-${calls}` };
    };
    const options: RpgConfigOptions<WeaponDefinition> = {
      items: {
        sword: {
          id: 'sword', name: '铸造剑', slot: 'weapon', price: 1, maxStack: 1,
          weapon: { damage: 7 },
        },
      },
    };

    const profile = RpgProfile.create(options, factory);
    expect(calls).toBe(1);
    expect(profile.config.items.sword?.weapon?.id).toBe('forged-1');

    const fromResolvedConfig = new RpgProfile(profile.config, undefined, factory);
    expect(calls).toBe(1);
    expect(fromResolvedConfig.config.items.sword?.weapon?.id).toBe('forged-1');

    const restored = RpgProfile.fromSnapshot(profile.createSnapshot(), factory);
    expect(calls).toBe(1);
    expect(restored.config.items.sword?.weapon?.id).toBe('forged-1');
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
  });

  it('synchronizes player stats and spends attribute points through engine operations', () => {
    const engine = setupEngine();
    expect(engine.state.entities[0]!.combat).toMatchObject({ attackBonus: 0, defense: 0, moveSpeedMultiplier: 1 });
    expect(enemyOf(engine).combat).toMatchObject({ attackBonus: 0, defense: 0, moveSpeedMultiplier: 1 });
    expect(engine.gainExperience(200)).toEqual({ accepted: true, levelsGained: 2 });
    expect(engine.spendAttribute('strength')).toEqual({ accepted: true });
    expect(engine.state.entities[0]!.combat).toMatchObject({ maxHp: 116, maxMp: 112, attackBonus: 7, defense: 2 });
    expect(engine.progression.state.attributePoints).toBe(5);
  });

  it('keeps the authoritative RPG state object stable when operations are rejected', () => {
    const engine = setupEngine();
    const authoritative = engine.state.rpg;
    const before = structuredClone(authoritative);
    const rejected = [
      () => engine.gainExperience(-1),
      () => engine.grantItem('missing'),
      () => engine.removeItem('potion'),
      () => engine.equipItem('sword'),
      () => engine.unequipItem('weapon'),
    ];

    for (const operation of rejected) {
      expect(operation().accepted).toBe(false);
      expect(engine.state.rpg).toBe(authoritative);
      expect(engine.state.rpg).toEqual(before);
    }
  });

  it('keeps facade state/config detached and preserves unrelated manual weapons and ammo', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    const exposed = engine.progression.state;
    exposed.currency = 999;
    const config = engine.progression.config;
    config.items.sword!.weapon!.damage = 999;
    expect(engine.progression.state.currency).toBe(50);
    expect(engine.progression.config.items.sword?.weapon?.damage).toBe(30);

    const manual = createWeaponState({ damage: 7 });
    engine.state.entities[0]!.weapon = manual;
    engine.gainExperience(100);
    expect(engine.state.entities[0]!.weapon).toBe(manual);

    engine.gainExperience(100);
    expect(engine.equipItem('sword')).toEqual({ accepted: true });
    engine.step(input({ attack: true }));
    const player = engine.state.entities[0]!;
    const ammo = player.weapon!.ammo;
    expect(ammo).toBe(5);
    engine.spendAttribute('strength');
    engine.gainExperience(20);
    expect(player.weapon!.ammo).toBe(ammo);
    expect(engine.unequipItem('weapon')).toEqual({ accepted: true });
    expect(player.weapon).toBeUndefined();
    expect(player.meta.rpgWeaponItemId).toBeUndefined();
  });

  it('rejects manual RPG weapon replacement and allows manual weapons again after unequip', () => {
    const options = { ...rpgOptions(), startingItems: { sword: 1 } };
    const engine = setupEngine(options);
    engine.gainExperience(200);
    engine.equipWeapon(1, { id: 'manual-before-rpg', damage: 9 });
    const manualSnapshot = engine.createSnapshot();
    engine.restoreSnapshot(manualSnapshot);
    expect(engine.state.entities[0]!.weapon?.definition.id).toBe('manual-before-rpg');
    expect(engine.state.entities[0]!.meta.rpgWeaponItemId).toBeUndefined();

    expect(engine.equipItem('sword').accepted).toBe(true);
    const rpgWeapon = engine.state.entities[0]!.weapon;
    const rpgSnapshot = engine.createSnapshot();
    expect(() => engine.equipWeapon(1, { id: 'manual-override', damage: 99 }))
      .toThrow(/RPG 武器.*unequipItem/);
    expect(engine.state.entities[0]!.weapon).toBe(rpgWeapon);
    expect(engine.state.entities[0]!.meta.rpgWeaponItemId).toBe('sword');
    expect(engine.createSnapshot()).toEqual(rpgSnapshot);

    expect(engine.unequipItem('weapon').accepted).toBe(true);
    expect(engine.state.entities[0]!.weapon).toBeUndefined();
    engine.equipWeapon(1, { id: 'manual-after-rpg', damage: 11 });
    const snapshot = engine.createSnapshot();
    const restored = setupEngine(options);
    restored.restoreSnapshot(snapshot);
    expect(restored.state.entities[0]!.weapon?.definition.id).toBe('manual-after-rpg');
    expect(restored.state.entities[0]!.meta.rpgWeaponItemId).toBeUndefined();
    expect(restored.createSnapshot()).toEqual(snapshot);
  });

  it('supports economy, equipment and consumables without resetting ammunition', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1, potion: 2 } });
    engine.gainExperience(200);
    expect(engine.buyItem('armor')).toEqual({ accepted: true });
    expect(engine.equipItem('sword')).toEqual({ accepted: true });
    expect(engine.equipItem('armor')).toEqual({ accepted: true });
    engine.step(input({ attack: true }));
    const player = engine.state.entities[0]!;
    const ammo = player.weapon!.ammo;
    player.combat!.hp = 50;
    expect(engine.useItem('potion')).toEqual({ accepted: true });
    expect(player.combat!.hp).toBe(80);
    expect(engine.progression.state.xp).toBe(20);
    expect(engine.sellItem('potion')).toEqual({ accepted: true });
    expect(engine.progression.state.currency).toBe(20);
    expect(player.weapon!.ammo).toBe(ammo);
    expect(engine.unequipItem('armor')).toEqual({ accepted: true });
    expect(engine.removeItem('armor')).toEqual({ accepted: true });
  });

  it('uses RPG attack and defense while retaining zero-default damage formulas', () => {
    const defaults = setupEngine();
    const defaultEnemy = enemyOf(defaults);
    defaultEnemy.hurtboxes[0]!.armor = 4;
    const defaultResult = resolveCombat(defaults.state, [{
      attackerId: 1, targetId: defaultEnemy.id, hurtboxId: 'body',
      hitbox: hitbox({ damage: 10, offset: vec3(), size: vec3(1, 1, 1), knockback: vec3(), hitStun: 0 }),
    }]);
    expect(defaultResult.entities.find(entity => entity.id === defaultEnemy.id)?.combat?.hp).toBe(94);

    const engine = setupEngine({ ...rpgOptions(), baseStats: { attack: 7, defense: 5 } });
    const enemy = enemyOf(engine);
    enemy.combat!.defense = 4;
    engine.state = resolveCombat(engine.state, [{
      attackerId: 1, targetId: enemy.id, hurtboxId: 'body',
      hitbox: hitbox({ damage: 20, offset: vec3(), size: vec3(1, 1, 1), knockback: vec3(), hitStun: 0 }),
    }]);
    expect(enemyOf(engine).combat!.hp).toBe(77);
    enemyOf(engine).combat!.statusEffects.push({ id: 'burn', type: 'burn', stacks: 3, duration: 1, tickRate: 1, sourceId: 1 });
    expect(tickCombatState(enemyOf(engine), 1 / 60, engine.state).combat!.hp).toBe(71);
  });
});

describe('December RPG death rewards', () => {
  it.each(['direct', 'dot', 'fall'] as const)('grants %s death rewards exactly once', path => {
    const engine = setupEngine();
    const enemy = enemyOf(engine);
    const enemyId = enemy.id;
    if (path === 'direct') killDirect(engine);
    if (path === 'dot') {
      enemy.combat!.hp = 1;
      enemy.combat!.statusEffects.push({ id: 'poison', type: 'poison', stacks: 5, duration: 1, tickRate: 1, sourceId: 1 });
    }
    if (path === 'fall') {
      enemy.pos.z = -300;
      enemy.physics!.pos.z = -300;
      enemy.physics!.prevPos.z = -300;
    }
    engine.step();
    engine.step();
    expect(engine.progression.state.xp).toBe(40);
    expect(engine.progression.state.currency).toBe(65);
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
    expect(engine.progression.state.handledDeaths).toEqual([String(enemyId)]);
    expect(engine.claimDeathReward(enemyId, engine.progression.config.rewards.grunt).accepted).toBe(false);
  });

  it('does not treat despawn as death and consumes a token when rewardId is missing', () => {
    const despawned = setupEngine();
    const despawnedId = enemyOf(despawned).id;
    despawned.despawnEntity(despawnedId);
    despawned.step();
    expect(despawned.progression.state.handledDeaths).toEqual([]);

    const missing = setupEngine();
    const missingId = enemyOf(missing).id;
    delete enemyOf(missing).meta.rewardId;
    killDirect(missing);
    missing.step();
    expect(missing.progression.state.handledDeaths).toEqual([String(missingId)]);
    expect(missing.progression.state.xp).toBe(0);
    expect(missing.progression.state.currency).toBe(50);
  });

  it('handles player fall/lose rewards without relying on onDeath', () => {
    let deaths = 0;
    const engine = setupEngine({ ...rpgOptions(), rewards: { player: { xp: 5, currency: 7 } } }, {
      onDeath: () => { deaths++; },
    });
    const player = engine.state.entities[0]!;
    player.meta.rewardId = 'player';
    player.pos.z = -300;
    player.physics!.pos.z = -300;
    player.physics!.prevPos.z = -300;
    engine.step();
    expect(engine.state.status).toBe('lost:fall');
    expect(deaths).toBe(0);
    expect(engine.progression.state.handledDeaths).toEqual(['1']);
    expect(engine.progression.state.currency).toBe(57);
  });

  it('does not reward a living player who is despawned into lost:hp', () => {
    const engine = setupEngine({ ...rpgOptions(), rewards: { player: { xp: 5, currency: 7 } } });
    const player = engine.state.entities[0]!;
    player.meta.rewardId = 'player';
    engine.despawnEntity(player.id);
    engine.step();

    expect(engine.state.status).toBe('lost:hp');
    expect(player.combat!.hp).toBe(100);
    expect(engine.progression.state.handledDeaths).toEqual([]);
    expect(engine.progression.state.currency).toBe(50);
  });

  it('rewards a real player HP death only once', () => {
    const engine = setupEngine({ ...rpgOptions(), rewards: { player: { xp: 5, currency: 7 } } });
    const player = engine.state.entities[0]!;
    player.meta.rewardId = 'player';
    player.combat!.hp = 0;
    engine.step();

    expect(engine.state.status).toBe('lost:hp');
    expect(engine.progression.state.handledDeaths).toEqual(['1']);
    expect(engine.progression.state.currency).toBe(57);
    (engine as unknown as { processDeathRewards(): void }).processDeathRewards();
    expect(engine.progression.state.handledDeaths).toEqual(['1']);
    expect(engine.progression.state.currency).toBe(57);
  });

  it('keeps lost:time rewards once without treating the living player as an HP death', () => {
    const engine = setupEngine({ ...rpgOptions(), rewards: { player: { xp: 5, currency: 7 } } });
    const player = engine.state.entities[0]!;
    player.meta.rewardId = 'player';
    engine.state.timeLimit = 1 / 60;
    engine.step();

    expect(engine.state.status).toBe('lost:time');
    expect(player.combat!.hp).toBe(100);
    expect(engine.progression.state.handledDeaths).toEqual(['1']);
    expect(engine.progression.state.currency).toBe(57);
    (engine as unknown as { processDeathRewards(): void }).processDeathRewards();
    expect(engine.progression.state.handledDeaths).toEqual(['1']);
    expect(engine.progression.state.currency).toBe(57);
  });

  it('keeps XP and currency when reward drops do not fit', () => {
    const options = rpgOptions();
    const engine = setupEngine({
      ...options,
      inventoryLimit: 1,
      startingItems: { potion: 1 },
      items: { ...options.items, potion: { ...options.items!.potion!, maxStack: 1 } },
    });
    killDirect(engine);
    engine.step();
    expect(engine.progression.state.xp).toBe(40);
    expect(engine.progression.state.currency).toBe(65);
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
  });
});

describe('December RPG snapshots and replay', () => {
  it('restores RPG state, player stats and weapon ammo together', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    engine.gainExperience(200);
    engine.equipItem('sword');
    engine.step(input({ attack: true }));
    const snapshot = engine.createSnapshot();
    const expectedAmmo = engine.state.entities[0]!.weapon!.ammo;
    expect(() => structuredClone(engine.state)).not.toThrow();
    engine.gainExperience(500);
    engine.state.entities[0]!.combat!.hp = 1;
    engine.restoreSnapshot(snapshot);
    expect(engine.progression.state.level).toBe(3);
    expect(engine.state.entities[0]!.combat!.hp).toBe(126);
    expect(engine.state.entities[0]!.weapon!.ammo).toBe(expectedAmmo);
    expect(engine.createSnapshot()).toEqual(snapshot);
  });

  it('rejects impossible RPG state and tampered player stats or RPG weapons', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    engine.gainExperience(200);
    engine.equipItem('sword');
    const snapshot = engine.createSnapshot();

    const rpgTamper = structuredClone(snapshot);
    rpgTamper.state.rpg.currency = -1;
    rpgTamper.rpg.state.currency = -1;
    expect(() => engine.restoreSnapshot(rpgTamper)).toThrow(/progression values/);

    const versionTamper = structuredClone(snapshot);
    versionTamper.rpg.version = '0.0.0';
    expect(() => engine.restoreSnapshot(versionTamper)).toThrow(/Invalid RPG snapshot/);

    const configVersionTamper = structuredClone(snapshot);
    configVersionTamper.rpg.config.version = '0.0.0';
    expect(() => engine.restoreSnapshot(configVersionTamper)).toThrow(/Invalid RPG snapshot/);

    const configTamper = structuredClone(snapshot);
    configTamper.rpg.config.items.sword!.weapon!.damage = Number.NaN;
    expect(() => engine.restoreSnapshot(configTamper)).toThrow(/武器数值/);

    const statsTamper = structuredClone(snapshot);
    statsTamper.state.entities.find(entity => entity.id === statsTamper.state.playerId)!.combat!.attackBonus = 999;
    expect(() => engine.restoreSnapshot(statsTamper)).toThrow(/player RPG stats/);

    const weaponTamper = structuredClone(snapshot);
    weaponTamper.state.entities.find(entity => entity.id === weaponTamper.state.playerId)!.weapon!.definition.damage = 999;
    expect(() => engine.restoreSnapshot(weaponTamper)).toThrow(/RPG weapon definition/);
    expect(engine.createSnapshot()).toEqual(snapshot);
  });

  it('replays every RPG operation and deterministic death rewards', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    const enemyId = enemyOf(engine).id;
    enemyOf(engine).combat!.hp = 1;
    engine.startReplayRecording();
    engine.gainExperience(200);
    engine.grantItem('potion', 2);
    engine.buyItem('armor');
    engine.equipItem('sword');
    engine.equipItem('armor');
    engine.spendAttribute('strength');
    engine.useItem('potion');
    engine.sellItem('potion');
    engine.grantItem('potion');
    engine.removeItem('potion');
    engine.unequipItem('armor');
    engine.removeItem('armor');
    engine.unequipItem('weapon');
    engine.equipItem('sword');
    engine.claimDeathReward('manual', { xp: 1, currency: 2 });
    engine.step(input({ attack: true }));
    engine.step();
    const replay = engine.stopRecording();
    const expected = engine.createSnapshot();
    const rpgTypes = new Set((payloadOf(replay).operations ?? [])
      .filter(operation => operation.type === 'rpg')
      .map(operation => operation.operation.type));
    expect(rpgTypes).toEqual(new Set([
      'gain-xp', 'grant-item', 'remove-item', 'buy', 'sell', 'equip', 'unequip', 'use', 'spend-attribute', 'death-reward',
    ]));
    expect(engine.progression.state.handledDeaths).toEqual(['manual', String(enemyId)]);

    const restored = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } });
    restored.replay(replay);
    expect(restored.createSnapshot()).toEqual(expected);
  });

  it('detects tampered RPG replay operations', () => {
    const engine = setupEngine();
    engine.startReplayRecording();
    engine.gainExperience(100);
    const replay = engine.stopRecording();
    const payload = payloadOf(replay);
    const operation = payload.operations?.find(item => item.type === 'rpg');
    expect(operation?.type).toBe('rpg');
    if (operation?.type === 'rpg' && operation.operation.type === 'gain-xp') operation.operation.amount = 101;
    expect(() => engine.replay(withPayload(replay, payload))).toThrow(/RPG 校验/);
  });

  it('does not double-record reentrant hook mutations and replays them through the hook', () => {
    let engine: GameEngine;
    engine = setupEngine(rpgOptions(), { onDeath: () => { engine.gainExperience(10); } });
    enemyOf(engine).combat!.hp = 1;
    engine.equipWeapon(1, { damage: 100 });
    engine.startReplayRecording();
    engine.step(input({ attack: true }));
    engine.step();
    const replay = engine.stopRecording();
    const expected = engine.createSnapshot();
    expect(engine.progression.state.xp).toBe(50);
    expect((payloadOf(replay).operations ?? []).some(operation => operation.type === 'rpg')).toBe(false);
    engine.replay(replay);
    expect(engine.createSnapshot()).toEqual(expected);
    expect(engine.progression.state.xp).toBe(50);
  });

  it('exposes compact progression through the engine progression face (W-126-B: transparency face removed)', () => {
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
