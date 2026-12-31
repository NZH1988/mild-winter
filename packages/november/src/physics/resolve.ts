/** 碰撞解决 - 位置修正、分离、摩擦、反弹、单向平台 */

import type { PhysicsBody, Contact, Vec2, CollisionFilter } from '../types';
import { shouldCollide } from './aabb';

export const MAX_POSITION_CORRECTION = 100; // 最大位置修正距离
export const POSITION_CORRECTION_SLOP = 0.05; // 允许微小穿透（防抖动）
export const POSITION_CORRECTION_PERCENT = 0.8; // 修正百分比（Baumgarte）

/** 解决单个接触 */
export function resolveContact(
  bodyA: PhysicsBody,
  bodyB: PhysicsBody,
  contact: Contact,
  dt: number
): { a: PhysicsBody; b: PhysicsBody } {
  // 静态体不修正位置
  const invMassA = bodyA.mass === 0 ? 0 : bodyA.invMass;
  const invMassB = bodyB.mass === 0 ? 0 : bodyB.invMass;
  const totalInvMass = invMassA + invMassB;
  if (totalInvMass === 0) return { a: bodyA, b: bodyB };

  // 用当前位置重算穿透深度（避免多次迭代用 stale contact 过度修正）
  const aabbA = { min: { x: bodyA.pos.x + bodyA.aabb.min.x, y: bodyA.pos.y + bodyA.aabb.min.y }, max: { x: bodyA.pos.x + bodyA.aabb.max.x, y: bodyA.pos.y + bodyA.aabb.max.y } };
  const aabbB = { min: { x: bodyB.pos.x + bodyB.aabb.min.x, y: bodyB.pos.y + bodyB.aabb.min.y }, max: { x: bodyB.pos.x + bodyB.aabb.max.x, y: bodyB.pos.y + bodyB.aabb.max.y } };
  const curOverlapX = Math.min(aabbA.max.x, aabbB.max.x) - Math.max(aabbA.min.x, aabbB.min.x);
  const curOverlapY = Math.min(aabbA.max.y, aabbB.max.y) - Math.max(aabbA.min.y, aabbB.min.y);
  // 沿法线方向的当前穿透
  let curDepth: number;
  if (Math.abs(contact.normal.y) > 0.5) {
    curDepth = contact.normal.y > 0 ? (aabbA.max.y - aabbB.min.y) : (aabbB.max.y - aabbA.min.y);
  } else {
    curDepth = contact.normal.x > 0 ? (aabbA.max.x - aabbB.min.x) : (aabbB.max.x - aabbA.min.x);
  }
  const depth = Math.min(contact.depth, Math.max(0, curDepth)) - POSITION_CORRECTION_SLOP;
  if (depth > 0) {
    const correction = Math.min(depth * POSITION_CORRECTION_PERCENT / totalInvMass, MAX_POSITION_CORRECTION);
    const correctionVec = { x: contact.normal.x * correction, y: contact.normal.y * correction };
    
    if (invMassA > 0) {
      bodyA = { ...bodyA, pos: { x: bodyA.pos.x - correctionVec.x * invMassA, y: bodyA.pos.y - correctionVec.y * invMassA } };
    }
    if (invMassB > 0) {
      bodyB = { ...bodyB, pos: { x: bodyB.pos.x + correctionVec.x * invMassB, y: bodyB.pos.y + correctionVec.y * invMassB } };
    }
  }
  
  // 速度解决（冲量）
  const rv = { x: bodyB.vel.x - bodyA.vel.x, y: bodyB.vel.y - bodyA.vel.y };
  const velAlongNormal = rv.x * contact.normal.x + rv.y * contact.normal.y;

  // 着地判定（normal 约定：从 A 指向 B）
  // normal.y > 0.7 → 法线朝下 → A 在 B 上方 → bodyA 着地
  // normal.y < -0.7 → 法线朝上 → B 在 A 上方 → bodyB 着地
  // 每帧 integratePhysics 已重置 grounded=false，这里只在真实接触时置位
  if (contact.normal.y > 0.7 && contact.depth > 0) {
    bodyA = { ...bodyA, grounded: true, coyoteFrames: 6 };
  }
  if (contact.normal.y < -0.7 && contact.depth > 0) {
    bodyB = { ...bodyB, grounded: true, coyoteFrames: 6 };
  }

  // 已经分离，不需要冲量
  if (velAlongNormal > 0) return { a: bodyA, b: bodyB };
  
  // 反弹系数
  const e = Math.min(bodyA.restitution, bodyB.restitution);
  
  // 冲量标量
  let j = -(1 + e) * velAlongNormal;
  j /= totalInvMass;
  
  // 摩擦冲量
  const tangent = { x: rv.x - contact.normal.x * velAlongNormal, y: rv.y - contact.normal.y * velAlongNormal };
  const tangentSpeed = Math.hypot(tangent.x, tangent.y);
  if (tangentSpeed > 0.001) {
    const friction = Math.sqrt(bodyA.friction * bodyB.friction); // 几何平均
    const jt = -tangentSpeed / totalInvMass;
    const maxFriction = j * friction;
    const frictionImpulse = Math.max(-maxFriction, Math.min(maxFriction, jt));
    
    const frictionVec = { x: tangent.x / tangentSpeed * frictionImpulse, y: tangent.y / tangentSpeed * frictionImpulse };
    
    if (invMassA > 0) {
      bodyA = { ...bodyA, vel: { x: bodyA.vel.x - frictionVec.x * invMassA, y: bodyA.vel.y - frictionVec.y * invMassA } };
    }
    if (invMassB > 0) {
      bodyB = { ...bodyB, vel: { x: bodyB.vel.x + frictionVec.x * invMassB, y: bodyB.vel.y + frictionVec.y * invMassB } };
    }
  }
  
  // 法线冲量
  const impulseVec = { x: contact.normal.x * j, y: contact.normal.y * j };
  if (invMassA > 0) {
    bodyA = { ...bodyA, vel: { x: bodyA.vel.x - impulseVec.x * invMassA, y: bodyA.vel.y - impulseVec.y * invMassA } };
  }
  if (invMassB > 0) {
    bodyB = { ...bodyB, vel: { x: bodyB.vel.x + impulseVec.x * invMassB, y: bodyB.vel.y + impulseVec.y * invMassB } };
  }
  
  // 着地状态已在上方速度早退前判定

  return { a: bodyA, b: bodyB };
}

/** 解决所有接触（迭代求解器） */
export function resolveContacts(
  bodies: Map<string, PhysicsBody>,
  contacts: Contact[],
  dt: number,
  iterations = 10
): Map<string, PhysicsBody> {
  const newBodies = new Map(bodies);
  
  for (let iter = 0; iter < iterations; iter++) {
    let anyChange = false;
    
    for (const contact of contacts) {
      const bodyA = newBodies.get(contact.a);
      const bodyB = newBodies.get(contact.b);
      if (!bodyA || !bodyB) continue;
      if (!shouldCollide(bodyA.collisionFilter, bodyB.collisionFilter)) continue;
      
      const { a, b } = resolveContact(bodyA, bodyB, contact, dt);
      if (a !== bodyA || b !== bodyB) anyChange = true;
      newBodies.set(contact.a, a);
      newBodies.set(contact.b, b);
    }
    
    if (!anyChange) break;
  }
  
  return newBodies;
}

/** 单向平台处理 */
export function resolveOneWayPlatforms(
  bodies: Map<string, PhysicsBody>,
  platforms: Array<{ id: string; aabb: any; oneWay: boolean; oneWayDir: string }>
): Map<string, PhysicsBody> {
  const newBodies = new Map(bodies);
  
  for (const body of newBodies.values()) {
    if (body.mass === 0 || body.collisionFilter.category === 0x0004) continue;
    if (body.vel.y <= 0) continue; // 只处理下落
    
    for (const platform of platforms) {
      if (!platform.oneWay || platform.oneWayDir !== 'up') continue;
      if (body.ignorePlatforms.includes(platform.id)) continue;

      const platformTop = platform.aabb.min.y;
      const bodyBottom = body.pos.y + body.aabb.max.y;
      const bodyPrevBottom = body.prevPos.y + body.aabb.max.y;
      const overlapsX = body.pos.x + body.aabb.max.x > platform.aabb.min.x
        && body.pos.x + body.aabb.min.x < platform.aabb.max.x;

      if (overlapsX && bodyPrevBottom <= platformTop + 1 && bodyBottom > platformTop) {
        const newBody = {
          ...body,
          pos: { ...body.pos, y: platformTop - body.aabb.max.y },
          vel: { ...body.vel, y: 0 },
          grounded: true,
          coyoteFrames: 6,
          platformId: platform.id,
        };
        newBodies.set(body.id, newBody);
        break;
      }
    }
  }
  
  return newBodies;
}

/** 边界约束（关卡边界/摄像机边界） */
export function resolveBoundaries(
  bodies: Map<string, PhysicsBody>,
  bounds: { min: { x: number; y: number }; max: { x: number; y: number } }
): Map<string, PhysicsBody> {
  const newBodies = new Map(bodies);
  
  for (const body of newBodies.values()) {
    if (body.mass === 0) continue;
    
    let changed = false;
    const next = { ...body };
    
    // 左边界
    if (next.pos.x + next.aabb.min.x < bounds.min.x) {
      next.pos.x = bounds.min.x - next.aabb.min.x;
      next.vel.x = Math.max(0, next.vel.x * -next.restitution);
      changed = true;
    }
    // 右边界
    if (next.pos.x + next.aabb.max.x > bounds.max.x) {
      next.pos.x = bounds.max.x - next.aabb.max.x;
      next.vel.x = Math.min(0, next.vel.x * -next.restitution);
      changed = true;
    }
    // 下边界（杀死/重置）
    if (next.pos.y + next.aabb.min.y > bounds.max.y + 500) {
      // 标记为死亡，由上层处理
      next.data = { ...next.data, outOfBounds: true };
      changed = true;
    }
    // 上边界
    if (next.pos.y + next.aabb.max.y < bounds.min.y) {
      next.pos.y = bounds.min.y - next.aabb.max.y;
      next.vel.y = Math.max(0, next.vel.y * -next.restitution);
      changed = true;
    }
    
    if (changed) newBodies.set(body.id, next);
  }
  
  return newBodies;
}

/** 推挤解决（实体间重叠分离） */
export function resolvePushboxes(
  bodies: Map<string, PhysicsBody>,
  dt: number
): Map<string, PhysicsBody> {
  const newBodies = new Map(bodies);
  const bodyArray = Array.from(newBodies.values()).filter(b => b.mass > 0 && b.collisionFilter.category !== 0x0004);
  
  for (let i = 0; i < bodyArray.length; i++) {
    for (let j = i + 1; j < bodyArray.length; j++) {
      const a = bodyArray[i]!;
      const b = bodyArray[j]!;

      // 简单 AABB 推挤
      const aabbA = {
        min: { x: a.pos.x + a.aabb.min.x, y: a.pos.y + a.aabb.min.y },
        max: { x: a.pos.x + a.aabb.max.x, y: a.pos.y + a.aabb.max.y }
      };
      const aabbB = {
        min: { x: b.pos.x + b.aabb.min.x, y: b.pos.y + b.aabb.min.y },
        max: { x: b.pos.x + b.aabb.max.x, y: b.pos.y + b.aabb.max.y }
      };
      
      const overlapX = Math.min(aabbA.max.x, aabbB.max.x) - Math.max(aabbA.min.x, aabbB.min.x);
      const overlapY = Math.min(aabbA.max.y, aabbB.max.y) - Math.max(aabbA.min.y, aabbB.min.y);
      
      if (overlapX > 0 && overlapY > 0) {
        // 推挤方向
        const centerA = { x: a.pos.x + (a.aabb.min.x + a.aabb.max.x) * 0.5, y: a.pos.y + (a.aabb.min.y + a.aabb.max.y) * 0.5 };
        const centerB = { x: b.pos.x + (b.aabb.min.x + b.aabb.max.x) * 0.5, y: b.pos.y + (b.aabb.min.y + b.aabb.max.y) * 0.5 };
        const dx = centerB.x - centerA.x;
        const dy = centerB.y - centerA.y;
        
        if (overlapX < overlapY) {
          // 水平分离
          const dir = dx >= 0 ? 1 : -1;
          const correction = overlapX * 0.5;
          if (a.mass > 0) a.pos.x -= dir * correction;
          if (b.mass > 0) b.pos.x += dir * correction;
        } else {
          // 垂直分离
          const dir = dy >= 0 ? 1 : -1;
          const correction = overlapY * 0.5;
          if (a.mass > 0) a.pos.y -= dir * correction;
          if (b.mass > 0) b.pos.y += dir * correction;
        }
      }
    }
  }
  
  // 同步回 Map
  for (const body of bodyArray) {
    newBodies.set(body.id, body);
  }
  
  return newBodies;
}