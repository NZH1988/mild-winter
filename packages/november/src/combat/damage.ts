/** 伤害计算、元素系统、护甲、暴击 */

import type { DamageInfo, HitProperty, HurtProperty, StatusEffect } from '../types';

export interface DamageContext {
  attacker: {
    stats: { atk: number; critRate: number; critDmg: number; elementAtk: Record<string, number> };
    buffs: Map<string, number>;
  };
  defender: {
    stats: { def: number; mdef: number; elementRes: Record<string, number>; maxHp: number };
    debuffs: Map<string, number>;
    armor: number;
  };
  damageInfo: DamageInfo;
  hitboxProps: HitProperty[];
  hurtboxProps: HurtProperty[];
  /** 暴击骰值（0~1）。缺省时按「不暴击」处理，保证确定性——不要用随机数兜底 */
  critRoll?: number;
}

/** 计算最终伤害 */
export function calculateDamage(ctx: DamageContext): { damage: number; isCrit: boolean; isBlocked: boolean; details: DamageDetail[] } {
  const { attacker, defender, damageInfo, hitboxProps, hurtboxProps } = ctx;
  const details: DamageDetail[] = [];
  
  let baseDamage = damageInfo.amount;
  let isCrit = false;
  let isBlocked = false;
  let isImmune = false;
  
  // 1. 基础伤害类型调整
  if (damageInfo.type === 'physical') {
    // 物理伤害：攻击力 - 防御力
    const atk = attacker.stats.atk * (1 + (attacker.buffs.get('atk%') || 0));
    const def = defender.stats.def * (1 + (defender.debuffs.get('def%') || 0));
    baseDamage = Math.max(1, baseDamage + atk - def);
    details.push({ stage: 'physical', value: baseDamage, desc: `ATK ${atk.toFixed(1)} - DEF ${def.toFixed(1)}` });
  } else if (damageInfo.type === 'magical') {
    // 魔法伤害：攻击力 - 魔防
    const matk = attacker.stats.atk * (1 + (attacker.buffs.get('matk%') || 0));
    const mdef = defender.stats.mdef * (1 + (defender.debuffs.get('mdef%') || 0));
    baseDamage = Math.max(1, baseDamage + matk - mdef);
    details.push({ stage: 'magical', value: baseDamage, desc: `MATK ${matk.toFixed(1)} - MDEF ${mdef.toFixed(1)}` });
  } else if (damageInfo.type === 'true') {
    // 真实伤害：无视防御
    details.push({ stage: 'true', value: baseDamage, desc: '真实伤害无视防御' });
  } else if (damageInfo.type === 'heal') {
    // 治疗
    return { damage: -baseDamage, isCrit: false, isBlocked: false, details: [{ stage: 'heal', value: -baseDamage, desc: '治疗' }] };
  }
  // 'true' 类型已在上面处理，这里不会再走到
  
  // 2. 元素加成/减免
  if (damageInfo.element) {
    const atkBonus = attacker.stats.elementAtk[damageInfo.element] || 0;
    const res = defender.stats.elementRes[damageInfo.element] || 0;
    const multiplier = 1 + atkBonus - res;
    baseDamage *= Math.max(0.1, multiplier);
    details.push({ stage: 'element', value: baseDamage, desc: `${damageInfo.element} 加成 ${(atkBonus*100).toFixed(0)}% - 抗性 ${(res*100).toFixed(0)}%` });
  }
  
  // 3. 暴击判定
  const critRate = Math.min(1, (attacker.stats.critRate || 0) + (attacker.buffs.get('critRate') || 0));
  // 确定性：调用方不传 critRoll 时默认**不暴击**（critRate 已夹到 ≤1，1 < critRate 恒为假）。
  // 引擎侧一律传 this.rng.next()（core.ts），全引擎不再有任何随机数回退。
  const critRoll = ctx.critRoll ?? 1;
  if (critRoll < critRate) {
    isCrit = true;
    const critDmg = (attacker.stats.critDmg || 1.5) + (attacker.buffs.get('critDmg') || 0);
    baseDamage *= critDmg;
    details.push({ stage: 'crit', value: baseDamage, desc: `暴击 ${(critDmg*100).toFixed(0)}%` });
  }
  
  // 4. 护甲/格挡
  if (defender.armor > 0 && !hitboxProps.includes('armor-break')) {
    const reduction = Math.min(0.9, defender.armor / (defender.armor + 100));
    const reduced = Math.floor(baseDamage * reduction);
    baseDamage -= reduced;
    if (baseDamage <= 0) {
      isBlocked = true;
      baseDamage = 0;
    }
    details.push({ stage: 'armor', value: baseDamage, desc: `护甲减免 ${reduction.toFixed(0)}%` });
  }
  
  // 5. 属性修正
  if (hitboxProps.includes('grab') && hurtboxProps.includes('grab-immune')) {
    baseDamage = 0;
    isImmune = true;
    details.push({ stage: 'immune', value: 0, desc: '抓取免疫' });
  }
  if (hitboxProps.includes('projectile') && hurtboxProps.includes('projectile-immune')) {
    baseDamage = 0;
    isImmune = true;
    details.push({ stage: 'immune', value: 0, desc: '投射物免疫' });
  }
  
  // 6. 最小伤害 1（非治疗/格挡/免疫；heal 已在上面 early return）
  if (!isBlocked && !isImmune) {
    baseDamage = Math.max(1, Math.floor(baseDamage));
  }
  
  return { damage: isBlocked || isImmune ? 0 : baseDamage, isCrit, isBlocked, details };
}

export interface DamageDetail {
  stage: string;
  value: number;
  desc: string;
}

/** 应用伤害到实体 */
export function applyDamage(
  entity: any, // CombatState
  damage: number,
  isCrit: boolean,
  sourceId: string
): { newEntity: any; killed: boolean } {
  const newEntity = { ...entity };
  newEntity.hp = Math.max(0, newEntity.hp - damage);
  newEntity.lastHitBy = sourceId;
  
  // 连击计数
  if (damage > 0) {
    newEntity.comboCount += 1;
  }
  
  const killed = newEntity.hp <= 0;
  if (killed) newEntity.hp = 0;
  
  return { newEntity, killed };
}

/** 状态效果处理 */
export function applyStatusEffect(
  entity: any, // CombatState
  effect: StatusEffect
): any {
  const newEntity = { ...entity, statusEffects: [...entity.statusEffects] };
  const existingIndex = newEntity.statusEffects.findIndex((e: StatusEffect) => e.id === effect.id);
  
  if (existingIndex >= 0) {
    const existing = newEntity.statusEffects[existingIndex];
    newEntity.statusEffects[existingIndex] = {
      ...existing,
      stacks: Math.min(existing.stacks + effect.stacks, 99),
      duration: Math.max(existing.duration, effect.duration),
    };
  } else {
    newEntity.statusEffects.push({ ...effect });
  }
  
  return newEntity;
}

export function tickStatusEffects(entity: any, frames = 1): any {
  const newEntity = { ...entity };
  newEntity.statusEffects = newEntity.statusEffects
    .map((e: StatusEffect) => {
      const next = { ...e, duration: e.duration - frames };
      if (e.tickRate && e.duration % e.tickRate < frames) {
        if (e.type === 'burn' || e.type === 'poison') {
          newEntity.hp = Math.max(0, newEntity.hp - 5 * e.stacks);
        } else if (e.type === 'regen') {
          newEntity.hp = Math.min(newEntity.maxHp, newEntity.hp + 3 * e.stacks);
        }
      }
      return next;
    })
    .filter((e: StatusEffect) => e.duration > 0);

  newEntity.hp = Math.min(newEntity.maxHp, newEntity.hp);
  return newEntity;
}