/** December 地面 loot：可序列化状态、校验与确定性表现参数。 */

import type { LootKind, LootRarity, LootState, LootStateOptions } from './types.js';

export const LOOT_KINDS = ['gold', 'potion', 'equipment', 'key'] as const satisfies readonly LootKind[];
export const LOOT_RARITIES = ['common', 'magic', 'rare', 'legendary'] as const satisfies readonly LootRarity[];
export const DEFAULT_LOOT_PICKUP_RADIUS = 64;

export const LOOT_RARITY_COLORS: Readonly<Record<LootRarity, string>> = {
  common: '#e2e8f0',
  magic: '#60a5fa',
  rare: '#facc15',
  legendary: '#fb923c',
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function validateLootState(loot: LootState): void {
  if (!loot || !LOOT_KINDS.includes(loot.kind) || !LOOT_RARITIES.includes(loot.rarity)) {
    throw new Error('loot 类型或稀有度无效');
  }
  if (!Number.isSafeInteger(loot.quantity) || loot.quantity < 1) throw new Error('loot 数量必须为正整数');
  if (!Number.isFinite(loot.pickupRadius) || loot.pickupRadius <= 0) throw new Error('loot 拾取半径无效');
  if (!Number.isFinite(loot.phase)) throw new Error('loot 悬浮相位无效');
  if (loot.kind === 'gold') {
    if (loot.itemId !== null || loot.flag !== null) throw new Error('金币 loot 不能绑定物品或 flag');
  } else if (loot.kind === 'key') {
    if (loot.itemId !== null || !validId(loot.flag) || loot.quantity !== 1) throw new Error('钥匙 loot 需要唯一 flag 且数量为一');
  } else if (!validId(loot.itemId) || loot.flag !== null) {
    throw new Error('物品 loot 需要 itemId 且不能绑定 flag');
  }
}

export function createLootState(options: LootStateOptions, phase = 0): LootState {
  const loot: LootState = {
    kind: options.kind,
    rarity: options.rarity ?? 'common',
    itemId: options.itemId ?? null,
    quantity: options.quantity ?? 1,
    flag: options.flag ?? null,
    pickupRadius: options.pickupRadius ?? DEFAULT_LOOT_PICKUP_RADIUS,
    phase,
  };
  validateLootState(loot);
  return loot;
}

export function lootRarityColor(rarity: LootRarity): string {
  return LOOT_RARITY_COLORS[rarity];
}

/** 只由模拟时间与固定相位推导悬浮高度；重复调用不改变任何状态。 */
export function lootHoverOffset(time: number, phase: number, amplitude = 4): number {
  return Math.sin(time * 2.4 + phase) * amplitude;
}
