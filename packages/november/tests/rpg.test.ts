import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import { createCombatState } from '../src/combat';
import { createWeaponState, NOV_ENGINE_VERSION } from '../src/types';
import { RpgProfile, RPG_VERSION, resolveRpgConfig } from '../src/rpg';
import type { RpgConfigOptions } from '../src/rpg';
import type { DeterministicSnapshot, Entity, Hitbox, InputFrame, LevelConfig, SnapshotEntity } from '../src/types';
import { payloadOf, withPayload } from './envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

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
        weapon: { damage: 30, range: 700, fireInterval: 8, magazineSize: 6, reserveAmmo: 12, reloadFrames: 45, hitpause: 0 },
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

function makeLevel(withEnemy = true, triggers: LevelConfig['triggers'] = []): LevelConfig {
  return {
    id: 'rpg',
    name: 'RPG',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 300, y: 496 }, type: 'player' },
      ...(withEnemy ? [{ id: 'e', pos: { x: 650, y: 496 }, type: 'enemy' as const, enemyId: 'grunt' }] : []),
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [],
    triggers,
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-rpg',
  };
}

function setupEngine(options: RpgConfigOptions = rpgOptions(), level = makeLevel()): GameEngine {
  const engine = new GameEngine({ level, seed: 42, rpg: options });
  const enemy = Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy');
  if (enemy) {
    delete enemy.ai;
    enemy.data.rewardId = 'grunt';
  }
  return engine;
}

function input(frame: number, buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function attackInput(engine: GameEngine): InputFrame {
  return input(engine.state.frame, { attack: { pressed: true, released: false, held: true, heldFrames: 1 } });
}

function enemyOf(engine: GameEngine): Entity {
  return Array.from(engine.state.entities.values()).find(entity => entity.type === 'enemy')!;
}

function playerOf(snapshot: DeterministicSnapshot): SnapshotEntity {
  return snapshot.entities.find(entity => entity.id === 'player')!;
}

const hitbox: Hitbox = {
  id: 'rpg-hit', shape: 'circle', offset: { x: 0, y: 0 }, size: { x: 8, y: 8 },
  damage: 20, knockback: { x: 0, y: 0 }, hitstun: 0, hitpause: 0, properties: [],
};

describe('November RPG profile and progression', () => {
  it('aligns versions, normalizes November weapons and preserves legacy defaults', () => {
    expect(NOV_ENGINE_VERSION).toBe('0.9.0');
    expect(RPG_VERSION).toBe('1.0.0');
    expect(resolveRpgConfig().baseStats).toMatchObject({ attack: 10, defense: 5, maxMp: 50, moveSpeed: 1 });
    // W-132（exactOptionalPropertyTypes 适配）：旧仓写的是 `baseStats: { attack: undefined, defense: undefined, maxMp: undefined }`，
    // 新契约下不能往可选键写 undefined 值（D-025 采甲：缺省即缺键）→ 改成不传这三个键。
    // 【语义等价·已核读法】`resolveRpgConfig` 读的是 `finite(options.baseStats?.attack, 0, ...)`，
    // 用的是可选链 + 回落，**键缺失与键为 undefined 完全同义**，断言方向不变（仍是「回落默认值」）。
    // 【断言对象未消失】本条断言的仍是「未指定时回落默认 attack/defense/maxMp」。
    expect(resolveRpgConfig({ baseStats: {} }).baseStats)
      .toMatchObject({ attack: 10, defense: 5, maxMp: 50 });
    const profile = RpgProfile.create({
      items: { gun: { id: 'gun', name: '枪', slot: 'weapon', price: 1, maxStack: 1, weapon: { damage: 7 } } },
    });
    expect(profile.config.items.gun?.weapon).toMatchObject({ id: 'service-pistol', damage: 7, magazineSize: 12 });

    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    expect(engine.state.entities.get('player')!.combat).toMatchObject({
      hp: 100, maxHp: 100, attack: 10, defense: 5, critRate: 0.1, moveSpeedMultiplier: 1,
    });
    expect(enemyOf(engine).combat).toMatchObject({ hp: 50, maxHp: 50, attack: 10, defense: 5 });
    expect(createCombatState({ hp: 60, maxHp: 60 })).toMatchObject({ attack: 10, defense: 5, critRate: 0.1, moveSpeedMultiplier: 1 });
  });

  it('processes multiple levels, attributes and the max-level cap', () => {
    const engine = setupEngine({
      ...rpgOptions(),
      baseAttributes: { strength: 2, agility: 1, vitality: 3, intelligence: 4 },
      baseStats: { maxHp: 80, attack: 5, defense: 2, moveSpeed: 1 },
    });
    expect(engine.gainExperience(700)).toEqual({ accepted: true, levelsGained: 3 });
    expect(engine.progression.state).toMatchObject({
      level: 4, xp: 0, attributePoints: 9,
      attributes: { strength: 5, agility: 4, vitality: 6, intelligence: 7 },
    });
    expect(engine.progression.derivedStats).toEqual({ maxHp: 128, maxMp: 92, attack: 17, defense: 8, moveSpeed: 1.04 });
    expect(engine.state.entities.get('player')!.combat).toMatchObject({
      maxHp: 128, hp: 128, maxMp: 92, mp: 92, attack: 17, defense: 8, moveSpeedMultiplier: 1.04,
    });
    expect(engine.spendAttribute('strength')).toEqual({ accepted: true });
    expect(engine.state.entities.get('player')!.combat!.attack).toBe(19);
    expect(engine.gainExperience(99)).toEqual({ accepted: true, levelsGained: 0 });
    expect(engine.progression.state.xp).toBe(0);
  });

  it('uses synchronized attack and defense in combat damage', () => {
    const engine = setupEngine({ ...rpgOptions(), baseStats: { attack: 7, defense: 5 } });
    const player = engine.state.entities.get('player')!;
    const enemy = enemyOf(engine);
    player.combat!.critRate = 0;
    enemy.combat!.defense = 4;
    engine.equipWeapon('player', { ...hitbox, range: 700 });
    engine.injectInput(attackInput(engine));
    engine.update(PHYSICS_DT);
    expect(enemyOf(engine).combat!.hp).toBe(27);
  });
});

describe('November RPG inventory and equipment', () => {
  it('buys, equips, fires, consumes, sells and unequips without resetting ammo', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1, armor: 1, potion: 2 } }, makeLevel(false));
    expect(engine.equipItem('sword').accepted).toBe(false);
    engine.gainExperience(200);
    expect(engine.equipItem('sword')).toEqual({ accepted: true });
    let player = engine.state.entities.get('player')!;
    expect(player.weapon?.definition.damage).toBe(30);
    expect(player.data.rpgWeaponItemId).toBe('sword');

    engine.injectInput(attackInput(engine));
    engine.update(PHYSICS_DT);
    player = engine.state.entities.get('player')!;
    expect(player.weapon!.ammo).toBe(5);
    const weapon = player.weapon!;
    weapon.cooldownFrames = 7;
    weapon.reloadFramesRemaining = 12;
    expect(engine.equipItem('armor')).toEqual({ accepted: true });
    expect(engine.state.entities.get('player')!.weapon).toBe(weapon);
    expect(weapon).toMatchObject({ ammo: 5, cooldownFrames: 7, reloadFramesRemaining: 12 });
    engine.spendAttribute('strength');
    engine.gainExperience(20);
    expect(engine.state.entities.get('player')!.weapon).toBe(weapon);
    expect(weapon!.ammo).toBe(5);

    expect(engine.buyItem('potion')).toEqual({ accepted: true });
    player = engine.state.entities.get('player')!;
    player.combat!.hp = 50;
    expect(engine.useItem('potion')).toEqual({ accepted: true });
    expect(engine.state.entities.get('player')!.combat!.hp).toBe(80);
    expect(engine.progression.state.xp).toBe(40);
    expect(engine.sellItem('sword').accepted).toBe(false);
    expect(engine.unequipItem('armor')).toEqual({ accepted: true });
    expect(engine.sellItem('armor')).toEqual({ accepted: true });
    expect(engine.removeItem('potion')).toEqual({ accepted: true });
    expect(engine.progression.state.currency).toBe(80);
    expect(engine.unequipItem('weapon')).toEqual({ accepted: true });
    expect(engine.state.entities.get('player')!.weapon).toBeUndefined();
    expect(engine.state.entities.get('player')!.data.rpgWeaponItemId).toBeUndefined();
  });

  it('does not replace an unrelated manual weapon during stat synchronization', () => {
    const engine = setupEngine();
    const manual = createWeaponState({ damage: 7 });
    engine.state.entities.get('player')!.weapon = manual;
    engine.gainExperience(100);
    expect(engine.state.entities.get('player')!.weapon).toBe(manual);
    expect(engine.state.entities.get('player')!.data.rpgWeaponItemId).toBeUndefined();
  });

  it('rejects manual weapon overrides while an RPG weapon is equipped', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } }, makeLevel(false));
    engine.gainExperience(200);
    engine.equipItem('sword');
    expectErrorCode(() => engine.equipWeapon('player', { damage: 7 }), 'rpg-weapon-equipped');
    const snapshot = engine.createSnapshot();
    expect(() => engine.restoreSnapshot(snapshot)).not.toThrow();

    engine.unequipItem('weapon');
    const manual = engine.equipWeapon('player', { damage: 7 });
    expect(engine.state.entities.get('player')!.weapon).toBe(manual);
    expect(() => engine.restoreSnapshot(engine.createSnapshot())).not.toThrow();
  });
});

describe('November RPG death rewards', () => {
  it.each(['direct', 'dot', 'fall'] as const)('grants %s death rewards exactly once', path => {
    const engine = setupEngine();
    const enemy = enemyOf(engine);
    if (path === 'direct') {
      engine.equipWeapon('player', { ...hitbox, damage: 100, range: 700 });
      engine.injectInput(attackInput(engine));
    } else if (path === 'dot') {
      enemy.combat!.hp = 5;
      enemy.combat!.statusEffects.push({ id: 'poison', type: 'poison', stacks: 1, duration: 1, tickRate: 1, sourceId: 'player' });
    } else {
      enemy.physics.data = { outOfBounds: true };
    }
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    expect(engine.progression.state).toMatchObject({ level: 1, xp: 40, currency: 65 });
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
    expect(engine.progression.state.handledDeaths).toEqual([enemy.id]);
    expect(enemyOf(engine).active).toBe(false);
    expect(engine.claimDeathReward(enemy.id, engine.progression.config.rewards.grunt).accepted).toBe(false);
  });

  it.each([119, 120])('keeps generated enemy death IDs valid at the shared boundary (%s-character enemyId)', enemyIdLength => {
    const level = makeLevel();
    level.spawnPoints[1]!.enemyId = 'x'.repeat(enemyIdLength);
    const engine = setupEngine(rpgOptions(), level);
    const enemy = enemyOf(engine);
    expect(enemy.id.length).toBeLessThanOrEqual(128);
    enemy.physics.data = { outOfBounds: true };
    engine.update(PHYSICS_DT);
    expect(engine.progression.state.handledDeaths).toEqual([enemy.id]);
    expect(engine.progression.state).toMatchObject({ xp: 40, currency: 65 });
  });

  it('pays rewards before death-trigger custom actions run', () => {
    const customAction = { type: 'custom', data: { type: 'after-death' } } as unknown as LevelConfig['triggers'][number]['actions'][number];
    const level = makeLevel(true, [{
      id: 'death-check', aabb: { min: { x: 270, y: 450 }, max: { x: 330, y: 530 } },
      type: 'once', condition: { type: 'press', button: 'attack' }, actions: [customAction], cooldown: 0,
    }]);
    const engine = setupEngine(rpgOptions(), level);
    enemyOf(engine).combat!.hp = 0;
    let xpAtTrigger = -1;
    engine.setCustomActionHandler((action: { type: string; data?: { type?: string } }) => {
      if (action.type === 'custom' && action.data?.type === 'after-death') xpAtTrigger = engine.progression.state.xp;
    });
    engine.injectInput(attackInput(engine));
    engine.update(PHYSICS_DT);
    expect(xpAtTrigger).toBe(40);
  });

  it('consumes one death token for missing rewards and ignores despawns', () => {
    for (const rewardId of ['missing', undefined]) {
      const engine = setupEngine();
      const enemy = enemyOf(engine);
      if (rewardId) enemy.data.rewardId = rewardId;
      else delete enemy.data.rewardId;
      enemy.combat!.hp = 0;
      engine.update(PHYSICS_DT);
      engine.update(PHYSICS_DT);
      expect(engine.progression.state.handledDeaths).toEqual([enemy.id]);
      expect(engine.progression.state.xp).toBe(0);
      expect(engine.progression.state.currency).toBe(50);
    }
    const engine = setupEngine();
    const enemy = enemyOf(engine);
    enemy.active = false;
    engine.update(PHYSICS_DT);
    expect(engine.progression.state.handledDeaths).toEqual([]);
    expect(engine.progression.state.currency).toBe(50);
  });

  it('keeps XP and currency when reward drops do not fit', () => {
    const base = rpgOptions();
    const engine = setupEngine({
      ...base,
      inventoryLimit: 1,
      startingItems: { potion: 1 },
      items: { ...base.items!, potion: { ...base.items!.potion!, maxStack: 1 } },
    });
    enemyOf(engine).physics.data = { outOfBounds: true };
    engine.update(PHYSICS_DT);
    expect(engine.progression.state).toMatchObject({ xp: 40, currency: 65 });
    expect(engine.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);
  });
});

describe('November RPG snapshots and native contract', () => {
  it('restores RPG state, player stats and weapon ammo together and rejects tampering', () => {
    const engine = setupEngine({ ...rpgOptions(), startingItems: { sword: 1 } }, makeLevel(false));
    engine.gainExperience(200);
    engine.equipItem('sword');
    const player = engine.state.entities.get('player')!;
    player.weapon!.ammo = 4;
    player.weapon!.reserveAmmo = 7;
    const snapshot = engine.createSnapshot();
    engine.gainExperience(500);
    engine.state.entities.get('player')!.combat!.hp = 1;
    engine.restoreSnapshot(snapshot);
    expect(engine.progression.state.level).toBe(3);
    expect(engine.state.entities.get('player')!.combat).toMatchObject({ hp: 126, maxHp: 126, attack: 25 });
    expect(engine.state.entities.get('player')!.weapon).toMatchObject({ ammo: 4, reserveAmmo: 7 });
    expect(engine.createSnapshot()).toEqual(snapshot);

    const invalidState = structuredClone(snapshot);
    invalidState.rpg.state.currency = -1;
    expect(() => engine.restoreSnapshot(invalidState)).toThrow();
    const validStateTamper = structuredClone(snapshot);
    validStateTamper.rpg.state.currency = 999;
    expectErrorCode(() => engine.restoreSnapshot(validStateTamper), 'snapshot-checksum-mismatch');
    const statsTamper = structuredClone(snapshot);
    playerOf(statsTamper).combat!.attack = 999;
    expectErrorCode(() => engine.restoreSnapshot(statsTamper), 'snapshot-rpg-stats-inconsistent');
    const mpTamper = structuredClone(snapshot);
    playerOf(mpTamper).combat!.maxMp = 999;
    expectErrorCode(() => engine.restoreSnapshot(mpTamper), 'snapshot-rpg-stats-inconsistent');
    const rpgVersionTamper = structuredClone(snapshot);
    rpgVersionTamper.rpg.version = '0.0.0';
    expectErrorCode(() => engine.restoreSnapshot(rpgVersionTamper), 'rpg-snapshot-invalid');
    const rpgConfigVersionTamper = structuredClone(snapshot.rpg);
    rpgConfigVersionTamper.config.version = '0.0.0';
    expectErrorCode(() => RpgProfile.fromSnapshot(rpgConfigVersionTamper), 'rpg-snapshot-invalid');
    const weaponTamper = structuredClone(snapshot);
    playerOf(weaponTamper).weapon!.definition.damage = 999;
    expectErrorCode(() => engine.restoreSnapshot(weaponTamper), 'snapshot-rpg-weapon-definition-inconsistent');
  });

  it('keeps facade state/config/derived stats detached and includes RPG in checksums', () => {
    const engine = setupEngine();
    const before = engine.computeChecksum();
    const exposed = engine.progression.state;
    exposed.currency = 999;
    engine.progression.config.items.potion!.price = 999;
    engine.progression.derivedStats.attack = 999;
    expect(engine.progression.state.currency).toBe(50);
    expect(engine.progression.config.items.potion!.price).toBe(10);
    expect(engine.progression.derivedStats.attack).toBe(10);
    engine.gainExperience(1);
    expect(engine.computeChecksum()).not.toBe(before);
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

describe('November RPG replay', () => {
  it('replays every shared operation in order with deterministic results', () => {
    const options = { ...rpgOptions(), startingItems: { sword: 1, armor: 1, potion: 2 } };
    const engine = setupEngine(options);
    engine.startReplayRecording();
    engine.gainExperience(200);
    engine.grantItem('potion');
    engine.removeItem('potion');
    engine.buyItem('potion');
    engine.sellItem('potion');
    engine.equipItem('sword');
    engine.useItem('potion');
    engine.spendAttribute('strength');
    engine.unequipItem('armor');
    engine.equipItem('armor');
    engine.unequipItem('armor');
    engine.claimDeathReward('manual', engine.progression.config.rewards.grunt);
    engine.injectInput(attackInput(engine));
    engine.update(PHYSICS_DT);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    expect(new Set(replay.operations.map(entry => entry.operation.type))).toEqual(new Set([
      'gain-xp', 'grant-item', 'remove-item', 'buy', 'sell', 'equip', 'use',
      'spend-attribute', 'unequip', 'death-reward',
    ]));
    const expected = engine.createSnapshot();
    const restored = setupEngine(options);
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(expected);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
  });

  it('records facade mutations while preventing direct state mutation', () => {
    const engine = setupEngine();
    engine.startReplayRecording();
    engine.progression.state.currency = 999;
    engine.progression.gainXp(100);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.operations.some(entry => entry.type === 'rpg' && entry.operation.type === 'gain-xp')).toBe(true);
    const restored = setupEngine();
    restored.replay(envelope);
    expect(restored.progression.state.level).toBe(2);
    expect(restored.progression.state.currency).toBe(50);
  });

  it('does not double-record RPG mutations invoked reentrantly from fixed-step hooks', () => {
    const customAction = { type: 'custom', data: { type: 'hook' } } as unknown as LevelConfig['triggers'][number]['actions'][number];
    const level = makeLevel(false, [{
      id: 'hook', aabb: { min: { x: 270, y: 450 }, max: { x: 330, y: 530 } },
      type: 'once', condition: { type: 'press', button: 'attack' }, actions: [customAction], cooldown: 0,
    }]);
    let engine = setupEngine(rpgOptions(), level);
    engine.setCustomActionHandler((action: { type: string; data?: { type?: string } }) => {
      if (action.type === 'custom' && action.data?.type === 'hook') engine.gainExperience(10);
    });
    engine.startReplayRecording();
    engine.injectInput(attackInput(engine));
    engine.update(PHYSICS_DT);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    expect(engine.progression.state.xp).toBe(10);
    expect(replay.operations).toEqual([]);

    const restored = setupEngine(rpgOptions(), level);
    restored.setCustomActionHandler((action: { type: string; data?: { type?: string } }) => {
      if (action.type === 'custom' && action.data?.type === 'hook') restored.gainExperience(10);
    });
    restored.replay(envelope);
    expect(restored.progression.state.xp).toBe(10);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
  });

  it('detects tampered RPG replay operations', () => {
    const engine = setupEngine();
    engine.startReplayRecording();
    engine.gainExperience(100);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const operation = replay.operations.find(entry => entry.type === 'rpg');
    expect(operation?.type).toBe('rpg');
    if (operation?.operation.type === 'gain-xp') operation.operation.amount = 101;
    const restored = setupEngine();
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-rpg-operation-checksum-mismatch');
  });
});
