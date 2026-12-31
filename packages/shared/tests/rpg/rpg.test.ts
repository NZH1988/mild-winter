import { describe, expect, it } from 'vitest';
import { RpgProfile, type RpgConfigOptions } from '../../src/rpg/index';

function options(): RpgConfigOptions<{ damage: number }> {
  return {
    maxLevel: 4,
    xpBase: 100,
    xpGrowth: 1,
    inventoryLimit: 3,
    startingCurrency: 50,
    items: {
      sword: {
        id: 'sword', name: '剑', slot: 'weapon', price: 30, maxStack: 1,
        requiredLevel: 3, attack: 6, weapon: { damage: 20 },
      },
      potion: {
        id: 'potion', name: '复合药剂', slot: 'consumable', price: 10, maxStack: 5,
        consumable: { hp: 30, mp: 15 },
      },
    },
    rewards: {
      grunt: { xp: 40, currency: 15, items: [{ itemId: 'potion', quantity: 1 }] },
    },
  };
}

const weaponFactory = (weapon: Partial<{ damage: number }>) => ({ damage: weapon.damage ?? 1 });

describe('shared RPG core', () => {
  it('grows levels and attributes without engine dependencies', () => {
    const profile = RpgProfile.create(options(), weaponFactory);
    expect(profile.gainXp(250)).toEqual({ accepted: true, levelsGained: 2 });
    expect(profile.state).toMatchObject({
      level: 3,
      xp: 50,
      attributePoints: 6,
      attributes: { strength: 2, agility: 2, vitality: 2, intelligence: 2 },
    });
    expect(profile.spendAttribute('strength')).toEqual({ accepted: true });
    expect(profile.derivedStats.attack).toBe(7);
  });

  it('keeps purchases atomic and equipment level checked', () => {
    const profile = RpgProfile.create({ ...options(), startingItems: { sword: 1, potion: 5 } }, weaponFactory);
    expect(profile.equipItem('sword').accepted).toBe(false);
    const before = structuredClone(profile.state);
    expect(profile.buyItem('potion').accepted).toBe(false);
    expect(profile.state).toEqual(before);
    profile.gainXp(200);
    expect(profile.equipItem('sword')).toEqual({ accepted: true });
    expect(profile.config.items.sword?.weapon).toEqual({ damage: 20 });
  });

  it('accepts a combined consumable when any effect remains effective', () => {
    const profile = RpgProfile.create({ ...options(), startingItems: { potion: 1 } }, weaponFactory);
    const combat = { hp: 100, maxHp: 100, mp: 50, maxMp: 100 };
    expect(profile.useItem('potion', combat)).toEqual({ accepted: true });
    expect(combat).toMatchObject({ hp: 100, mp: 65 });
    expect(profile.state.inventory).toEqual([]);
  });

  it('rejects impossible attribute growth and under-leveled equipment in snapshots', () => {
    const profile = RpgProfile.create({ ...options(), startingItems: { sword: 1 } }, weaponFactory);
    const attributes = profile.createSnapshot();
    attributes.state.attributes.strength = 999;
    expect(() => RpgProfile.fromSnapshot(attributes, weaponFactory)).toThrow(/attribute (growth|spending)/);

    const equipment = profile.createSnapshot();
    equipment.state.equipment.weapon = 'sword';
    expect(() => RpgProfile.fromSnapshot(equipment, weaponFactory)).toThrow(/equipment/);

    const configVersion = profile.createSnapshot();
    configVersion.config.version = '0.0.0';
    expect(() => RpgProfile.fromSnapshot(configVersion, weaponFactory)).toThrow(/Invalid RPG snapshot/);
  });

  it('does not consume death tokens for malformed or overflowing rewards', () => {
    const profile = RpgProfile.create(options(), weaponFactory);
    expect(profile.claimDeathReward('enemy-1', { xp: -1, currency: 0 }).accepted).toBe(false);
    expect(profile.state.handledDeaths).toEqual([]);
    profile.state.currency = Number.MAX_SAFE_INTEGER;
    expect(profile.claimDeathReward('enemy-1', { xp: 0, currency: 1 }).accepted).toBe(false);
    expect(profile.state.handledDeaths).toEqual([]);
    profile.state.currency = 0;
    expect(profile.claimDeathReward('enemy-1', profile.config.rewards.grunt)).toMatchObject({ accepted: true, xp: 40, currency: 15 });
    expect(profile.claimDeathReward('enemy-1', profile.config.rewards.grunt).accepted).toBe(false);
  });

  it('keeps snapshots detached and supports string entity IDs', () => {
    const profile = RpgProfile.create(options(), weaponFactory);
    profile.claimDeathReward('enemy/alpha', { xp: 0, currency: 0 });
    const snapshot = profile.createSnapshot();
    const restored = RpgProfile.fromSnapshot(snapshot, weaponFactory);
    expect(restored.state).toEqual(profile.state);
    snapshot.state.handledDeaths.push('other');
    expect(restored.state.handledDeaths).toEqual(['enemy/alpha']);
  });

  it('runs a non-idempotent weapon factory only when resolving new options', () => {
    let calls = 0;
    const factory = (weapon: Partial<{ damage: number }>) => {
      calls++;
      return { damage: (weapon.damage ?? 0) + 1 };
    };
    const profile = RpgProfile.create(options(), factory);
    expect(calls).toBe(1);
    expect(profile.config.items.sword?.weapon).toEqual({ damage: 21 });
    const restored = RpgProfile.fromSnapshot(profile.createSnapshot(), factory);
    expect(calls).toBe(1);
    expect(restored.config.items.sword?.weapon).toEqual({ damage: 21 });
  });

  it('rejects removing equipped items and supports weapons without a weapon definition', () => {
    const profile = RpgProfile.create({
      ...options(),
      items: {
        ...options().items,
        bare: { id: 'bare', name: '近战装备', slot: 'weapon', price: 1, maxStack: 1 },
      },
      startingItems: { sword: 1, bare: 1 },
    }, weaponFactory);
    profile.gainXp(200);
    expect(profile.equipItem('sword')).toEqual({ accepted: true });
    const before = structuredClone(profile.state);
    expect(profile.removeItem('sword').accepted).toBe(false);
    expect(profile.state).toEqual(before);
    expect(() => profile.createSnapshot()).not.toThrow();
    expect(profile.unequipItem('weapon')).toEqual({ accepted: true });
    expect(profile.removeItem('sword')).toEqual({ accepted: true });
    expect(profile.equipItem('bare')).toEqual({ accepted: true });
    expect(() => RpgProfile.fromSnapshot(profile.createSnapshot(), weaponFactory)).not.toThrow();
  });

  it('rolls back level growth when attribute points or attributes overflow', () => {
    const profile = RpgProfile.create({
      ...options(), maxLevel: 3, xpBase: 1, xpGrowth: 1,
      perLevel: { attributePoints: Number.MAX_SAFE_INTEGER },
    }, weaponFactory);
    const before = structuredClone(profile.state);
    expect(profile.gainXp(2).accepted).toBe(false);
    expect(profile.state).toEqual(before);

    const growth = RpgProfile.create({
      ...options(), maxLevel: 2, xpBase: 1, xpGrowth: 1, items: {}, rewards: {},
      baseAttributes: { strength: Number.MAX_SAFE_INTEGER },
      perLevel: { attributePoints: 1, attributes: { strength: 1 } },
    }, weaponFactory);
    const growthBefore = structuredClone(growth.state);
    expect(growth.gainXp(1).accepted).toBe(false);
    expect(growth.state).toEqual(growthBefore);
  });

  it('rejects attribute spending that would exceed the safe integer range', () => {
    const profile = RpgProfile.create({
      ...options(), maxLevel: 2, xpBase: 1, xpGrowth: 1, items: {}, rewards: {},
      baseAttributes: { strength: Number.MAX_SAFE_INTEGER - 1 },
      perLevel: { attributePoints: 1, attributes: { strength: 1 } },
    }, weaponFactory);
    expect(profile.gainXp(1)).toEqual({ accepted: true, levelsGained: 1 });
    const before = structuredClone(profile.state);
    expect(profile.spendAttribute('strength').accepted).toBe(false);
    expect(profile.state).toEqual(before);
  });

  it('does not consume death tokens when reward growth is invalid', () => {
    const profile = RpgProfile.create({
      ...options(), maxLevel: 3, xpBase: 1, xpGrowth: 1,
      perLevel: { attributePoints: Number.MAX_SAFE_INTEGER },
    }, weaponFactory);
    const before = structuredClone(profile.state);
    expect(profile.claimDeathReward('overflow', { xp: 2, currency: 5 }).accepted).toBe(false);
    expect(profile.state).toEqual(before);
  });

  it('keeps consumables and combat state unchanged when their XP effect overflows', () => {
    const profile = RpgProfile.create({
      ...options(), maxLevel: 2, xpBase: Number.MAX_SAFE_INTEGER, xpGrowth: 1, rewards: {},
      items: {
        tonic: { id: 'tonic', name: '经验药剂', slot: 'consumable', price: 1, maxStack: 1, consumable: { hp: 10, xp: 2 } },
      },
      startingItems: { tonic: 1 },
    }, weaponFactory);
    profile.state.xp = Number.MAX_SAFE_INTEGER - 1;
    const combat = { hp: 50, maxHp: 100, mp: 50, maxMp: 100 };
    const before = structuredClone(profile.state);
    expect(profile.useItem('tonic', combat).accepted).toBe(false);
    expect(profile.state).toEqual(before);
    expect(combat).toEqual({ hp: 50, maxHp: 100, mp: 50, maxMp: 100 });
  });
});
