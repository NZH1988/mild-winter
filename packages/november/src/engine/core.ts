/** 核心模拟引擎 - 统一入口 */

import { PROJECTILE_FILTER, createWeaponState, NOV_ENGINE_VERSION, NOV_PARRY_WINDOW_FRAMES, NOV_PARRY_COUNTER_FRAMES, NOV_PARRY_HITSTOP_FRAMES, NOV_PARRY_FAIL_FRAMES } from '../types';
import type { GameState, Entity, SnapshotEntity, SnapshotAnimState, SnapshotProjectileState, LevelConfig, PhysicsBody, Contact, Vec2, AABB, AIBlackboard, EntityType, GameStats, DeterministicSnapshot, ReplayData, ReplayControl, ReplayOperation, InputFrame, ButtonName, ButtonState, AIGameControlSnapshot, Hitbox, Hurtbox, AnimData, HitProperty, HurtProperty, StatusEffect, WeaponDefinition, MinimalCanvas } from '../types';
import {
  PHYSICS_DT, PHYSICS_ITERATIONS
} from '../physics';
// W-136（D-026 三）：归一化收成 shared 一份，四套实现统一指向这里。
import { canonicalize as sharedCanonicalize, checksumOf as sharedChecksumOf } from '@mildwinter/shared/canonicalize';
import { attachReplayIntegrity, verifyReplayIntegrity } from '@mildwinter/shared/canonicalize';
import type { EnsoReplay } from '@mildwinter/enso';
import { unwrapEngineReplay, wrapEngineReplay } from '../replay-envelope.js';
import { createPRNG } from '../prng';
import type { PRNG } from '../prng';
import { integrateBody, applyGroundFriction, integratePlatform } from '../physics/integrate';
import { collideBodies } from '../physics/narrow';
import { broadPhaseSimple, shouldCollide } from '../physics/aabb';
import { resolveContacts, resolveOneWayPlatforms, resolveBoundaries, resolvePushboxes } from '../physics/resolve';
import { tickAnim, getWorldHitboxes, getWorldHurtboxes, checkHitboxHurtboxCollision } from '../animation/anim-tick';
import { ANIM_PRESETS, HITBOX_PRESETS } from '../animation/frame-data';
import type { CharacterAnimTable } from '../animation/frame-data';
import { createCombatState } from '../combat';
import { RpgProfile, resolveRpgConfig } from '../rpg.js';
import type { DeathReward, DeathRewardResult, EquipmentSlot, NovemberRpgProfileAccess, RpgAttribute, RpgConfigOptions, RpgOperation, RpgResult, XpGainResult } from '../rpg.js';
import { novemberError } from '../errors.js';
import { annotateErrorWithCode, SHARED_ERROR_CODES } from '@mildwinter/shared/errors';
import type { CharacterMotion, CharacterMotionDesired, CharacterMotionLastMotion, CharacterMotionResult } from './character-motion';

const ANIMS: CharacterAnimTable = ANIM_PRESETS;
const STATUS_PRESETS: Partial<Record<HitProperty, Omit<StatusEffect, 'sourceId'>>> = {
  burn: { id: 'burn', type: 'burn', stacks: 1, duration: 120, tickRate: 30 },
  poison: { id: 'poison', type: 'poison', stacks: 1, duration: 180, tickRate: 30 },
  stun: { id: 'stun', type: 'stun', stacks: 1, duration: 30 },
  freeze: { id: 'freeze', type: 'freeze', stacks: 1, duration: 45 },
};

/** W-184：浮点容差内认为该轴“本来想动但实际没动够/反向”。 */
const MOTION_BLOCK_EPSILON = 1e-6;
/** 一步内的空气阻尼/数值误差不应当被误报为“受阻”；真实碰撞由接触法线另行标记。 */
const MOTION_BLOCK_RELATIVE_TOLERANCE = 0.05;

/**
 * W-227（B-3）：单次 `update(deltaTime)` 最多推进的固定子步数，默认 8（与 December 的 `maxSubSteps` 缺省一致）。
 * 对齐 `02 §3.2 R2`「单次推进的 tick 数不超过上限」的意图：溢出时丢弃超出的整步、只保留小数余量
 * （`accumulator ∈ [0, PHYSICS_DT)`，同 R3 的 discard 语义），不默默全补、不无限循环。
 */
export const NOV_DEFAULT_MAX_SUB_STEPS = 8;

/**
 * W-262（阶段十七 HB-01）：accumulator 边界归一化容差 = PHYSICS_DT × 1e-9。
 *
 * 只吸附浮点运算在「整步边界」附近留下的尾差（≈1e-17 秒量级），
 * 远小于任何真实子步相位（例如半步 = PHYSICS_DT/2），不会抹平不同逻辑相位。
 */
const NOV_PHASE_EPSILON_RATIO = 1e-9;

function normalizeNovPhase(accumulator: number, fixedDt: number): number {
  const tolerance = fixedDt * NOV_PHASE_EPSILON_RATIO;
  if (accumulator <= tolerance) return 0;
  if (Math.abs(accumulator - fixedDt) <= tolerance) return fixedDt;
  return accumulator;
}

/** 溢出后余量归一：夹到 [0, fixedDt)，把整步边界噪声归零而不是留成「差一点的一整步」。 */
function normalizeNovRemainder(remainder: number, fixedDt: number): number {
  if (!Number.isFinite(remainder)) return 0;
  const tolerance = fixedDt * NOV_PHASE_EPSILON_RATIO;
  if (remainder <= tolerance || fixedDt - remainder <= tolerance) return 0;
  return remainder;
}

function isMotionAxisBlocked(desired: number, moved: number): boolean {
  if (Math.abs(desired) <= MOTION_BLOCK_EPSILON) return false;
  if (Math.abs(moved) <= MOTION_BLOCK_EPSILON) return true;
  if (Math.sign(desired) !== Math.sign(moved)) return true;
  return Math.abs(moved) < Math.abs(desired) * (1 - MOTION_BLOCK_RELATIVE_TOLERANCE);
}

function validateDesiredMotion(desired: CharacterMotionDesired): void {
  if (!desired || typeof desired !== 'object') {
    throw new RangeError('desired 必须是 { x, y } 有限数');
  }
  if (!Number.isFinite(desired.x) || !Number.isFinite(desired.y)) {
    throw new RangeError(`desired 必须是有限数，收到 { x: ${String(desired.x)}, y: ${String(desired.y)} }`);
  }
}

function copyMotionResult(result: CharacterMotionResult): CharacterMotionResult {
  return {
    moved: { x: result.moved.x, y: result.moved.y },
    blocked: { x: result.blocked.x, y: result.blocked.y },
    onGround: result.onGround,
  };
}

function copyLastMotion(result: CharacterMotionLastMotion): CharacterMotionLastMotion {
  return {
    desired: { x: result.desired.x, y: result.desired.y },
    ...copyMotionResult(result),
  };
}

/**
 * W-136（D-026 三）：归一化收成 shared 一份。
 *
 * 本文件原先自带 `canonicalize` + `checksumOf`，即工单 §〇 表里的**第 2 套**——四套里唯一
 * 对坏值**和**容器都显式标记的实现，因此被 D-026 三选为合并方向（语义原样搬进 shared）。
 *
 * 【相对旧实现的变化】仅一处：新增 `bigint` → `['bigint', String(value)]`。
 * 旧实现落到 `return value` 后 `JSON.stringify(bigint)` 会**抛异常**；shared 补齐显式标记。
 * 其余分支（undefined / 非有限数 / Set / Map / 数组 / 对象键升序且保留 undefined 键）逐字不变，
 * **November 的 checksum 不因本单变化**（除非状态里真有 bigint）。
 */
function canonicalize(value: unknown): unknown {
  return sharedCanonicalize(value);
}

/** W-139 测试出口（仅测试用，非公开 API）：让契约用例能把任意值喂进本引擎的归一化实现。 */
export const __canonicalizeForTest = canonicalize;

function checksumOf(value: unknown): number {
  return sharedChecksumOf(value);
}

/* ───────────── W-227：快照纯 JSON 安全（原生 Set → 排序去重数组，恢复时重建 Set） ───────────── */

/** 固定序、去重：不依赖 Set 的遍历序/插入序。 */
function sortedUniqueStrings(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort();
}

/**
 * 运行时实体 → 快照实体：三个原生 Set（anim.eventsFired / anim.hitTargets / projectile.hitTargets）
 * 写成排序去重字符串数组；其余字段深拷贝，不把内部可变引用外漏。
 */
function serializeSnapshotEntity(entity: Entity): SnapshotEntity {
  const clone = structuredClone(entity);
  const { anim, projectile, ...rest } = clone;
  const snapshotAnim: SnapshotAnimState = {
    ...anim,
    eventsFired: sortedUniqueStrings(anim.eventsFired),
    hitTargets: sortedUniqueStrings(anim.hitTargets),
  };
  const snapshotEntity: SnapshotEntity = { ...rest, anim: snapshotAnim };
  if (projectile) {
    snapshotEntity.projectile = {
      ...projectile,
      hitTargets: sortedUniqueStrings(projectile.hitTargets),
    } satisfies SnapshotProjectileState;
  }
  return snapshotEntity;
}

/** 快照实体 → 运行时实体：把数组字段重建为新的 Set（独立副本，不共享引用）。 */
function deserializeSnapshotEntity(entity: SnapshotEntity): Entity {
  const clone = structuredClone(entity);
  const eventsFired = new Set(clone.anim.eventsFired);
  const hitTargets = new Set(clone.anim.hitTargets);
  const restoredAnim: Entity['anim'] = { ...clone.anim, eventsFired, hitTargets };
  const { anim: _anim, projectile, ...rest } = clone;
  const restored: Entity = { ...rest, anim: restoredAnim };
  if (projectile) {
    restored.projectile = { ...projectile, hitTargets: new Set(projectile.hitTargets) };
  }
  return restored;
}
import { computeCombatCollisions, checkProjectileCollision } from '../combat/hitbox';
import { hitscanFromWeapon } from '../combat/shooting';
import { calculateDamage, applyDamage, applyStatusEffect, tickStatusEffects } from '../combat/damage';
import { calculateKnockback, applyKnockback, calculateHitstun, calculateHitpause } from '../combat/knockback';
import { triggerHitPause, tickHitPause, getTimeScale, triggerScreenShake, tickScreenShake, getShakeOffset } from '../combat/hit-pause';
import type { HitPauseState, ScreenShakeState } from '../combat/hit-pause';
import { decideAI, AI_GLOBAL_REPATH_BUDGET } from '../ai/decision';
import type { PathBudget } from '../ai/decision';
import { bakeNavigationGrid } from '../level/pathfinding';
import type { NavigationGrid } from '../level/pathfinding';
import { updateBlackboard } from '../ai/presets';
import { createCollisionGrid, queryColliders, insertCollider } from '../level/collision-grid';
import { processTriggers, serializeTriggerStates, deserializeTriggerStates } from '../level/triggers';
import type { TriggerState } from '../level/triggers';
import { Canvas2DRenderer } from '../renderer/canvas2d';
import type { RenderContext } from '../renderer/canvas2d';
import type { LightRig, LitSurface } from '../renderer/lighting-contract';
import { createControlStateBook, isAIGameControlSnapshot } from '../control-state';
import type { ControlStateBook } from '../control-state';

/**
 * 引擎配置
 *
 * W-270（阶段十七 HB-13）：本引擎没有自定义 `fixedDt` 字段——固定步长始终由 `PHYSICS_DT`
 * 常量决定；运行时显式传入不同的 `fixedDt` 会在构造期抛错（传同值视为与常量一致）。
 */
export interface EngineConfig {
  level: LevelConfig;
  seed: number;
  debug?: boolean;
  timeScale?: number;
  rpg?: RpgConfigOptions;
  /** W-227（B-3）：单次 update 最多推进的固定子步数；缺省 8，必须为正整数。溢出整步丢弃、保留小数余量。 */
  maxSubSteps?: number;
}

/**
 * W-205：`GameEngine.render(canvas, options?)` 的透传选项。
 * 光照是表现层输入（L3）：只从 RenderContext 进渲染器，不进 state / snapshot / replay / 存档。
 * 不传 options 或 `lighting` 缺省 / `null` ＝ 无光路径（与 W-205 之前逐字节相同）。
 * 传 `lighting` 必须同时给 `litSurface`，否则渲染器失败关闭（抛 TypeError）。
 */
export interface RenderOptions {
  readonly lighting?: LightRig | null;
  readonly litSurface?: () => LitSurface;
}

/** 浏览器键盘/手柄与 Pointer Events 适配器共用的固定步输入接口。 */
export interface EngineInputManager {
  sample(): void;
  getCurrentFrame(): InputFrame;
  consume(): void;
}

export interface ProjectileSpawnOptions {
  pos?: Vec2;
  lifetime?: number;
  gravity?: Vec2;
  despawnOnHit?: boolean;
}

export interface SkillBinding {
  animation?: string;
  mpCost?: number;
  cooldown?: number;
  projectile?: {
    hitbox: Hitbox;
    velocity: Vec2;
    lifetime?: number;
    gravity?: Vec2;
    despawnOnHit?: boolean;
    followFacing?: boolean;
  };
}

interface CombatHit {
  attackerId: string;
  defenderId: string;
  damage: number;
  knockback: Vec2;
  hitstun: number;
  hitpause: number;
  properties: HitProperty[];
  hurtboxProperties: HurtProperty[];
  armor: number;
  direction?: Vec2;
}

interface PendingHitscan {
  attackerId: string;
  direction: Vec2;
}

function mergeAIGameInput(ai: InputFrame, human: InputFrame, frame: number): InputFrame {
  const names = Object.keys(ai.buttons) as ButtonName[];
  const buttons = Object.fromEntries(names.map(name => {
    const a = ai.buttons[name];
    const b = human.buttons[name] ?? { pressed: false, released: false, held: false, heldFrames: 0 };
    const held = a.held || b.held;
    return [name, {
      pressed: a.pressed || b.pressed,
      released: !held && (a.released || b.released),
      held,
      heldFrames: Math.max(a.heldFrames, b.heldFrames),
    }];
  })) as Record<ButtonName, ButtonState>;
  const humanMoving = Math.hypot(human.stick.x, human.stick.y) > 0;
  const stick = humanMoving ? human.stick : ai.stick;
  return { frame, buttons, stick: { ...stick }, rawStick: { ...stick } };
}

/** 引擎核心类 */
export class GameEngine {
  private readonly aigameContract: ControlStateBook;
  state: GameState;
  private rpg: RpgProfile;
  private rng: PRNG;
  private inputManager: EngineInputManager | null = null;
  private renderer: any; // Canvas2DRenderer
  private collisionGrid: any;
  /** 导航网格：由 state.level 纯函数派生，不进快照；恢复快照后置 null 触发懒重建 */
  private navGrid: NavigationGrid | null = null;
  /** 每帧全局路径重算预算，遍历实体之前重置 */
  private pathBudget: PathBudget = { remaining: AI_GLOBAL_REPATH_BUDGET };
  private animTable: CharacterAnimTable = { ...ANIMS };
  private triggerStates: Map<string, TriggerState> = new Map();
  private hitPause: HitPauseState | null = null;
  private screenShakes: ScreenShakeState[] = [];
  private pendingSpawns: any[] = [];
  private pendingHitscans: PendingHitscan[] = [];
  private pendingDialogue: string | null = null;
  private timeScale: number = 1;
  private paused = false;
  private initialSeed: number;
  private nextEntityId = 0;
  private accumulator = 0;
  /** W-227（B-3）：单次 update 的固定子步上限（配置项，不进快照）。 */
  private readonly maxSubSteps: number;
  private recordingReplay = false;
  private recordedInputs: InputFrame[] = [];
  private recordedAIGameInputs: Array<InputFrame | null> = [];
  private recordedAIGameControls: AIGameControlSnapshot[] = [];
  private replayChecksums: number[] = [];
  private recordedRpgOperations: ReplayOperation[] = [];
  private recordedRpgOperationChecksums: number[] = [];
  private recordedAccumulators: number[] = [];
  private replayControls: ReplayControl[] = [];
  private recordedHitPauseTicks: number[] = [];
  private pendingHitPauseTicks = 0;
  private replayInitialSnapshot: DeterministicSnapshot | null = null;
  private cameraShake: any = null;
  private audio: any = { playMusic: () => {}, playSfx: () => {} };
  private onCustomAction: any = null;
  private simulationDepth = 0;
  /** W-184：显式 CharacterMotion.move 的待消费意图；只活在一个真实固定步内。 */
  private pendingMotions = new Map<string, Vec2>();
  /** W-184：真实固定步产出的每角色运动结果；运行时观测，不进快照/checksum。 */
  private lastMotions = new Map<string, CharacterMotionLastMotion>();
  /** W-239：构造时的关卡配置（克隆留档）——供 `createInitialSnapshot(seed)` 按同一配置重建干净开局。 */
  private readonly initialLevel: LevelConfig;
  /** W-239：构造时的 rpg 配置选项与 timeScale——供 `createInitialSnapshot(seed)` 按同一配置重建。 */
  private readonly initialRpgOptions: EngineConfig['rpg'];
  private readonly initialTimeScale: number;
  
  constructor(config: EngineConfig) {
    // W-270（阶段十七 HB-13）：Nov 没有自定义 fixedDt 通道——固定步长由 PHYSICS_DT 常量决定。
    // 运行时显式传入不同 fixedDt（JS/JSON.parse/as any 可绕过 TS）不得静默忽略：构造期早爆；
    // 传入与 PHYSICS_DT 相同的值视为与常量一致，放行。
    const explicitFixedDt = (config as EngineConfig & { fixedDt?: unknown }).fixedDt;
    if (explicitFixedDt !== undefined && explicitFixedDt !== PHYSICS_DT) {
      throw new Error(`November 引擎的固定步长由 PHYSICS_DT（${PHYSICS_DT} 秒）固定，不支持自定义 fixedDt；收到 fixedDt=${String(explicitFixedDt)}，请移除该字段或传入 ${PHYSICS_DT}`);
    }
    this.timeScale = config.timeScale ?? 1;
    if (!Number.isFinite(this.timeScale) || this.timeScale < 0) {
      throw new Error('timeScale 必须是非负有限数');
    }
    this.initialTimeScale = this.timeScale;
    this.initialLevel = structuredClone(config.level);
    this.initialRpgOptions = config.rpg;
    const maxSubSteps = config.maxSubSteps ?? NOV_DEFAULT_MAX_SUB_STEPS;
    if (!Number.isInteger(maxSubSteps) || maxSubSteps <= 0) {
      throw new Error('maxSubSteps 必须是正整数');
    }
    this.maxSubSteps = maxSubSteps;
    this.rpg = RpgProfile.create(config.rpg);
    
    // 初始化 PRNG
    // W-138/D-027：必填 + 运行时校验。调用方多为 JS/JSON.parse/as any，TS 必填拦不住；
    // 漏传/NaN/Infinity 经 createPRNG 的 >>> 0 会静默塌缩成 0，所有实例共用同一随机序列。
    if (!Number.isSafeInteger(config.seed)) {
      throw new RangeError(`seed 必须是安全整数，收到 ${String(config.seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    this.initialSeed = config.seed;
    this.rng = createPRNG(this.initialSeed);
    
    // 每个实例持有独立关卡，避免移动平台等运行时状态跨实例污染
    const level = structuredClone(config.level);
    this.state = this.createInitialState(level);
    this.syncPlayerStats();

    // 碰撞网格
    this.collisionGrid = createCollisionGrid(level.staticColliders, level.cameraBounds);

    // 导航网格：关卡加载时烘焙一次（纯函数派生数据，不进快照）
    this.navGrid = bakeNavigationGrid(this.state.level);

    // 触发器状态
    for (const trigger of level.triggers) {
      this.triggerStates.set(trigger.id, { triggerId: trigger.id, cooldown: 0, active: true, lastActivatedFrame: -9999 });
    }
    this.aigameContract = createControlStateBook();
  }

  /**
   * W-239：按目标种子与构造时同一配置生成「干净开局」快照——**纯初始化口**（`01 §4.5` 不变量 3/6）。
   *
   * 直接走构造器的初始化路径（同一份构造关卡配置／rpg 配置／timeScale／maxSubSteps，只换种子），
   * 以该种子新建实例后取 `createSnapshot()`：因此与「以该种子全新创建一局」逐字段一致，
   * 新种子下 `state.seed`／`rngState`／初始实体全部是该种子的干净初态（不是只改旧快照的随机数字段）。
   *
   * 纯：不读写本引擎的任何运行时状态、不触发钩子（本引擎构造路径不触发钩子）；不消耗本引擎的随机源。
   * 适配器 `reset({ seed })` 取得本快照后 `restoreSnapshot(...)` 即完成重置。
   */
  createInitialSnapshot(seed: number): DeterministicSnapshot {
    if (!Number.isSafeInteger(seed)) {
      throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    const config: EngineConfig = {
      level: structuredClone(this.initialLevel),
      seed,
      timeScale: this.initialTimeScale,
      maxSubSteps: this.maxSubSteps,
      ...(this.initialRpgOptions !== undefined ? { rpg: this.initialRpgOptions } : {}),
    };
    return new GameEngine(config).createSnapshot();
  }

  get progression(): NovemberRpgProfileAccess {
    const engine = this;
    return {
      get config() { return structuredClone(engine.rpg.config); },
      get state() { return structuredClone(engine.rpg.state); },
      get xpToNext() { return engine.rpg.xpToNext; },
      get derivedStats() { return { ...engine.rpg.derivedStats }; },
      gainXp: amount => engine.gainExperience(amount),
      spendAttribute: attribute => engine.spendAttribute(attribute),
      addItem: (itemId, quantity) => engine.grantItem(itemId, quantity),
      removeItem: (itemId, quantity) => engine.removeItem(itemId, quantity),
      buyItem: (itemId, quantity) => engine.buyItem(itemId, quantity),
      sellItem: (itemId, quantity) => engine.sellItem(itemId, quantity),
      equipItem: itemId => engine.equipItem(itemId),
      unequipItem: slot => engine.unequipItem(slot),
      useItem: itemId => engine.useItem(itemId),
      claimDeathReward: (entityId, reward) => engine.claimDeathReward(entityId, reward),
      createSnapshot: () => engine.rpg.createSnapshot(),
    };
  }

  gainExperience(amount: number): XpGainResult {
    return this.runRpgOperation({ type: 'gain-xp', amount }, () => this.rpg.gainXp(amount));
  }

  grantItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'grant-item', itemId, quantity }, () => this.rpg.addItem(itemId, quantity));
  }

  removeItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'remove-item', itemId, quantity }, () => this.rpg.removeItem(itemId, quantity));
  }

  buyItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'buy', itemId, quantity }, () => this.rpg.buyItem(itemId, quantity));
  }

  sellItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'sell', itemId, quantity }, () => this.rpg.sellItem(itemId, quantity));
  }

  equipItem(itemId: string): RpgResult {
    return this.runRpgOperation({ type: 'equip', itemId }, () => this.rpg.equipItem(itemId));
  }

  unequipItem(slot: EquipmentSlot): RpgResult {
    return this.runRpgOperation({ type: 'unequip', slot }, () => this.rpg.unequipItem(slot));
  }

  useItem(itemId: string): RpgResult {
    return this.runRpgOperation({ type: 'use', itemId }, () => this.rpg.useItem(itemId, this.state.entities.get('player')?.combat));
  }

  spendAttribute(attribute: RpgAttribute): RpgResult {
    return this.runRpgOperation({ type: 'spend-attribute', attribute }, () => this.rpg.spendAttribute(attribute));
  }

  claimDeathReward(entityId: string, reward?: DeathReward): DeathRewardResult {
    // W-118：RpgOperation 归属 shared 包（类型不在本包），exactOptionalPropertyTypes 下
    // 不能把 undefined 写进 reward 键，故按「有值才带键」构造。
    const operation: RpgOperation = reward !== undefined
      ? { type: 'death-reward', entityId, reward }
      : { type: 'death-reward', entityId };
    return this.runRpgOperation(operation, () => this.rpg.claimDeathReward(entityId, reward));
  }

  private runRpgOperation<T extends RpgResult>(operation: RpgOperation, apply: () => T): T {
    const record = this.recordingReplay && this.simulationDepth === 0;
    const previousWeaponItemId = this.rpg.state.equipment.weapon;
    const result = apply();
    if (result.accepted) this.syncPlayerStats(previousWeaponItemId !== this.rpg.state.equipment.weapon);
    if (record) {
      this.recordedRpgOperations.push({ type: 'rpg', tick: this.recordedInputs.length, operation: structuredClone(operation) });
      this.recordedRpgOperationChecksums.push(this.rpgOperationChecksum(operation));
    }
    return result;
  }

  private applyRpgOperation(operation: RpgOperation): RpgResult | XpGainResult {
    const previousWeaponItemId = this.rpg.state.equipment.weapon;
    let result: RpgResult | XpGainResult;
    switch (operation.type) {
      case 'gain-xp': result = this.rpg.gainXp(operation.amount); break;
      case 'grant-item': result = this.rpg.addItem(operation.itemId, operation.quantity); break;
      case 'remove-item': result = this.rpg.removeItem(operation.itemId, operation.quantity); break;
      case 'buy': result = this.rpg.buyItem(operation.itemId, operation.quantity); break;
      case 'sell': result = this.rpg.sellItem(operation.itemId, operation.quantity); break;
      case 'equip': result = this.rpg.equipItem(operation.itemId); break;
      case 'unequip': result = this.rpg.unequipItem(operation.slot); break;
      case 'use': result = this.rpg.useItem(operation.itemId, this.state.entities.get('player')?.combat); break;
      case 'spend-attribute': result = this.rpg.spendAttribute(operation.attribute); break;
      case 'death-reward': result = this.rpg.claimDeathReward(operation.entityId, operation.reward); break;
      default: throw new Error('Unknown November RPG operation');
    }
    if (result.accepted) this.syncPlayerStats(previousWeaponItemId !== this.rpg.state.equipment.weapon);
    return result;
  }

  private rpgOperationChecksum(operation: RpgOperation): number {
    return checksumOf({
      operation,
      rpg: this.state.rpg,
      player: this.state.entities.get('player'),
    });
  }

  private syncPlayerStats(forceWeapon = false): void {
    const player = this.state.entities.get('player');
    if (!player?.combat) return;
    const stats = this.rpg.derivedStats;
    const combat = player.combat;
    const hpGain = Math.max(0, stats.maxHp - combat.maxHp);
    combat.maxHp = stats.maxHp;
    combat.hp = Math.max(0, Math.min(combat.hp + hpGain, combat.maxHp));
    const mpGain = Math.max(0, stats.maxMp - combat.maxMp);
    combat.maxMp = stats.maxMp;
    combat.mp = Math.max(0, Math.min(combat.mp + mpGain, combat.maxMp));
    combat.attack = stats.attack;
    combat.defense = stats.defense;
    combat.moveSpeedMultiplier = stats.moveSpeed;

    const itemId = this.rpg.state.equipment.weapon;
    const weapon = itemId ? this.rpg.config.items[itemId]?.weapon : undefined;
    const markedItemId = typeof player.data.rpgWeaponItemId === 'string' ? player.data.rpgWeaponItemId : null;
    if (itemId && weapon) {
      if (forceWeapon || !player.weapon || (markedItemId !== null && markedItemId !== itemId)) {
        player.weapon = createWeaponState(weapon);
        player.data.rpgWeaponItemId = itemId;
      }
    } else if (markedItemId !== null) {
      delete player.weapon;
      delete player.data.rpgWeaponItemId;
    }
  }

  /**
   * W-235：与 December 同口径——ENSO 同帧多意图会连续多次 setAIGameInput（如 jump 后接 move），
   * 尚未被固定步边界消费的边沿位（buttons[*].pressed）不清除：后到的非冲突投递不得吞掉已受理的边沿。
   * 已消费的边沿由 consumeAIGameEdges 清零，不会被下一次 setAIGameInput 复活。
   */
  setAIGameInput(input: InputFrame): void {
    const next = structuredClone(input);
    if (this.aigameInput) {
      for (const name of Object.keys(this.aigameInput.buttons) as ButtonName[]) {
        const previous = this.aigameInput.buttons[name];
        const target = next.buttons[name];
        if (previous?.pressed === true && target !== undefined) target.pressed = true;
      }
    }
    this.aigameInput = next;
  }

  private consumeAIGameEdges(): void {
    if (!this.aigameInput) return;
    for (const state of Object.values(this.aigameInput.buttons)) {
      state.pressed = false;
      state.released = false;
      state.heldFrames = state.held ? state.heldFrames + 1 : 0;
    }
  }
  
  /** 创建初始状态 */
  private createInitialState(level: LevelConfig): GameState {
    // 找到玩家生成点
    const playerSpawn = level.spawnPoints.find(s => s.type === 'player');
    const spawnPos = playerSpawn?.pos || { x: level.width / 2, y: level.height / 2 };
    
    const entities = new Map<string, Entity>();
    
    // 创建玩家实体
    const player = this.createPlayer(spawnPos);
    entities.set(player.id, player);
    
    // 生成敌人/物品
    let enemyIndex = 0;
    for (const spawn of level.spawnPoints) {
      if (spawn.type === 'enemy' && spawn.enemyId && this.spawnConditionsMet(spawn, new Map(), new Map(), level)) {
        const enemy = this.createEnemy(spawn.enemyId, spawn.pos, enemyIndex++);
        entities.set(enemy.id, enemy);
      }
    }
    this.nextEntityId = enemyIndex;

    return {
      frame: 0,
      seed: this.initialSeed,
      rngState: this.rng.getState(),
      entities,
      level,
      camera: {
        pos: { x: 0, y: 0 },
        target: { x: 0, y: 0 },
        zoom: 1,
        shake: { intensity: 0, duration: 0, timer: 0 },
        bounds: level.cameraBounds,
        lerp: level.cameraLerp,
        deadzone: { min: { x: -100, y: -50 }, max: { x: 100, y: 50 } },
      },
      paused: false,
      timeScale: 1,
      flags: new Map(),
      inventory: new Map(),
      stats: { playTime: 0, deaths: 0, kills: 0, damageDealt: 0, damageTaken: 0, itemsCollected: 0, secretsFound: 0 },
      rpg: this.rpg.state,
    };
  }
  
  /** 创建玩家实体 */
  private createPlayer(pos: { x: number; y: number }): Entity {
    return {
      id: 'player',
      type: 'player',
      physics: {
        id: 'player',
        pos: { ...pos },
        prevPos: { ...pos },
        vel: { x: 0, y: 0 },
        acc: { x: 0, y: 0 },
        aabb: { min: { x: -12, y: -28 }, max: { x: 12, y: 4 } },
        localAABB: { min: { x: -12, y: -28 }, max: { x: 12, y: 4 } },
        mass: 1,
        invMass: 1,
        restitution: 0,
        friction: 0.8,
        grounded: false,
        wasGrounded: false,
        coyoteFrames: 0,
        jumpBufferFrames: 0,
        ignorePlatforms: [],
        collisionFilter: { category: 0x0001, mask: 0xFFFF, group: 0 },
      },
      anim: {
        current: 'idle',
        frameIndex: 0,
        frameTime: 0,
        speed: 1,
        eventsFired: new Set(),
        hitTargets: new Set(),
        cancelWindow: false,
        hitPauseRemaining: 0,
        hitPauseTimer: 0,
      },
      combat: createCombatState(),
      facing: 1,
      // W-118：exactOptionalPropertyTypes 下不写 undefined 值；玩家没有 ai，缺省即缺键。
      data: { sprite: 'player', attackCombo: 0 },
      tags: ['player'],
      active: true,
      zIndex: 10,
    };
  }
  
  /** 创建敌人实体 */
  private createEnemy(enemyId: string, pos: { x: number; y: number }, index: number): Entity {
    const fullId = `enemy_${enemyId}_${index}`;
    const id = fullId.length <= 128 ? fullId : `enemy_${enemyId.slice(0, 96)}_${index}`;
    return {
      id,
      type: 'enemy',
      physics: {
        id,
        pos: { ...pos },
        prevPos: { ...pos },
        vel: { x: 0, y: 0 },
        acc: { x: 0, y: 0 },
        aabb: { min: { x: -14, y: -30 }, max: { x: 14, y: 4 } },
        localAABB: { min: { x: -14, y: -30 }, max: { x: 14, y: 4 } },
        mass: 1,
        invMass: 1,
        restitution: 0,
        friction: 0.8,
        grounded: false,
        wasGrounded: false,
        coyoteFrames: 0,
        jumpBufferFrames: 0,
        ignorePlatforms: [],
        collisionFilter: { category: 0x0002, mask: 0xFFFD, group: 0 },
      },
      anim: {
        current: 'idle',
        frameIndex: 0,
        frameTime: 0,
        speed: 1,
        eventsFired: new Set(),
        hitTargets: new Set(),
        cancelWindow: false,
        hitPauseRemaining: 0,
        hitPauseTimer: 0,
      },
      combat: createCombatState({
        hp: 50,
        maxHp: 50,
        mp: 0,
        maxMp: 0,
        meter: 0,
        maxMeter: 0,
        guard: 30,
        maxGuard: 30,
      }),
      // W-118：exactOptionalPropertyTypes 下 targetId / lastSeenTarget 不写 undefined 值，缺省即缺键。
      ai: { entityId: id, homePos: { ...pos }, patrolPoints: [], patrolIndex: 0, aggroRange: 200, loseRange: 400, lastSeenFrame: 0, state: 'patrol', timers: {}, custom: {} },
      facing: -1,
      data: { sprite: 'enemy' },
      tags: ['enemy'],
      active: true,
      zIndex: 5,
    };
  }
  
  /** 设置渲染器 */
  setRenderer(renderer: any) { this.renderer = renderer; }
  
  /** 设置输入管理器 */
  setInputManager(input: EngineInputManager) { this.inputManager = input; }

  equipWeapon(entityId: string, definition: Partial<WeaponDefinition> = {}) {
    const entity = this.state.entities.get(entityId);
    if (!entity) throw new Error(`实体不存在: ${entityId}`);
    const rpgWeaponId = entityId === 'player' ? this.rpg.state.equipment.weapon : null;
    if (rpgWeaponId && this.rpg.config.items[rpgWeaponId]?.weapon) {
      throw novemberError('RPG 武器装备中不能手动替换武器', 'rpg-weapon-equipped');
    }
    entity.weapon = createWeaponState(definition);
    return entity.weapon;
  }

  /** 测试/回放用：直接注入一帧输入（绕过 InputManager） */
  private injectedInput: InputFrame | null = null;
  private aigameInput: InputFrame | null = null;
  private pendingFightMoves = new Map<string, string>();
  injectInput(inputs: InputFrame): void { this.injectedInput = inputs; }

  isHitPauseActive(): boolean { return this.hitPause !== null; }

  /**
   * 04 §3.2 CharacterMotion 公开面（W-184 / D-039）。
   *
   * `move(desired)` 把 desired 记为下一固定步的显式运动意图，推进一个真实
   * `fixedStep` 后返回该步结果；`lastMotion` 记录每一次真实固定步的结果。
   * 不克隆 body、不另跑纯位移查询，`moved` 始终来自实际物理与接触求解。
   *
   * 失败语义（W-184 / W-187 A 类边界，现状即契约；按检查顺序）：
   * 1. desired.x / desired.y 任一非有限数 → 先抛 `RangeError`（优先于状态检查，
   *    且校验先于任何状态变化）；
   * 2. 回放录制中（recordingReplay）→ 抛 `Error`：录制只记录输入帧，没有可重放的
   *    显式 move 意图通道；要支持须另行走意图记录（W-187 B 类提案另裁，不在此处扩）；
   * 3. 命中停顿中（hitPause 非 null）→ 抛 `Error`：命中停顿只 tick 停顿、不进入
   *    真实固定步，无法产出该步运动结果；请等停顿结束后再调用；
   * 4. 实体未激活 → 抛 `Error`；`advanceOneFixedStep()` 未真正进入 fixedStep → 清掉
   *    本次 pending 意图并抛 `Error`。
   * 以上 2/3/4 抛错均不推进帧、不改位置与 `lastMotion`，也不消耗录制输入帧。
   */
  getCharacterMotion(entityId = 'player'): CharacterMotion {
    const requireEntity = () => {
      const entity = this.state.entities.get(entityId);
      if (!entity || !entity.physics || entity.type === 'projectile') {
        throw new Error(`角色运动契约只支持有物理体的非投射物实体: ${entityId}`);
      }
      return entity;
    };
    requireEntity();
    const engine = this;
    return {
      move(desired: CharacterMotionDesired): CharacterMotionResult {
        validateDesiredMotion(desired);
        if (engine.recordingReplay) {
          throw new Error('回放录制期间不支持显式 CharacterMotion.move：录制只记录输入帧，无可重放的显式 move 意图通道；要支持须另行走意图记录');
        }
        if (engine.hitPause) {
          throw new Error('命中停顿期间不支持显式 CharacterMotion.move：命中停顿不推进真实固定步；请等停顿结束后再调用');
        }
        const entity = requireEntity();
        if (!entity.active) {
          throw new Error(`角色当前不可运动: ${entityId}`);
        }
        engine.pendingMotions.set(entityId, { x: desired.x, y: desired.y });
        const stepped = engine.advanceOneFixedStep();
        if (!stepped) {
          engine.pendingMotions.delete(entityId);
          throw new Error('未能推进真实固定步，CharacterMotion.move 无结果');
        }
        const record = engine.lastMotions.get(entityId);
        if (!record) {
          throw new Error(`真实固定步未产出运动结果: ${entityId}`);
        }
        return copyMotionResult(record);
      },
      get lastMotion(): CharacterMotionLastMotion | null {
        const record = engine.lastMotions.get(entityId);
        return record ? copyLastMotion(record) : null;
      },
    };
  }
  
  /** 设置音频系统 */
  setAudio(audio: any) { this.audio = audio; }
  
  /** 设置自定义动作处理 */
  setCustomActionHandler(fn: any) { this.onCustomAction = fn; }

  registerAnimation(name: string, data: AnimData): void {
    this.animTable[name] = { ...data, name };
  }

  queueFightMove(entityId: string, animationName: string): void {
    if (entityId !== 'player') throw novemberError('格斗目标动作仅支持 player 实体', 'fighting-target-player-only');
    if (!this.animTable[animationName]) throw new Error(`格斗动画不存在: ${animationName}`);
    this.pendingFightMoves.set(entityId, animationName);
    this.recordControl({ tick: this.recordedInputs.length, type: 'fightMove', entityId, animationName });
  }

  spawnProjectile(ownerId: string, hitbox: Hitbox, velocity: Vec2, options: ProjectileSpawnOptions = {}): string {
    const owner = this.state.entities.get(ownerId);
    if (!owner) throw new Error(`投射物所有者不存在: ${ownerId}`);
    const facing = owner.facing;
    const pos = options.pos ?? {
      x: owner.physics.pos.x + hitbox.offset.x * facing,
      y: owner.physics.pos.y + hitbox.offset.y,
    };
    const id = `projectile_${this.nextEntityId++}`;
    const normalizedHitbox = { ...hitbox, offset: { x: 0, y: 0 }, properties: [...hitbox.properties] };
    const localBounds = Array.isArray(hitbox.size)
      ? {
          min: { x: Math.min(...hitbox.size.map(point => point.x)), y: Math.min(...hitbox.size.map(point => point.y)) },
          max: { x: Math.max(...hitbox.size.map(point => point.x)), y: Math.max(...hitbox.size.map(point => point.y)) },
        }
      : { min: { x: -hitbox.size.x, y: -hitbox.size.y }, max: { x: hitbox.size.x, y: hitbox.size.y } };
    const entity: Entity = {
      id,
      type: 'projectile',
      physics: {
        id,
        pos: { ...pos },
        prevPos: { ...pos },
        vel: { ...velocity },
        acc: { x: 0, y: 0 },
        aabb: localBounds,
        localAABB: localBounds,
        mass: 1,
        invMass: 1,
        restitution: 0,
        friction: 0,
        grounded: false,
        wasGrounded: false,
        coyoteFrames: 0,
        jumpBufferFrames: 0,
        ignorePlatforms: [],
        collisionFilter: { ...PROJECTILE_FILTER, group: owner.physics.collisionFilter.group },
      },
      anim: {
        current: 'idle', frameIndex: 0, frameTime: 0, speed: 1,
        eventsFired: new Set(), hitTargets: new Set(), cancelWindow: false,
        hitPauseRemaining: 0, hitPauseTimer: 0,
      },
      projectile: {
        ownerId,
        hitbox: normalizedHitbox,
        velocity: { ...velocity },
        gravity: { ...(options.gravity ?? { x: 0, y: 0 }) },
        lifetime: options.lifetime ?? 180,
        hitTargets: new Set(),
        despawnOnHit: options.despawnOnHit ?? true,
      },
      facing,
      data: { sprite: 'projectile' },
      tags: ['projectile'],
      active: true,
      zIndex: 6,
    };
    this.state.entities.set(id, entity);
    return id;
  }

  private tickWeapons(): void {
    for (const entity of this.state.entities.values()) {
      if (!entity.active || !entity.weapon) continue;
      const weapon = entity.weapon;
      weapon.cooldownFrames = Math.max(0, weapon.cooldownFrames - 1);
      if (weapon.reloadFramesRemaining > 0) {
        weapon.reloadFramesRemaining--;
        if (weapon.reloadFramesRemaining === 0) {
          const loaded = Math.min(weapon.definition.magazineSize - weapon.ammo, weapon.reserveAmmo);
          weapon.ammo += loaded;
          weapon.reserveAmmo -= loaded;
        }
      }
    }
  }

  private reloadWeapon(entity: Entity): boolean {
    const weapon = entity.weapon;
    if (!weapon || weapon.reloadFramesRemaining > 0 || weapon.ammo >= weapon.definition.magazineSize || weapon.reserveAmmo <= 0) return false;
    weapon.reloadFramesRemaining = weapon.definition.reloadFrames;
    return true;
  }

  private fireWeapon(entity: Entity): boolean {
    const weapon = entity.weapon;
    if (!weapon || weapon.cooldownFrames > 0 || weapon.reloadFramesRemaining > 0 || weapon.ammo <= 0) return false;
    const aim = entity.data.aim as Vec2 | undefined;
    const direction = aim && Math.hypot(aim.x, aim.y) > 0
      ? aim
      : { x: entity.facing, y: 0 };
    weapon.ammo--;
    weapon.cooldownFrames = weapon.definition.fireInterval;
    weapon.shotsFired++;
    this.setAnimation(entity, 'shoot', true);
    entity.anim.lastAttackResult = 'whiff';
    this.pendingHitscans.push({ attackerId: entity.id, direction: { ...direction } });
    return true;
  }

  private useSkill(entity: Entity, button: 'skill1' | 'skill2' | 'skill3' | 'skill4'): void {
    const skills = entity.data.skills as Record<string, SkillBinding> | undefined;
    const skill = skills?.[button];
    if (!skill || !entity.combat || entity.combat.mp < (skill.mpCost ?? 0)) return;
    if ((entity.combat.cooldowns[button] ?? 0) > 0 || entity.combat.hitstunFrames > 0 || entity.combat.hitstopFrames > 0) return;
    if (skill.animation) this.setAnimation(entity, skill.animation);
    if (skill.projectile) {
      const facing = entity.facing;
      const velocity = skill.projectile.followFacing === false
        ? skill.projectile.velocity
        : { x: skill.projectile.velocity.x * facing, y: skill.projectile.velocity.y };
      this.spawnProjectile(entity.id, skill.projectile.hitbox, velocity, skill.projectile);
    }
    entity.combat.mp -= skill.mpCost ?? 0;
    entity.combat.cooldowns[button] = Math.max(0, Math.ceil(skill.cooldown ?? 0));
  }

  /** 主更新循环（固定时间步） */
  update(deltaTime: number): void {
    // W-262（阶段十七 HB-01／原单补正）：非法 deltaTime（NaN／Infinity／负数）抛 RangeError + 公共码 invalid-delta（message 文案保持原样）。
    if (!Number.isFinite(deltaTime) || deltaTime < 0) {
      throw annotateErrorWithCode(new RangeError('deltaTime 必须是非负有限数'), SHARED_ERROR_CODES.INVALID_DELTA);
    }

    this.inputManager?.sample();
    const injected = this.injectedInput;
    const liveInput = injected
      ?? (this.inputManager ? this.inputManager.getCurrentFrame() : this.getEmptyInput());
    const controlInput = this.aigameInput
      ? mergeAIGameInput(this.aigameInput, liveInput, this.state.frame)
      : liveInput;
    let liveControlConsumed = false;

    if (controlInput.buttons.pause?.pressed) {
      if (injected) this.injectedInput = null;
      this.setPaused(!this.paused);
      if (!injected) {
        this.inputManager?.consume();
        liveControlConsumed = true;
      }
    }

    if (this.paused) {
      this.accumulator = 0;
      if (injected) this.injectedInput = null;
      if (!injected && !liveControlConsumed) this.inputManager?.consume();
      return;
    }

    const scaledDt = deltaTime * this.state.timeScale * this.timeScale;
    // W-262（阶段十七 HB-01）：累加后先做边界归一化——5×dt 与 update(5*dt) 的浮点尾差不会残留进 state/checksum；
    // 真实子步相位（如半步余量）远离边界容差，原样保留。
    this.accumulator = normalizeNovPhase(this.accumulator + scaledDt, PHYSICS_DT);
    let firstInjected = injected;
    let steps = 0;

    while (this.accumulator >= PHYSICS_DT && steps < this.maxSubSteps) {
      this.accumulator = normalizeNovPhase(this.accumulator - PHYSICS_DT, PHYSICS_DT);
      steps++;

      if (this.hitPause) {
        this.hitPause = tickHitPause(this.hitPause);
        if (this.recordingReplay) this.pendingHitPauseTicks++;
        continue;
      }
      if (this.paused) {
        this.accumulator = 0;
        break;
      }

      const stepInjected = firstInjected ?? this.injectedInput;
      firstInjected = null;
      if (stepInjected) this.injectedInput = null;
      const baseInputs = stepInjected
        ?? (this.inputManager ? this.inputManager.getCurrentFrame() : this.getEmptyInput());
      const inputs = this.aigameInput
        ? mergeAIGameInput(this.aigameInput, baseInputs, this.state.frame)
        : baseInputs;
      const frameInputs = { ...inputs, frame: this.state.frame };
      if (this.recordingReplay) {
        this.recordedHitPauseTicks.push(this.pendingHitPauseTicks);
        this.pendingHitPauseTicks = 0;
        this.recordedInputs.push(structuredClone(frameInputs));
        this.recordedAIGameInputs.push(this.aigameInput ? structuredClone(this.aigameInput) : null);
        this.recordedAIGameControls.push(this.aigameContract.captureControl());
      }
      this.runFixedStep(frameInputs);
      this.consumeAIGameEdges();
      if (!stepInjected && !liveControlConsumed) this.inputManager?.consume();
      liveControlConsumed = false;
      if (this.paused) {
        this.accumulator = 0;
        break;
      }
    }
    // W-227（B-3）：达到子步上限后仍有余下的整步（大 dt / 长停顿）→ 丢弃超出的整步，只留小数余量。
    // 策略＝discard（对齐 02 §3.2 R2/R3）：累积器落在 [0, PHYSICS_DT)，不默默全补、不无限循环。
    // W-262（阶段十七 HB-01）：余量再做边界归一——修掉「残留 ≈PHYSICS_DT 边界值」的浮点尾差。
    if (steps === this.maxSubSteps && this.accumulator >= PHYSICS_DT) {
      this.accumulator = normalizeNovRemainder(this.accumulator % PHYSICS_DT, PHYSICS_DT);
    }
  }
  
  private runFixedStep(inputs: InputFrame): void {
    this.simulationDepth++;
    try {
      this.fixedStep(inputs);
    } finally {
      this.simulationDepth--;
    }
  }

  /** 单步固定时间步 */
  private fixedStep(inputs: InputFrame): void {
    this.state.frame++;
    this.tickWeapons();
    // 成功/破防窗口在命中当 tick 的 resolveCombat 中创建；从下一个活动固定步开始倒计时。
    // 击中停顿期间不进入 fixedStep，因此停顿不会消耗窗口，也不依赖任何动画帧表。
    for (const entity of this.state.entities.values()) {
      const combat = entity.combat;
      if (!entity.active || !combat) continue;
      if ((combat.parryFailFrames ?? 0) > 0) combat.parryFailFrames = combat.parryFailFrames! - 1;
      if ((combat.counterWindowFrames ?? 0) > 0) combat.counterWindowFrames = combat.counterWindowFrames! - 1;
    }

    // 0. 玩家输入驱动（在 AI/物理之前，让输入影响本帧）
    this.applyPlayerInput(inputs);

    // 1. AI 决策
    this.updateAI();

    // W-184：控制/AI 之后、物理之前捕获“想移动多少”；实际位移由真实步进产出。
    const motionStarts = this.captureMotionStarts();

    // 2. 物理积分
    this.integratePhysics();
    
    // 3. 碰撞检测
    const contacts = this.detectCollisions();

    // W-184：用碰撞前速度判定逐轴“压向障碍”；接触求解会把撞墙速度清零，事后再看就看不出来。
    const contactBlocked = this.collectContactBlocked(motionStarts, contacts);

    // 4. 碰撞解决
    this.resolvePhysics(contacts);
    this.recordMotionResults(motionStarts, contactBlocked);
    
    // 5. 战斗判定
    this.resolveCombat();
    this.resolveProjectileCombat();

    // 6. 动画推进
    this.updateAnimations();
    
    // 7. 生命周期
    this.updateLifecycle();
    
    // 8. 触发器与延迟生成
    this.updateTriggers(inputs);
    this.processPendingSpawns();

    // 9. 世界逻辑（相机边界等）
    this.updateWorld();
    this.screenShakes = this.screenShakes
      .map(tickScreenShake)
      .filter((shake): shake is ScreenShakeState => shake !== null);
    this.updateCamera();
    this.state.stats.playTime++;
    this.state.rngState = this.rng.getState();
    if (this.recordingReplay) {
      this.replayChecksums.push(this.computeChecksum());
      this.recordedAccumulators.push(this.accumulator);
    }
  }
  
  /**
   * W-184：捕获本固定步的“运动意图”与起点。
   *
   * - 显式 move 的 pending 意图优先：直接覆盖该实体本步速度（desired / PHYSICS_DT），
   *   之后仍走同一条 integratePhysics → detectCollisions → resolvePhysics 路径。
   * - 没有显式意图的角色，desired 取控制/AI 决策后的速度本步位移，作为观测值。
   *
   * 这里只改速度意图，不做位置查询、不克隆 body——实际位移只由真实步进产生。
   */
  private captureMotionStarts(): Map<string, { pos: Vec2; desired: Vec2 }> {
    const starts = new Map<string, { pos: Vec2; desired: Vec2 }>();
    for (const [id, entity] of this.state.entities) {
      if (!entity.active || !entity.physics || entity.type === 'projectile') continue;
      const body = entity.physics;
      const pending = this.pendingMotions.get(id);
      let desired: Vec2;
      if (pending) {
        desired = { x: pending.x, y: pending.y };
        body.vel.x = pending.x / PHYSICS_DT;
        body.vel.y = pending.y / PHYSICS_DT;
        this.pendingMotions.delete(id);
      } else {
        desired = { x: body.vel.x * PHYSICS_DT, y: body.vel.y * PHYSICS_DT };
      }
      starts.set(id, { pos: { x: body.pos.x, y: body.pos.y }, desired });
    }
    return starts;
  }

  /** W-184：用碰撞前速度与接触法线判定逐轴受阻（必须在 resolvePhysics 之前调用）。 */
  private collectContactBlocked(
    starts: Map<string, { pos: Vec2; desired: Vec2 }>,
    contacts: Contact[],
  ): Map<string, { x: boolean; y: boolean }> {
    const contactBlocked = new Map<string, { x: boolean; y: boolean }>();
    const mark = (id: string, axis: 'x' | 'y') => {
      if (!starts.has(id)) return;
      const entry = contactBlocked.get(id) ?? { x: false, y: false };
      entry[axis] = true;
      contactBlocked.set(id, entry);
    };
    for (const contact of contacts) {
      if (contact.depth <= 0) continue;
      // normal 约定：从 A 指向 B。A 沿 normal 方向压向 B、且 desired 同向 → A 该轴受阻。
      const a = this.state.entities.get(contact.a);
      const startA = starts.get(contact.a);
      if (a?.physics && startA) {
        const vel = a.physics.vel;
        if (Math.abs(contact.normal.x) > 0.5 && vel.x * contact.normal.x > 0 && startA.desired.x * contact.normal.x > 0) mark(contact.a, 'x');
        if (Math.abs(contact.normal.y) > 0.5 && vel.y * contact.normal.y > 0 && startA.desired.y * contact.normal.y > 0) mark(contact.a, 'y');
      }
      // B 是动态实体时，反向压向 A（vel·normal < 0）且 desired 同向 → B 该轴受阻。
      const b = this.state.entities.get(contact.b);
      const startB = starts.get(contact.b);
      if (b?.physics && startB) {
        const vel = b.physics.vel;
        if (Math.abs(contact.normal.x) > 0.5 && vel.x * contact.normal.x < 0 && startB.desired.x * contact.normal.x < 0) mark(contact.b, 'x');
        if (Math.abs(contact.normal.y) > 0.5 && vel.y * contact.normal.y < 0 && startB.desired.y * contact.normal.y < 0) mark(contact.b, 'y');
      }
    }
    return contactBlocked;
  }

  /** W-184：把真实步进后的实际位移与逐轴受阻写入 lastMotions（运行时观测，不进快照）。 */
  private recordMotionResults(
    starts: Map<string, { pos: Vec2; desired: Vec2 }>,
    contactBlocked: Map<string, { x: boolean; y: boolean }>,
  ): void {
    for (const [id, start] of starts) {
      const entity = this.state.entities.get(id);
      if (!entity?.physics) continue;
      const moved = {
        x: entity.physics.pos.x - start.pos.x,
        y: entity.physics.pos.y - start.pos.y,
      };
      const fromContact = contactBlocked.get(id);
      this.lastMotions.set(id, {
        desired: { x: start.desired.x, y: start.desired.y },
        moved,
        blocked: {
          x: fromContact?.x === true || isMotionAxisBlocked(start.desired.x, moved.x),
          y: fromContact?.y === true || isMotionAxisBlocked(start.desired.y, moved.y),
        },
        onGround: entity.physics.grounded,
      });
    }
  }

  /** 物理积分 */
  private integratePhysics(): void {
    this.state.level = {
      ...this.state.level,
      platforms: this.state.level.platforms.map(platform => integratePlatform(platform, PHYSICS_DT)),
    };
    const newEntities = new Map(this.state.entities);

    for (const [id, entity] of this.state.entities) {
      if (!entity.active || entity.physics.mass === 0) continue;

      let body = { ...entity.physics, wasGrounded: entity.physics.grounded, grounded: false };
      if (body.platformId) {
        const platform = this.state.level.platforms.find(p => p.id === body.platformId);
        if (platform) {
          const dx = (platform.currentPos?.x ?? 0) - (platform.prevCurrentPos?.x ?? 0);
          const dy = (platform.currentPos?.y ?? 0) - (platform.prevCurrentPos?.y ?? 0);
          body = {
            ...body,
            pos: { x: body.pos.x + dx, y: body.pos.y + dy },
            prevPos: { x: body.prevPos.x + dx, y: body.prevPos.y + dy },
          };
        }
      }
      body = integrateBody(body, PHYSICS_DT, entity.projectile?.gravity ?? this.state.level.gravity);
      body = applyGroundFriction(body, PHYSICS_DT);
      newEntities.set(id, { ...entity, physics: body });
    }

    this.state.entities = newEntities;
  }

  private getPlatformAABB(platform: LevelConfig['platforms'][number]): AABB {
    const offset = platform.currentPos ?? { x: 0, y: 0 };
    return {
      min: { x: platform.aabb.min.x + offset.x, y: platform.aabb.min.y + offset.y },
      max: { x: platform.aabb.max.x + offset.x, y: platform.aabb.max.y + offset.y },
    };
  }
  
  /** 碰撞检测 */
  private detectCollisions(): Contact[] {
    const contacts: Contact[] = [];
    const bodies = Array.from(this.state.entities.values())
      .filter(e => e.active && e.physics && e.type !== 'projectile')
      .map(e => e.physics);

    // 1. 实体-实体碰撞
    const pairs = broadPhaseSimple(bodies);

    for (const [idA, idB] of pairs) {
      const bodyA = this.state.entities.get(idA)?.physics;
      const bodyB = this.state.entities.get(idB)?.physics;
      if (!bodyA || !bodyB) continue;

      const contact = collideBodies(bodyA, bodyB);
      if (contact) contacts.push(...contact.contacts);
    }

    // 2. 实体-静态碰撞体（地面/墙）碰撞 —— 法线用 prevPos 判进入方向，防深穿透误判
    for (const entity of this.state.entities.values()) {
      if (!entity.active || !entity.physics || entity.type === 'projectile') continue;
      const body = entity.physics;
      const worldAABB = {
        min: { x: body.pos.x + body.aabb.min.x, y: body.pos.y + body.aabb.min.y },
        max: { x: body.pos.x + body.aabb.max.x, y: body.pos.y + body.aabb.max.y },
      };
      // 上一帧世界 AABB
      const prevAABB = {
        min: { x: body.prevPos.x + body.aabb.min.x, y: body.prevPos.y + body.aabb.min.y },
        max: { x: body.prevPos.x + body.aabb.max.x, y: body.prevPos.y + body.aabb.max.y },
      };

      for (const collider of this.state.level.staticColliders) {
        const c = collider.aabb;
        // AABB 相交检测
        if (worldAABB.max.x <= c.min.x || worldAABB.min.x >= c.max.x ||
            worldAABB.max.y <= c.min.y || worldAABB.min.y >= c.max.y) continue;

        // 用 prevPos 判断进入方向（CCD 思想的离散版）：上一帧在哪侧，就从哪侧撞入
        const SLOP = 1;
        let normal: { x: number; y: number };
        let depth: number;
        const cameFromAbove = prevAABB.max.y <= c.min.y + SLOP;
        const cameFromBelow = prevAABB.min.y >= c.max.y - SLOP;
        const cameFromLeft  = prevAABB.max.x <= c.min.x + SLOP;
        const cameFromRight = prevAABB.min.x >= c.max.x - SLOP;

        // normal 约定：从 A(entity) 指向 B(collider)，与 resolveContact 位置修正一致
        if (cameFromAbove) {
          // 实体在上方 → 法线朝下指向碰撞体 → 实体被推回上方
          normal = { x: 0, y: 1 };
          depth = worldAABB.max.y - c.min.y;
        } else if (cameFromBelow) {
          normal = { x: 0, y: -1 };
          depth = c.max.y - worldAABB.min.y;
        } else if (cameFromLeft) {
          normal = { x: 1, y: 0 };
          depth = worldAABB.max.x - c.min.x;
        } else if (cameFromRight) {
          normal = { x: -1, y: 0 };
          depth = c.max.x - worldAABB.min.x;
        } else {
          // 上一帧已在内部（深穿透兜底）：退回 overlap 最小轴，normal 从 entity 指向 collider
          const overlapX = Math.min(worldAABB.max.x, c.max.x) - Math.max(worldAABB.min.x, c.min.x);
          const overlapY = Math.min(worldAABB.max.y, c.max.y) - Math.max(worldAABB.min.y, c.min.y);
          if (overlapX < overlapY) {
            normal = { x: worldAABB.min.x < c.min.x ? 1 : -1, y: 0 };
            depth = overlapX;
          } else {
            normal = { x: 0, y: worldAABB.min.y < c.min.y ? 1 : -1 };
            depth = overlapY;
          }
        }

        contacts.push({
          a: entity.id,
          b: collider.id,
          normal,
          depth,
          point: { x: (worldAABB.min.x + worldAABB.max.x) / 2, y: worldAABB.max.y },
          tangent: { x: -normal.y, y: normal.x },
          friction: collider.friction,
          restitution: collider.restitution,
        });
      }
    }

    return contacts;
  }
  
  /** 碰撞解决 */
  private resolvePhysics(contacts: Contact[]): void {
    const newEntities = new Map(this.state.entities);
    const bodyMap = new Map<string, PhysicsBody>();

    for (const [id, entity] of this.state.entities) {
      if (entity.physics) bodyMap.set(id, entity.physics);
    }

    // 把静态碰撞体作为 mass=0 的静态体加入，参与碰撞解决
    for (const collider of this.state.level.staticColliders) {
      if (!bodyMap.has(collider.id)) {
        bodyMap.set(collider.id, {
          id: collider.id,
          pos: { x: 0, y: 0 },
          prevPos: { x: 0, y: 0 },
          vel: { x: 0, y: 0 },
          acc: { x: 0, y: 0 },
          aabb: collider.aabb,
          localAABB: collider.aabb,
          mass: 0,
          invMass: 0,
          restitution: collider.restitution,
          friction: collider.friction,
          grounded: true,
          wasGrounded: true,
          coyoteFrames: 0,
          jumpBufferFrames: 0,
          ignorePlatforms: [],
          collisionFilter: { category: 0x0010, mask: 0xFFFF, group: 0 },
        });
      }
    }

    const resolvedBodies = resolveContacts(bodyMap, contacts, PHYSICS_DT, 10);
    // 单向平台：把 Platform 转成 resolveOneWayPlatforms 期望的结构
    const oneWayPlatforms = this.state.level.platforms.map(p => ({
      id: p.id,
      aabb: this.getPlatformAABB(p),
      oneWay: true,
      oneWayDir: 'up',
    }));
    const afterPlatforms = resolveOneWayPlatforms(resolvedBodies, oneWayPlatforms);
    for (const [id, body] of afterPlatforms) {
      if (body.platformId && !body.grounded) {
        // W-118：exactOptionalPropertyTypes 下不写 undefined 值，改为删键。
        const detached = { ...body };
        delete detached.platformId;
        afterPlatforms.set(id, detached);
      }
    }
    const afterBounds = resolveBoundaries(afterPlatforms, this.state.level.cameraBounds);
    const afterPush = resolvePushboxes(afterBounds, PHYSICS_DT);
    
    // 同步回实体
    for (const [id, body] of afterPush) {
      const entity = newEntities.get(id);
      if (entity) {
        newEntities.set(id, { ...entity, physics: body });
      }
    }
    
    this.state.entities = newEntities;
  }
  
  /** 战斗判定 */
  private resolveCombat(): void {
    const newEntities = new Map(this.state.entities);
    const combatBaseline = new Map(this.state.entities);
    const shots = this.pendingHitscans;
    this.pendingHitscans = [];
    for (const shot of shots) this.resolveHitscan(newEntities, combatBaseline, shot);
    for (const hit of this.detectCombatCollisions()) {
      this.applyCombatHit(newEntities, hit, undefined, combatBaseline);
    }
    this.state.entities = newEntities;
  }

  private resolveHitscan(entities: Map<string, Entity>, combatBaseline: Map<string, Entity>, shot: PendingHitscan): void {
    const attacker = entities.get(shot.attackerId);
    if (!attacker?.weapon) return;
    const targets = Array.from(entities.values()).filter(defender => {
      if (!defender.active || !defender.combat || defender.id === attacker.id) return false;
      if (defender.type !== 'player' && defender.type !== 'enemy') return false;
      if (combatBaseline.get(defender.id)?.combat?.invincFrames) return false;
      return shouldCollide(attacker.physics.collisionFilter, defender.physics.collisionFilter);
    }).map(defender => {
      const animData = this.animTable[defender.anim.current];
      const frameIndex = animData ? Math.min(defender.anim.frameIndex, animData.frames.length - 1) : 0;
      return {
        id: defender.id,
        pos: defender.physics.pos,
        facing: defender.facing,
        hurtboxes: animData?.frames[frameIndex]?.hurtboxes ?? [],
      };
    });

    const result = hitscanFromWeapon(attacker.weapon.definition, {
      origin: attacker.physics.pos,
      direction: shot.direction,
      bounds: this.state.level.cameraBounds,
      occluders: [
        ...this.state.level.staticColliders.map(collider => collider.aabb),
        ...this.state.level.platforms.map(platform => this.getPlatformAABB(platform)),
      ],
      targets,
    });
    this.onCustomAction?.({
      type: 'hitscan',
      entityId: attacker.id,
      weaponId: attacker.weapon.definition.id,
      origin: { ...attacker.physics.pos },
      end: result.point,
      defenderId: result.hit?.defenderId ?? null,
    });
    if (!result.hit) return;
    this.applyCombatHit(entities, {
      attackerId: attacker.id,
      defenderId: result.hit.defenderId,
      damage: result.hit.damage,
      knockback: result.hit.knockback,
      hitstun: result.hit.hitstun,
      hitpause: result.hit.hitpause,
      properties: result.hit.properties,
      hurtboxProperties: result.hit.hurtboxProperties,
      armor: result.hit.armor,
      direction: shot.direction,
    }, undefined, combatBaseline);
  }

  private applyCombatHit(
    entities: Map<string, Entity>,
    hit: CombatHit,
    hitTargets?: Set<string>,
    combatBaseline: Map<string, Entity> = entities
  ): boolean {
    const attacker = entities.get(hit.attackerId);
    const defender = entities.get(hit.defenderId);
    const baselineDefender = combatBaseline.get(hit.defenderId);
    if (!attacker || !defender?.active || !defender.combat || !baselineDefender?.combat || baselineDefender.combat.invincFrames > 0) return false;

    const targets = hitTargets ?? new Set(attacker.anim.hitTargets);
    if (targets.has(defender.id)) return false;
    targets.add(defender.id);
    if (!hitTargets) entities.set(attacker.id, { ...attacker, anim: { ...attacker.anim, hitTargets: targets } });

    const dmgResult = calculateDamage({
      attacker: { stats: { atk: attacker.combat?.attack ?? 10, critRate: attacker.combat?.critRate ?? 0.1, critDmg: 1.5, elementAtk: {} }, buffs: new Map() },
      defender: { stats: { def: defender.combat.defense ?? 5, mdef: defender.combat.defense ?? 5, elementRes: {}, maxHp: defender.combat.maxHp }, debuffs: new Map(), armor: hit.armor + (defender.data.blocking ? 50 : 0) },
      damageInfo: { amount: hit.damage, type: 'physical', knockback: hit.knockback, hitstun: hit.hitstun, hitpause: hit.hitpause, properties: hit.properties, sourceId: hit.attackerId, sourceAnim: attacker.anim.current, sourceFrame: attacker.anim.frameIndex },
      hitboxProps: hit.properties,
      hurtboxProps: hit.hurtboxProperties,
      critRoll: this.rng.next(),
    });

    const incomingX = hit.direction ? -hit.direction.x : attacker.physics.pos.x - defender.physics.pos.x;
    const blocked = defender.combat.guarding
      && defender.combat.hitstunFrames <= 0
      && defender.combat.hitstopFrames <= 0
      && (defender.combat.parryFailFrames ?? 0) <= 0
      && !defender.combat.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun')
      && defender.combat.guard > 0
      && defender.combat.guardStunFrames <= 0
      && !hit.properties.includes('unblockable')
      && Math.sign(incomingX) === defender.facing;
    const parrySuccess = blocked && (defender.combat.parryWindowFrames ?? 0) > 0;
    const guardAfterBlock = blocked ? Math.max(0, defender.combat.guard - Math.max(1, hit.damage)) : defender.combat.guard;
    const guardBroken = blocked && guardAfterBlock <= 0;
    const damage = parrySuccess
      ? 0
      : blocked
        ? guardBroken ? dmgResult.damage : Math.max(1, Math.floor(dmgResult.damage * 0.1))
        : dmgResult.damage;

    const attackerAfter = entities.get(attacker.id)!;
    entities.set(attacker.id, {
      ...attackerAfter,
      anim: { ...attackerAfter.anim, lastAttackResult: parrySuccess ? 'parry' : guardBroken ? 'parry-fail' : blocked ? 'block' : 'hit' },
    });

    if (parrySuccess) {
      const combat = {
        ...defender.combat,
        guarding: false,
        guardStunFrames: 0,
        hitstunFrames: 0,
        hitstopFrames: 0,
        parryWindowFrames: 0,
        counterWindowFrames: NOV_PARRY_COUNTER_FRAMES,
        parryFailFrames: 0,
        lastHitBy: attacker.id,
      };
      const parryEntity: Entity = { ...defender, combat, data: { ...defender.data, blocking: false } };
      this.setAnimation(parryEntity, 'parry-success', true);
      parryEntity.anim.lastAttackResult = 'parry';
      entities.set(defender.id, parryEntity);
      this.hitPause = triggerHitPause(Math.max(NOV_PARRY_HITSTOP_FRAMES, hit.hitpause), 1, hit.attackerId, hit.defenderId);
      this.screenShakes.push(triggerScreenShake(3, 6));
      return true;
    }

    if (blocked) {
      const guarding = !guardBroken && guardAfterBlock > 0;
      const combat = {
        ...defender.combat,
        hp: Math.max(0, defender.combat.hp - damage),
        guard: guardAfterBlock,
        guarding,
        guardStunFrames: guardBroken ? 0 : Math.max(defender.combat.guardStunFrames, Math.max(1, Math.ceil(hit.hitstun / 2))),
        hitstunFrames: guardBroken ? Math.max(NOV_PARRY_FAIL_FRAMES, calculateHitstun(hit.hitstun, dmgResult.damage, defender.combat.maxHp, hit.properties)) : defender.combat.hitstunFrames,
        hitstopFrames: guardBroken ? calculateHitpause(hit.hitpause, dmgResult.damage, hit.properties) : defender.combat.hitstopFrames,
        counterWindowFrames: 0,
        // W-118：exactOptionalPropertyTypes 下不写 undefined 值，缺省即缺键。
        ...(guardBroken || defender.combat.parryWindowFrames !== undefined
          ? { parryWindowFrames: guardBroken ? 0 : defender.combat.parryWindowFrames }
          : {}),
        parryFailFrames: guardBroken ? NOV_PARRY_FAIL_FRAMES : 0,
        lastHitBy: attacker.id,
      };
      const blockedEntity: Entity = { ...defender, combat, data: { ...defender.data, blocking: guarding } };
      if (guardBroken) {
        this.setAnimation(blockedEntity, 'parry-fail', true);
        blockedEntity.anim.lastAttackResult = 'parry-fail';
      } else {
        blockedEntity.anim.lastAttackResult = 'block';
      }
      entities.set(defender.id, blockedEntity);
      this.state.stats.damageDealt += damage;
      if (defender.type === 'player') this.state.stats.damageTaken += damage;
      if (hit.hitpause > 0) this.hitPause = triggerHitPause(guardBroken ? hit.hitpause : Math.max(1, Math.floor(hit.hitpause / 2)), 1, hit.attackerId, hit.defenderId);
      if (combat.hp <= 0) {
        const attackerAfterBlock = entities.get(attacker.id);
        if (attackerAfterBlock?.combat) {
          entities.set(attacker.id, {
            ...attackerAfterBlock,
            combat: { ...attackerAfterBlock.combat, meter: Math.min(attackerAfterBlock.combat.maxMeter, attackerAfterBlock.combat.meter + 10) },
          });
        }
      }
      return true;
    }

    if (damage <= 0) return true;

    const kb = calculateKnockback(hit.knockback, attacker.facing, defender.physics, hit.properties, damage, defender.combat.maxHp, hit.direction);
    const { newEntity: damaged, killed } = applyDamage(defender.combat, dmgResult.damage, dmgResult.isCrit, hit.attackerId);
    let combat = damaged;
    for (const property of hit.properties) {
      const preset = STATUS_PRESETS[property];
      if (preset) combat = applyStatusEffect(combat, { ...preset, sourceId: hit.attackerId });
    }
    combat.hitstunFrames = calculateHitstun(hit.hitstun, dmgResult.damage, combat.maxHp, hit.properties);
    combat.hitstopFrames = calculateHitpause(hit.hitpause, dmgResult.damage, hit.properties);
    combat.guarding = false;
    combat.parryWindowFrames = 0;
    combat.counterWindowFrames = 0;
    combat.parryFailFrames = 0;
    combat.invincFrames = Math.max(1, combat.invincFrames);
    if (kb.knockdown) combat.knockdown = true;
    if (kb.airborne) combat.airborne = true;

    const hurtEntity: Entity = { ...defender, combat, data: { ...defender.data, blocking: false }, physics: applyKnockback(defender.physics, kb) };
    this.setAnimation(hurtEntity, kb.knockdown ? 'launch' : 'hurt');
    entities.set(defender.id, hurtEntity);

    this.state.stats.damageDealt += dmgResult.damage;
    if (defender.type === 'player') this.state.stats.damageTaken += dmgResult.damage;
    if (hit.hitpause > 0) this.hitPause = triggerHitPause(hit.hitpause, 1, hit.attackerId, hit.defenderId);
    this.screenShakes.push(triggerScreenShake(5, 6));

    if (killed) {
      const attackerAfter = entities.get(attacker.id);
      if (attackerAfter?.combat) {
        entities.set(attacker.id, {
          ...attackerAfter,
          combat: { ...attackerAfter.combat, meter: Math.min(attackerAfter.combat.maxMeter, attackerAfter.combat.meter + 10) },
        });
      }
    }
    return true;
  }

  private resolveProjectileCombat(): void {
    const hits: Array<{
      projectile: Entity;
      defender: Entity;
      hit: NonNullable<ReturnType<typeof checkProjectileCollision>>;
    }> = [];
    for (const projectile of Array.from(this.state.entities.values())) {
      if (!projectile.active || !projectile.projectile) continue;
      const state = projectile.projectile;
      state.lifetime--;
      if (state.lifetime <= 0 || this.projectileHitsWorld(projectile)) {
        projectile.active = false;
        continue;
      }

      for (const defender of this.state.entities.values()) {
        if (!defender.active || !defender.combat || defender.id === state.ownerId || defender.id === projectile.id) continue;
        if (defender.type !== 'player' && defender.type !== 'enemy') continue;
        if (state.hitTargets.has(defender.id) || defender.combat.invincFrames > 0) continue;
        if (!shouldCollide(projectile.physics.collisionFilter, defender.physics.collisionFilter)) continue;

        const animData = this.animTable[defender.anim.current];
        const frameData = animData?.frames[Math.min(defender.anim.frameIndex, animData.frames.length - 1)];
        if (!frameData?.hurtboxes.length) continue;

        const hit = checkProjectileCollision(
          { id: projectile.id, pos: projectile.physics.pos, hitbox: state.hitbox, damage: state.hitbox.damage, properties: state.hitbox.properties },
          { id: defender.id, pos: defender.physics.pos, facing: defender.facing, animHurtboxes: frameData.hurtboxes }
        );
        if (hit) hits.push({ projectile, defender, hit });
      }
    }

    const newEntities = new Map(this.state.entities);
    const combatBaseline = new Map(this.state.entities);
    for (const { projectile, defender, hit } of hits) {
      if (!projectile.active) continue;
      const state = projectile.projectile!;
      const applied = this.applyCombatHit(newEntities, {
        attackerId: state.ownerId,
        defenderId: defender.id,
        damage: hit.damage,
        knockback: hit.knockback,
        hitstun: hit.hitstun,
        hitpause: hit.hitpause,
        properties: hit.properties as HitProperty[],
        hurtboxProperties: hit.hurtboxProperties as HurtProperty[],
        armor: hit.armor,
      }, state.hitTargets, combatBaseline);
      if (applied && state.despawnOnHit) projectile.active = false;
    }
    this.state.entities = newEntities;
  }

  private projectileHitsWorld(projectile: Entity): boolean {
    const body = projectile.physics;
    return this.state.level.staticColliders.some(collider => {
      const c = collider.aabb;
      return body.pos.x + body.aabb.max.x > c.min.x && body.pos.x + body.aabb.min.x < c.max.x
        && body.pos.y + body.aabb.max.y > c.min.y && body.pos.y + body.aabb.min.y < c.max.y;
    });
  }

  /** 检测战斗碰撞 —— 从动画帧取攻击盒，与所有敌方受击盒求交 */
  private detectCombatCollisions(): CombatHit[] {
    const results: CombatHit[] = [];

    const entities = Array.from(this.state.entities.values()).filter(e => e.active && e.combat);

    for (const attacker of entities) {
      // 从当前动画帧获取攻击盒
      const animData = this.animTable[attacker.anim.current];
      if (!animData) continue;
      const frameIdx = Math.min(attacker.anim.frameIndex, animData.frames.length - 1);
      const frameData = animData.frames[frameIdx];
      if (!frameData || frameData.hitboxes.length === 0) continue;

      const facing = attacker.facing;
      const attackerPos = attacker.physics.pos;

      for (const defender of entities) {
        if (defender.id === attacker.id || !defender.active) continue;
        if (defender.combat!.invincFrames > 0 || attacker.anim.hitTargets.has(defender.id)) continue;
        if (!shouldCollide(attacker.physics.collisionFilter, defender.physics.collisionFilter)) continue;

        const defAnimData = this.animTable[defender.anim.current];
        const defFrameIdx = defAnimData ? Math.min(defender.anim.frameIndex, defAnimData.frames.length - 1) : 0;
        const defFrameData = defAnimData?.frames[defFrameIdx];
        const hurtboxes = defFrameData?.hurtboxes ?? [];
        if (hurtboxes.length === 0) continue;

        const defFacing = defender.facing;
        const defPos = defender.physics.pos;

        // 用 anim-tick 的碰撞检测
        const hits = checkHitboxHurtboxCollision(
          attackerPos,
          facing,
          frameData.hitboxes,
          defPos,
          defFacing,
          hurtboxes
        );

        for (const h of hits) {
          results.push({
            attackerId: attacker.id,
            defenderId: defender.id,
            damage: h.damage,
            knockback: h.knockback,
            hitstun: h.hitstun,
            hitpause: h.hitpause,
            properties: h.properties as HitProperty[],
            hurtboxProperties: h.hurtboxProperties as HurtProperty[],
            armor: h.armor,
          });
        }
      }
    }

    return results;
  }
  
  private setAnimation(entity: Entity, name: string, restart = false): boolean {
    if (!this.animTable[name]) return false;
    if (entity.anim.current === name && !restart) return true;
    const flushed = this.dispatchPendingFrameEvents(entity);
    // W-118：exactOptionalPropertyTypes 下不写 undefined 值，改为有值才赋、无值删键。
    if (flushed !== entity) {
      if (flushed.combat !== undefined) entity.combat = flushed.combat;
      else delete entity.combat;
    }
    entity.anim.current = name;
    entity.anim.speed = this.animTable[name].speed;
    entity.anim.frameIndex = 0;
    entity.anim.frameTime = 0;
    entity.anim.eventsFired.clear();
    entity.anim.hitTargets.clear();
    entity.anim.cancelWindow = false;
    // W-118：exactOptionalPropertyTypes 下不写 undefined 值，改为删键。
    delete entity.anim.lastAttackResult;
    return true;
  }

  private getLocomotionAnimation(entity: Entity): string {
    if (!entity.physics.grounded) return entity.physics.vel.y < 0 ? 'jump-rise' : 'jump-fall';
    return Math.abs(entity.physics.vel.x) > 1 ? 'walk' : 'idle';
  }

  /** 玩家输入驱动：左右移动/跳跃/攻击/冲刺 —— 消费 InputFrame，驱动 player 实体 */
  private applyPlayerInput(inputs: InputFrame): void {
    const player = this.state.entities.get('player');
    if (!player || !player.active || !player.combat) return;
    const fightMove = this.pendingFightMoves.get(player.id);
    if (fightMove) {
      this.pendingFightMoves.delete(player.id);
      player.combat.guarding = false;
      player.data.blocking = false;
      this.setAnimation(player, fightMove, true);
      if (fightMove.startsWith('attack-')) player.anim.lastAttackResult = 'whiff';
      return;
    }
    // 硬直/击停/控制状态期间不能操作
    if (player.combat.hitstunFrames > 0 || player.combat.hitstopFrames > 0 || (player.combat.parryFailFrames ?? 0) > 0) {
      player.combat.guarding = false;
      player.data.blocking = false;
      return;
    }
    if (player.combat.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun')) {
      player.combat.guarding = false;
      player.data.blocking = false;
      return;
    }

    const btn = inputs.buttons;
    const body = player.physics;
    const MOVE_SPEED = 200; // px/s
    const DASH_SPEED = 400; // px/s（W-302：dash 动画存续期间持续生效，不再只维持 1 帧）
    const JUMP_VEL = -450;

    // 精准弹反成功后的 24 固定帧只接受轻/重反击；输入消耗窗口，动画仍由模拟状态推进。
    if (player.anim.current === 'parry-success') {
      player.combat.guarding = false;
      player.data.blocking = false;
      body.vel.x = 0;
      if ((player.combat.counterWindowFrames ?? 0) <= 0) return;
      if (btn.attack?.pressed) {
        const combo = ((player.data.attackCombo as number) || 0) % 3;
        const anims = ['attack-light-1', 'attack-light-2', 'attack-light-3'];
        player.data.attackCombo = (combo + 1) % 3;
        player.combat.counterWindowFrames = 0;
        this.setAnimation(player, body.grounded ? anims[combo]! : 'attack-air');
        return;
      }
      if (btn.heavy?.pressed) {
        player.data.attackCombo = 0;
        player.combat.counterWindowFrames = 0;
        this.setAnimation(player, body.grounded ? 'attack-heavy' : 'attack-air');
      }
      return;
    }

    const guarding = !!btn.guard?.held
      && body.grounded
      && player.combat.guard > 0
      && player.combat.guardStunFrames <= 0
      && (player.combat.counterWindowFrames ?? 0) <= 0
      && (player.combat.parryFailFrames ?? 0) <= 0;
    player.combat.guarding = guarding;
    player.data.blocking = guarding;
    if (guarding) {
      if (btn.guard.pressed) player.combat.parryWindowFrames = NOV_PARRY_WINDOW_FRAMES;
      // guard 只属于 CombatState；动画保持 idle/walk，由渲染层映射到格挡美术帧。
      body.vel.x = 0;
      return;
    }
    player.combat.parryWindowFrames = 0;
    if (body.grounded && player.anim.current === 'guard') this.setAnimation(player, this.getLocomotionAnimation(player));

    // 左右移动（直接设水平速度，手感更跟手）
    let moveDir = 0;
    if (btn.left?.held) moveDir -= 1;
    if (btn.right?.held) moveDir += 1;
    if (moveDir === 0 && Number.isFinite(inputs.stick.x)) moveDir = Math.sign(inputs.stick.x);
    // W-302（OB-N08）：冲刺有效窗口直接由既有 dash 动画状态派生（不新增持久字段）——
    // 动画存续期间（含取消窗口帧，共 14 固定步）由 facing 持续驱动 DASH_SPEED，
    // 不被普通移动/停步覆写、不切回 walk/idle；动画结束或取消/受击切换动画后自然回归走速/停步。
    const dashing = player.anim.current === 'dash';
    if (dashing) {
      body.vel.x = player.facing * DASH_SPEED;
    } else if (moveDir !== 0) {
      body.vel.x = moveDir * MOVE_SPEED * (player.combat.moveSpeedMultiplier ?? 1);
      player.facing = moveDir;
      // 地面上跑动切 walk 动画
      if (body.grounded && !['attack-light-1', 'attack-light-2', 'attack-light-3', 'attack-heavy', 'shoot', 'hurt', 'launch', 'guard', 'parry-success', 'parry-fail'].includes(player.anim.current)) {
        this.setAnimation(player, Math.abs(body.vel.x) > 0 ? 'walk' : 'idle');
      }
    } else if (body.grounded) {
      body.vel.x = 0;
      if (player.anim.current === 'walk') this.setAnimation(player, 'idle');
    }

    if (player.weapon) {
      const horizontal = btn.left?.held || btn.right?.held
        ? moveDir
        : (Number.isFinite(inputs.stick.x) ? inputs.stick.x : 0);
      const vertical = btn.up?.held || btn.down?.held
        ? Number(!!btn.down?.held) - Number(!!btn.up?.held)
        : (Number.isFinite(inputs.stick.y) ? inputs.stick.y : 0);
      const aimLength = Math.hypot(horizontal, vertical);
      if (aimLength > 0.15) player.data.aim = { x: horizontal / aimLength, y: vertical / aimLength };
    }

    // 跳跃（coyote time + jump buffer）
    if (btn.jump?.pressed) {
      player.physics.jumpBufferFrames = 6;
    }
    if (player.physics.jumpBufferFrames > 0) {
      player.physics.jumpBufferFrames--;
      if (body.grounded || body.coyoteFrames > 0) {
        body.vel.y = JUMP_VEL;
        body.grounded = false;
        // W-118：exactOptionalPropertyTypes 下不写 undefined 值，改为删键。
        delete body.platformId;
        body.coyoteFrames = 0;
        player.physics.jumpBufferFrames = 0;
        this.setAnimation(player, 'jump-start');
      }
    }
    // 离地后 coyote 计时
    if (!body.grounded && body.wasGrounded) {
      body.coyoteFrames = 6;
    } else if (body.grounded) {
      body.coyoteFrames = 6;
    } else if (body.coyoteFrames > 0) {
      body.coyoteFrames--;
    }

    // 攻击
    if (btn.reload?.pressed) this.reloadWeapon(player);
    if (btn.attack?.pressed) {
      if (player.weapon) {
        this.fireWeapon(player);
      } else if (body.grounded) {
        const combo = ((player.data.attackCombo as number) || 0) % 3;
        const anims = ['attack-light-1', 'attack-light-2', 'attack-light-3'];
        player.data.attackCombo = (combo + 1) % 3;
        this.setAnimation(player, anims[combo]!);
      } else {
        this.setAnimation(player, 'attack-air');
      }
    }
    if (btn.heavy?.pressed) {
      player.data.attackCombo = 0;
      this.setAnimation(player, body.grounded ? 'attack-heavy' : 'attack-air');
    }
    if (btn.dash?.pressed) {
      body.vel.x = player.facing * DASH_SPEED;
      this.setAnimation(player, 'dash');
    }
    for (const button of ['skill1', 'skill2', 'skill3', 'skill4'] as const) {
      if (btn[button]?.pressed) this.useSkill(player, button);
    }
  }

  /** AI 更新 */
  private updateAI(): void {
    // 每帧全局路径重算预算：重置点必须在遍历实体之前
    this.pathBudget = { remaining: AI_GLOBAL_REPATH_BUDGET };
    if (!this.navGrid) this.navGrid = bakeNavigationGrid(this.state.level);

    // 按 entity.id 升序遍历：预算分配顺序确定，不依赖 Map 插入顺序
    const ordered = Array.from(this.state.entities.values())
      .filter(entity => entity.ai)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    for (const entity of ordered) {
      if (!entity.active || !entity.ai) continue;
      if (entity.combat && (entity.combat.hitstunFrames > 0 || entity.combat.hitstopFrames > 0)) continue;
      if (entity.combat?.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun')) continue;

      const ctx = {
        self: entity,
        blackboard: entity.ai,
        world: {
          entities: this.state.entities,
          player: this.state.entities.get('player') || null,
          level: this.state.level,
        },
        dt: PHYSICS_DT,
        rng: () => this.rng.next(),
        navGrid: this.navGrid,
        pathBudget: this.pathBudget,
        frame: this.state.frame,
      };

      const action = decideAI(ctx);
      this.executeAIAction(entity, action);
      updateBlackboard(entity.ai, entity, this.state.entities.get('player') || null, this.state.frame);
    }
  }
  
  /** 执行 AI 动作 */
  private executeAIAction(entity: Entity, action: any): void {
    const facing = entity.facing;
    switch (action.type) {
      case 'move':
      case 'flee':
        entity.facing = action.dir || facing;
        entity.physics.vel.x = action.dir * 120;
        entity.data.blocking = false;
        if (entity.combat) entity.combat.guarding = false;
        break;
      case 'jump':
        if (entity.physics.grounded) {
          entity.physics.vel.y = -400;
          entity.physics.grounded = false;
          // W-118：exactOptionalPropertyTypes 下不写 undefined 值，改为删键。
          delete entity.physics.platformId;
          this.setAnimation(entity, 'jump-start');
        }
        break;
      case 'dash':
        entity.physics.vel.x = facing * 300;
        this.setAnimation(entity, 'dash');
        break;
      case 'attack': {
        const target = this.state.entities.get(entity.ai?.targetId ?? '');
        if (target) entity.facing = Math.sign(target.physics.pos.x - entity.physics.pos.x) || facing;
        const animation = action.kind === 'heavy' ? 'attack-heavy' : action.kind === 'air' ? 'attack-air' : 'attack-light-1';
        this.setAnimation(entity, animation);
        break;
      }
      case 'skill':
        if (action.id === 'fireball') {
          const direction = entity.facing;
          const hitbox: Hitbox = {
            ...HITBOX_PRESETS.light({ x: 0, y: 0 }),
            id: 'fireball',
            shape: 'circle',
            size: { x: 8, y: 8 },
            damage: 12,
            properties: ['projectile', 'burn'],
          };
          this.spawnProjectile(entity.id, hitbox, { x: direction * 360, y: 0 }, { lifetime: 120 });
        } else {
          this.setAnimation(entity, action.id);
        }
        break;
      case 'block':
        entity.data.blocking = true;
        if (entity.combat) {
          entity.combat.guarding = entity.combat.guard > 0 && entity.combat.guardStunFrames <= 0;
          entity.combat.armorFrames = Math.max(entity.combat.armorFrames, 2);
        }
        entity.physics.vel.x = 0;
        break;
      case 'wait':
      case 'idle':
      case 'patrol':
        entity.data.blocking = false;
        if (entity.combat) entity.combat.guarding = false;
        entity.physics.vel.x = 0;
        break;
    }
  }
  
  /** 动画更新 —— 真推进 + 帧事件触发：按帧查事件、去重、cancelWindow、事件分发到 audio/vfx/shake */
  private updateAnimations(): void {
    const newEntities = new Map(this.state.entities);

    for (const [id, entity] of this.state.entities) {
      if (!entity.active || !entity.anim) continue;

      const animData = this.animTable[entity.anim.current];
      if (!animData) continue;

      if (entity.physics.grounded && (entity.anim.current === 'jump-rise' || entity.anim.current === 'jump-fall')) {
        this.setAnimation(entity, 'jump-land');
        newEntities.set(id, entity);
        continue;
      }

      if (!entity.physics.grounded && entity.anim.current === 'jump-rise' && entity.physics.vel.y >= 0) {
        this.setAnimation(entity, 'jump-fall');
        newEntities.set(id, entity);
        continue;
      }

      const next = { ...entity.anim, eventsFired: new Set(entity.anim.eventsFired), hitTargets: new Set(entity.anim.hitTargets) };
      let nextEntity = { ...entity, anim: next };
      next.frameTime += PHYSICS_DT * next.speed;

      const frameData = animData.frames[next.frameIndex];
      if (!frameData) continue;

      nextEntity = this.dispatchPendingFrameEvents(nextEntity);

      // 3. 更新 cancelWindow
      next.cancelWindow = frameData.cancelable;

      if (
        !animData.loop
        && ((next.current === 'hurt' && nextEntity.combat?.hitstunFrames === 0)
          || (next.current === 'parry-fail'
            && (nextEntity.combat?.parryFailFrames ?? 0) <= 0
            && nextEntity.combat?.hitstunFrames === 0))
      ) {
        this.setAnimation(nextEntity, this.getLocomotionAnimation(nextEntity));
        newEntities.set(id, nextEntity);
        continue;
      }

      if (
        !animData.loop
        && next.current === 'parry-success'
        && next.frameIndex === animData.frames.length - 1
        && (nextEntity.combat?.counterWindowFrames ?? 0) <= 0
      ) {
        this.setAnimation(nextEntity, this.getLocomotionAnimation(nextEntity));
        newEntities.set(id, nextEntity);
        continue;
      }

      // 4. 推进帧
      if (next.frameTime >= frameData.duration) {
        next.frameTime -= frameData.duration;
        next.frameIndex++;
        if (next.frameIndex >= animData.frames.length) {
          if (animData.loop) {
            next.frameIndex = 0;
            next.eventsFired.clear();
            next.hitTargets.clear();
          } else if ((next.current === 'hurt' || next.current === 'parry-fail')
            && nextEntity.combat
            && (nextEntity.combat.hitstunFrames > 0 || (next.current === 'parry-fail' && (nextEntity.combat.parryFailFrames ?? 0) > 0))) {
            next.frameIndex = animData.frames.length - 1;
            next.frameTime = 0;
          } else if (next.current === 'parry-success' && (nextEntity.combat?.counterWindowFrames ?? 0) > 0) {
            next.frameIndex = animData.frames.length - 1;
            next.frameTime = 0;
          } else {
            this.setAnimation(nextEntity, this.getLocomotionAnimation(nextEntity));
          }
        }
      }

      newEntities.set(id, nextEntity);
    }

    for (const [id, entity] of this.state.entities) {
      if (!newEntities.has(id)) newEntities.set(id, entity);
    }
    this.state.entities = newEntities;
  }

  private dispatchPendingFrameEvents(entity: Entity): Entity {
    const animData = this.animTable[entity.anim.current];
    const frameData = animData?.frames[entity.anim.frameIndex];
    if (!animData || !frameData) return entity;

    let nextEntity = entity;
    for (const [index, event] of frameData.events.entries()) {
      const eventId = `${entity.anim.current}-${entity.anim.frameIndex}-${index}-${event.type}-${JSON.stringify(event.data)}`;
      if (entity.anim.eventsFired.has(eventId)) continue;
      entity.anim.eventsFired.add(eventId);
      nextEntity = this.dispatchFrameEvent(entity.id, event, nextEntity) ?? nextEntity;
    }
    const globalEvents = animData.events[entity.anim.frameIndex.toString()];
    if (globalEvents) {
      for (const [index, event] of globalEvents.entries()) {
        const eventId = `${entity.anim.current}-global-${entity.anim.frameIndex}-${index}-${event.type}-${JSON.stringify(event.data)}`;
        if (entity.anim.eventsFired.has(eventId)) continue;
        entity.anim.eventsFired.add(eventId);
        nextEntity = this.dispatchFrameEvent(entity.id, event, nextEntity) ?? nextEntity;
      }
    }
    return nextEntity;
  }

  /** 分发帧事件到音频/震动/自定义处理 */
  private dispatchFrameEvent(entityId: string, event: import('../types').FrameEvent, entity: Entity): Entity | null {
    switch (event.type) {
      case 'sfx':
        this.audio.playSfx?.(event.data.name as string, event.data.volume as number ?? 1);
        break;
      case 'shake':
        this.screenShakes.push(triggerScreenShake(
          event.data.intensity as number ?? 3,
          event.data.duration as number ?? 6
        ));
        break;
      case 'vfx':
        this.onCustomAction?.({ type: 'vfx', entityId, ...event.data });
        break;
      case 'spawn':
        if (event.data.projectile) {
          const config = event.data.projectile as {
            hitbox: Hitbox;
            velocity: Vec2;
            lifetime?: number;
            gravity?: Vec2;
            despawnOnHit?: boolean;
            followFacing?: boolean;
          };
          const facing = entity.facing;
          const velocity = config.followFacing === false
            ? config.velocity
            : { x: config.velocity.x * facing, y: config.velocity.y };
          this.spawnProjectile(entityId, config.hitbox, velocity, config);
        } else {
          this.pendingSpawns.push({ spawnPointId: event.data.entityId, offset: event.data.offset });
        }
        break;
      case 'cancel-window':
        break;
      case 'invinc-start':
      case 'invinc-end':
        if (!entity.combat) return null;
        return {
          ...entity,
          combat: { ...entity.combat, invincFrames: event.type === 'invinc-start' ? 30 : 0 },
        };
      case 'state-change':
        this.onCustomAction?.({ type: 'state-change', entityId, ...event.data });
        break;
    }
    return null;
  }
  
  /** 生命周期 */
  private updateLifecycle(): void {
    const newEntities = new Map(this.state.entities);
    const newlyDead: Entity[] = [];

    for (const [id, entity] of this.state.entities) {
      if (!entity.active) continue;
      const current = newEntities.get(id) ?? entity;
      if (!current.combat) continue;

      const combat = tickStatusEffects(current.combat, 1);
      if (combat.invincFrames > 0) combat.invincFrames--;
      if (combat.armorFrames > 0) combat.armorFrames--;
      if (combat.hitstunFrames > 0) combat.hitstunFrames--;
      if (combat.hitstopFrames > 0) combat.hitstopFrames--;
      if (combat.guardStunFrames > 0) combat.guardStunFrames--;
      if ((combat.parryWindowFrames ?? 0) > 0) combat.parryWindowFrames = combat.parryWindowFrames! - 1;
      if (combat.guarding && combat.guardStunFrames <= 0 && combat.guard > 0) {
        combat.guard = Math.max(0, combat.guard - 0.25);
      } else if (current.anim.current !== 'parry-fail') {
        combat.guard = Math.min(combat.maxGuard, combat.guard + 0.5);
      }
      if (combat.guard <= 0) combat.guarding = false;
      combat.cooldowns = Object.fromEntries(
        Object.entries(combat.cooldowns as Record<string, number>).map(([name, remaining]) => [name, Math.max(0, remaining - 1)])
      );
      current.data.blocking = combat.guarding;
      if (combat.knockdown && current.physics.grounded) {
        combat.knockdown = false;
        combat.airborne = false;
      }

      const killed = combat.hp <= 0 || current.physics.data?.outOfBounds === true;
      const deadEntity = { ...current, combat, active: !killed };
      newEntities.set(id, deadEntity);
      if (killed) {
        newlyDead.push(deadEntity);
        if (current.type === 'player') this.state.stats.deaths++;
        if (current.type === 'enemy' && current.combat.lastHitBy === 'player') this.state.stats.kills++;
      }
    }

    this.state.entities = newEntities;
    for (const entity of newlyDead) {
      const rewardId = entity.data.rewardId;
      const reward = entity.type === 'enemy' && typeof rewardId === 'string'
        ? this.rpg.config.rewards[rewardId]
        : undefined;
      this.claimDeathReward(entity.id, reward);
    }
  }
  
  /** 触发器 */
  private updateTriggers(inputs: InputFrame): void {
    const world = {
      entities: this.state.entities,
      flags: this.state.flags,
      frame: this.state.frame,
      input: inputs,
      spawnPoints: new Map(this.state.level.spawnPoints.map(s => [s.id, s])),
      pendingSpawns: this.pendingSpawns,
      audio: this.audio,
      cameraShake: null as { intensity: number; duration: number } | null,
      onCustomAction: this.onCustomAction,
      pendingDialogue: '',
    };

    this.triggerStates = processTriggers(
      new Map(this.state.level.triggers.map(t => [t.id, t])),
      this.triggerStates,
      this.state.entities,
      world
    );
    if (world.cameraShake) {
      this.cameraShake = world.cameraShake;
      this.screenShakes.push(triggerScreenShake(world.cameraShake.intensity, world.cameraShake.duration));
    }
    if (world.pendingDialogue) this.pendingDialogue = world.pendingDialogue;
  }

  private processPendingSpawns(): void {
    const spawnPoints = new Map(this.state.level.spawnPoints.map(spawn => [spawn.id, spawn]));
    for (const pending of this.pendingSpawns) {
      const spawn = spawnPoints.get(pending.spawnPointId);
      if (!spawn || spawn.type !== 'enemy' || !spawn.enemyId || !this.spawnConditionsMet(spawn)) continue;
      const offset = pending.offset ?? { x: 0, y: 0 };
      const enemy = this.createEnemy(spawn.enemyId, { x: spawn.pos.x + offset.x, y: spawn.pos.y + offset.y }, this.nextEntityId++);
      this.state.entities.set(enemy.id, enemy);
    }
    this.pendingSpawns = [];
  }

  private spawnConditionsMet(
    spawn: LevelConfig['spawnPoints'][number],
    flags: Map<string, boolean> = this.state.flags,
    inventory: Map<string, number> = this.state.inventory,
    level: LevelConfig = this.state.level
  ): boolean {
    return (spawn.conditions ?? []).every(condition => {
      if (condition.type === 'flag') return flags.get(condition.flag) === condition.value;
      if (condition.type === 'item') return (inventory.get(condition.itemId) ?? 0) >= condition.count;
      const levelId = Number(level.id);
      return levelId >= condition.min && levelId <= condition.max;
    });
  }
  
  /** 世界逻辑 */
  private updateWorld(): void {
    // 相机边界钳制在 level.cameraBounds
  }
  
  /** 相机跟随（支持伪 3D 深度层视差插值） */
  private updateCamera(): void {
    const player = this.state.entities.get('player');
    if (!player) return;
    
    // 基础目标位置
    let targetX = player.physics.pos.x;
    let targetY = player.physics.pos.y;
    
    // 伪 3D：根据玩家所在深度层计算视差偏移
    if (player.depth && this.state.level.depthLayers && this.state.level.depthLayers.length > 0) {
      const layer = this.state.level.depthLayers[player.depth.layer];
      if (layer?.enabled) {
        targetX = player.physics.pos.x * layer.parallax + (layer.offset?.x ?? 0);
        targetY = player.physics.pos.y * layer.parallax + (layer.offset?.y ?? 0);
      }
    }
    
    // 死区
    const dz = this.state.camera.deadzone;
    if (targetX < this.state.camera.pos.x + dz.min.x) this.state.camera.target.x = targetX - dz.min.x;
    else if (targetX > this.state.camera.pos.x + dz.max.x) this.state.camera.target.x = targetX - dz.max.x;
    else this.state.camera.target.x = this.state.camera.pos.x;
    
    if (targetY < this.state.camera.pos.y + dz.min.y) this.state.camera.target.y = targetY - dz.min.y;
    else if (targetY > this.state.camera.pos.y + dz.max.y) this.state.camera.target.y = targetY - dz.max.y;
    else this.state.camera.target.y = this.state.camera.pos.y;
    
    // 插值（支持 depthLerp）
    const lerp = this.state.level.cameraDepthLerp ?? this.state.camera.lerp;
    this.state.camera.pos.x += (this.state.camera.target.x - this.state.camera.pos.x) * lerp;
    this.state.camera.pos.y += (this.state.camera.target.y - this.state.camera.pos.y) * lerp;
    
    // 边界钳制
    const bounds = this.state.level.cameraBounds;
    this.state.camera.pos.x = Math.max(bounds.min.x, Math.min(bounds.max.x, this.state.camera.pos.x));
    this.state.camera.pos.y = Math.max(bounds.min.y, Math.min(bounds.max.y, this.state.camera.pos.y));
  }
  
  /** 渲染（W-205：可选 options 透传 lighting / litSurface；不传时与旧路径逐字节相同） */
  render(canvas: MinimalCanvas, options?: RenderOptions): void {
    if (!this.renderer) return;
    
    const shakeOffset = getShakeOffset(this.screenShakes);
    const timeScale = this.getTimeScale();
    const lighting = options?.lighting;
    const litSurface = options?.litSurface;
    
    const context: RenderContext = {
      canvas,
      ctx: canvas.getContext('2d')!,
      camera: this.state.camera,
      frame: this.state.frame,
      shakeOffset,
      timeScale,
      debug: false,
      ...(lighting !== undefined ? { lighting } : {}),
      ...(litSurface !== undefined ? { litSurface } : {}),
    };
    
    this.renderer.render(context, this.state.entities, this.state.level);
  }
  
  /** 获取当前时间缩放 */
  getTimeScale(): number {
    return getTimeScale(this.hitPause);
  }
  
  /** 获取空输入帧 */
  private getEmptyInput(): InputFrame {
    return {
      frame: this.state.frame,
      buttons: {} as any,
      stick: { x: 0, y: 0 },
      rawStick: { x: 0, y: 0 },
    };
  }
  
  /** 创建快照（用于回放/存档）—— 深拷贝，避免后续 update 污染快照 */
  createSnapshot(): DeterministicSnapshot {
    if (checksumOf(this.state.rpg) !== checksumOf(this.rpg.state)) throw new Error('Engine RPG state mismatch');
    const snapshot: Omit<DeterministicSnapshot, 'checksum'> = {
      version: NOV_ENGINE_VERSION,
      frame: this.state.frame,
      seed: this.state.seed,
      rngState: this.state.rngState,
      entities: Array.from(this.state.entities.values()).map(serializeSnapshotEntity),
      level: structuredClone(this.state.level),
      camera: structuredClone(this.state.camera),
      flags: Array.from(this.state.flags.entries()),
      inventory: Array.from(this.state.inventory.entries()),
      timeScale: this.state.timeScale,
      engineTimeScale: this.timeScale,
      stats: structuredClone(this.state.stats),
      triggerStates: serializeTriggerStates(this.triggerStates),
      pendingSpawns: structuredClone(this.pendingSpawns),
      pendingDialogue: this.pendingDialogue,
      cameraShake: structuredClone(this.cameraShake),
      hitPause: this.hitPause ? structuredClone(this.hitPause) : null,
      screenShakes: structuredClone(this.screenShakes),
      accumulator: this.accumulator,
      nextEntityId: this.nextEntityId,
      injectedInput: this.injectedInput ? structuredClone(this.injectedInput) : null,
      aigameInput: this.aigameInput ? structuredClone(this.aigameInput) : null,
      aigameControl: this.aigameContract.captureControl(),
      pendingFightMoves: Array.from(this.pendingFightMoves.entries()),
      rpg: this.rpg.createSnapshot(),
    };
    return { ...snapshot, checksum: checksumOf(snapshot) };
  }

  validateSnapshot(snapshot: DeterministicSnapshot): void {
    if (!snapshot || snapshot.version !== NOV_ENGINE_VERSION || !Array.isArray(snapshot.entities) || !snapshot.rpg || !isAIGameControlSnapshot(snapshot.aigameControl)) {
      const recordedVersion = snapshot && typeof snapshot === 'object' && 'version' in snapshot
        ? (snapshot as { version?: unknown }).version
        : undefined;
      const hasReadableVersion = (typeof recordedVersion === 'string' && recordedVersion.length > 0) || typeof recordedVersion === 'number';
      const message = hasReadableVersion && String(recordedVersion) !== NOV_ENGINE_VERSION
        ? `Invalid November snapshot（记录版本 ${String(recordedVersion)}／当前引擎版本 ${NOV_ENGINE_VERSION}）`
        : 'Invalid November snapshot';
      throw novemberError(message, 'snapshot-invalid');
    }
    const rpg = RpgProfile.fromSnapshot(snapshot.rpg);
    const player = snapshot.entities.find(entity => entity?.id === 'player');
    if (!player) throw new Error('Snapshot is missing its player');
    if (player.combat) {
      const stats = rpg.derivedStats;
      if (player.combat.maxHp !== stats.maxHp
        || player.combat.maxMp !== stats.maxMp
        || player.combat.attack !== stats.attack
        || player.combat.defense !== stats.defense
        || player.combat.moveSpeedMultiplier !== stats.moveSpeed) {
        throw novemberError('Snapshot player RPG stats are inconsistent', 'snapshot-rpg-stats-inconsistent');
      }
      const weaponId = rpg.state.equipment.weapon;
      const expectedWeapon = weaponId ? rpg.config.items[weaponId]?.weapon : undefined;
      const markedWeaponId = typeof player.data.rpgWeaponItemId === 'string' ? player.data.rpgWeaponItemId : null;
      const expectedMarker = weaponId && expectedWeapon ? weaponId : null;
      if (markedWeaponId !== expectedMarker) throw new Error('Snapshot player RPG weapon is inconsistent');
      if (expectedWeapon && (!player.weapon || checksumOf(player.weapon.definition) !== checksumOf(expectedWeapon))) {
        throw novemberError('Snapshot player RPG weapon definition is inconsistent', 'snapshot-rpg-weapon-definition-inconsistent');
      }
    }
    const { checksum, ...payload } = snapshot;
    if (checksumOf(payload) !== checksum) throw novemberError('Snapshot checksum mismatch', 'snapshot-checksum-mismatch');
  }

  /** 从快照恢复 */
  restoreSnapshot(snapshot: DeterministicSnapshot): void {
    this.validateSnapshot(snapshot);
    const restored = structuredClone(snapshot);
    this.rpg = RpgProfile.fromSnapshot(restored.rpg);
    this.initialSeed = restored.seed;
    this.state.frame = restored.frame;
    this.state.seed = restored.seed;
    this.state.rngState = restored.rngState;
    this.rng.setState(restored.rngState);
    this.state.entities = new Map(restored.entities.map(e => [e.id, deserializeSnapshotEntity(e)]));
    this.state.rpg = this.rpg.state;
    this.state.level = restored.level;
    this.collisionGrid = createCollisionGrid(restored.level.staticColliders, restored.level.cameraBounds);
    this.state.camera = restored.camera;
    this.state.flags = new Map(restored.flags);
    this.state.inventory = new Map(restored.inventory);
    this.paused = false;
    this.state.paused = false;
    this.state.timeScale = restored.timeScale;
    this.timeScale = restored.engineTimeScale;
    this.state.stats = restored.stats;
    this.triggerStates = deserializeTriggerStates(restored.triggerStates);
    this.pendingSpawns = restored.pendingSpawns;
    this.pendingDialogue = restored.pendingDialogue;
    this.cameraShake = restored.cameraShake;
    this.hitPause = restored.hitPause;
    this.screenShakes = restored.screenShakes;
    this.accumulator = restored.accumulator;
    this.nextEntityId = restored.nextEntityId;
    this.injectedInput = restored.injectedInput;
    this.aigameInput = restored.aigameInput ? structuredClone(restored.aigameInput) : null;
    this.aigameContract.restoreControl(restored.aigameControl);
    this.pendingFightMoves = new Map(restored.pendingFightMoves);
    this.syncPlayerStats();
    this.recordingReplay = false;
    this.recordedInputs = [];
    this.recordedAIGameInputs = [];
    this.recordedAIGameControls = [];
    this.replayChecksums = [];
    this.recordedRpgOperations = [];
    this.recordedRpgOperationChecksums = [];
    this.recordedAccumulators = [];
    this.replayControls = [];
    this.recordedHitPauseTicks = [];
    this.pendingHitPauseTicks = 0;
    this.replayInitialSnapshot = null;
    // 导航网格是 state.level 的纯函数派生：恢复后置 null，下次用到时懒重建
    this.navGrid = null;
    // W-184：lastMotion / pending 是运行时观测，不随快照恢复；清空避免跨时间线残留。
    this.lastMotions.clear();
    this.pendingMotions.clear();
  }

  computeChecksum(): number {
    const { paused: _driverPaused, ...deterministicState } = this.state;
    return checksumOf({
      state: deterministicState,
      rngState: this.rng.getState(),
      triggerStates: this.triggerStates,
      pendingSpawns: this.pendingSpawns,
      pendingDialogue: this.pendingDialogue,
      cameraShake: this.cameraShake,
      hitPause: this.hitPause,
      screenShakes: this.screenShakes,
      timeScale: this.timeScale,
      nextEntityId: this.nextEntityId,
      accumulator: this.accumulator,
      injectedInput: this.injectedInput,
      aigameInput: this.aigameInput,
      aigameControl: this.aigameContract.captureControl(),
      pendingFightMoves: this.pendingFightMoves,
    });
  }

  startReplayRecording(): void {
    this.recordedInputs = [];
    this.recordedAIGameInputs = [];
    this.recordedAIGameControls = [];
    this.replayChecksums = [this.computeChecksum()];
    this.recordedRpgOperations = [];
    this.recordedRpgOperationChecksums = [];
    this.recordedAccumulators = [];
    this.replayControls = [];
    this.recordedHitPauseTicks = [];
    this.pendingHitPauseTicks = 0;
    this.recordingReplay = true;
    this.replayInitialSnapshot = this.createSnapshot();
  }

  private recordControl(control: ReplayControl): void {
    if (this.recordingReplay) this.replayControls.push(control);
  }

  stopRecording(): EnsoReplay {
    this.recordingReplay = false;
    return this.exportReplay();
  }

  /** 导出回放数据 */
  exportReplay(): EnsoReplay {
    // W-143/D-028：内层 ReplayData 默认带完整性两字段（共享层一套实现，三引擎算法同一）
    const payload: ReplayData = attachReplayIntegrity(structuredClone({
      seed: this.state.seed,
      levelId: String(this.state.level.id),
      initialSnapshot: this.replayInitialSnapshot ?? this.createSnapshot(),
      inputs: this.recordedInputs,
      aigameInputs: this.recordedAIGameInputs,
      aigameControls: this.recordedAIGameControls,
      finalAigameInput: this.aigameInput ? structuredClone(this.aigameInput) : null,
      finalAigameControl: this.aigameContract.captureControl(),
      finalAigameResetBaseline: this.aigameContract.captureResetBaseline(),
      checksums: this.replayChecksums.length > 0 ? this.replayChecksums : [this.computeChecksum()],
      operations: this.recordedRpgOperations,
      operationChecksums: this.recordedRpgOperationChecksums,
      accumulators: this.recordedAccumulators,
      controls: this.replayControls,
      hitPauseTicks: this.recordedHitPauseTicks,
      trailingHitPauseTicks: this.pendingHitPauseTicks,
      accumulator: this.accumulator,
      finalChecksum: this.computeChecksum(),
      version: NOV_ENGINE_VERSION,
    }));
    // W-154/D-030：原 ReplayData 原样装进协议信封；外层整封完整性由 wrapEnsoReplay 写
    return wrapEngineReplay(payload);
  }

  /**
   * 从初始快照重放固定步输入，并逐帧校验状态。
   *
   * W-143/D-028 语义声明：replay 抛错（含完整性校验失败 ReplayIntegrityMismatchError /
   * ReplayIntegrityShapeError，或既有 checksum / 版本校验失败）后，engine 的 state 已被
   * 改写为「用输入重放到抛错点」的中间态、不可信——调用方须 reset() 后再使用。
   * 本方法不承诺抛错后自动回滚（Nov/Dec 无 baseline 可回滚；若要统一回滚另立单）。
   *
   * W-266（HB-03）：返回值统一为 `EnsoReplay`——返回本次通过校验并完成重演的信封本身
   * （与入参同一对象，外层/内层完整性均已通过），可再次作为 `replay()` 输入（可观测）；
   * 忽略返回值的旧调用完全兼容。
   */
  replay(envelope: EnsoReplay, validateChecksums = true): EnsoReplay {
    // W-154/D-030：先校信封外层与 meta/clock/seed（不可关），再解出 payload 走原有内层逻辑
    const data = unwrapEngineReplay(envelope);
    if (data.version !== NOV_ENGINE_VERSION) throw novemberError(`不支持的回放版本: ${data.version}（记录版本 ${data.version}／当前引擎版本 ${NOV_ENGINE_VERSION}）`, 'replay-version-unsupported');
    // W-266（HB-03）：适用性校验统一为 version + levelId + seed；levelId 旧 message 原样保留，仅补公共 code。
    if (data.levelId !== String(this.state.level.id)) throw annotateErrorWithCode(new Error('回放关卡不匹配'), SHARED_ERROR_CODES.REPLAY_LEVEL_OR_SEED_MISMATCH);
    if (data.seed !== this.state.seed) throw annotateErrorWithCode(new Error('回放种子不匹配'), SHARED_ERROR_CODES.REPLAY_LEVEL_OR_SEED_MISMATCH);
    if (!Array.isArray(data.operations) || !Array.isArray(data.operationChecksums)
      || data.operations.length !== data.operationChecksums.length) {
      throw annotateErrorWithCode(new Error('回放 RPG 操作序列无效'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    }
    let previousOperationTick = 0;
    for (const entry of data.operations) {
      if (!entry || entry.type !== 'rpg' || !Number.isInteger(entry.tick)
        || entry.tick < previousOperationTick || entry.tick > data.inputs.length) {
        throw annotateErrorWithCode(new Error('回放 RPG 操作顺序无效'), SHARED_ERROR_CODES.REPLAY_INVALID);
      }
      previousOperationTick = entry.tick;
    }
    if (data.checksums.length !== data.inputs.length + 1) throw annotateErrorWithCode(new Error('回放输入与校验和数量不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    if (!Array.isArray(data.aigameInputs) || data.aigameInputs.length !== data.inputs.length) throw novemberError('回放 AI 输入序列数量不匹配', 'replay-ai-input-count-mismatch');
    if (!Array.isArray(data.aigameControls) || data.aigameControls.length !== data.inputs.length
      || !data.aigameControls.every(isAIGameControlSnapshot) || !isAIGameControlSnapshot(data.finalAigameControl)) {
      throw annotateErrorWithCode(new Error('回放 AI 控制状态序列无效'), SHARED_ERROR_CODES.REPLAY_INVALID);
    }
    if (!('finalAigameResetBaseline' in data)) throw annotateErrorWithCode(new Error('回放 AI 重置基线缺失'), SHARED_ERROR_CODES.REPLAY_INVALID);
    if (data.finalAigameResetBaseline !== null) this.validateSnapshot(data.finalAigameResetBaseline);
    if (data.accumulators.length !== data.inputs.length) throw annotateErrorWithCode(new Error('回放累加器序列数量不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    if (data.accumulators.some(value => !Number.isFinite(value) || value < 0)) throw annotateErrorWithCode(new Error('回放累加器序列无效'), SHARED_ERROR_CODES.REPLAY_ACCUMULATOR_INVALID);
    if (data.hitPauseTicks.length !== data.inputs.length) throw annotateErrorWithCode(new Error('回放击中停顿计数不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    if (!Number.isFinite(data.accumulator) || data.accumulator < 0 || data.accumulator >= PHYSICS_DT) throw novemberError('回放累加器无效', 'replay-accumulator-invalid');
    if (!Number.isFinite(data.initialSnapshot.accumulator) || data.initialSnapshot.accumulator < 0 || data.initialSnapshot.accumulator >= PHYSICS_DT) {
      throw annotateErrorWithCode(new Error('回放初始累加器无效'), SHARED_ERROR_CODES.REPLAY_ACCUMULATOR_INVALID);
    }
    if (data.hitPauseTicks.some(ticks => !Number.isInteger(ticks) || ticks < 0)) throw annotateErrorWithCode(new Error('回放击中停顿计数无效'), SHARED_ERROR_CODES.REPLAY_INVALID);
    if (!Number.isInteger(data.trailingHitPauseTicks) || data.trailingHitPauseTicks < 0) throw novemberError('回放尾随击中停顿计数无效', 'replay-trailing-hitpause-invalid');

    let previousControlTick = 0;
    for (const control of data.controls) {
      if (!Number.isInteger(control.tick) || control.tick < previousControlTick || control.tick > data.inputs.length) {
        throw annotateErrorWithCode(new Error('回放控制事件顺序无效'), SHARED_ERROR_CODES.REPLAY_INVALID);
      }
      previousControlTick = control.tick;
    }
    for (let i = 0; i < data.inputs.length; i++) {
      if (data.inputs[i]!.frame !== data.initialSnapshot.frame + i) {
        throw novemberError(`回放输入帧号不连续: ${i + 1}`, 'replay-input-frame-noncontiguous');
      }
    }

    this.restoreSnapshot(data.initialSnapshot);
    if (validateChecksums && this.computeChecksum() !== data.checksums[0]) {
      throw annotateErrorWithCode(new Error(`回放初始校验失败: ${data.checksums[0]}`), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
    }

    let controlIndex = 0;
    let rpgOperationIndex = 0;
    const applyRpgOperations = (tick: number) => {
      while (rpgOperationIndex < data.operations.length && data.operations[rpgOperationIndex]!.tick === tick) {
        const entry = data.operations[rpgOperationIndex++]!;
        this.applyRpgOperation(entry.operation);
        if (validateChecksums && this.rpgOperationChecksum(entry.operation) !== data.operationChecksums[rpgOperationIndex - 1]) {
          throw novemberError('回放 RPG 操作校验失败', 'replay-rpg-operation-checksum-mismatch');
        }
      }
    };
    const applyControls = (tick: number) => {
      while (controlIndex < data.controls.length && data.controls[controlIndex]!.tick === tick) {
        const control = data.controls[controlIndex++]!;
        if (control.type === 'pause') this.setPaused(control.value);
        else if (control.type === 'timeScale') this.setTimeScale(control.value);
        else this.queueFightMove(control.entityId, control.animationName);
      }
    };
    const tickRecordedHitPause = (ticks: number) => {
      for (let i = 0; i < ticks; i++) this.hitPause = tickHitPause(this.hitPause);
    };

    for (let i = 0; i < data.inputs.length; i++) {
      tickRecordedHitPause(data.hitPauseTicks[i]!);
      applyRpgOperations(i);
      applyControls(i);
      this.injectedInput = null;
      const aiInput = data.aigameInputs[i];
      this.aigameInput = aiInput ? structuredClone(aiInput) : null;
      this.aigameContract.restoreControl(data.aigameControls[i]!);
      this.runFixedStep(structuredClone(data.inputs[i]!));
      this.accumulator = data.accumulators[i]!;
      if (validateChecksums && this.computeChecksum() !== data.checksums[i + 1]) {
        throw novemberError(`回放校验失败: 输入 ${i + 1}`, 'replay-input-checksum-mismatch');
      }
      this.consumeAIGameEdges();
    }

    tickRecordedHitPause(data.trailingHitPauseTicks);
    applyRpgOperations(data.inputs.length);
    applyControls(data.inputs.length);
    this.aigameInput = data.finalAigameInput ? structuredClone(data.finalAigameInput) : null;
    this.aigameContract.restoreControl(data.finalAigameControl);
    this.aigameContract.restoreResetBaseline(data.finalAigameResetBaseline);
    this.accumulator = data.accumulator;
    if (validateChecksums && this.computeChecksum() !== data.finalChecksum) {
      throw novemberError('回放最终校验失败', 'replay-final-checksum-mismatch');
    }

    // W-143/D-028：完整性校验放在引擎自身校验全部通过之后——见施工报告「判断 3」：
    // 放开头会抢掉引擎自己的具体错误（如『回放校验失败』『不支持的回放版本』），实测 21 条存量用例因此变红；
    // 放这里则存量错误语义不变，而「引擎自己看不出来的篡改」仍会被抓（W-142 缺口正是这类）。
    verifyReplayIntegrity(data);
    return envelope;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** 暂停/继续；暂停是驱动层状态，不进入快照与校验和。 */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.state.paused = paused;
    this.accumulator = 0;
    this.recordControl({ tick: this.recordedInputs.length, type: 'pause', value: paused });
  }

  /** 暂停中精确推进一个固定步；未暂停时不动作。 */
  stepOnce(): void {
    if (!this.paused) return;
    this.advanceOneFixedStep();
  }

  /**
   * 推进一个真实固定步（与 update/stepOnce 同一条 runFixedStep 路径）。
   * 返回是否真的进入了 fixedStep；命中停顿只走停顿 tick，返回 false。
   */
  private advanceOneFixedStep(): boolean {
    this.accumulator = 0;
    this.inputManager?.sample();
    const injected = this.injectedInput;
    const baseInputs = injected
      ?? (this.inputManager ? this.inputManager.getCurrentFrame() : this.getEmptyInput());
    const inputs = this.aigameInput
      ? mergeAIGameInput(this.aigameInput, baseInputs, this.state.frame)
      : baseInputs;
    if (injected) this.injectedInput = null;
    if (this.hitPause) {
      this.hitPause = tickHitPause(this.hitPause);
      if (this.recordingReplay) this.pendingHitPauseTicks++;
      return false;
    }
    const frameInputs = { ...inputs, frame: this.state.frame };
    if (this.recordingReplay) {
      this.recordedHitPauseTicks.push(this.pendingHitPauseTicks);
      this.pendingHitPauseTicks = 0;
      this.recordedInputs.push(structuredClone(frameInputs));
      this.recordedAIGameInputs.push(this.aigameInput ? structuredClone(this.aigameInput) : null);
      this.recordedAIGameControls.push(this.aigameContract.captureControl());
    }
    this.runFixedStep(frameInputs);
    this.consumeAIGameEdges();
    if (!injected) this.inputManager?.consume();
    return true;
  }

  /** 设置时间缩放 */
  setTimeScale(scale: number): void {
    if (!Number.isFinite(scale) || scale < 0) throw new Error('timeScale 必须是非负有限数');
    if (this.timeScale === scale) return;
    this.timeScale = scale;
    this.recordControl({ tick: this.recordedInputs.length, type: 'timeScale', value: scale });
  }
}
