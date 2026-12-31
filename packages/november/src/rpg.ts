import { createWeaponState } from './types.js';
import { novemberError } from './errors.js';
import type { WeaponDefinition } from './types.js';
import { RpgProfile as SharedRpgProfile, RPG_VERSION as SHARED_RPG_VERSION, resolveRpgConfig as resolveSharedRpgConfig } from '@mildwinter/shared/rpg';
import type { DeathReward, DeathRewardResult, EquipmentSlot, ItemDefinition as SharedItemDefinition, ItemDefinitionOptions as SharedItemDefinitionOptions, RpgAttribute, RpgBaseStats, RpgCombatState, RpgConfig as SharedRpgConfig, RpgConfigOptions as SharedRpgConfigOptions, RpgProfileAccess, RpgResult, RpgSnapshot as SharedRpgSnapshot, RpgState, XpGainResult } from '@mildwinter/shared/rpg';

export * from '@mildwinter/shared/rpg';
export const RPG_VERSION = SHARED_RPG_VERSION;

export type ItemDefinition = SharedItemDefinition<WeaponDefinition>;
export type ItemDefinitionOptions = SharedItemDefinitionOptions<WeaponDefinition>;
export type RpgConfig = SharedRpgConfig<WeaponDefinition>;
export type RpgConfigOptions = SharedRpgConfigOptions<WeaponDefinition>;
export type RpgSnapshot = SharedRpgSnapshot<WeaponDefinition>;

export interface NovemberRpgProfileAccess extends Omit<RpgProfileAccess<WeaponDefinition>, 'claimDeathReward'> {
  claimDeathReward(entityId: string, reward?: DeathReward): DeathRewardResult;
}

function novemberWeaponFactory(weapon: Partial<WeaponDefinition>): WeaponDefinition {
  return createWeaponState(weapon).definition;
}

export function resolveRpgConfig(options: RpgConfigOptions = {}): RpgConfig {
  return resolveSharedRpgConfig({
    ...options,
    baseStats: {
      ...options.baseStats,
      attack: options.baseStats?.attack ?? 10,
      defense: options.baseStats?.defense ?? 5,
      maxMp: options.baseStats?.maxMp ?? 50,
    },
  }, novemberWeaponFactory);
}

export class RpgProfile {
  readonly config: RpgConfig;
  state: RpgState;
  private readonly profile: SharedRpgProfile<WeaponDefinition>;

  constructor(config: RpgConfig, state?: RpgState) {
    this.profile = new SharedRpgProfile(config, state, novemberWeaponFactory);
    this.config = this.profile.config;
    this.state = this.profile.state;
  }

  static create(options: RpgConfigOptions = {}): RpgProfile {
    return new RpgProfile(resolveRpgConfig(options));
  }

  static fromSnapshot(snapshot: RpgSnapshot): RpgProfile {
    if (!snapshot || snapshot.version !== RPG_VERSION || !snapshot.config || snapshot.config.version !== RPG_VERSION || !snapshot.state) {
      throw novemberError('Invalid RPG snapshot', 'rpg-snapshot-invalid');
    }
    return new RpgProfile(snapshot.config, snapshot.state);
  }

  get xpToNext(): number { return this.profile.xpToNext; }
  get derivedStats(): RpgBaseStats { return this.profile.derivedStats; }

  gainXp(amount: number): XpGainResult { return this.profile.gainXp(amount); }
  spendAttribute(attribute: RpgAttribute): RpgResult { return this.profile.spendAttribute(attribute); }
  addItem(itemId: string, quantity = 1): RpgResult { return this.profile.addItem(itemId, quantity); }
  removeItem(itemId: string, quantity = 1): RpgResult { return this.profile.removeItem(itemId, quantity); }
  buyItem(itemId: string, quantity = 1): RpgResult { return this.profile.buyItem(itemId, quantity); }
  sellItem(itemId: string, quantity = 1): RpgResult { return this.profile.sellItem(itemId, quantity); }
  equipItem(itemId: string): RpgResult { return this.profile.equipItem(itemId); }
  unequipItem(slot: EquipmentSlot): RpgResult { return this.profile.unequipItem(slot); }
  useItem(itemId: string, combat?: RpgCombatState): RpgResult { return this.profile.useItem(itemId, combat); }
  claimDeathReward(entityId: string, reward?: DeathReward): DeathRewardResult {
    return this.profile.claimDeathReward(entityId, reward);
  }
  createSnapshot(): RpgSnapshot { return this.profile.createSnapshot(); }

  restoreSnapshot(snapshot: RpgSnapshot): void {
    this.profile.restoreSnapshot(snapshot);
    this.state = this.profile.state;
  }
}
