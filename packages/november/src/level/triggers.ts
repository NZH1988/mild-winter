/** 触发器系统 */

import type { Trigger, TriggerCondition, TriggerAction, Entity, InputFrame, AABB } from '../types';

export interface TriggerState {
  triggerId: string;
  cooldown: number;
  active: boolean;
  lastActivatedFrame: number;
}

/** 检查触发器条件 —— enter/leave 用上一帧位置做边沿检测 */
export function checkTriggerCondition(
  condition: TriggerCondition,
  entity: Entity,
  triggerAABB: AABB,
  world: { entities: Map<string, any>; flags: Map<string, boolean>; frame: number; input?: InputFrame }
): boolean {
  switch (condition.type) {
    case 'enter': {
      // 当前帧在区域内 + 上一帧在区域外 = 真正"进入"
      const curInside = aabbOverlap(entityAABB(entity), triggerAABB);
      const prevAABB = {
        min: { x: entity.physics.prevPos.x + entity.physics.aabb.min.x, y: entity.physics.prevPos.y + entity.physics.aabb.min.y },
        max: { x: entity.physics.prevPos.x + entity.physics.aabb.max.x, y: entity.physics.prevPos.y + entity.physics.aabb.max.y },
      };
      const prevInside = aabbOverlap(prevAABB, triggerAABB);
      // 检查标签
      if (!condition.tags.some(t => entity.tags.includes(t))) return false;
      return curInside && !prevInside;
    }
    case 'leave': {
      // 当前帧在区域外 + 上一帧在区域内 = 真正"离开"
      const curInside = aabbOverlap(entityAABB(entity), triggerAABB);
      const prevAABB = {
        min: { x: entity.physics.prevPos.x + entity.physics.aabb.min.x, y: entity.physics.prevPos.y + entity.physics.aabb.min.y },
        max: { x: entity.physics.prevPos.x + entity.physics.aabb.max.x, y: entity.physics.prevPos.y + entity.physics.aabb.max.y },
      };
      const prevInside = aabbOverlap(prevAABB, triggerAABB);
      if (!condition.tags.some(t => entity.tags.includes(t))) return false;
      return !curInside && prevInside;
    }
    case 'press': {
      return entity.type === 'player' && world.input?.buttons[condition.button]?.pressed === true;
    }
    case 'flag': {
      return world.flags.get(condition.flag) === condition.value;
    }
    default:
      return false;
  }
}

function entityAABB(entity: Entity): AABB {
  return {
    min: { x: entity.physics.pos.x + entity.physics.aabb.min.x, y: entity.physics.pos.y + entity.physics.aabb.min.y },
    max: { x: entity.physics.pos.x + entity.physics.aabb.max.x, y: entity.physics.pos.y + entity.physics.aabb.max.y },
  };
}

function aabbOverlap(a: AABB, b: AABB): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
}

/** 执行触发器动作 */
export function executeTriggerAction(
  action: TriggerAction,
  context: { trigger: Trigger; entity: Entity; world: any }
): void {
  switch (action.type) {
    case 'spawn': {
      // 生成实体
      const spawnPoint = context.world.spawnPoints?.get(action.spawnPointId);
      if (spawnPoint) {
        // 实际由世界系统处理
        context.world.pendingSpawns = context.world.pendingSpawns || [];
        context.world.pendingSpawns.push({ spawnPointId: action.spawnPointId });
      }
      break;
    }
    case 'despawn': {
      const target = context.world.entities.get(action.entityId);
      if (target) target.active = false;
      break;
    }
    case 'set-flag': {
      context.world.flags.set(action.flag, action.value);
      break;
    }
    case 'play-music': {
      context.world.audio?.playMusic(action.track);
      break;
    }
    case 'camera-shake': {
      context.world.cameraShake = { intensity: action.intensity, duration: action.duration };
      break;
    }
    case 'dialogue': {
      context.world.pendingDialogue = action.id;
      break;
    }
    default:
      // 自定义动作
      context.world.onCustomAction?.(action);
  }
}

/** 触发器系统主循环 */
export function processTriggers(
  triggers: Map<string, Trigger>,
  triggerStates: Map<string, TriggerState>,
  entities: Map<string, Entity>,
  world: { entities: Map<string, Entity>; flags: Map<string, boolean>; frame: number; input?: InputFrame; spawnPoints: Map<string, any>; pendingSpawns: any[]; audio: any; cameraShake: any; onCustomAction: any; pendingDialogue: string }
): Map<string, TriggerState> {
  const newStates = new Map(triggerStates);
  
  for (const [id, trigger] of triggers) {
    // W-304：状态一律走**不可变更新**。原实现 `new Map(triggerStates)` 只浅拷贝 Map，
    // 随后 `state.xxx = …` 原地改写，会篡改调用方传入的旧 Map 里的同一个 state 对象。
    const current: TriggerState = newStates.get(id)
      ?? { triggerId: id, cooldown: 0, active: true, lastActivatedFrame: -9999 };

    // W-304：冷却推进必须**先于** once 短路。原顺序把 `once && !active → continue` 放在递减之前，
    // 于是 once 触发后（active=false）立刻短路，cooldown 永远冻在原值（设 40 跑 10 帧仍是 40）。
    if (current.cooldown > 0) {
      newStates.set(id, { ...current, cooldown: current.cooldown - 1 });
      continue;
    }

    if (trigger.type === 'once' && !current.active) continue;
    
    // 检查所有实体
    let shouldActivate = false;
    let activatingEntity: Entity | null = null;

    // W-118：exactOptionalPropertyTypes 下不写 undefined 值，缺省即缺键。
    const triggerContext = {
      entities,
      flags: world.flags,
      frame: world.frame,
      ...(world.input !== undefined ? { input: world.input } : {}),
    };
    
    for (const entity of entities.values()) {
      if (!entity.active) continue;
      
      // 检查 AABB 重叠
      const entityAABB = {
        min: { x: entity.physics.pos.x + entity.physics.aabb.min.x, y: entity.physics.pos.y + entity.physics.aabb.min.y },
        max: { x: entity.physics.pos.x + entity.physics.aabb.max.x, y: entity.physics.pos.y + entity.physics.aabb.max.y },
      };
      
      const overlapX = Math.min(entityAABB.max.x, trigger.aabb.max.x) - Math.max(entityAABB.min.x, trigger.aabb.min.x);
      const overlapY = Math.min(entityAABB.max.y, trigger.aabb.max.y) - Math.max(entityAABB.min.y, trigger.aabb.min.y);
      
      if (overlapX > 0 && overlapY > 0) {
        // 在区域内，检查条件（enter/leave 需要 trigger AABB 做边沿检测）
        if (checkTriggerCondition(trigger.condition, entity, trigger.aabb, triggerContext)) {
          shouldActivate = true;
          activatingEntity = entity;
          break;
        }
      } else {
        // 不在区域内，leave 条件可能成立
        if (trigger.condition.type === 'leave' &&
            checkTriggerCondition(trigger.condition, entity, trigger.aabb, triggerContext)) {
          shouldActivate = true;
          activatingEntity = entity;
          break;
        }
      }
    }
    
    if (shouldActivate) {
      // 执行动作
      for (const action of trigger.actions) {
        executeTriggerAction(action, { trigger, entity: activatingEntity!, world });
      }
      
      // 更新状态（W-304：不可变写法——生成新对象写入新 Map，不改 current / 不改调用方旧 Map）
      newStates.set(id, {
        ...current,
        cooldown: trigger.cooldown,
        lastActivatedFrame: world.frame,
        active: trigger.type === 'once' ? false : trigger.type === 'toggle' ? !current.active : current.active,
      });
    } else {
      // 未触发：原样写回（不产生新对象，保持旧实现的键序/引用稳定）
      newStates.set(id, current);
    }
  }
  
  return newStates;
}

/** 创建常用触发器预设 */
export const TRIGGER_PRESETS = {
  /** 进门触发 */
  doorway: (id: string, aabb: any, targetMusic: string, spawnPointId?: string) => ({
    id,
    aabb,
    type: 'once' as const,
    condition: { type: 'enter' as const, tags: ['player'] },
    actions: [
      { type: 'play-music' as const, track: targetMusic },
      ...(spawnPointId ? [{ type: 'spawn' as const, spawnPointId }] : []),
    ],
    cooldown: 0,
  }),
  
  /** 检查点 */
  checkpoint: (id: string, aabb: any, flagName: string) => ({
    id,
    aabb,
    type: 'repeat' as const,
    condition: { type: 'enter' as const, tags: ['player'] },
    actions: [
      { type: 'set-flag' as const, flag: flagName, value: true },
    ],
    cooldown: 60,
  }),
  
  /** 切换开关 */
  switch: (id: string, aabb: any, flagName: string, targetFlag?: string) => ({
    id,
    aabb,
    type: 'toggle' as const,
    condition: { type: 'press' as const, button: 'attack' },
    actions: [
      { type: 'set-flag' as const, flag: targetFlag || flagName, value: true },
    ],
    cooldown: 30,
  }),
  
  /** 伤害区域 */
  damageZone: (id: string, aabb: any, damage: number, intervalFrames: number) => ({
    id,
    aabb,
    type: 'repeat' as const,
    condition: { type: 'enter' as const, tags: ['player', 'enemy'] },
    actions: [
      { type: 'custom' as const, data: { type: 'damage', damage, intervalFrames } },
    ],
    cooldown: intervalFrames,
  }),
  
  /** 传送门 */
  portal: (id: string, aabb: any, targetSpawnId: string, requiredFlag?: string) => ({
    id,
    aabb,
    type: 'repeat' as const,
    condition: requiredFlag 
      ? { type: 'flag' as const, flag: requiredFlag, value: true }
      : { type: 'press' as const, button: 'up' },
    actions: [
      { type: 'spawn' as const, spawnPointId: targetSpawnId },
      { type: 'play-music' as const, track: 'bgm-boss' },
    ],
    cooldown: 120,
  }),
};

/** 帧同步触发器状态序列化（用于回放/网络同步） */
export function serializeTriggerStates(states: Map<string, TriggerState>): any[] {
  return Array.from(states.entries()).map(([id, state]) => ({
    id,
    cooldown: state.cooldown,
    active: state.active,
    lastActivatedFrame: state.lastActivatedFrame,
  }));
}

export function deserializeTriggerStates(data: any[]): Map<string, TriggerState> {
  const states = new Map<string, TriggerState>();
  for (const s of data) {
    states.set(s.id, {
      triggerId: s.id,
      cooldown: s.cooldown,
      active: s.active,
      lastActivatedFrame: s.lastActivatedFrame,
    });
  }
  return states;
}