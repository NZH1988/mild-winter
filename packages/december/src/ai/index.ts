/** December AI：显式黑板、关卡视线与确定性行为选择 */

import type {
  AIBehavior, AIBlackboard, BakedLevel, BossPhase, BossPhaseConfig, BossPhaseOptions,
  GameEventHooks, GameState, InputFrame, IsoEntity,
} from '../types.js';
import { bakeLevel, findPath, hasLOS } from '../level/index.js';
import { emptyInput } from '../input/index.js';
import { facing8FromVector } from '../animation/index.js';

export function createBlackboard(): AIBlackboard {
  return { patrolPoints: [], patrolIndex: 0, aggroRange: 240, attackRange: 42, fleeThreshold: 0.3, timers: {} };
}

export const DEFAULT_BOSS_PHASE_THRESHOLD = 0.5;
const DEFAULT_BOSS_PHASE_1_WEIGHTS: Readonly<Record<string, number>> = { 'boss-melee': 100, 'boss-special-wave': 0 };
const DEFAULT_BOSS_PHASE_2_WEIGHTS: Readonly<Record<string, number>> = { 'boss-melee': 25, 'boss-special-wave': 100 };

function normalizeWeights(value: Record<string, number> | undefined, fallback: Readonly<Record<string, number>>): Record<string, number> {
  const weights = { ...fallback };
  for (const [name, weight] of Object.entries(value ?? {})) {
    if (!Number.isFinite(weight) || weight < 0) throw new Error(`Boss 行为权重无效: ${name}`);
    weights[name] = weight;
  }
  return weights;
}

export function resolveBossPhaseConfig(options: BossPhaseOptions = {}): BossPhaseConfig {
  const phase2Threshold = options.phase2Threshold ?? DEFAULT_BOSS_PHASE_THRESHOLD;
  if (!Number.isFinite(phase2Threshold) || phase2Threshold <= 0 || phase2Threshold > 1) throw new Error('Boss 二阶段血量阈值必须在 (0, 1]');
  return {
    phase2Threshold,
    phase1Weights: normalizeWeights(options.phase1Weights, DEFAULT_BOSS_PHASE_1_WEIGHTS),
    phase2Weights: normalizeWeights(options.phase2Weights, DEFAULT_BOSS_PHASE_2_WEIGHTS),
  };
}

function bossConfig(entity: IsoEntity): BossPhaseConfig | null {
  const raw = entity.meta.boss;
  if (raw === undefined) return entity.meta.aiType === 'boss' ? resolveBossPhaseConfig() : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Boss 配置无效');
  return resolveBossPhaseConfig(raw as BossPhaseOptions);
}

export interface BossPhaseTransition {
  entity: IsoEntity;
  previousPhase?: BossPhase | undefined;
  phase: BossPhase;
  transitioned: boolean;
}

/** 相位只前进；治疗不会把 Boss 退回 P1。配置在 meta，运行相位在黑板。 */
export function transitionBossPhase(entity: IsoEntity): BossPhaseTransition | null {
  if (!entity.active || !entity.ai) return null;
  const config = bossConfig(entity);
  if (!config) return null;
  const maxHp = entity.combat?.maxHp ?? 0;
  const hpRatio = maxHp > 0 ? Math.max(0, (entity.combat?.hp ?? 0) / maxHp) : 0;
  const previousPhase = entity.ai.bossPhase?.phase;
  const phase: BossPhase = hpRatio <= config.phase2Threshold ? 2 : previousPhase ?? 1;
  if (previousPhase === phase && entity.ai.bossPhase?.threshold === config.phase2Threshold) return null;
  const ai: AIBlackboard = { ...entity.ai, bossPhase: { phase, threshold: config.phase2Threshold } };
  return {
    entity: { ...entity, ai },
    previousPhase,
    phase,
    transitioned: previousPhase !== undefined && previousPhase !== phase,
  };
}

export function syncBossPhases(state: GameState, hooks?: GameEventHooks): GameState {
  let next = state;
  for (const original of state.entities) {
    const transition = transitionBossPhase(original);
    if (!transition) continue;
    if (next === state) next = { ...state, entities: [...state.entities] };
    next.entities = next.entities.map(entity => entity.id === transition.entity.id ? transition.entity : entity);
    if (transition.transitioned) hooks?.onBossPhaseChange?.(transition.entity, transition.previousPhase!, transition.phase, next);
  }
  return next;
}

function targetDistance(entity: IsoEntity, state: GameState, bb: AIBlackboard): { target: IsoEntity | undefined; distance: number } {
  const target = state.entities.find(item => item.id === bb.targetId && item.active);
  return { target, distance: target ? Math.hypot(target.pos.x - entity.pos.x, target.pos.y - entity.pos.y) : Infinity };
}

const detect: AIBehavior = {
  name: 'detect', weight: 30,
  condition: (entity, state, bb) => {
    if (bb.targetId !== undefined) return false;
    const player = state.entities.find(item => item.id === state.playerId && item.active);
    if (!player) return false;
    const distance = Math.hypot(player.pos.x - entity.pos.x, player.pos.y - entity.pos.y);
    return distance <= bb.aggroRange && hasLOS(bakeLevel(state.level), entity.pos, player.pos);
  },
  execute: (_entity, state, bb) => {
    const player = state.entities.find(item => item.id === state.playerId && item.active);
    if (player) { bb.targetId = player.id; bb.lastSeenTarget = { x: player.pos.x, y: player.pos.y }; }
    return emptyInput();
  },
};

const chase: AIBehavior = {
  name: 'chase', weight: 20,
  condition: (_entity, _state, bb) => bb.targetId !== undefined,
  execute: (entity, state, bb) => {
    const { target, distance } = targetDistance(entity, state, bb);
    if (!target) { bb.targetId = undefined; return emptyInput(); }
    if (distance > bb.aggroRange * 1.4) { bb.targetId = undefined; return emptyInput(); }
    if (distance <= bb.attackRange) return { ...emptyInput(), attack: true };
    return { ...emptyInput(), move: { x: (target.pos.x - entity.pos.x) / distance, y: (target.pos.y - entity.pos.y) / distance } };
  },
};

const patrol: AIBehavior = {
  name: 'patrol', weight: 1,
  condition: (_entity, _state, bb) => bb.patrolPoints.length > 0,
  execute: (entity, _state, bb) => {
    const point = bb.patrolPoints[bb.patrolIndex];
    if (!point) return emptyInput();
    const distance = Math.hypot(point.x - entity.pos.x, point.y - entity.pos.y);
    if (distance < 12) { bb.patrolIndex = (bb.patrolIndex + 1) % bb.patrolPoints.length; return emptyInput(); }
    return { ...emptyInput(), move: { x: (point.x - entity.pos.x) / distance, y: (point.y - entity.pos.y) / distance } };
  },
};

const flee: AIBehavior = {
  name: 'flee', weight: 40,
  condition: (entity, _state, bb) => (entity.combat?.hp ?? 1) / (entity.combat?.maxHp ?? 1) < bb.fleeThreshold,
  execute: (entity, state, _bb) => {
    const player = state.entities.find(item => item.id === state.playerId);
    if (!player) return emptyInput();
    const dx = entity.pos.x - player.pos.x;
    const dy = entity.pos.y - player.pos.y;
    const distance = Math.hypot(dx, dy) || 1;
    return { ...emptyInput(), move: { x: dx / distance, y: dy / distance }, dash: (entity.combat?.cooldowns.dash ?? 0) <= 0 };
  },
};

const shoot: AIBehavior = {
  name: 'shoot', weight: 25,
  condition: (entity, state, bb) => {
    if (!entity.skills || Object.keys(entity.skills).length === 0) return false;
    const name = entity.skills.special ? 'special' : Object.keys(entity.skills)[0];
    const skill = name ? entity.skills[name] : undefined;
    if (!skill || (entity.combat?.cooldowns[name!] ?? 0) > 0 || (entity.combat?.mp ?? 0) < (skill.mp ?? 0)) return false;
    const { target, distance } = targetDistance(entity, state, bb);
    return !!target && distance > bb.attackRange && distance <= bb.aggroRange && hasLOS(bakeLevel(state.level), entity.pos, target.pos);
  },
  execute: () => ({ ...emptyInput(), special: true }),
};

const bossMelee: AIBehavior = {
  name: 'boss-melee', weight: 20, phaseWeights: { 1: 100, 2: 25 },
  condition: (entity, state, bb) => {
    const { target, distance } = targetDistance(entity, state, bb);
    return !!target && distance <= bb.attackRange * 1.6;
  },
  execute: () => ({ ...emptyInput(), attack: true }),
};

const bossSpecialWave: AIBehavior = {
  name: 'boss-special-wave', weight: 100, phaseWeights: { 1: 0, 2: 100 },
  condition: (entity, state, bb) => {
    if (bb.bossPhase?.phase !== 2 || !entity.skills || Object.keys(entity.skills).length === 0) return false;
    const name = entity.skills.special ? 'special' : Object.keys(entity.skills)[0];
    const skill = name ? entity.skills[name] : undefined;
    if (!skill || (entity.combat?.cooldowns[name!] ?? 0) > 0 || (entity.combat?.mp ?? 0) < (skill.mp ?? 0)) return false;
    const { target, distance } = targetDistance(entity, state, bb);
    return !!target && distance <= bb.aggroRange && hasLOS(bakeLevel(state.level), entity.pos, target.pos);
  },
  // 只发出技能输入；召唤物、地裂 AoE 与对应表现由游戏层实现。
  execute: () => ({ ...emptyInput(), special: true }),
};

export const AI_PRESETS: Record<string, AIBehavior[]> = {
  patrol: [detect, chase, patrol],
  chaser: [detect, chase],
  archer: [detect, shoot, patrol],
  coward: [detect, flee, patrol],
  boss: [detect, bossMelee, bossSpecialWave, chase],
};

function selectBehavior(behaviors: AIBehavior[], entity: IsoEntity, state: GameState, bb: AIBlackboard): AIBehavior | null {
  let selected: AIBehavior | null = null;
  let selectedWeight = -Infinity;
  const phase = bb.bossPhase?.phase;
  const config = bossConfig(entity);
  for (const behavior of behaviors) {
    if (!behavior.condition(entity, state, bb)) continue;
    const customWeight = phase && config
      ? (phase === 1 ? config.phase1Weights : config.phase2Weights)[behavior.name]
      : undefined;
    const weight = customWeight ?? (phase ? behavior.phaseWeights?.[phase] : undefined) ?? behavior.weight;
    if (weight > selectedWeight) { selected = behavior; selectedWeight = weight; }
  }
  return selected;
}

function navigate(entity: IsoEntity, state: GameState, bb: AIBlackboard, input: InputFrame, baked: BakedLevel): InputFrame {
  if (input.move.x === 0 && input.move.y === 0 || bb.targetId === undefined) return input;
  const target = state.entities.find(item => item.id === bb.targetId);
  if (!target) return input;
  const direct = Math.hypot(target.pos.x - entity.pos.x, target.pos.y - entity.pos.y);
  if (direct <= bb.attackRange * 1.5 || hasLOS(baked, entity.pos, target.pos)) return input;
  const path = findPath(baked, entity.pos, target.pos);
  const point = path[0];
  if (!point) return input;
  const distance = Math.hypot(point.x - entity.pos.x, point.y - entity.pos.y) || 1;
  return { ...input, move: { x: (point.x - entity.pos.x) / distance, y: (point.y - entity.pos.y) / distance } };
}

export function updateAI(state: GameState, _dt: number, rng: () => number = () => 0.5, baked: BakedLevel = bakeLevel(state.level)): GameState {
  let next = state;
  for (const original of state.entities) {
    if (original.id === state.playerId || !original.active || !original.ai || (original.combat?.stunTimer ?? 0) > 0) continue;
    const aiType = String(original.meta.aiType ?? 'chaser');
    const behaviors = AI_PRESETS[aiType];
    if (!behaviors) continue;
    const phased = transitionBossPhase(original)?.entity ?? original;
    const phasedAi = phased.ai!;
    const bb: AIBlackboard = { ...phasedAi, patrolPoints: phasedAi.patrolPoints.map(point => ({ ...point })), timers: { ...phasedAi.timers } };
    let input = selectBehavior(behaviors, phased, next, bb)?.execute(phased, next, bb) ?? emptyInput();
    input = navigate(phased, next, bb, input, baked);
    const facing = facing8FromVector(input.move);
    const entity: IsoEntity = {
      ...phased,
      ai: bb,
      aiInput: input,
      facing8: input.move.x === 0 && input.move.y === 0 ? original.facing8 : facing,
      facing: input.move.x === 0 && input.move.y === 0 ? original.facing : facing <= 3 || facing === 7 ? 1 : -1,
      physics: original.physics ? { ...original.physics, moveInput: input.move, jumpPressed: input.jump } : undefined,
    };
    next = { ...next, entities: next.entities.map(item => item.id === entity.id ? entity : item) };
    void rng;
  }
  return next;
}
