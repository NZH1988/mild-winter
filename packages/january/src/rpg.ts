import { createWeaponState } from './combat/index.js';
import { RpgProfile as SharedRpgProfile, RPG_VERSION as SHARED_RPG_VERSION, resolveRpgConfig as resolveSharedRpgConfig } from '@mildwinter/shared/rpg';
import type { DeathReward, DeathRewardResult, ItemDefinition as SharedItemDefinition, ItemDefinitionOptions as SharedItemDefinitionOptions, RpgConfig as SharedRpgConfig, RpgConfigOptions as SharedRpgConfigOptions, RpgProfileAccess, RpgSnapshot as SharedRpgSnapshot, RpgState } from '@mildwinter/shared/rpg';
import type { WeaponDefinition } from './types.js';

export * from '@mildwinter/shared/rpg';
export const RPG_VERSION = SHARED_RPG_VERSION;

export type ItemDefinition = SharedItemDefinition<WeaponDefinition>;
export type ItemDefinitionOptions = SharedItemDefinitionOptions<WeaponDefinition>;
export type RpgConfig = SharedRpgConfig<WeaponDefinition>;
export type RpgConfigOptions = SharedRpgConfigOptions<WeaponDefinition>;
export type RpgSnapshot = SharedRpgSnapshot<WeaponDefinition>;

export interface JanuaryRpgProfileAccess extends Omit<RpgProfileAccess<WeaponDefinition>, 'claimDeathReward'> {
  claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult;
}

function januaryWeaponFactory(weapon: Partial<WeaponDefinition>): WeaponDefinition {
  return createWeaponState(weapon).definition;
}

export function resolveRpgConfig(options: RpgConfigOptions = {}): RpgConfig {
  return resolveSharedRpgConfig(options, januaryWeaponFactory);
}

export class RpgProfile extends SharedRpgProfile<WeaponDefinition> {
  constructor(config: RpgConfig, state?: RpgState) {
    super(config, state, januaryWeaponFactory);
  }

  override claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult {
    return super.claimDeathReward(String(entityId), reward);
  }
}
