/** 战斗层统一导出 */

import type { CombatState, StatusEffect } from '../types';

export function createCombatState(overrides: Partial<CombatState> = {}): CombatState {
  const state: CombatState = {
    hp: 100,
    maxHp: 100,
    mp: 50,
    maxMp: 50,
    attack: 10,
    defense: 5,
    critRate: 0.1,
    moveSpeedMultiplier: 1,
    meter: 0,
    maxMeter: 100,
    guard: 50,
    maxGuard: 50,
    guarding: false,
    guardStunFrames: 0,
    parryWindowFrames: 0,
    counterWindowFrames: 0,
    parryFailFrames: 0,
    cooldowns: {},
    invincFrames: 0,
    armorFrames: 0,
    hitstunFrames: 0,
    hitstopFrames: 0,
    knockdown: false,
    airborne: false,
    comboCount: 0,
    statusEffects: [],
    ...overrides,
  };
  state.cooldowns = { ...(overrides.cooldowns ?? {}) };
  state.statusEffects = overrides.statusEffects?.map((effect: StatusEffect) => ({ ...effect })) ?? [];
  return state;
}

export * from './hitbox';
export * from './shooting';
export * from './damage';
export * from './knockback';
export * from './hit-pause';
export * from './fighting';