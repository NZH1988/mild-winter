/** 攻击盒/受击盒/推挤盒碰撞检测 */

import type { Hitbox, Hurtbox, Pushbox, Vec2, HitProperty } from '../types';
import { getWorldHitboxes, getWorldHurtboxes, checkHitboxHurtboxCollision } from '../animation/anim-tick';

/** 计算攻击盒与受击盒的碰撞（主入口） */
export function computeCombatCollisions(
  attacker: { id: string; pos: { x: number; y: number }; facing: number; animHitboxes: any[] },
  defender: { id: string; pos: { x: number; y: number }; facing: number; animHurtboxes: any[] }
): Array<{
  attackerId: string;
  defenderId: string;
  hitboxId: string;
  hurtboxId: string;
  damage: number;
  knockback: { x: number; y: number };
  hitstun: number;
  hitpause: number;
  properties: string[];
  armor: number;
  contactPoint: { x: number; y: number };
}> {
  const results = checkHitboxHurtboxCollision(
    attacker.pos,
    attacker.facing,
    attacker.animHitboxes,
    defender.pos,
    defender.facing,
    defender.animHurtboxes
  );
  
  return results.map(r => ({
    attackerId: attacker.id,
    defenderId: defender.id,
    hitboxId: r.hitboxId,
    hurtboxId: r.hurtboxId,
    damage: r.damage,
    knockback: r.knockback,
    hitstun: r.hitstun,
    hitpause: r.hitpause,
    properties: r.properties,
    armor: r.armor,
    contactPoint: { x: 0, y: 0 }, // 简化，实际需计算重叠区域中心
  }));
}

/** 投射物碰撞检测 */
export function checkProjectileCollision(
  projectile: { id: string; pos: { x: number; y: number }; hitbox: any; damage: number; properties: string[] },
  target: { id: string; pos: { x: number; y: number }; facing: number; animHurtboxes: any[] }
): {
  hit: boolean;
  damage: number;
  knockback: { x: number; y: number };
  hitstun: number;
  hitpause: number;
  properties: string[];
  hurtboxProperties: string[];
  armor: number;
} | null {
  const targetHurtboxes = target.animHurtboxes;
  
  // 简化：投射物单一攻击盒
  const projHitbox = {
    id: projectile.id,
    shape: projectile.hitbox.shape || 'aabb',
    offset: projectile.hitbox.offset || { x: 0, y: 0 },
    size: projectile.hitbox.size || { x: 10, y: 10 },
    damage: projectile.damage,
    knockback: projectile.hitbox.knockback || { x: 100, y: -50 },
    hitstun: projectile.hitbox.hitstun || 10,
    hitpause: projectile.hitbox.hitpause ?? 4,
    properties: projectile.properties as HitProperty[],
  };
  
  const results = checkHitboxHurtboxCollision(
    projectile.pos,
    1, // 投射物通常不翻转
    [projHitbox],
    target.pos,
    target.facing,
    target.animHurtboxes
  );
  
  if (results.length === 0) return null;

  // 取第一个命中
  const hit = results[0]!;
  return {
    hit: true,
    damage: hit.damage,
    knockback: hit.knockback,
    hitstun: hit.hitstun,
    hitpause: hit.hitpause,
    properties: hit.properties,
    hurtboxProperties: hit.hurtboxProperties,
    armor: hit.armor,
  };
}

/** 推挤盒碰撞（实体间分离） */
export function checkPushboxCollision(
  entityA: { id: string; pos: { x: number; y: number }; pushboxes: any[] },
  entityB: { id: string; pos: { x: number; y: number }; pushboxes: any[] }
): { collide: boolean; normal: { x: number; y: number }; depth: number } | null {
  // 简化：使用 AABB 碰撞
  for (const pbA of entityA.pushboxes) {
    const aabbA = {
      min: { x: entityA.pos.x + pbA.offset.x - pbA.size.x, y: entityA.pos.y + pbA.offset.y - pbA.size.y },
      max: { x: entityA.pos.x + pbA.offset.x + pbA.size.x, y: entityA.pos.y + pbA.offset.y + pbA.size.y },
    };
    for (const pbB of entityB.pushboxes) {
      const aabbB = {
        min: { x: entityB.pos.x + pbB.offset.x - pbB.size.x, y: entityB.pos.y + pbB.offset.y - pbB.size.y },
        max: { x: entityB.pos.x + pbB.offset.x + pbB.size.x, y: entityB.pos.y + pbB.offset.y + pbB.size.y },
      };
      
      const overlapX = Math.min(aabbA.max.x, aabbB.max.x) - Math.max(aabbA.min.x, aabbB.min.x);
      const overlapY = Math.min(aabbA.max.y, aabbB.max.y) - Math.max(aabbA.min.y, aabbB.min.y);
      
      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY) {
          return { collide: true, normal: { x: entityA.pos.x < entityB.pos.x ? -1 : 1, y: 0 }, depth: overlapX };
        } else {
          return { collide: true, normal: { x: 0, y: entityA.pos.y < entityB.pos.y ? -1 : 1 }, depth: overlapY };
        }
      }
    }
  }
  return null;
}

/** 碰撞过滤：团队/阵营 */
export interface TeamFilter {
  team: number;
  friendlyFire: boolean;
}

export function shouldDamage(attackerTeam: TeamFilter, defenderTeam: TeamFilter): boolean {
  if (attackerTeam.team === defenderTeam.team) {
    return attackerTeam.friendlyFire;
  }
  return true;
}