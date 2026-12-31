/** 动画逐帧推进与事件触发 */

import type { AnimState, AnimData, FrameData, FrameEvent, Hitbox, Hurtbox, Vec2 } from '../types';
import { FRAME_DT } from './frame-data';
import { circleAABB, circleCircle } from '../physics/narrow';

/** 推进单个实体的动画状态 —— 含帧事件触发与去重 */
export function tickAnim(
  anim: AnimState,
  animData: AnimData | null,
  dt: number,
  speed = 1
): { anim: AnimState; events: FrameEvent[] } {
  if (!animData) {
    return { anim: { ...anim, frameTime: 0 }, events: [] };
  }

  const next: AnimState = { ...anim, eventsFired: new Set(anim.eventsFired), hitTargets: new Set(anim.hitTargets) };
  const events: FrameEvent[] = [];

  next.frameTime += dt * speed;

  // 1. 当前帧事件（按事件 ID 去重）
  const frameData = animData.frames[next.frameIndex];
  if (frameData) {
    for (const event of frameData.events) {
      const eventId = `${anim.current}-${next.frameIndex}-${event.type}-${JSON.stringify(event.data)}`;
      if (!next.eventsFired.has(eventId)) {
        next.eventsFired.add(eventId);
        events.push(event);
      }
    }
    next.cancelWindow = frameData.cancelable;
  }

  // 2. 全局事件（按帧号）
  const globalEvents = animData.events[next.frameIndex.toString()];
  if (globalEvents) {
    for (const event of globalEvents) {
      const eventId = `${anim.current}-global-${next.frameIndex}-${event.type}`;
      if (!next.eventsFired.has(eventId)) {
        next.eventsFired.add(eventId);
        events.push(event);
      }
    }
  }

  // 3. 推进帧
  if (frameData && next.frameTime >= frameData.duration) {
    next.frameTime -= frameData.duration;
    next.frameIndex++;
    if (next.frameIndex >= animData.frames.length) {
      if (animData.loop) {
        next.frameIndex = 0;
        next.eventsFired.clear();
        next.hitTargets.clear();
      } else {
        next.frameIndex = animData.frames.length - 1;
        next.frameTime = 0;
      }
    }
  }

  return { anim: next, events };
}

/** 批量推进所有实体动画 */
export function tickAllAnims(
  entities: Map<string, { anim: AnimState; animData: AnimData | null }>,
  dt: number
): { entities: Map<string, { anim: AnimState; animData: AnimData | null }>; allEvents: FrameEvent[] } {
  const newEntities = new Map(entities);
  const allEvents: FrameEvent[] = [];

  for (const [id, { anim, animData }] of entities) {
    const { anim: newAnim, events } = tickAnim(anim, animData, FRAME_DT);
    newEntities.set(id, { anim: newAnim, animData });
    allEvents.push(...events.map(e => ({ ...e, sourceId: id })));
  }

  return { entities: newEntities, allEvents };
}

/** 世界坐标攻击盒（aabb 始终存在，供碰撞检测兜底） */
export interface WorldHitbox {
  id: string;
  shape: 'aabb' | 'circle' | 'polygon';
  aabb: { min: { x: number; y: number }; max: { x: number; y: number } };
  circle?: { center: { x: number; y: number }; radius: number };
  polygon?: { points: { x: number; y: number }[] };
  damage: number;
  knockback: { x: number; y: number };
  hitstun: number;
  hitpause: number;
  properties: string[];
}

/** 世界坐标受击盒 */
export interface WorldHurtbox {
  id: string;
  shape: 'aabb' | 'circle' | 'polygon';
  aabb: { min: { x: number; y: number }; max: { x: number; y: number } };
  circle?: { center: { x: number; y: number }; radius: number };
  polygon?: { points: Vec2[] };
  invulnerable: boolean;
  armor: number;
  properties: string[];
}

function boundsOfPoints(points: Vec2[]): WorldHitbox['aabb'] {
  return {
    min: { x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) },
    max: { x: Math.max(...points.map(point => point.x)), y: Math.max(...points.map(point => point.y)) },
  };
}

/** 获取当前帧的攻击盒（世界坐标） */
export function getWorldHitboxes(
  entityPos: Vec2,
  entityFacing: number,
  hitboxes: ReadonlyArray<Hitbox>
): WorldHitbox[] {
  return hitboxes.map(hb => {
    const cx = entityPos.x + hb.offset.x * entityFacing;
    const cy = entityPos.y + hb.offset.y;
    const points = hb.shape === 'polygon' && Array.isArray(hb.size)
      ? hb.size.map(point => ({ x: cx + point.x * entityFacing, y: cy + point.y }))
      : undefined;
    const size = Array.isArray(hb.size) ? { x: 0, y: 0 } : hb.size;
    const aabb = points ? boundsOfPoints(points) : {
      min: { x: cx - size.x, y: cy - size.y },
      max: { x: cx + size.x, y: cy + size.y },
    };

    if (hb.shape === 'circle') {
      return { ...hb, aabb, circle: { center: { x: cx, y: cy }, radius: size.x } };
    }
    if (hb.shape === 'polygon') {
      return {
        ...hb,
        aabb,
        polygon: { points: points ?? [
          { x: cx - size.x, y: cy - size.y },
          { x: cx + size.x, y: cy - size.y },
          { x: cx + size.x, y: cy + size.y },
          { x: cx - size.x, y: cy + size.y },
        ] },
      };
    }
    return { ...hb, aabb };
  });
}

/** 获取当前帧的受击盒（世界坐标） */
export function getWorldHurtboxes(
  entityPos: Vec2,
  entityFacing: number,
  hurtboxes: ReadonlyArray<Hurtbox>
): WorldHurtbox[] {
  return hurtboxes.map(hb => {
    const cx = entityPos.x + hb.offset.x * entityFacing;
    const cy = entityPos.y + hb.offset.y;
    const points = hb.shape === 'polygon' && Array.isArray(hb.size)
      ? hb.size.map(point => ({ x: cx + point.x * entityFacing, y: cy + point.y }))
      : undefined;
    const size = Array.isArray(hb.size) ? { x: 0, y: 0 } : hb.size;
    const aabb = points ? boundsOfPoints(points) : {
      min: { x: cx - size.x, y: cy - size.y },
      max: { x: cx + size.x, y: cy + size.y },
    };

    if (hb.shape === 'circle') {
      return { ...hb, aabb, circle: { center: { x: cx, y: cy }, radius: size.x } };
    }
    if (hb.shape === 'polygon') {
      return {
        ...hb,
        aabb,
        polygon: { points: points ?? [
          { x: cx - size.x, y: cy - size.y },
          { x: cx + size.x, y: cy - size.y },
          { x: cx + size.x, y: cy + size.y },
          { x: cx - size.x, y: cy + size.y },
        ] },
      };
    }
    return { ...hb, aabb };
  });
}

/** 检查攻击盒与受击盒碰撞 */
export function checkHitboxHurtboxCollision(
  attackerPos: { x: number; y: number },
  attackerFacing: number,
  attackHitboxes: ReadonlyArray<Hitbox>,
  defenderPos: { x: number; y: number },
  defenderFacing: number,
  defenderHurtboxes: ReadonlyArray<Hurtbox>
): Array<{
  hitboxId: string;
  hurtboxId: string;
  damage: number;
  knockback: { x: number; y: number };
  hitstun: number;
  hitpause: number;
  properties: string[];
  hurtboxProperties: string[];
  armor: number;
}> {
  const results: Array<{
    hitboxId: string;
    hurtboxId: string;
    damage: number;
    knockback: { x: number; y: number };
    hitstun: number;
    hitpause: number;
    properties: string[];
    hurtboxProperties: string[];
    armor: number;
  }> = [];
  
  const attackerHitboxes = getWorldHitboxes(attackerPos, attackerFacing, attackHitboxes);
  const defenderHurtboxesWorld = getWorldHurtboxes(defenderPos, defenderFacing, defenderHurtboxes);
  
  for (const hb of attackerHitboxes) {
    for (const hurt of defenderHurtboxesWorld) {
      if (hurt.invulnerable) continue;
      
      const overlaps = hb.circle && hurt.circle
        ? circleCircle(hb.circle, hurt.circle) !== null
        : hb.circle
          ? circleAABB(hb.circle, hurt.aabb) !== null
          : hurt.circle
            ? circleAABB(hurt.circle, hb.aabb) !== null
            : Math.min(hb.aabb.max.x, hurt.aabb.max.x) - Math.max(hb.aabb.min.x, hurt.aabb.min.x) > 0
              && Math.min(hb.aabb.max.y, hurt.aabb.max.y) - Math.max(hb.aabb.min.y, hurt.aabb.min.y) > 0;

      if (overlaps) {
        results.push({
          hitboxId: hb.id,
          hurtboxId: hurt.id,
          damage: hb.damage,
          knockback: hb.knockback,
          hitstun: hb.hitstun,
          hitpause: hb.hitpause,
          properties: hb.properties,
          hurtboxProperties: hurt.properties,
          armor: hurt.armor,
        });
      }
    }
  }
  
  return results;
}