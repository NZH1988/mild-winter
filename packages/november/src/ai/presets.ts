/** AI 预设：巡逻/追击/逃跑/BOSS 模式 */

import type { AIBlackboard, Entity } from '../types';
import { Blackboard } from './decision';

/** 创建标准巡逻黑板 */
export function createPatrolBlackboard(entity: Entity, config: {
  aggroRange?: number;
  loseRange?: number;
  patrolPoints?: { x: number; y: number }[];
  idleTime?: { min: number; max: number };
  attackCooldown?: number;
} = {}): AIBlackboard {
  return {
    entityId: entity.id,
    homePos: { ...entity.physics.pos },
    patrolPoints: config.patrolPoints || [{ x: entity.physics.pos.x - 100, y: entity.physics.pos.y }, { x: entity.physics.pos.x + 100, y: entity.physics.pos.y }],
    patrolIndex: 0,
    aggroRange: config.aggroRange || 200,
    loseRange: config.loseRange || 400,
    state: 'patrol',
    timers: {
      idle: 0,
      attack: 0,
      shoot: 0,
      dash: 0,
      pattern: 0,
    },
    custom: {
      frame: 0,
      aiType: 'patrol',
      idleTimeMin: config.idleTime?.min || 60,
      idleTimeMax: config.idleTime?.max || 180,
      attackCooldown: config.attackCooldown || 60,
    },
  };
}

/** 创建远程/法师黑板 */
export function createRangedBlackboard(entity: Entity, config: {
  aggroRange?: number;
  idealDistance?: number;
  shootCooldown?: number;
  dashCooldown?: number;
  kiteDistance?: number;
} = {}): AIBlackboard {
  return {
    entityId: entity.id,
    homePos: { ...entity.physics.pos },
    patrolPoints: [],
    patrolIndex: 0,
    aggroRange: config.aggroRange || 300,
    loseRange: 500,
    state: 'idle',
    timers: {
      idle: 0,
      attack: 0,
      shoot: config.shootCooldown || 90,
      dash: config.dashCooldown || 120,
      pattern: 0,
    },
    custom: {
      frame: 0,
      aiType: 'ranged',
      idealDistance: config.idealDistance || 180,
      kiteDistance: config.kiteDistance || 80,
    },
  };
}

/** 创建 BOSS 黑板 */
export function createBossBlackboard(entity: Entity, config: {
  phases: Array<{ hpThreshold: number; patterns: string[]; attackSpeed: number }>;
  enrageThreshold?: number;
  enrageDuration?: number;
}): AIBlackboard {
  return {
    entityId: entity.id,
    homePos: { ...entity.physics.pos },
    patrolPoints: [],
    patrolIndex: 0,
    aggroRange: 9999,
    loseRange: 9999,
    state: 'combat',
    timers: {
      idle: 0,
      attack: 0,
      shoot: 0,
      dash: 0,
      pattern: 180,
      aoe: 0,
      summon: 0,
      enrage: config.enrageDuration || 300,
    },
    custom: {
      frame: 0,
      aiType: 'boss',
      phases: config.phases,
      currentPhase: 1,
      enraged: false,
      enrageThreshold: config.enrageThreshold || 0.3,
    },
  };
}

/** 创建被动/中立黑板 */
export function createPassiveBlackboard(entity: Entity): AIBlackboard {
  return {
    entityId: entity.id,
    homePos: { ...entity.physics.pos },
    patrolPoints: [],
    patrolIndex: 0,
    aggroRange: 0,
    loseRange: 0,
    state: 'idle',
    timers: {},
    custom: {
      frame: 0,
      aiType: 'passive',
    },
  };
}

/** 创建逃跑黑板 */
export function createFleeBlackboard(entity: Entity, config: {
  fleeRange?: number;
  safeDistance?: number;
}): AIBlackboard {
  return {
    entityId: entity.id,
    homePos: { ...entity.physics.pos },
    patrolPoints: [],
    patrolIndex: 0,
    aggroRange: config.fleeRange || 150,
    loseRange: config.safeDistance || 300,
    state: 'flee',
    timers: {},
    custom: {
      frame: 0,
      aiType: 'flee',
    },
  };
}

/** 通用黑板更新器（每帧调用） */
export function updateBlackboard(bb: AIBlackboard, entity: Entity, player: Entity | null, frame: number): void {
  bb.custom.frame = frame;

  // W-304：黑板计时器**只**在 Blackboard.tickTimers 单点推进。
  // 此处原先另有一份 `Math.max(0, v - 1)` 递减，与 tickTimers 的 `v - 1; <=0 删键` 语义分裂，
  // 导致同一个固定步被减两次（初值 40 一步后变 38）、零界规则不一致（一边删键一边夹 0 留键）。
  // 统一为 tickTimers 的「<=0 移除键」这一套零界语义；读取一律走 Blackboard.getTimer(key)
  // （内部 `bb.timers[name] || 0`，缺键即 0），故移除键不会改变调用方读到的值。

  // 更新目标距离
  if (bb.targetId && player) {
    const dx = player.physics.pos.x - entity.physics.pos.x;
    const dy = player.physics.pos.y - entity.physics.pos.y;
    bb.custom.targetDistance = Math.hypot(dx, dy);
    bb.custom.targetDirection = dx >= 0 ? 1 : -1;
  } else {
    // W-118 修复（审计阻断项：验收 7）+ 小美 2026-12-13 16:02 裁定 B（`= null`，不删键）。
    //
    // ① 不能写 `Infinity`：它是 codec 拒收类（packages/shared/src/persistence/tagged-codec.ts:177
    //    NaN/Infinity），写进黑板就随 `createSnapshot()` 进快照 → 任何有敌人的关卡第 1 帧就存不下来。
    // ② 也不删键：删键虽让 checksum 变（572113223），但「键不存在」是谜语——AI 要猜是没目标、
    //    没实现、还是被洗掉（W-119 不留谜语）；「无目标」是显式事实，该有个明确的值。
    // ③ 写 `null`：这是「无目标」的**显式事实**。
    //    注意 checksum **会变**（2592599946 → 4275801620）：`canonicalize()` 在 JSON.stringify
    //    之前就把非有限数标成 `['number','Infinity']`（core.ts:38），所以 `Infinity` 与 `null`
    //    在 checksum 里不是同一个值。**变化是诚实的**——表示变了、快照内容变了，指纹就该变。
    //    引擎的可观察行为不变：唯一读点 ai/decision.ts:179 是 `(bb.custom.targetDistance ?? Infinity)`，
    //    `null ?? Infinity` = Infinity。（D-025 采甲管的是 undefined 键——JSON 整个丢掉；
    //    Infinity 是「有值但 JSON 存不下」，换 null 是换等价表示，不是写无值键。）
    //    正确性锚点：snapshot-codec.test.ts 已把该表示钉成常量断言（W-149 前为 4275801620；
    //    W-149 把 facing 升为 Entity 正式字段后快照表示变更，新常量 1850145484），改表示即红。
    // ④ 别把 Infinity 写回来：codec 会拒收，存档会红。真身显式事实是 W-119 的投影责任。
    bb.custom.targetDistance = null;
    bb.custom.targetDirection = 0;
  }
  
  // 更新 HP 比例
  if (entity.combat) {
    bb.custom.hpRatio = entity.combat.hp / Math.max(1, entity.combat.maxHp);
  }
}

/** 重置黑板（重生/状态重置） */
export function resetBlackboard(bb: AIBlackboard, entity: Entity): void {
  const aiType = bb.custom.aiType;
  bb.state = aiType === 'boss' ? 'combat' : aiType === 'ranged' ? 'kite' : 'patrol';
  // D-025 采甲：不写 undefined 键 —— 用 delete 让键真正消失（targetId 可缺省）。
  delete bb.targetId;
  bb.timers = { idle: 0, attack: 0, shoot: 0, dash: 0, pattern: 0, aoe: 0, summon: 0, enrage: 0 };
  bb.patrolIndex = 0;
  bb.custom.enraged = false;
  bb.custom.phase = 1;
}