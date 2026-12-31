import { createWeaponState, validateWeaponDefinition, type WeaponDefinition } from './types.js';
import {
  RpgProfile as SharedRpgProfile,
  RPG_VERSION as SHARED_RPG_VERSION,
  resolveRpgConfig as resolveSharedRpgConfig,
  type DeathReward,
  type DeathRewardResult,
  type ItemDefinition as SharedItemDefinition,
  type ItemDefinitionOptions as SharedItemDefinitionOptions,
  type RpgConfig as SharedRpgConfig,
  type RpgConfigOptions as SharedRpgConfigOptions,
  type RpgOperation as SharedRpgOperation,
  type RpgProfileAccess,
  type RpgResult,
  type RpgSnapshot as SharedRpgSnapshot,
  type RpgState,
  type RpgWeaponFactory,
} from '@mildwinter/shared/rpg';

export * from '@mildwinter/shared/rpg';
export const RPG_VERSION = SHARED_RPG_VERSION;

export type ItemDefinition<TWeapon extends object = WeaponDefinition> = SharedItemDefinition<TWeapon>;
export type ItemDefinitionOptions<TWeapon extends object = WeaponDefinition> = SharedItemDefinitionOptions<TWeapon>;
export type RpgConfig<TWeapon extends object = WeaponDefinition> = SharedRpgConfig<TWeapon>;
export type RpgConfigOptions<TWeapon extends object = WeaponDefinition> = SharedRpgConfigOptions<TWeapon>;
export type RpgSnapshot<TWeapon extends object = WeaponDefinition> = SharedRpgSnapshot<TWeapon>;
/** shared RPG 操作加 December 金币与技能分配；同样进入有序回放。 */
export type RpgOperation = SharedRpgOperation
  | { type: 'currency'; amount: number }
  | { type: 'allocate-skill'; skillId: string };

export interface DecemberRpgProfileAccess extends Omit<RpgProfileAccess<WeaponDefinition>, 'claimDeathReward'> {
  claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult;
  addCurrency(amount: number): RpgResult;
}

function decemberWeaponFactory(weapon: Partial<WeaponDefinition>): WeaponDefinition {
  return createWeaponState(weapon).definition;
}

function resolveWeaponFactory<TWeapon extends object>(factory?: RpgWeaponFactory<TWeapon>): RpgWeaponFactory<TWeapon> {
  return factory ?? (decemberWeaponFactory as unknown as RpgWeaponFactory<TWeapon>);
}

export function resolveRpgConfig(options: RpgConfigOptions = {}): RpgConfig {
  return resolveSharedRpgConfig(options, decemberWeaponFactory);
}

export class RpgProfile<TWeapon extends object = WeaponDefinition> extends SharedRpgProfile<TWeapon> {
  constructor(config: RpgConfig<TWeapon>, state?: RpgState, weaponFactory?: RpgWeaponFactory<TWeapon>) {
    const factory = resolveWeaponFactory(weaponFactory);
    super(config, state, factory);
    if (weaponFactory === undefined) {
      for (const item of Object.values(this.config.items)) {
        if (item.weapon) validateWeaponDefinition(item.weapon as unknown as WeaponDefinition);
      }
    }
  }

  static override create<TWeapon extends object = WeaponDefinition>(options: RpgConfigOptions<NoInfer<TWeapon>> = {}, weaponFactory?: RpgWeaponFactory<TWeapon>): RpgProfile<TWeapon> {
    const factory = resolveWeaponFactory(weaponFactory);
    return new RpgProfile(resolveSharedRpgConfig(options, factory), undefined, weaponFactory);
  }

  static override fromSnapshot<TWeapon extends object = WeaponDefinition>(snapshot: RpgSnapshot<TWeapon>, weaponFactory?: RpgWeaponFactory<TWeapon>): RpgProfile<TWeapon> {
    if (!snapshot || snapshot.version !== RPG_VERSION || !snapshot.config || !snapshot.state) throw new Error('Invalid RPG snapshot');
    if (snapshot.config.version !== RPG_VERSION) throw new Error('Invalid RPG snapshot config version');
    return new RpgProfile(snapshot.config, snapshot.state, weaponFactory);
  }

  override claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult {
    return super.claimDeathReward(String(entityId), reward);
  }

  addCurrency(amount: number): RpgResult {
    if (!Number.isSafeInteger(amount) || amount < 0) return { accepted: false, reason: '金币数量无效' };
    if (!Number.isSafeInteger(this.state.currency + amount)) return { accepted: false, reason: '金币溢出' };
    this.state.currency += amount;
    return { accepted: true };
  }
}
