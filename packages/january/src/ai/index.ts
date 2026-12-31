/** January AI：显式黑板、确定性行为选择与基于关卡网格的追击。 */

import { bakeLevel, findPath, hasLineOfSight } from '../level/index.js';
import { yawDirection } from '../math3d.js';
import { dist3, emptyInput } from '../types.js';
import type { AIBehavior, AIBlackboard, Entity3D, GameState, InputFrame, Vec2, Vec3 } from '../types.js';

const DEFAULT_AGGRO_RANGE = 12;
const DEFAULT_ATTACK_RANGE = 1.8;
const DEFAULT_FLEE_THRESHOLD = 0.25;
const ATTACK_COOLDOWN = 0.8;
const PATH_REFRESH_INTERVAL = 0.35;
const BODY_HEIGHT_FALLBACK = 1.8;
const EPSILON = 1e-9;

interface ChaseMemory {
  targetId: number;
  goal: Vec3;
  path: Vec3[];
  waypoint: number;
}

const chaseMemories = new WeakMap<AIBlackboard, ChaseMemory>();

function finiteNonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function timer(bb: AIBlackboard, name: string): number {
  return finiteNonNegative(bb.timers[name], 0);
}

function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function inputFrame(state: GameState, move: Vec2 = { x: 0, y: 0 }): InputFrame {
  return { ...emptyInput(), move: { ...move }, timestamp: Number.isFinite(state.time) ? state.time : 0 };
}

function entityRadius(entity: Entity3D): number {
  const box = entity.physics?.aabb;
  if (!box) return 0.3;
  return Math.max(0, Math.min(0.5, Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.z), Math.abs(box.max.z))));
}

function eyeOffset(entity: Entity3D): number {
  const box = entity.physics?.aabb;
  const height = box ? Math.max(0.2, box.max.y - box.min.y) : BODY_HEIGHT_FALLBACK;
  return Math.min(1.6, height * 0.8);
}

function eyePosition(entity: Entity3D): Vec3 {
  return { x: entity.pos.x, y: entity.pos.y + eyeOffset(entity), z: entity.pos.z };
}

function toLocalMove(entity: Entity3D, direction: Vec3): Vec2 {
  const length = Math.hypot(direction.x, direction.z);
  if (length <= EPSILON) return { x: 0, y: 0 };
  const x = direction.x / length;
  const z = direction.z / length;
  const forward = yawDirection(entity.facing);
  const right = { x: -forward.z, y: 0, z: forward.x };
  const localX = x * right.x + z * right.z;
  const localY = x * forward.x + z * forward.z;
  return {
    x: Math.abs(localX) <= EPSILON ? 0 : localX,
    y: Math.abs(localY) <= EPSILON ? 0 : localY,
  };
}

function moveToward(entity: Entity3D, destination: Vec3): Vec2 {
  return toLocalMove(entity, { x: destination.x - entity.pos.x, y: 0, z: destination.z - entity.pos.z });
}

function isOpposing(entity: Entity3D, other: Entity3D): boolean {
  return other.active && other.id !== entity.id && other.team !== entity.team;
}

function targetEntity(entity: Entity3D, state: GameState, bb: AIBlackboard): Entity3D | undefined {
  if (bb.targetId === undefined) return undefined;
  return state.entities.find(candidate => candidate.id === bb.targetId && isOpposing(entity, candidate));
}

function hasVisibility(entity: Entity3D, target: Entity3D, state: GameState, radius = 0): boolean {
  return hasLineOfSight(eyePosition(entity), eyePosition(target), state.level.colliders, radius);
}

function selectTarget(entity: Entity3D, state: GameState, bb: AIBlackboard): void {
  const aggroRange = finiteNonNegative(bb.aggroRange, DEFAULT_AGGRO_RANGE);
  let nearest: Entity3D | undefined;
  let nearestDistance = Infinity;

  for (const candidate of state.entities) {
    if (!isOpposing(entity, candidate)) continue;
    const distance = dist3(entity.pos, candidate.pos);
    if (distance > aggroRange + EPSILON) continue;
    if (!hasVisibility(entity, candidate, state)) continue;
    if (distance < nearestDistance || (distance === nearestDistance && nearest !== undefined && candidate.id < nearest.id)) {
      nearest = candidate;
      nearestDistance = distance;
    }
  }

  if (nearest) {
    bb.targetId = nearest.id;
    bb.lastSeenTarget = { ...nearest.pos };
    return;
  }

  // Remember a current opponent through a temporary occlusion so chase can
  // path around geometry instead of forgetting the target at the first wall.
  const current = targetEntity(entity, state, bb);
  const leash = Math.max(aggroRange * 1.5, finiteNonNegative(bb.attackRange, DEFAULT_ATTACK_RANGE) * 1.5);
  if (current && dist3(entity.pos, current.pos) <= leash + EPSILON) return;
  // W-120：exactOptionalPropertyTypes 下不写 undefined 值（D-025 采甲：赋值型改删键）。
  // 读法 bb.targetId / bb.lastSeenTarget 全是真值判断，删键与置 undefined 运行时等价。
  delete bb.targetId;
  delete bb.lastSeenTarget;
}

function canAttack(entity: Entity3D, state: GameState, bb: AIBlackboard): boolean {
  const target = targetEntity(entity, state, bb);
  if (!target) return false;
  const range = finiteNonNegative(bb.attackRange, DEFAULT_ATTACK_RANGE);
  return dist3(entity.pos, target.pos) <= range + EPSILON && hasVisibility(entity, target, state);
}

function nearestOpponent(entity: Entity3D, state: GameState): Entity3D | undefined {
  let nearest: Entity3D | undefined;
  let nearestDistance = Infinity;
  for (const candidate of state.entities) {
    if (!isOpposing(entity, candidate)) continue;
    const distance = dist3(entity.pos, candidate.pos);
    if (distance < nearestDistance || (distance === nearestDistance && nearest !== undefined && candidate.id < nearest.id)) {
      nearest = candidate;
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function createBlackboard(entity: Entity3D, _state: GameState): AIBlackboard {
  const source = entity.ai;
  const patrolPoints = source?.patrolPoints.map(point => ({ ...point })) ?? [];
  const patrolIndex = patrolPoints.length === 0 ? 0 : Math.abs(Math.trunc(source?.patrolIndex ?? 0)) % patrolPoints.length;
  return {
    // W-120：不写 undefined 值（D-025 采甲：构造点条件展开，缺省即缺键）
    ...(source?.targetId !== undefined ? { targetId: source.targetId } : {}),
    home: { ...(source?.home ?? entity.pos) },
    patrolPoints,
    patrolIndex,
    aggroRange: finiteNonNegative(source?.aggroRange, DEFAULT_AGGRO_RANGE),
    attackRange: finiteNonNegative(source?.attackRange, DEFAULT_ATTACK_RANGE),
    ...(source?.lastSeenTarget !== undefined ? { lastSeenTarget: { ...source.lastSeenTarget } } : {}),
    fleeThreshold: finiteNonNegative(source?.fleeThreshold, DEFAULT_FLEE_THRESHOLD),
    timers: { attack: 0, path: 0, ...(source?.timers ?? {}) },
  };
}

export const patrol: AIBehavior = {
  name: 'patrol',
  weight: 10,
  condition: (_entity, _state, bb) => bb.patrolPoints.length > 0,
  execute: (entity, state, bb) => {
    let point = bb.patrolPoints[bb.patrolIndex];
    if (!point) {
      bb.patrolIndex = 0;
      point = bb.patrolPoints[0];
    }
    if (!point) return inputFrame(state);
    if (horizontalDistance(entity.pos, point) <= 0.15 + EPSILON) {
      bb.patrolIndex = (bb.patrolIndex + 1) % bb.patrolPoints.length;
      return inputFrame(state);
    }
    return inputFrame(state, moveToward(entity, point));
  },
};

export const chase: AIBehavior = {
  name: 'chase',
  weight: 50,
  condition: (entity, state, bb) => targetEntity(entity, state, bb) !== undefined,
  execute: (entity, state, bb) => {
    const target = targetEntity(entity, state, bb);
    if (!target) {
      // W-120：不写 undefined 值（赋值型改删键，读法均为真值判断）
      delete bb.targetId;
      delete bb.lastSeenTarget;
      chaseMemories.delete(bb);
      return inputFrame(state);
    }
    const leash = Math.max(finiteNonNegative(bb.aggroRange, DEFAULT_AGGRO_RANGE) * 1.5, finiteNonNegative(bb.attackRange, DEFAULT_ATTACK_RANGE) * 1.5);
    if (dist3(entity.pos, target.pos) > leash + EPSILON) {
      // W-120：不写 undefined 值（赋值型改删键）
      delete bb.targetId;
      delete bb.lastSeenTarget;
      chaseMemories.delete(bb);
      return inputFrame(state);
    }
    const attackRange = finiteNonNegative(bb.attackRange, DEFAULT_ATTACK_RANGE);
    if (dist3(entity.pos, target.pos) <= attackRange + EPSILON && hasVisibility(entity, target, state)) {
      chaseMemories.delete(bb);
      return inputFrame(state);
    }

    const radius = entityRadius(entity);
    if (hasVisibility(entity, target, state, radius)) {
      chaseMemories.delete(bb);
      return inputFrame(state, moveToward(entity, target.pos));
    }

    const destination = bb.lastSeenTarget ? { ...bb.lastSeenTarget } : { ...target.pos };
    if (horizontalDistance(entity.pos, destination) <= 0.15 + EPSILON) {
      chaseMemories.delete(bb);
      return inputFrame(state);
    }

    const configuredSize = state.level.navCellSize;
    const cellSize = Number.isFinite(configuredSize) && configuredSize > 0 ? configuredSize : 1;
    const arriveRadius = Math.max(0.08, Math.min(0.25, cellSize * 0.2));
    let memory = chaseMemories.get(bb);
    let refresh = !memory
      || memory.targetId !== target.id
      || horizontalDistance(memory.goal, destination) > cellSize * 0.75 + EPSILON
      || memory.path.length === 0
      || timer(bb, 'path') <= EPSILON;

    if (memory && memory.waypoint < memory.path.length) {
      const waypoint = memory.path[memory.waypoint]!;
      const waypointEye = { x: waypoint.x, y: waypoint.y + eyeOffset(entity), z: waypoint.z };
      if (!hasLineOfSight(eyePosition(entity), waypointEye, state.level.colliders, radius)) refresh = true;
    }

    if (refresh) {
      try {
        const path = findPath(entity.pos, destination, bakeLevel(state.level));
        memory = { targetId: target.id, goal: { ...destination }, path, waypoint: 1 };
        chaseMemories.set(bb, memory);
      } catch {
        // Invalid/incomplete level configuration must not produce wall-walking input.
        chaseMemories.delete(bb);
        bb.timers.path = PATH_REFRESH_INTERVAL;
        return inputFrame(state);
      }
      bb.timers.path = PATH_REFRESH_INTERVAL;
    }
    if (!memory || memory.path.length === 0) return inputFrame(state);

    while (memory.waypoint < memory.path.length - 1 && horizontalDistance(entity.pos, memory.path[memory.waypoint]!) <= arriveRadius + EPSILON) {
      memory.waypoint++;
    }
    const waypoint = memory.path[memory.waypoint];
    if (!waypoint || horizontalDistance(entity.pos, waypoint) <= arriveRadius + EPSILON) return inputFrame(state);
    return inputFrame(state, moveToward(entity, waypoint));
  },
};

export const attack: AIBehavior = {
  name: 'attack',
  weight: 80,
  condition: (entity, state, bb) => canAttack(entity, state, bb) && timer(bb, 'attack') <= EPSILON,
  execute: (entity, state, bb) => {
    if (!canAttack(entity, state, bb) || timer(bb, 'attack') > EPSILON) return inputFrame(state);
    bb.timers.attack = ATTACK_COOLDOWN;
    return { ...inputFrame(state), attack: true };
  },
};

export const flee: AIBehavior = {
  name: 'flee',
  weight: 100,
  condition: (entity, _state, bb) => {
    if (!entity.combat) return false;
    const maxHp = entity.combat.maxHp > 0 ? entity.combat.maxHp : 1;
    return entity.combat.hp / maxHp < finiteNonNegative(bb.fleeThreshold, DEFAULT_FLEE_THRESHOLD) - EPSILON;
  },
  execute: (entity, state, bb) => {
    const threat = targetEntity(entity, state, bb) ?? nearestOpponent(entity, state);
    if (!threat) return inputFrame(state);
    let dx = entity.pos.x - threat.pos.x;
    let dz = entity.pos.z - threat.pos.z;
    if (Math.hypot(dx, dz) <= EPSILON) {
      const forward = yawDirection(entity.facing);
      dx = -forward.x;
      dz = -forward.z;
    }
    return inputFrame(state, toLocalMove(entity, { x: dx, y: 0, z: dz }));
  },
};

export const idle: AIBehavior = {
  name: 'idle',
  weight: 0,
  condition: () => true,
  execute: (_entity, state) => inputFrame(state),
};

/** Update one entity's blackboard and return input; player/physics input objects are never written. */
export function updateAI(entity: Entity3D, state: GameState, behaviors: readonly AIBehavior[], dt: number): InputFrame {
  const bb = entity.ai ?? createBlackboard(entity, state);
  entity.ai = bb;
  const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
  for (const name of Object.keys(bb.timers)) {
    const remaining = bb.timers[name];
    bb.timers[name] = remaining !== undefined && Number.isFinite(remaining) ? Math.max(0, remaining - step) : 0;
  }

  if (!entity.active || (entity.combat?.stunTimer ?? 0) > 0) return inputFrame(state);
  selectTarget(entity, state, bb);

  let selected: AIBehavior | undefined;
  for (const behavior of behaviors) {
    if (!behavior.condition(entity, state, bb)) continue;
    if (!selected
      || behavior.weight > selected.weight
      || (behavior.weight === selected.weight && behavior.name < selected.name)) selected = behavior;
  }
  const input = selected?.execute(entity, state, bb) ?? inputFrame(state);
  return { ...input, move: { ...input.move }, look: { ...input.look }, timestamp: Number.isFinite(state.time) ? state.time : 0 };
}
