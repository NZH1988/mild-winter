/** 击退/击飞/硬直/落地缓冲 */

import type { PhysicsBody, Vec2, HitProperty } from '../types';

export interface KnockbackResult {
  newVel: Vec2;
  airborne: boolean;
  knockdown: boolean;
}

/** 计算击退速度 */
export function calculateKnockback(
  baseKnockback: Vec2,
  attackerFacing: number, // 1 = 右，-1 = 左
  defender: PhysicsBody,
  properties: HitProperty[],
  damage: number,
  defenderMaxHp: number,
  direction?: Vec2
): KnockbackResult {
  // 默认沿攻击者左右朝向；射线可显式提供世界方向
  const directionLength = direction ? Math.hypot(direction.x, direction.y) : 0;
  const aimed = direction && Number.isFinite(directionLength) && directionLength > 0
    ? { x: direction.x / directionLength, y: direction.y / directionLength }
    : null;
  let kbX = aimed ? baseKnockback.x * aimed.x : baseKnockback.x * attackerFacing;
  let kbY = aimed ? baseKnockback.x * aimed.y + baseKnockback.y : baseKnockback.y;
  
  // 伤害比例调整（受伤越重击退越远）
  const dmgRatio = Math.min(2, damage / Math.max(1, defenderMaxHp * 0.1));
  kbX *= dmgRatio;
  kbY *= dmgRatio;
  
  // 属性修正
  if (properties.includes('launch')) {
    // 击飞：垂直分量增强，水平减弱
    kbY = Math.max(kbY, 400);
    kbX *= 0.5;
  }
  if (properties.includes('slide')) {
    // 滑步：水平增强，垂直抑制
    kbX *= 1.5;
    kbY = Math.min(kbY, 50);
  }
  if (properties.includes('freeze')) {
    // 冻结：无击退
    kbX = 0;
    kbY = 0;
  }
  
  // 空中目标击退加成
  if (!defender.grounded) {
    kbX *= 1.2;
    kbY *= 1.2;
  }
  
  // 终端击退限制
  const MAX_KB_X = 600;
  const MAX_KB_Y = 800;
  kbX = Math.max(-MAX_KB_X, Math.min(MAX_KB_X, kbX));
  kbY = Math.max(-MAX_KB_Y, Math.min(MAX_KB_Y, kbY));
  
  const newVel = {
    x: defender.vel.x + kbX,
    y: defender.vel.y + kbY,
  };
  
  const airborne = kbY > 50 || !defender.grounded;
  const knockdown = properties.includes('launch') || kbY > 300;
  
  return { newVel, airborne, knockdown };
}

/** 应用击退到物理体 */
export function applyKnockback(body: PhysicsBody, knockback: KnockbackResult): PhysicsBody {
  return {
    ...body,
    vel: knockback.newVel,
    airborne: knockback.airborne,
    grounded: !knockback.airborne,
    knockdown: knockback.knockdown,
  };
}

/** 硬直帧计算 */
export function calculateHitstun(
  baseHitstun: number,
  damage: number,
  defenderMaxHp: number,
  properties: HitProperty[]
): number {
  let hitstun = baseHitstun;
  
  // 伤害比例
  const dmgRatio = Math.min(2, damage / Math.max(1, 100));
  hitstun = Math.floor(hitstun * dmgRatio);
  
  // 属性修正
  if (properties.includes('stun')) hitstun = Math.floor(hitstun * 1.5);
  if (properties.includes('freeze')) hitstun = Math.floor(hitstun * 2);
  
  // 最小/最大限制
  return Math.max(4, Math.min(120, hitstun));
}

/** 击中停顿帧计算 */
export function calculateHitpause(
  baseHitpause: number,
  damage: number,
  properties: HitProperty[]
): number {
  let hitpause = baseHitpause;
  const dmgRatio = Math.min(1.5, damage / 50);
  hitpause = Math.floor(baseHitpause * (1 + dmgRatio * 0.5));
  
  if (properties.includes('freeze')) hitpause *= 3;
  if (properties.includes('stun')) hitpause = Math.floor(hitpause * 1.5);
  
  return Math.max(2, Math.min(30, hitpause));
}

/** 落地缓冲（Landing Recovery） */
export interface LandingRecovery {
  canAct: boolean;
  remainingFrames: number;
  bufferInput?: any;
}

export function calculateLandingRecovery(
  fallHeight: number,
  properties: HitProperty[]
): LandingRecovery {
  // 落地缓冲帧数基于落下高度
  const baseFrames = Math.max(2, Math.floor(fallHeight / 50));
  let frames = Math.max(2, Math.min(12, baseFrames));
  
  if (properties.includes('slide')) frames = Math.max(1, frames - 2);
  if (properties.includes('heavy')) frames += 4;
  
  return {
    canAct: false,
    remainingFrames: frames,
  };
}

/** 更新落地缓冲 */
export function tickLandingRecovery(recovery: LandingRecovery): LandingRecovery {
  if (recovery.remainingFrames <= 0) {
    return { canAct: true, remainingFrames: 0 };
  }
  return { ...recovery, remainingFrames: recovery.remainingFrames - 1 };
}

/** 空中受击后的落地特殊处理 */
export function processAirHitLanding(
  body: PhysicsBody,
  wasAirborne: boolean
): PhysicsBody {
  if (wasAirborne && body.grounded) {
    // 刚着地，应用落地缓冲
    return {
      ...body,
      airborne: false,
      grounded: true,
      coyoteFrames: 6,
      // 这里由上层处理 landingRecovery 状态
    };
  }
  return body;
}