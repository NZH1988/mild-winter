/** AI 决策函数 */

import type { AIBlackboard, PhysicsBody, Vec2, Entity } from '../types';
import { BehaviorTreeBuilder } from './behavior-tree';
import { findPath, nearestWalkable } from '../level/pathfinding';
import type { NavigationGrid } from '../level/pathfinding';

/** 行为权重：flee > attack > chase > patrol */
export const AI_WEIGHT_FLEE = 100;
export const AI_WEIGHT_ATTACK = 80;
export const AI_WEIGHT_CHASE = 60;
export const AI_WEIGHT_PATROL = 40;

/** 低血逃跑阈值默认值（覆盖走 blackboard.custom.fleeThreshold，不新增顶层黑板字段） */
export const AI_FLEE_HP_RATIO = 0.3;

/** 搜索态：到达最后目击点后停留的帧数（固定值，非 rng） */
export const AI_SEARCH_WAIT_FRAMES = 45;

/** 搜索态：判定「已到达最后目击点」的半径 */
export const AI_SEARCH_ARRIVE_EPS = 20;

/** 寻路卡死检测帧数 */
export const AI_STUCK_FRAMES = 40;

/** 目标点偏移超过该值才重算路径（cellSize 32 的一半） */
export const AI_REPATH_GOAL_EPS = 16;

/** 每帧全局路径重算预算，超出按下帧排队（按 entity.id 升序） */
export const AI_GLOBAL_REPATH_BUDGET = 4;

/** 路点到达半径（默认 cellSize 32 的四分之一） */
export const AI_WAYPOINT_ARRIVE_EPS = 8;

/** 路点比自身高出多少才起跳 */
export const AI_JUMP_RISE_EPS = 4;

/**
 * 判定「被挡住」的水平位移阈值。
 *
 * 判据用**位移**（本帧 pos 与上一物理步 prevPos 之差），不用速度：
 * `executeAIAction` 每帧把 `vel.x` 强制写成 `dir * 120`，
 * 即使物理上被墙挡住、位置一动不动，`|vel.x|` 仍是 120，判据永远不成立。
 */
export const AI_BLOCKED_POS_EPS = 0.5;

/** 判定「本帧没有水平进展」的位移阈值 */
export const AI_STUCK_MOVE_EPS = 0.5;

/**
 * 起跳后**上升阶段不往墙里推**（先跳起来，再往前）。
 *
 * 贴墙时若继续 `move` 顶墙，墙面接触的切向摩擦会吃掉竖直速度
 * （`resolve.ts:74-90`，`maxFriction = j * friction`，j 来自顶墙的法向冲量）：
 * 实测贴墙顶墙跳高 17.65px；上升阶段不顶墙则恢复到 49.49px，够越过 40px 矮墙。
 * 判据用 `vel.y < 0`（仍在上升）而不是固定帧数——障碍高度未知，按上升期自适应更稳。
 * 状态键 `navJumping` 随实体进快照。
 */

/** 每帧路径重算预算计数器：由引擎在遍历实体之前重置 */
export interface PathBudget {
  remaining: number;
}

/**
 * 路径记忆存放在 blackboard.custom（随实体进快照）。
 *
 * 记忆会影响动作（预算不足时沿用旧路径），所以它是**状态**而不是缓存：
 * 放 WeakMap 会在 restoreSnapshot 后全空，与「不中断续跑」产生分歧。
 * 键：navGoal / navStart / navEnd / navPath。
 */

/** 可加权选择的行为 */
export type AIBehavior = 'flee' | 'attack' | 'chase' | 'patrol';

const BEHAVIOR_PRIORITY: readonly AIBehavior[] = ['flee', 'attack', 'chase', 'patrol'];

/** 加权行为选择：取权重最高者；同权重按 flee > attack > chase > patrol 决胜 */
export function pickWeightedBehavior(weights: Partial<Record<AIBehavior, number>>): AIBehavior {
  let best: AIBehavior = 'patrol';
  let bestWeight = -Infinity;
  for (const behavior of BEHAVIOR_PRIORITY) {
    const weight = weights[behavior];
    if (weight !== undefined && weight > bestWeight) {
      best = behavior;
      bestWeight = weight;
    }
  }
  return best;
}

/** 低血判定：默认走模块常量 AI_FLEE_HP_RATIO，可由 blackboard.custom.fleeThreshold 覆盖 */
export function shouldFlee(self: Entity, blackboard: AIBlackboard): boolean {
  const combat = self.combat;
  if (!combat || !(combat.maxHp > 0)) return false;
  const threshold = typeof blackboard.custom.fleeThreshold === 'number'
    ? blackboard.custom.fleeThreshold
    : AI_FLEE_HP_RATIO;
  return combat.hp / combat.maxHp < threshold;
}

/** 决策上下文 */
export interface DecisionContext {
  self: Entity;
  blackboard: AIBlackboard;
  world: {
    entities: Map<string, Entity>;
    player: Entity | null;
    level: any;
  };
  dt: number;
  rng: () => number;
  /** 导航网格（引擎实例字段的引用，不进快照）；缺省时寻路整体不启用 */
  navGrid?: NavigationGrid | null;
  /** 每帧全局重算预算；缺省视为不限 */
  pathBudget?: PathBudget;
  /** 当前帧号 */
  frame?: number;
}

/** 预设动作类型 */
export type AIAction =
  | { type: 'move'; dir: -1 | 0 | 1 }
  | { type: 'jump' }
  | { type: 'dash' }
  | { type: 'attack'; kind: 'light' | 'heavy' | 'air' }
  | { type: 'skill'; id: string }
  | { type: 'block' }
  | { type: 'wait'; frames: number }
  | { type: 'flee'; dir: -1 | 0 | 1 }
  | { type: 'patrol' }
  | { type: 'idle' };

/** 黑板辅助函数 */
export const Blackboard = {
  set(bb: AIBlackboard, key: string, value: any) { bb.custom[key] = value; },
  get(bb: AIBlackboard, key: string, defaultVal?: any) { return bb.custom[key] ?? defaultVal; },
  inc(bb: AIBlackboard, key: string, delta = 1) { bb.custom[key] = (bb.custom[key] || 0) + delta; },
  dec(bb: AIBlackboard, key: string, delta = 1) { bb.custom[key] = (bb.custom[key] || 0) - delta; },
  has(bb: AIBlackboard, key: string) { return key in bb.custom; },
  del(bb: AIBlackboard, key: string) { delete bb.custom[key]; },
  
  // 计时器
  setTimer(bb: AIBlackboard, name: string, frames: number) { bb.timers[name] = frames; },
  getTimer(bb: AIBlackboard, name: string) { return bb.timers[name] || 0; },
  tickTimers(bb: AIBlackboard) {
    for (const k of Object.keys(bb.timers)) {
      const v = bb.timers[k] ?? 0;
      bb.timers[k] = v - 1;
      if (bb.timers[k]! <= 0) delete bb.timers[k];
    }
  },
};

/** 距离工具 */
export const Distance = {
  toTarget(self: Entity, target: Entity): number {
    return Math.hypot(target.physics.pos.x - self.physics.pos.x, target.physics.pos.y - self.physics.pos.y);
  },
  toPos(self: Entity, pos: Vec2): number {
    return Math.hypot(pos.x - self.physics.pos.x, pos.y - self.physics.pos.y);
  },
  horizontal(self: Entity, target: Entity): number {
    return Math.abs(target.physics.pos.x - self.physics.pos.x);
  },
  vertical(self: Entity, target: Entity): number {
    return Math.abs(target.physics.pos.y - self.physics.pos.y);
  },
  directionTo(self: Entity, target: Entity): -1 | 0 | 1 {
    const dx = target.physics.pos.x - self.physics.pos.x;
    return dx > 0 ? 1 : dx < 0 ? -1 : 0;
  },
};

/** 视野/感知检查 */
export const Perception = {
  canSeeTarget(bb: AIBlackboard, maxDist: number): boolean {
    if (!bb.targetId) return false;
    return (bb.custom.targetDistance ?? Infinity) <= maxDist;
  },
  canHearTarget(bb: AIBlackboard): boolean {
    return (bb.custom.targetNoiseLevel ?? 0) > (bb.custom.hearingThreshold ?? 0.5);
  },
  lineOfSight(self: Entity, target: Entity, level: any): boolean {
    const origin = { x: self.physics.pos.x, y: self.physics.pos.y - 10 };
    const end = { x: target.physics.pos.x, y: target.physics.pos.y - 10 };
    const dx = end.x - origin.x;
    const dy = end.y - origin.y;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return true;
    const dir = { x: dx / distance, y: dy / distance };

    return !(level?.staticColliders ?? []).some((collider: any) => {
      const hit = segmentAABB(origin, dir, distance, collider.aabb);
      return hit !== null && hit > 0.001 && hit < distance - 0.001;
    });
  },
};

function segmentAABB(origin: Vec2, dir: Vec2, maxDist: number, aabb: { min: Vec2; max: Vec2 }): number | null {
  let near = 0;
  let far = maxDist;
  for (const axis of ['x', 'y'] as const) {
    if (Math.abs(dir[axis]) < 1e-10) {
      if (origin[axis] < aabb.min[axis] || origin[axis] > aabb.max[axis]) return null;
      continue;
    }
    const t1 = (aabb.min[axis] - origin[axis]) / dir[axis];
    const t2 = (aabb.max[axis] - origin[axis]) / dir[axis];
    near = Math.max(near, Math.min(t1, t2));
    far = Math.min(far, Math.max(t1, t2));
    if (near > far) return null;
  }
  return far >= 0 ? near : null;
}

/**
 * 路径跟随：朝 goal 走 A* 路径。
 * - 返回 move / jump：沿路径推进；
 * - 返回 wait：无路、路径走完或连续卡死（确定性兜底，零 rng）；
 * - 返回 null：上下文没有导航网格，调用方走原有直线逻辑。
 *
 * 记忆（navGoal / navStart / navEnd / navPath）随实体进快照，
 * 因此 restoreSnapshot 后续跑与不中断续跑逐字段一致，预算不足时沿用旧路径也不产生分歧。
 */
export function followNavPath(ctx: DecisionContext, goal: Vec2): AIAction | null {
  const grid = ctx.navGrid;
  if (!grid) return null;
  const { self, blackboard } = ctx;
  const pos = self.physics.pos;

  const startNode = nearestWalkable(pos, grid);
  const endNode = nearestWalkable(goal, grid);
  const hasMemo = Blackboard.has(blackboard, 'navGoal');
  const memoGoal = Blackboard.get(blackboard, 'navGoal') as Vec2 | undefined;
  const memoStart = Blackboard.get(blackboard, 'navStart') as Vec2 | undefined;
  const memoEnd = Blackboard.get(blackboard, 'navEnd') as Vec2 | undefined;
  const goalMoved = !hasMemo || !memoGoal || Math.hypot(goal.x - memoGoal.x, goal.y - memoGoal.y) > AI_REPATH_GOAL_EPS;
  const startChanged = !hasMemo || !sameVec(memoStart, startNode);
  const endChanged = !hasMemo || !sameVec(memoEnd, endNode);

  if (goalMoved || startChanged || endChanged) {
    const budget = ctx.pathBudget;
    // 预算不足时一律不重算（沿用快照里的旧记忆），等下一帧按 id 升序排队
    if (!budget || budget.remaining > 0) {
      if (budget) budget.remaining -= 1;
      Blackboard.set(blackboard, 'navGoal', { x: goal.x, y: goal.y });
      Blackboard.set(blackboard, 'navStart', startNode);
      Blackboard.set(blackboard, 'navEnd', endNode);
      Blackboard.set(blackboard, 'navPath', startNode && endNode ? findPath(startNode, endNode, grid) : []);
    } else if (!hasMemo) {
      Blackboard.set(blackboard, 'navGoal', { x: goal.x, y: goal.y });
      Blackboard.set(blackboard, 'navStart', startNode);
      Blackboard.set(blackboard, 'navEnd', endNode);
      Blackboard.set(blackboard, 'navPath', []);
    }
  }

  const path = (Blackboard.get(blackboard, 'navPath') as Vec2[] | undefined) ?? [];
  // 起点节点已站在上面，取第一个未到达的后续节点
  let index = 1;
  while (index < path.length && Math.hypot(path[index]!.x - pos.x, path[index]!.y - pos.y) <= AI_WAYPOINT_ARRIVE_EPS) {
    index++;
  }
  if (index >= path.length) return navFallback(ctx, goal);

  const waypoint = path[index]!;
  const dx = waypoint.x - pos.x;
  const dir = (dx > 0 ? 1 : dx < 0 ? -1 : 0) as -1 | 0 | 1;
  Blackboard.set(blackboard, 'navStuckFrames', 0);
  const wasMoving = Blackboard.get(blackboard, 'navMoving', false) === true;
  const blocked = wasMoving && self.physics.grounded && Math.abs(pos.x - self.physics.prevPos.x) < AI_BLOCKED_POS_EPS;
  const needsRise = pos.y - waypoint.y > AI_JUMP_RISE_EPS && Math.abs(dx) <= grid.cellSize;
  if (self.physics.grounded && (needsRise || blocked)) {
    Blackboard.set(blackboard, 'navMoving', false);
    Blackboard.set(blackboard, 'navJumping', true);
    return { type: 'jump' };
  }
  // 起跳后的上升阶段不顶墙（先跳起来，再往前）
  if (Blackboard.get(blackboard, 'navJumping', false) === true) {
    if (!self.physics.grounded && self.physics.vel.y < 0) {
      Blackboard.set(blackboard, 'navMoving', false);
      return { type: 'move', dir: 0 };
    }
    Blackboard.set(blackboard, 'navJumping', false);
  }
  Blackboard.set(blackboard, 'navMoving', true);
  return { type: 'move', dir };
}

/** 无路 / 路径走完 / 卡死时的确定性兜底：直线逼近，被挡则起跳，连续无进展则原地等待（零 rng） */
function navFallback(ctx: DecisionContext, goal: Vec2): AIAction {
  const { self, blackboard } = ctx;
  const pos = self.physics.pos;

  // 起跳后的上升阶段不顶墙（先跳起来，再往前）；这段不计入卡死计数
  if (Blackboard.get(blackboard, 'navJumping', false) === true) {
    if (!self.physics.grounded && self.physics.vel.y < 0) {
      Blackboard.set(blackboard, 'navMoving', false);
      return { type: 'move', dir: 0 };
    }
    Blackboard.set(blackboard, 'navJumping', false);
  }

  const lastPos = Blackboard.get(blackboard, 'navLastPos') as Vec2 | undefined;
  const moved = lastPos ? Math.abs(pos.x - lastPos.x) : Infinity;
  Blackboard.set(blackboard, 'navLastPos', { x: pos.x, y: pos.y });
  const stuckFrames = moved < AI_STUCK_MOVE_EPS ? Number(Blackboard.get(blackboard, 'navStuckFrames', 0)) + 1 : 0;
  Blackboard.set(blackboard, 'navStuckFrames', stuckFrames);

  const wasMoving = Blackboard.get(blackboard, 'navMoving', false) === true;
  if (stuckFrames >= AI_STUCK_FRAMES) {
    Blackboard.set(blackboard, 'navMoving', false);
    return { type: 'wait', frames: 1 };
  }

  const dir = (goal.x > pos.x ? 1 : goal.x < pos.x ? -1 : 0) as -1 | 0 | 1;
  const blocked = wasMoving && self.physics.grounded && Math.abs(pos.x - self.physics.prevPos.x) < AI_BLOCKED_POS_EPS;
  if (blocked) {
    Blackboard.set(blackboard, 'navMoving', false);
    Blackboard.set(blackboard, 'navJumping', true);
    return { type: 'jump' };
  }
  Blackboard.set(blackboard, 'navMoving', true);
  return { type: 'move', dir };
}

function sameVec(a: Vec2 | undefined, b: Vec2 | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y;
}

/** 标准决策函数：巡逻型敌人（对外入口；出口统一做「起跳上升期不顶墙」守卫） */
export function decidePatrol(ctx: DecisionContext): AIAction {
  return holdDuringJumpRise(ctx, decidePatrolCore(ctx));
}

function decidePatrolCore(ctx: DecisionContext): AIAction {
  const { self, blackboard, world, rng } = ctx;
  Blackboard.tickTimers(blackboard);
  
  const player = world.player;
  if (!player) return { type: 'patrol' };
  
  const dist = Distance.toTarget(self, player);
  const hDist = Distance.horizontal(self, player);
  const vDist = Distance.vertical(self, player);
  const dir = Distance.directionTo(self, player);
  
  const hasLineOfSight = Perception.lineOfSight(self, player, world.level);
  const perceivesPlayer = dist <= blackboard.aggroRange && hasLineOfSight;

  // 发现玩家
  if (perceivesPlayer) {
    blackboard.targetId = player.id;
    blackboard.lastSeenTarget = { ...player.physics.pos };
    blackboard.lastSeenFrame = blackboard.custom.frame || 0;
    blackboard.state = 'chase';
    Blackboard.del(blackboard, 'searchArrived');
  } else if (blackboard.state === 'chase' && dist <= blackboard.loseRange && blackboard.lastSeenTarget) {
    // 失去感知（超出仇恨范围或视线被挡）但目标未彻底丢失：先去最后目击点搜索，而不是直接回巡逻点
    blackboard.state = 'search';
    Blackboard.del(blackboard, 'searchArrived');
  }
  
  switch (blackboard.state) {
    case 'idle':
      if (Blackboard.getTimer(blackboard, 'idle') <= 0) {
        Blackboard.setTimer(blackboard, 'idle', 60 + rng() * 120);
        return { type: 'wait', frames: 30 + Math.floor(rng() * 60) };
      }
      return { type: 'idle' };
      
    case 'patrol': {
      if (blackboard.patrolPoints.length > 0) {
        const target = blackboard.patrolPoints[blackboard.patrolIndex];
        if (target) {
          const toTarget = Distance.toPos(self, target);
          if (toTarget < 20) {
            blackboard.patrolIndex = (blackboard.patrolIndex + 1) % blackboard.patrolPoints.length;
          } else {
            const patrolDir = (target.x >= self.physics.pos.x ? 1 : -1) as -1 | 0 | 1;
            return { type: 'move', dir: patrolDir };
          }
        }
      }
      return { type: 'wait', frames: 30 };
    }
      
    case 'chase': {
      if (!player || dist > blackboard.loseRange) {
        blackboard.state = 'patrol';
        // D-025 采甲：不写 undefined 键 —— 用 delete 让键真正消失（targetId 可缺省）。
        delete blackboard.targetId;
        return { type: 'patrol' };
      }

      // 加权行为选择：flee > attack > chase > patrol
      const attackReady = hDist < 50 && self.physics.grounded && Blackboard.getTimer(blackboard, 'attack') <= 0;
      const weights: Partial<Record<AIBehavior, number>> = {
        chase: AI_WEIGHT_CHASE,
        patrol: AI_WEIGHT_PATROL,
      };
      if (shouldFlee(self, blackboard)) weights.flee = AI_WEIGHT_FLEE;
      if (attackReady) weights.attack = AI_WEIGHT_ATTACK;

      const behavior = pickWeightedBehavior(weights);
      if (behavior === 'flee') {
        return { type: 'flee', dir: (-dir) as -1 | 0 | 1 };
      }
      if (behavior === 'attack') {
        // rng 消费点与顺序保持不变：先冷却时长，再招式选择
        Blackboard.setTimer(blackboard, 'attack', 60 + Math.floor(rng() * 60));
        return { type: 'attack', kind: rng() < 0.7 ? 'light' : 'heavy' };
      }

      // 追击逻辑
      if (hDist > 30) {
        if (!hasLineOfSight) {
          const navAction = followNavPath(ctx, blackboard.lastSeenTarget ?? player.physics.pos);
          if (navAction) return navAction;
        }
        return { type: 'move', dir };
      } else if (vDist > 50 && self.physics.grounded) {
        return { type: 'jump' };
      } else if (hDist < 50 && self.physics.grounded) {
        // 攻击冷却中：原地等待
        return { type: 'wait', frames: 10 };
      }
      return { type: 'move', dir };
    }

    case 'search': {
      if (shouldFlee(self, blackboard)) {
        return { type: 'flee', dir: (-dir) as -1 | 0 | 1 };
      }

      const goal = blackboard.lastSeenTarget;
      if (!goal) {
        blackboard.state = 'patrol';
        // D-025 采甲：不写 undefined 键 —— 用 delete 让键真正消失（targetId 可缺省）。
        delete blackboard.targetId;
        return { type: 'patrol' };
      }

      // 先走向最后目击点（有导航网格时走 A* 路径）
      if (Distance.toPos(self, goal) > AI_SEARCH_ARRIVE_EPS) {
        const navAction = followNavPath(ctx, goal);
        if (navAction === null) {
          const searchDir = goal.x > self.physics.pos.x ? 1 : goal.x < self.physics.pos.x ? -1 : 0;
          return { type: 'move', dir: searchDir as -1 | 0 | 1 };
        }
        if (navAction.type !== 'wait') return navAction;
        // 无路 / 已到最近可达点 / 卡死：视为搜索到位，进入停留计时
      }

      // 到达后停留固定帧数（计时器，非 rng），期间仍每帧检查视野
      if (!Blackboard.has(blackboard, 'searchArrived')) {
        Blackboard.set(blackboard, 'searchArrived', true);
        Blackboard.setTimer(blackboard, 'searchWait', AI_SEARCH_WAIT_FRAMES);
        return { type: 'wait', frames: 1 };
      }
      if (Blackboard.getTimer(blackboard, 'searchWait') > 0) {
        return { type: 'wait', frames: 1 };
      }

      Blackboard.del(blackboard, 'searchArrived');
      blackboard.state = 'patrol';
      // W-118：exactOptionalPropertyTypes 下不得写 undefined 值；删键而非置空。
      delete blackboard.targetId;
      return { type: 'patrol' };
    }
      
    case 'attack':
      return { type: 'attack', kind: 'light' };
      
    case 'flee':
      return { type: 'flee', dir: (-dir) as -1 | 0 | 1 };
      
    default:
      return { type: 'idle' };
  }
}

/** 标准决策函数：远程/法师型敌人 */
export function decideRanged(ctx: DecisionContext): AIAction {
  const { self, blackboard, world, rng } = ctx;
  Blackboard.tickTimers(blackboard);
  
  const player = world.player;
  if (!player) return { type: 'idle' };
  
  const dist = Distance.toTarget(self, player);
  const dir = Distance.directionTo(self, player);
  
  if (dist <= blackboard.aggroRange) {
    blackboard.targetId = player.id;
    blackboard.state = 'kite';
  }
  
  if (blackboard.state === 'kite') {
    // 保持距离
    const idealDist = 180;
    const diff = dist - idealDist;
    
    if (Math.abs(diff) > 30) {
      return { type: 'move', dir: (diff > 0 ? dir : -dir) as -1 | 0 | 1 };
    }
    
    // 射击
    if (Blackboard.getTimer(blackboard, 'shoot') <= 0) {
      Blackboard.setTimer(blackboard, 'shoot', 90 + Math.floor(rng() * 60));
      return { type: 'skill', id: 'fireball' };
    }
    
    // 玩家接近时冲刺离开
    if (dist < 80 && Blackboard.getTimer(blackboard, 'dash') <= 0) {
      Blackboard.setTimer(blackboard, 'dash', 120);
      return { type: 'dash' };
    }
    
    return { type: 'wait', frames: 10 };
  }
  
  return { type: 'idle' };
}

/** BOSS 决策：多阶段、模式切换 */
export function decideBoss(ctx: DecisionContext): AIAction {
  const { self, blackboard, world, rng } = ctx;
  Blackboard.tickTimers(blackboard);
  
  const player = world.player;
  if (!player) return { type: 'idle' };
  
  const hpRatio = (self.combat?.hp ?? 1) / (self.combat?.maxHp ?? 1) || 1;
  const dist = Distance.toTarget(self, player);
  const dir = Distance.directionTo(self, player);
  
  // 阶段切换
  let phase = Blackboard.get(blackboard, 'phase', 1);
  if (hpRatio < 0.3 && phase < 3) phase = 3;
  else if (hpRatio < 0.6 && phase < 2) phase = 2;
  Blackboard.set(blackboard, 'phase', phase);
  
  // 狂暴模式
  if (phase === 3 && Blackboard.getTimer(blackboard, 'enrage') <= 0) {
    Blackboard.setTimer(blackboard, 'enrage', 300);
    Blackboard.set(blackboard, 'enraged', true);
  }
  
  const enraged = Blackboard.get(blackboard, 'enraged', false);
  const attackSpeed = enraged ? 0.7 : 1;
  
  // 模式选择
  const pattern = Blackboard.get(blackboard, 'pattern', 'melee');
  const patternTimer = Blackboard.getTimer(blackboard, 'pattern');
  
  if (patternTimer <= 0) {
    const patterns = phase === 1 ? ['melee', 'ranged'] : phase === 2 ? ['melee', 'ranged', 'aoe'] : ['melee', 'ranged', 'aoe', 'summon'];
    const picked = patterns[Math.floor(rng() * patterns.length)] ?? 'melee';
    Blackboard.set(blackboard, 'pattern', picked);
    Blackboard.setTimer(blackboard, 'pattern', 180 + Math.floor(rng() * 180));
  }
  
  switch (Blackboard.get(blackboard, 'pattern')) {
    case 'melee':
      if (dist > 60) return { type: 'move', dir };
      if (Blackboard.getTimer(blackboard, 'attack') <= 0) {
        Blackboard.setTimer(blackboard, 'attack', Math.floor(60 / attackSpeed));
        return { type: 'attack', kind: enraged ? 'heavy' : 'light' };
      }
      return { type: 'wait', frames: 5 };
      
    case 'ranged':
      if (dist < 150) return { type: 'move', dir: (-dir) as -1 | 0 | 1 }; // 后撤
      if (Blackboard.getTimer(blackboard, 'shoot') <= 0) {
        Blackboard.setTimer(blackboard, 'shoot', Math.floor(90 / attackSpeed));
        return { type: 'skill', id: 'fireball' };
      }
      return { type: 'wait', frames: 10 };
      
    case 'aoe':
      if (dist > 100) return { type: 'move', dir };
      if (Blackboard.getTimer(blackboard, 'aoe') <= 0) {
        Blackboard.setTimer(blackboard, 'aoe', Math.floor(120 / attackSpeed));
        return { type: 'skill', id: 'ground-slam' };
      }
      return { type: 'wait', frames: 5 };
      
    case 'summon':
      if (Blackboard.getTimer(blackboard, 'summon') <= 0) {
        Blackboard.setTimer(blackboard, 'summon', 240);
        return { type: 'skill', id: 'summon-minions' };
      }
      return { type: 'wait', frames: 30 };
      
    default:
      return { type: 'idle' };
  }
}

/** 通用决策分发器 */
export function decideAI(ctx: DecisionContext): AIAction {
  const { self, blackboard } = ctx;
  const aiType = blackboard.custom.aiType || 'patrol';
  
  switch (aiType) {
    case 'patrol': return decidePatrol(ctx);
    case 'ranged': return decideRanged(ctx);
    case 'boss': return decideBoss(ctx);
    case 'passive': return { type: 'idle' };
    case 'flee': return { type: 'flee', dir: -1 };
    default: return decidePatrol(ctx);
  }
}

/**
 * 起跳后上升阶段不顶墙（先跳起来，再往前）。
 *
 * 贴在墙上继续 `move` 时，墙面接触的切向摩擦会吃掉竖直速度
 * （`resolve.ts:74-90`：`maxFriction = j * friction`，`j` 来自顶墙的法向冲量），
 * 实测跳高 17.65px；上升期不顶墙则恢复到 49.49px，够越过 40px 矮墙。
 *
 * 放在决策出口而不是只在寻路跟随器里：起跳后视线一旦越过墙顶，
 * 状态会从 search 切回 chase，chase 分支同样会顶墙，必须一起守住。
 * 不消费 rng（动作在决策之后才被改写）。
 */
function holdDuringJumpRise(ctx: DecisionContext, action: AIAction): AIAction {
  const { self, blackboard } = ctx;
  if (Blackboard.get(blackboard, 'navJumping', false) !== true) return action;
  // 起跳帧本身要保留标记（此刻还没离地），否则下一帧就没人守了
  if (action.type === 'jump') return action;
  if (self.physics.grounded || self.physics.vel.y >= 0) {
    Blackboard.set(blackboard, 'navJumping', false);
    return action;
  }
  if (action.type === 'move' && action.dir !== 0) {
    Blackboard.set(blackboard, 'navMoving', false);
    return { type: 'move', dir: 0 };
  }
  return action;
}