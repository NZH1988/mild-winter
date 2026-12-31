/** December 引擎核心：确定性固定步、实体、战斗、触发器与回放 */

import type {
  AnimationClip, BossPhaseOptions, CombatState, DeterministicSnapshot, EngineConfig, GameEventHooks,
  FrameEvent, GameState, Hitbox, InputFrame, IsoEntity, IsoLevelConfig,
  IsoPhysicsBody, LevelTriggerAction, LootEntity, LootSpawnOptions, LootStateOptions, ReplayData, ReplayOperation, SkillDefinition, Vec3, WeaponDefinition, WeaponState, AIGameControlState,
} from '../types.js';
import { createWeaponState, DEC_ENGINE_VERSION, DEFAULT_FILTER, ENEMY_FILTER, PHYSICS_DT, PLAYER_FILTER, PROJECTILE_FILTER, worldToScreen } from '../types.js';
import { attachReplayIntegrity, verifyReplayIntegrity } from '@mildwinter/shared/canonicalize';
import type { EnsoReplay } from '@mildwinter/enso';
import { unwrapEngineReplay, wrapEngineReplay } from '../replay-envelope.js';
import { createPRNG } from '../prng.js';
import { collideBodyVsTiles, createCharacterMotion, integrate, resolveEntityEntity, type CharacterMotion } from '../physics/index.js';
import { ANIMATION_PRESETS, emptyAnimState, playClip, stepAnimation, updateFacing8 } from '../animation/index.js';
import { castWeaponHitscan, projectileAttack, resolveCombat, tickCombatStates, updateProjectiles, type AreaAttack, type CombatAttack } from '../combat/index.js';
import { createBlackboard, updateAI, resolveBossPhaseConfig, syncBossPhases } from '../ai/index.js';
import { decideTriggers, pointInside } from '../level/index.js';
import { emptyInput, mergeInputs } from '../input/index.js';
import { createLootState, validateLootState } from '../loot.js';
import { createGoldParticleEvent, createLevelUpParticleEvent } from '../particles.js';
import { createControlStateBook, validateAIGameControlState, type ControlStateBook } from '../control-state.js';
import { RpgProfile, resolveRpgConfig, type DeathReward, type DeathRewardResult, type DecemberRpgProfileAccess, type EquipmentSlot, type ItemDefinition, type RpgAttribute, type RpgConfig, type RpgConfigOptions, type RpgOperation, type RpgResult, type XpGainResult } from '../rpg.js';
// W-136（D-026 三）：归一化收成 shared 一份，四套实现统一指向这里。
import { canonicalize as sharedCanonicalize, checksumOf as sharedChecksumOf } from '@mildwinter/shared/canonicalize';
import { decemberError } from '../errors.js';
import { annotateErrorWithCode, SHARED_ERROR_CODES } from '@mildwinter/shared/errors';

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  fixedDt: PHYSICS_DT,
  maxSubSteps: 8,
  gravity: 980,
  terminalVelocity: 720,
  moveSpeed: 180,
  acceleration: 1400,
  jumpSpeed: 360,
  coyoteFrames: 6,
  jumpBufferFrames: 6,
};

const DIR8: ReadonlyArray<readonly [number, number]> = [[0, -1], [Math.SQRT1_2, -Math.SQRT1_2], [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2], [-1, 0], [-Math.SQRT1_2, -Math.SQRT1_2]];

const DASH_INVULNERABILITY_FRAMES = 12;

/**
 * W-226（N-2）：accumulator 边界归一化容差 = fixedDt × 1e-9。
 *
 * 只吸附浮点运算在「整步边界」附近留下的尾差（≈ 1e-17 秒量级），
 * 远小于任何真实子步相位（例如半步 = fixedDt/2），因此不会抹平不同逻辑相位。
 */
const PHASE_EPSILON_RATIO = 1e-9;

function phaseTolerance(fixedDt: number): number {
  return fixedDt * PHASE_EPSILON_RATIO;
}

/** 边界归一化：仅把落在 0 或一个整步边界容差内的值吸附到 0 / fixedDt；真实相位原样返回。 */
function normalizePhase(accumulator: number, fixedDt: number): number {
  const tolerance = phaseTolerance(fixedDt);
  if (accumulator <= tolerance) return 0;
  if (Math.abs(accumulator - fixedDt) <= tolerance) return fixedDt;
  return accumulator;
}

/** 溢出后余量归一：夹到 [0, fixedDt)，把整步边界噪声归零而不是留成「差一点的一整步」。 */
function normalizeRemainder(remainder: number, fixedDt: number): number {
  if (!Number.isFinite(remainder)) return 0;
  const tolerance = phaseTolerance(fixedDt);
  if (remainder <= tolerance || fixedDt - remainder <= tolerance) return 0;
  return remainder;
}

export function createCombatState(maxHp = 100, maxGuard = 50, maxMp = 100): CombatState {
  return {
    hp: maxHp, maxHp, guard: maxGuard, maxGuard, mp: maxMp, maxMp,
    cooldowns: {}, stunTimer: 0, hitPauseTimer: 0, invulnTimer: 0,
    guarding: false, guardStunTimer: 0, attackBonus: 0, defense: 0, moveSpeedMultiplier: 1,
    comboCount: 0, critChance: 0, lifestealPercent: 0, statusEffects: [],
  };
}

export function createPhysicsBody(overrides: Partial<IsoPhysicsBody> = {}): IsoPhysicsBody {
  const pos = overrides.pos ? { ...overrides.pos } : { x: 0, y: 0, z: 0 };
  const mass = overrides.mass ?? (overrides.invMass === undefined ? 1 : overrides.invMass > 0 ? 1 / overrides.invMass : 0);
  const invMass = mass > 0 ? 1 / mass : 0;
  const body: IsoPhysicsBody = {
    pos, prevPos: { ...pos }, vel: { x: 0, y: 0, z: 0 },
    aabb: { min: { x: -12, y: -12, z: 0 }, max: { x: 12, y: 12, z: 32 } },
    grounded: false, wasGrounded: false, coyoteFrames: 0, jumpBufferFrames: 0,
    mass: 1, invMass: 1, friction: 0.85, restitution: 0.05,
    moveInput: { x: 0, y: 0 }, jumpPressed: false,
    collisionFilter: { ...DEFAULT_FILTER }, ...overrides,
  };
  body.mass = mass;
  body.invMass = invMass;
  return body;
}

export function createEntity(id: number, overrides: Partial<IsoEntity> = {}): IsoEntity {
  const pos = overrides.pos ? { ...overrides.pos } : { x: 0, y: 0, z: 0 };
  const anim = overrides.anim ? { ...overrides.anim, eventsFired: [...overrides.anim.eventsFired], hitTargets: [...overrides.anim.hitTargets] } : emptyAnimState();
  return {
    type: 'prop', depth: { layer: 1, offset: 0, transitionFrames: 0 },
    facing: 1, facing8: 0, meta: {}, hurtboxes: [], team: 0, friendlyFire: false,
    tags: [], active: true, zIndex: 0, ...overrides,
    id, pos, animState: anim.currentClip, animFrame: anim.frame, anim,
  };
}

function entityFromSpawn(spawn: IsoLevelConfig['spawnPoints'][number], id: number): IsoEntity {
  if (spawn.type === 'loot') {
    const loot = createLootState(spawn.loot ?? { kind: 'gold', quantity: 1 }, ((id * 0.61803398875) % 1) * Math.PI * 2);
    return createEntity(id, {
      type: 'loot', pos: { ...spawn.pos }, loot, spriteKey: `loot-${loot.kind}`,
      meta: { lootKind: loot.kind, lootRarity: loot.rarity }, tags: ['loot'], zIndex: 2,
    });
  }
  const type = spawn.type === 'checkpoint' ? 'prop' : spawn.type;
  const isPlayer = spawn.type === 'player';
  const isEnemy = spawn.type === 'enemy';
  const filter = isPlayer ? PLAYER_FILTER : isEnemy ? ENEMY_FILTER : DEFAULT_FILTER;
  /**
   * W-126-A（D-025 采甲）：构造点分支展开，不再给非战斗实体显式写 `combat`/`ai` 的
   * `undefined` 键——`undefined` 键会被 tagged-codec 按 W-108 口径拒收（快照一份都存不下来），
   * 且会把「键存在但 undefined」铸进 `canonicalize` 指纹（存档往返指纹漂移）。
   * 只影响「键在不在」，不影响实体行为：读取方一律按 optional 访问。
   */
  const overrides: Partial<IsoEntity> = {
    type, pos: { ...spawn.pos }, physics: createPhysicsBody({ pos: spawn.pos, collisionFilter: { ...filter } }),
    spriteKey: isPlayer ? 'player' : isEnemy ? 'enemy' : spawn.type,
    meta: isEnemy ? { aiType: 'chaser', enemyId: spawn.enemyId ?? 'enemy' } : {},
    team: isEnemy ? 1 : 0, tags: isEnemy ? ['enemy'] : spawn.type === 'checkpoint' ? ['checkpoint'] : [spawn.type],
  };
  if (isPlayer || isEnemy) {
    overrides.combat = createCombatState(isPlayer ? 100 : 50);
    overrides.hurtboxes = [{ id: 'body', offset: { x: 0, y: 0, z: 16 }, size: { x: 24, y: 24, z: 32 }, invulnerable: false, armor: 0, properties: ['body'] }];
  }
  if (isEnemy) {
    overrides.ai = { patrolPoints: [], patrolIndex: 0, aggroRange: 240, attackRange: 42, fleeThreshold: 0.25, timers: {} };
  }
  return createEntity(id, overrides);
}

function clampCameraToBounds(camera: { x: number; y: number }, bounds: IsoLevelConfig['cameraBounds']): { x: number; y: number } {
  if (!bounds) return camera;
  const corners = [
    worldToScreen({ x: bounds.min.x, y: bounds.min.y, z: 0 }),
    worldToScreen({ x: bounds.max.x, y: bounds.min.y, z: 0 }),
    worldToScreen({ x: bounds.min.x, y: bounds.max.y, z: 0 }),
    worldToScreen({ x: bounds.max.x, y: bounds.max.y, z: 0 }),
  ];
  const minX = Math.min(...corners.map(point => point.x));
  const maxX = Math.max(...corners.map(point => point.x));
  const minY = Math.min(...corners.map(point => point.y));
  const maxY = Math.max(...corners.map(point => point.y));
  return { x: Math.max(minX, Math.min(maxX, camera.x)), y: Math.max(minY, Math.min(maxY, camera.y)) };
}

export function createInitialState(level: IsoLevelConfig, rngSeed = 1, rpg?: GameState['rpg']): GameState {
  const clonedLevel = structuredClone(level);
  const rpgState = rpg ?? new RpgProfile(resolveRpgConfig()).state;
  const playerSpawn = clonedLevel.spawnPoints.find(point => point.type === 'player') ?? clonedLevel.spawnPoints[0];
  const fallback = { id: 'player', pos: { x: clonedLevel.width * clonedLevel.tileSize / 2, y: clonedLevel.height * clonedLevel.tileSize / 2, z: 0 }, type: 'player' as const };
  const entities: IsoEntity[] = [];
  let nextId = 1;
  if (playerSpawn) entities.push(entityFromSpawn(playerSpawn, nextId++));
  else entities.push(entityFromSpawn(fallback, nextId++));
  for (const spawn of clonedLevel.spawnPoints) {
    if (spawn.type === 'player' || spawn.type === 'checkpoint') continue;
    if (spawn.conditions?.some(condition => condition.type === 'flag')) continue;
    entities.push(entityFromSpawn(spawn, nextId++));
  }
  const rng = createPRNG(rngSeed);
  const player = entities.find(entity => entity.id === 1);
  const cameraTarget = player ? worldToScreen(player.pos) : { x: 0, y: 0 };
  const camera = clampCameraToBounds(cameraTarget, clonedLevel.cameraBounds);
  return {
    levelId: clonedLevel.id, status: 'playing', time: 0, frame: 0, timeLimit: clonedLevel.timeLimit ?? 0,
    entities, playerId: 1, camera, cameraTarget, cameraLerp: 0.15,
    rngSeed, rngState: rng.getState(), level: clonedLevel, nextEntityId: nextId,
    accumulator: 0, timeScale: 1, flags: {}, stats: { deaths: 0, kills: 0, damageDealt: 0, damageTaken: 0, itemsCollected: 0 },
    rpg: rpgState,
    triggerStates: Object.fromEntries((clonedLevel.triggers ?? []).map(trigger => [trigger.id, { inside: false, fired: false, cooldown: 0 }])),
    hitPause: null, screenShakes: [],
  };
}

/**
 * W-136（D-026 三）：归一化收成 shared 一份。
 *
 * 本文件原先自带 `canonicalize` + `checksumOf`，即工单 §〇 表里的**第 3 套**：
 * 非有限数 / undefined 有显式标记（✅），但**没有 Set / Map 分支**——容器会落进
 * `value && typeof value === 'object'` 分支，`Object.keys(set)` 得 `[]`，塌成 `{}` 丢数据。
 *
 * 【相对旧实现的变化】新增 Set → `['set', ...]`、Map → `['map', ...]`、bigint → `['bigint', ...]`
 * （后两者旧实现落到 `return value` 后 `JSON.stringify` 抛异常）。
 * 其余分支逐字不变；**只要状态里没有 Set / Map / bigint，December 即时制 checksum 不变**。
 *
 * 【同包不一致已消除】合并前同一 december 包里，即时制（本处，能区分坏值）与回合制
 * （`turn-battle.ts` 的 `stableSerialize`，对坏值瞎）行为不同；本单两处同指 shared 后一致。
 */
function canonicalize(value: unknown): unknown {
  return sharedCanonicalize(value);
}

/** W-139 测试出口（仅测试用，非公开 API）：让契约用例能把任意值喂进本引擎的归一化实现。 */
export const __canonicalizeForTest = canonicalize;

function checksumOf(value: unknown): number {
  return sharedChecksumOf(value);
}

function validEngineConfig(config: EngineConfig): boolean {
  return Number.isFinite(config.fixedDt) && config.fixedDt > 0 &&
    Number.isInteger(config.maxSubSteps) && config.maxSubSteps > 0 &&
    ['gravity', 'terminalVelocity', 'moveSpeed', 'acceleration', 'jumpSpeed'].every(key => Number.isFinite(config[key as keyof EngineConfig]) as boolean) &&
    Number.isInteger(config.coyoteFrames) && config.coyoteFrames >= 0 &&
    Number.isInteger(config.jumpBufferFrames) && config.jumpBufferFrames >= 0;
}

/**
 * W-270（阶段十七 HB-13）：构造期时钟配置早爆校验——只认 `fixedDt` 有限正数、`maxSubSteps` 正整数。
 * 在合并默认值之后、创建任何运行态之前调用；非法配置不会留下半初始化实例。
 */
function assertValidEngineConfig(config: Pick<EngineConfig, 'fixedDt' | 'maxSubSteps'>): void {
  if (!Number.isFinite(config.fixedDt) || config.fixedDt <= 0) {
    throw new RangeError(`fixedDt 必须是有限正数，收到 ${String(config.fixedDt)}`);
  }
  if (!Number.isInteger(config.maxSubSteps) || config.maxSubSteps <= 0) {
    throw new RangeError(`maxSubSteps 必须是正整数，收到 ${String(config.maxSubSteps)}`);
  }
}

function validAnimationClips(clips: Record<string, AnimationClip>): boolean {
  return !!clips && typeof clips === 'object' && Object.values(clips).every(clip =>
    Number.isInteger(clip.frames) && clip.frames > 0 && Number.isFinite(clip.fps) && clip.fps > 0 && Array.isArray(clip.events));
}

function finiteVec3(value: Vec3 | undefined): boolean {
  return !!value && [value.x, value.y, value.z].every(Number.isFinite);
}

function validWeaponState(weapon: WeaponState | undefined): boolean {
  if (!weapon) return true;
  const definition = weapon.definition;
  return !!definition && typeof definition.id === 'string' && definition.id.length > 0
    && finiteVec3(definition.knockback) && Array.isArray(definition.flags)
    && [definition.damage, definition.range].every(value => Number.isFinite(value) && value >= 0)
    && definition.range > 0
    && [definition.fireInterval, definition.magazineSize, definition.reserveAmmo, definition.reloadFrames, definition.hitPause, definition.hitStun, definition.guardStun]
      .every(value => Number.isSafeInteger(value) && value >= 0)
    && definition.fireInterval > 0 && definition.magazineSize > 0 && definition.reloadFrames > 0
    && Number.isSafeInteger(weapon.ammo) && weapon.ammo >= 0 && weapon.ammo <= definition.magazineSize
    && Number.isSafeInteger(weapon.reserveAmmo) && weapon.reserveAmmo >= 0
    && [weapon.cooldownFrames, weapon.reloadFramesRemaining, weapon.shotsFired].every(value => Number.isSafeInteger(value) && value >= 0);
}

function validCombatState(combat: CombatState | undefined): boolean {
  if (!combat) return true;
  return [combat.hp, combat.maxHp, combat.guard, combat.maxGuard, combat.mp, combat.maxMp, combat.attackBonus, combat.defense, combat.moveSpeedMultiplier]
    .every(value => Number.isFinite(value) && value >= 0)
    && combat.maxHp > 0 && combat.hp <= combat.maxHp && combat.guard <= combat.maxGuard && combat.mp <= combat.maxMp
    && combat.moveSpeedMultiplier > 0
    && (combat.critChance === undefined || (Number.isFinite(combat.critChance) && combat.critChance >= 0 && combat.critChance <= 100))
    && (combat.lifestealPercent === undefined || (Number.isFinite(combat.lifestealPercent) && combat.lifestealPercent >= 0 && combat.lifestealPercent <= 100))
    && Array.isArray(combat.statusEffects) && !!combat.cooldowns && typeof combat.cooldowns === 'object';
}

export type GameEngineConfig = Partial<EngineConfig> & { rpg?: RpgConfigOptions };

/** 键盘/手柄与 Pointer Events 适配器共用的固定步输入接口。 */
export interface EngineInputManager {
  attach?(): void;
  detach?(): void;
  sample(timestamp: number): void | InputFrame;
  getCurrentFrame(): InputFrame;
  consume(): void;
}

export interface ProjectileSpawnOptions {
  gravity?: Vec3;
  lifetime?: number;
  despawnOnHit?: boolean;
  pierce?: number;
}

export class GameEngine {
  state: GameState;
  private config: EngineConfig;
  protected rpgConfig: RpgConfig;
  private readonly hooks: GameEventHooks;
  private readonly aigameContract: ControlStateBook;
  private inputManager: EngineInputManager | null = null;
  private paused = false;
  private injectedInput: InputFrame | null = null;
  private aigameInput: InputFrame | null = null;
  private animationClips: Record<string, AnimationClip> = structuredClone(ANIMATION_PRESETS);
  private recording = false;
  private replayInitial: DeterministicSnapshot | null = null;
  private recordedInputs: InputFrame[] = [];
  private recordedOperations: ReplayOperation[] = [];
  private recordedRpgChecksums: number[] = [];
  private recordedRpgAIGameControls: AIGameControlState[] = [];
  private recordedAIGameControls: AIGameControlState[] = [];
  private checksums: number[] = [];
  private accumulators: number[] = [];
  private pendingHitscans: Array<{ attackerId: number; direction: Vec3 }> = [];
  private simulationDepth = 0;
  /** W-239：构造时的关卡配置（克隆留档）——供 `createInitialSnapshot(seed)` 按同一配置重建干净开局。 */
  private readonly initialLevel: IsoLevelConfig;
  /** W-239：构造时解析到的 rpg 配置选项——供 `createInitialSnapshot(seed)` 按同一配置重建 rpg 初始状态。 */
  private readonly initialRpgOptions: RpgConfigOptions;

  // W-138/D-027：seed 必填（去掉原默认 1）+ 运行时校验，漏传/NaN/Infinity 抛错而非静默塌缩。
  constructor(level: IsoLevelConfig, seed: number, config: GameEngineConfig = {}, hooks: GameEventHooks = {}, rpgOptions: RpgConfigOptions = {}) {
    if (!Number.isSafeInteger(seed)) {
      throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    const { rpg: configuredRpg, ...engineConfig } = config;
    const resolvedConfig: EngineConfig = { ...DEFAULT_ENGINE_CONFIG, ...engineConfig };
    // W-270（阶段十七 HB-13）：时钟配置非法时在触碰任何实例状态之前早爆。
    assertValidEngineConfig(resolvedConfig);
    this.initialLevel = structuredClone(level);
    this.initialRpgOptions = configuredRpg ?? rpgOptions;
    this.config = resolvedConfig;
    this.hooks = hooks;
    const rpg = new RpgProfile(resolveRpgConfig(configuredRpg ?? rpgOptions));
    this.rpgConfig = rpg.config;
    this.state = createInitialState(level, seed, rpg.state);
    this.syncPlayerStats();
    this.aigameContract = createControlStateBook();
  }

  /**
   * W-239：按目标种子与构造时同一配置生成「干净开局」快照——**纯初始化口**（`01 §4.5` 不变量 3/6）。
   *
   * 直接走构造器的初始化路径（同一份构造关卡配置／配置／rpg 配置，`new GameEngine(...)` 后取
   * `createSnapshot()`），因此与「以该种子全新创建一局」的初始快照逐字段一致；换种子是真正的重建，
   * 不是只改旧快照的 `rngSeed/rngState`。
   *
   * 纯：不读写本引擎的任何运行时状态、不触发钩子（临时实例的 hooks 传空对象）；不消耗本引擎的随机源。
   * 适配器 `reset({ seed })` 取得本快照后 `restoreSnapshot(...)` 即完成重置。
   */
  createInitialSnapshot(seed: number): DeterministicSnapshot {
    if (!Number.isSafeInteger(seed)) {
      throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    const fresh = new GameEngine(structuredClone(this.initialLevel), seed, this.config, {}, this.initialRpgOptions);
    return fresh.createSnapshot();
  }

  /** 当前固定步长（秒）；W-226 A-1 供 Provider 按整数步计数换算逻辑帧。 */
  get fixedDt(): number {
    return this.config.fixedDt;
  }

  /**
   * W-270（阶段十七 HB-13）：`state.timeScale` 的唯一校验入口——非负有限数。
   * `state.timeScale` 仍随快照/回放字段原样读写；合法值（含 0）不改默认，非法值早爆且不改 state。
   */
  setTimeScale(value: number): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`timeScale 必须是非负有限数，收到 ${String(value)}`);
    }
    this.state.timeScale = value;
  }

  setAIGameInput(input: InputFrame): void {
    const next = structuredClone(input);
    if (this.aigameInput) {
      next.jump ||= this.aigameInput.jump;
      next.attack ||= this.aigameInput.attack;
      next.special ||= this.aigameInput.special;
      next.dash ||= this.aigameInput.dash;
      next.reload ||= this.aigameInput.reload;
      next.interact ||= this.aigameInput.interact;
      // W-126-A 1f（D-025 采甲）：有值才继承。`||=` 在两边都无值时会赋 undefined，
      // 赋值即建 own 键——ENSO 一帧多意图（移动+攻击）会连续两次 setAIGameInput，
      // 第二次起就把脏键写进 aigameInput，快照/回放随即被标准 codec 拒收。
      const inherited = this.aigameInput.skillId;
      if (inherited !== undefined && !next.skillId) next.skillId = inherited;
      // W-235：look 是连续轴，但一次消费即失效——未被消费的 look 与后到的边沿/持续/移动投递
      // 互不覆盖（与 jump/attack 等边沿位同口径）；消费后由 consumeAIGameEdges 删除。
      const inheritedLook = this.aigameInput.look;
      if (inheritedLook !== undefined && next.look === undefined) next.look = inheritedLook;
    }
    this.aigameInput = next;
  }

  /**
   * W-238：ENSO 适配器 `snapshot().state.input` 的只读来源——当前未消费的 AI 输入帧（拷贝）。
   *
   * 只读：返回 `structuredClone`，调用方改不动引擎内部；无未消费输入帧时为 `null`。
   * 不进 checksum（`computeChecksum` 只含 `state` + 输入簿记，口径未变）。
   */
  getAIGameInput(): InputFrame | null {
    return this.aigameInput ? structuredClone(this.aigameInput) : null;
  }

  /**
   * W-238：ENSO 适配器 `restoreControl` 重建「待消费 look」的唯一写点（一次性连续轴）。
   *
   * - `look === null`：删键（不写 `undefined`，W-126-A 口径）；无输入帧时无事可做。
   * - `look !== null`：写入 `aigameInput.look`；无输入帧时以空帧承接（下一步边界照常消费并删除）。
   * 只动 `look` 一个键：不产生边沿、不动其它键、不动输入簿记。
   */
  restoreAIGameLook(look: { x: number; y: number } | null): void {
    if (look === null) {
      if (this.aigameInput) delete this.aigameInput.look;
      return;
    }
    const value = { x: look.x, y: look.y };
    if (this.aigameInput) this.aigameInput.look = value;
    else this.aigameInput = { ...emptyInput(this.state.frame), look: value };
  }

  private consumeAIGameEdges(): void {
    if (!this.aigameInput) return;
    this.aigameInput.jump = false;
    this.aigameInput.attack = false;
    this.aigameInput.special = false;
    this.aigameInput.dash = false;
    this.aigameInput.reload = false;
    this.aigameInput.interact = false;
    // W-126-A 1b/1c（D-025 采甲）：边沿位消费用 delete 而不是 `= undefined`——
    // 赋值即建 own 键，会让 aigameInput 进快照后被 tagged-codec 按 W-108 口径拒收。
    delete this.aigameInput.skillId;
    // W-235：look 是「一次性连续轴」——在固定步边界被 applyInput 消费后归零（删键，同样不写 undefined），
    // 不随后续无关动作重放。
    delete this.aigameInput.look;
  }

  setInputManager(manager: EngineInputManager): void { this.inputManager?.detach?.(); this.inputManager = manager; manager.attach?.(); }
  injectInput(input: InputFrame): void { this.injectedInput = this.injectedInput ? mergeInputs(this.injectedInput, input) : structuredClone(input); }

  private get player(): IsoEntity | undefined {
    return this.state.entities.find(entity => entity.id === this.state.playerId);
  }

  protected createRpgProfile(): RpgProfile {
    return new RpgProfile(this.rpgConfig, this.state.rpg);
  }

  get progression(): DecemberRpgProfileAccess {
    const engine = this;
    return {
      get config() { return structuredClone(engine.createRpgProfile().config); },
      get state() { return structuredClone(engine.state.rpg); },
      get xpToNext() { return engine.createRpgProfile().xpToNext; },
      get derivedStats() { return engine.createRpgProfile().derivedStats; },
      gainXp: amount => engine.gainExperience(amount),
      spendAttribute: attribute => engine.spendAttribute(attribute),
      addItem: (itemId, quantity) => engine.grantItem(itemId, quantity),
      removeItem: (itemId, quantity) => engine.removeItem(itemId, quantity),
      buyItem: (itemId, quantity) => engine.buyItem(itemId, quantity),
      sellItem: (itemId, quantity) => engine.sellItem(itemId, quantity),
      addCurrency: amount => engine.addCurrency(amount),
      equipItem: itemId => engine.equipItem(itemId),
      unequipItem: slot => engine.unequipItem(slot),
      useItem: itemId => engine.useItem(itemId),
      claimDeathReward: (entityId, reward) => engine.claimDeathReward(entityId, reward),
      createSnapshot: () => engine.createRpgProfile().createSnapshot(),
    };
  }

  gainExperience(amount: number): XpGainResult {
    return this.runRpgOperation({ type: 'gain-xp', amount }, profile => profile.gainXp(amount));
  }

  grantItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'grant-item', itemId, quantity }, profile => profile.addItem(itemId, quantity));
  }

  removeItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'remove-item', itemId, quantity }, profile => profile.removeItem(itemId, quantity));
  }

  buyItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'buy', itemId, quantity }, profile => profile.buyItem(itemId, quantity));
  }

  sellItem(itemId: string, quantity = 1): RpgResult {
    return this.runRpgOperation({ type: 'sell', itemId, quantity }, profile => profile.sellItem(itemId, quantity));
  }

  addCurrency(amount: number): RpgResult {
    return this.runRpgOperation({ type: 'currency', amount }, profile => profile.addCurrency(amount));
  }

  equipItem(itemId: string): RpgResult {
    return this.runRpgOperation({ type: 'equip', itemId }, profile => profile.equipItem(itemId));
  }

  unequipItem(slot: EquipmentSlot): RpgResult {
    return this.runRpgOperation({ type: 'unequip', slot }, profile => profile.unequipItem(slot));
  }

  useItem(itemId: string): RpgResult {
    return this.runRpgOperation({ type: 'use', itemId }, profile => profile.useItem(itemId, this.player?.combat));
  }

  spendAttribute(attribute: RpgAttribute): RpgResult {
    return this.runRpgOperation({ type: 'spend-attribute', attribute }, profile => profile.spendAttribute(attribute));
  }

  allocateSkill(skillId: string): RpgResult {
    if (typeof skillId !== 'string' || !skillId) return { accepted: false, reason: '技能 ID 无效' };
    const operation: RpgOperation = { type: 'allocate-skill', skillId };
    if (this.recording && this.simulationDepth === 0) {
      this.recordedOperations.push({ type: 'rpg', operation: structuredClone(operation) });
    }
    const result = this.applySkillAllocation(skillId);
    if (this.recording && this.simulationDepth === 0) {
      this.recordedRpgAIGameControls.push(this.aigameContract.captureControl());
      this.recordedRpgChecksums.push(this.computeChecksum());
    }
    return result;
  }

  protected applySkillAllocation(_skillId: string): RpgResult {
    return { accepted: false, reason: '当前引擎未配置技能树' };
  }

  protected onRpgLevelUp(_levelsGained: number): void {}

  claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult {
    const id = String(entityId);
    // 修法 B（条件展开）：RpgOperation 的 death-reward 变体定义在 @mildwinter/shared，
    // 其 `reward?: DeathReward` 不带 `| undefined`，而 shared 不在本单范围内（§五），
    // 故此处只能在调用点省略键 —— 这是全单唯一的修法 B 例外，理由是类型归属不在本包。
    const operation: RpgOperation = { type: 'death-reward', entityId: id, ...(reward !== undefined ? { reward } : {}) };
    return this.runRpgOperation(operation, profile => profile.claimDeathReward(id, reward));
  }

  private runRpgOperation<T extends RpgResult>(operation: RpgOperation, apply: (profile: RpgProfile) => T): T {
    const previousLevel = this.state.rpg.level;
    if (this.recording && this.simulationDepth === 0) {
      this.recordedOperations.push({ type: 'rpg', operation: structuredClone(operation) });
    }
    const profile = this.createRpgProfile();
    const result = apply(profile);
    if (result.accepted) {
      this.state.rpg = profile.state;
      this.syncPlayerStats();
      const levelsGained = this.state.rpg.level - previousLevel;
      if (levelsGained > 0) this.onRpgLevelUp(levelsGained);
      this.emitLevelUpParticles(levelsGained);
    }
    if (this.recording && this.simulationDepth === 0) {
      this.recordedRpgAIGameControls.push(this.aigameContract.captureControl());
      this.recordedRpgChecksums.push(this.computeChecksum());
    }
    return result;
  }

  private applyRpgOperation(operation: RpgOperation): void {
    const previousLevel = this.state.rpg.level;
    const profile = this.createRpgProfile();
    let result: RpgResult | XpGainResult;
    switch (operation.type) {
      case 'gain-xp': result = profile.gainXp(operation.amount); break;
      case 'grant-item': result = profile.addItem(operation.itemId, operation.quantity); break;
      case 'remove-item': result = profile.removeItem(operation.itemId, operation.quantity); break;
      case 'buy': result = profile.buyItem(operation.itemId, operation.quantity); break;
      case 'sell': result = profile.sellItem(operation.itemId, operation.quantity); break;
      case 'currency': result = profile.addCurrency(operation.amount); break;
      case 'equip': result = profile.equipItem(operation.itemId); break;
      case 'unequip': result = profile.unequipItem(operation.slot); break;
      case 'use': result = profile.useItem(operation.itemId, this.player?.combat); break;
      case 'spend-attribute': result = profile.spendAttribute(operation.attribute); break;
      case 'allocate-skill': result = this.applySkillAllocation(operation.skillId); break;
      case 'death-reward': result = profile.claimDeathReward(operation.entityId, operation.reward); break;
      default: throw new Error('Unknown December RPG operation');
    }
    if (result.accepted) {
      this.state.rpg = profile.state;
      this.syncPlayerStats();
      const levelsGained = this.state.rpg.level - previousLevel;
      if (levelsGained > 0) this.onRpgLevelUp(levelsGained);
      this.emitLevelUpParticles(levelsGained);
    }
  }

  protected syncPlayerStats(): void {
    const player = this.player;
    if (!player?.combat) return;
    const profile = this.createRpgProfile();
    const stats = profile.derivedStats;
    const combat = player.combat;
    const hpGain = Math.max(0, stats.maxHp - combat.maxHp);
    const mpGain = Math.max(0, stats.maxMp - combat.maxMp);
    combat.maxHp = stats.maxHp;
    combat.maxMp = stats.maxMp;
    combat.hp = combat.hp <= 0 ? 0 : Math.max(0, Math.min(combat.maxHp, combat.hp + hpGain));
    combat.mp = Math.max(0, Math.min(combat.maxMp, combat.mp + mpGain));
    combat.attackBonus = stats.attack;
    combat.defense = stats.defense;
    combat.moveSpeedMultiplier = stats.moveSpeed;
    const itemId = profile.state.equipment.weapon;
    const weapon = itemId ? profile.config.items[itemId]?.weapon : undefined;
    if (weapon && itemId) {
      if (!player.weapon || player.meta.rpgWeaponItemId !== itemId) player.weapon = createWeaponState(weapon);
      player.meta.rpgWeaponItemId = itemId;
    } else if (typeof player.meta.rpgWeaponItemId === 'string') {
      delete player.weapon;
      delete player.meta.rpgWeaponItemId;
    }
  }

  private claimEntityDeathReward(entity: IsoEntity): void {
    const rewardId = entity.meta.rewardId;
    const reward = typeof rewardId === 'string' ? this.rpgConfig.rewards[rewardId] : undefined;
    this.claimDeathReward(entity.id, reward);
  }

  private processDeathRewards(): void {
    const playerLostWithoutHpDeath = this.state.status === 'lost:fall'
      || this.state.status === 'lost:time' || this.state.status === 'lost:giveup';
    for (const entity of this.state.entities) {
      const playerLossReward = playerLostWithoutHpDeath && entity.id === this.state.playerId;
      if (entity.combat && (entity.combat.hp <= 0 || playerLossReward)) {
        this.claimEntityDeathReward(entity);
      }
    }
  }

  equipWeapon(entityId: number, definition: Partial<WeaponDefinition> = {}) {
    const entity = this.state.entities.find(item => item.id === entityId);
    if (!entity) throw new Error('装备武器的实体不存在');
    if (entity.id === this.state.playerId
      && (this.state.rpg.equipment.weapon !== null || typeof entity.meta.rpgWeaponItemId === 'string')) {
      throw new Error("玩家已装备 RPG 武器，请先调用 unequipItem('weapon') 再使用 equipWeapon");
    }
    entity.weapon = createWeaponState(definition);
    return entity.weapon;
  }
  registerAnimation(name: string, clip: AnimationClip): void { this.animationClips[name] = structuredClone(clip); }

  registerItem(item: ItemDefinition): void {
    if (!item || typeof item.id !== 'string' || item.id.length === 0) throw new Error('RPG 物品 ID 无效');
    const normalized = resolveRpgConfig({ items: { [item.id]: item } }).items[item.id]!;
    this.rpgConfig.items[item.id] = normalized;
    this.syncPlayerStats();
  }

  castSkill(entityId: number, skillName = 'special'): boolean {
    const entity = this.state.entities.find(item => item.id === entityId && item.active);
    const skill = entity?.skills?.[skillName];
    if (!entity?.combat || !skill || entity.combat.mp < (skill.mp ?? 0) || (entity.combat.cooldowns[skillName] ?? 0) > 0) return false;
    this.useSkill(entity, skillName, skill);
    return true;
  }

  resolveAreaAttack(attackerId: number, attack: AreaAttack): number {
    const attacker = this.state.entities.find(entity => entity.id === attackerId && entity.active);
    const shape = attack?.shape;
    const validCenter = shape && [shape.center.x, shape.center.y, shape.center.z].every(Number.isFinite);
    const validShape = shape && (shape.kind === 'circle'
      ? Number.isFinite(shape.radius) && shape.radius > 0
      : [shape.direction.x, shape.direction.y, shape.width, shape.length].every(Number.isFinite)
        && Math.hypot(shape.direction.x, shape.direction.y) > 0 && shape.width > 0 && shape.length > 0);
    if (!attacker || !attack || typeof attack.id !== 'string' || !attack.id || !validCenter || !validShape
      || ![attack.hitbox.damage, attack.hitbox.size.x, attack.hitbox.size.y, attack.hitbox.size.z].every(Number.isFinite)
      || attack.hitbox.damage < 0 || attack.hitbox.size.x <= 0 || attack.hitbox.size.y <= 0 || attack.hitbox.size.z <= 0) {
      throw new Error('范围攻击或攻击者无效');
    }
    const before = this.state.stats.damageDealt;
    this.state = resolveCombat(this.state, [{ attackerId, hitbox: attack.hitbox, area: structuredClone(attack) }], this.createCombatHooks());
    this.updateBossPhases();
    this.checkLoseConditions();
    this.processDeathRewards();
    return this.state.stats.damageDealt - before;
  }

  spawnEntity(overrides: Partial<IsoEntity> = {}): IsoEntity {
    const entity = createEntity(this.state.nextEntityId++, overrides);
    this.state.entities.push(entity);
    this.hooks.onEntityCreate?.(entity, this.state);
    return entity;
  }

  spawnLoot(options: LootSpawnOptions): LootEntity;
  spawnLoot(pos: Vec3, loot: LootStateOptions): LootEntity;
  spawnLoot(optionsOrPos: LootSpawnOptions | Vec3, stateOptions?: LootStateOptions): LootEntity {
    const options: LootSpawnOptions = 'pos' in optionsOrPos
      ? optionsOrPos
      : { ...stateOptions!, pos: optionsOrPos };
    const id = this.state.nextEntityId++;
    const phase = options.phase ?? ((id * 0.61803398875) % 1) * Math.PI * 2;
    const loot = createLootState(options, phase);
    const entity = createEntity(id, {
      type: 'loot', pos: { ...options.pos }, loot, spriteKey: `loot-${loot.kind}`,
      meta: { lootKind: loot.kind, lootRarity: loot.rarity }, tags: ['loot'], zIndex: 2,
    }) as LootEntity;
    this.state.entities.push(entity);
    this.hooks.onEntityCreate?.(entity, this.state);
    return entity;
  }

  configureBoss(entityId: number, options: BossPhaseOptions = {}): IsoEntity {
    const entity = this.state.entities.find(item => item.id === entityId);
    if (!entity) throw new Error('Boss 实体不存在');
    const config = resolveBossPhaseConfig(options);
    const maxHp = entity.combat?.maxHp ?? 0;
    const hpRatio = maxHp > 0 ? Math.max(0, (entity.combat?.hp ?? 0) / maxHp) : 0;
    entity.meta.boss = structuredClone(config);
    entity.meta.aiType = 'boss';
    entity.ai = {
      ...(entity.ai ?? createBlackboard()),
      bossPhase: { phase: hpRatio <= config.phase2Threshold ? 2 : 1, threshold: config.phase2Threshold },
    };
    return entity;
  }

  despawnEntity(id: number): void {
    const entity = this.state.entities.find(item => item.id === id);
    if (!entity) return;
    entity.active = false;
    this.hooks.onEntityDestroy?.(id, this.state);
  }

  spawnProjectile(ownerId: number, hitbox: Hitbox, velocity: Vec3, options: ProjectileSpawnOptions = {}): IsoEntity {
    const owner = this.state.entities.find(entity => entity.id === ownerId);
    if (!owner) throw new Error('投射物所有者不存在');
    const [dx = 1, dy = 0] = DIR8[owner.facing8]!;
    const pos = { x: owner.pos.x + hitbox.offset.x * dx - hitbox.offset.y * dy, y: owner.pos.y + hitbox.offset.x * dy + hitbox.offset.y * dx, z: owner.pos.z + hitbox.offset.z };
    return this.spawnEntity({
      type: 'projectile', pos, physics: createPhysicsBody({ pos, collisionFilter: { ...PROJECTILE_FILTER, mask: owner.friendlyFire ? 0xFFFF : owner.type === 'player' ? 0xFFFE : 0xFFFD, group: owner.friendlyFire ? 0 : owner.physics?.collisionFilter.group ?? 0 } }),
      projectile: { ownerId, hitbox: { ...hitbox, offset: { x: 0, y: 0, z: 0 } }, velocity: { ...velocity }, gravity: { ...(options.gravity ?? { x: 0, y: 0, z: 0 }) }, lifetime: options.lifetime ?? 180, hitTargets: [], despawnOnHit: options.despawnOnHit ?? true, pierce: options.pierce ?? 0 },
      team: owner.team, tags: ['projectile'], hurtboxes: [], zIndex: 6,
    });
  }

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.state.accumulator = 0;
  }

  /**
   * 04 §3.2 CharacterMotion 公开面（W-184 / D-039）。
   *
   * 薄适配：每次 move 都把 desired 交给 `collideBodyVsTiles` 既有内核求
   * moved/blocked/onGround；只读查询，不推进固定步、不改实体物理体。
   * 真正推进模拟仍走 update/stepOnce。
   */
  getCharacterMotion(entityId = this.state.playerId): CharacterMotion {
    const entity = this.state.entities.find(candidate => candidate.id === entityId);
    if (!entity || !entity.physics || entity.type === 'projectile' || entity.physics.invMass === 0) {
      throw new Error(`角色运动契约只支持有动态物理体的非投射物实体: ${entityId}`);
    }
    return createCharacterMotion({
      body: entity.physics,
      tiles: this.state.level.tiles,
      width: this.state.level.width,
      height: this.state.level.height,
      tileSize: this.state.level.tileSize,
      dt: this.config.fixedDt,
    });
  }

  /** 暂停中精确推进一个固定步；未暂停时不动作。 */
  stepOnce(): void {
    if (!this.paused) return;
    this.state.accumulator = 0;
    this.inputManager?.sample(0);
    const managerInput = this.inputManager?.getCurrentFrame() ?? emptyInput();
    const input = mergeInputs(managerInput, this.injectedInput);
    this.step(input);
    if (this.injectedInput) this.injectedInput = null;
    this.inputManager?.consume();
  }

  update(deltaTime: number): void {
    // W-262（阶段十七 HB-01／原单补正）：非法 deltaTime（NaN／Infinity／负数）抛 RangeError + 公共码 invalid-delta（message 文案保持原样）。
    if (!Number.isFinite(deltaTime) || deltaTime < 0) {
      throw annotateErrorWithCode(new RangeError('deltaTime 必须是非负有限数'), SHARED_ERROR_CODES.INVALID_DELTA);
    }
    if (this.paused) { this.state.accumulator = 0; return; }
    if (this.state.status !== 'playing') { this.state.accumulator = 0; return; }
    const fixedDt = this.config.fixedDt;
    // W-226（N-2）：累加后先做边界归一化——5×dt 与 update(5*dt) 的浮点尾差不会残留进 state/checksum；
    // 真实子步相位（如半步余量）远离边界容差，原样保留。
    this.state.accumulator = normalizePhase(this.state.accumulator + deltaTime * this.state.timeScale, fixedDt);
    if (this.state.accumulator < fixedDt) return;
    this.inputManager?.sample(deltaTime);
    const pendingInjected = this.injectedInput;
    const managerInput = this.inputManager?.getCurrentFrame() ?? emptyInput();
    let input = this.aigameInput
      ? mergeInputs(this.aigameInput, mergeInputs(managerInput, pendingInjected))
      : mergeInputs(managerInput, pendingInjected);
    let steps = 0;
    let applied = false;
    while (this.state.accumulator >= fixedDt && steps < this.config.maxSubSteps) {
      this.state.accumulator = normalizePhase(this.state.accumulator - fixedDt, fixedDt);
      const used = this.fixedStep(structuredClone(input));
      if (used) {
        if (!applied && pendingInjected) this.injectedInput = null;
        applied = true;
        this.consumeAIGameEdges();
        this.inputManager?.consume();
        // W-126-A 1b/1c（D-025 采甲）：多步清边沿不用 `= undefined` 写入——
        // 赋值即建 own 键，会让 replay.inputs 里的脏 input 进回放被 tagged-codec 按 W-108 口径拒收。
        // 分支展开：只写已知键，look/skillId 不再写入（若已有则由外层消费或下轮合并自然消失）。
        input = { ...input, jump: false, attack: false, special: false, dash: false, reload: false, interact: false };
        // W-235：look 是一次性连续轴——同一次 update 跨多个固定步时，第二步起不带已消费的 look。
        delete input.look;
      }
      steps++;
      if (this.state.status !== 'playing') { this.state.accumulator = 0; break; }
    }
    if (steps === this.config.maxSubSteps && this.state.accumulator >= fixedDt) {
      // W-226（N-2 / 02 §3.2 discard 语义）：单次 update 最多补 maxSubSteps 步；
      // 超出的整步丢弃（不回积成雪崩），只保留不足一步的小数相位。
      this.state.accumulator = normalizeRemainder(this.state.accumulator % fixedDt, fixedDt);
    }
  }

  step(input: InputFrame = emptyInput()): void {
    // W-226（N-2）：step() 只允许在固定步边界调用；accumulator 有未满一步余量时响亮报错，
    // 不静默制造 time 与 accumulator 的永久相位错位。
    if (this.state.accumulator > phaseTolerance(this.config.fixedDt)) {
      throw decemberError(
        `step() 只能在固定步边界调用（accumulator 应为 0），当前为 ${String(this.state.accumulator)}；` +
        '请先用 update() 完成当前步边界，或统一改用 update() 推进',
        'step-phase-misaligned',
      );
    }
    const used = this.fixedStep(this.aigameInput ? mergeInputs(this.aigameInput, input) : structuredClone(input));
    if (used) this.consumeAIGameEdges();
  }

  private fixedStep(input: InputFrame): boolean {
    this.simulationDepth++;
    try {
      return this.applyFixedStep(input);
    } finally {
      this.simulationDepth--;
    }
  }

  protected afterFixedStep(_dt: number): void {}

  protected prepareFixedStepInput(input: InputFrame): InputFrame {
    return input;
  }

  private createCombatHooks(): GameEventHooks {
    return {
      ...this.hooks,
      onHit: (attacker, defender, hitbox, state) => {
        this.state = state;
        this.hooks.onHit?.(attacker, defender, hitbox, state);
      },
      onDeath: (entity, state) => {
        this.state = state;
        this.hooks.onDeath?.(entity, state);
      },
      onFrameEvent: (entity, event, state) => {
        this.state = state;
        this.hooks.onFrameEvent?.(entity, event, state);
      },
    };
  }

  private applyFixedStep(input: InputFrame): boolean {
    if (this.state.status !== 'playing') return false;
    if (this.state.hitPause) {
      this.state.hitPause.timer--;
      if (this.state.hitPause.timer <= 0) this.state.hitPause = null;
      this.tickScreenShakes();
      this.recordStep(input);
      return false;
    }
    const recordedInput = structuredClone(input);
    input = this.prepareFixedStepInput(input);
    // W-226 A-1：整数逻辑步计数逐固定步 +1；state.time 由步数派生（不再累加漂移）。
    this.state.frame += 1;
    this.state.time = this.state.frame * this.config.fixedDt;
    const rng = createPRNG(this.state.rngState);
    this.updateBossPhases();
    this.state = updateAI(this.state, this.config.fixedDt, () => rng.next());
    this.tickWeapons();
    const player = this.state.entities.find(entity => entity.id === this.state.playerId);
    if (player) this.applyInput(player, input);
    for (const entity of this.state.entities) if (entity.aiInput) this.applyInput(entity, entity.aiInput);

    for (const entity of this.state.entities) {
      if (!entity.active || !entity.physics || entity.type === 'projectile' || entity.physics.invMass === 0) continue;
      const controlled = entity.combat?.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun') ?? false;
      if (controlled) entity.physics.vel = { x: 0, y: 0, z: entity.physics.vel.z };
      const moveSpeed = entity.id === this.state.playerId
        ? this.config.moveSpeed * (entity.combat?.moveSpeedMultiplier ?? 1)
        : this.config.moveSpeed;
      const body = integrate(entity.physics, this.config.fixedDt, { ...this.config, moveSpeed }, this.state.level.tiles, this.state.level.width, this.state.level.height, this.state.level.tileSize, entity.anim.currentClip === 'dash' && entity.anim.playing);
      entity.physics = body;
      entity.pos = { ...body.pos };
      entity.physics.moveInput = { x: 0, y: 0 };
    }
    for (let i = 0; i < this.state.entities.length; i++) {
      for (let j = i + 1; j < this.state.entities.length; j++) {
        const a = this.state.entities[i]!;
        const b = this.state.entities[j]!;
        if (!a.active || !b.active || !a.physics || !b.physics || a.type === 'projectile' || b.type === 'projectile') continue;
        if (a.physics.invMass === 0 && b.physics.invMass === 0) continue;
        const resolved = resolveEntityEntity(a.physics, b.physics, Math.min(a.physics.restitution, b.physics.restitution));
        a.physics = resolved.a; b.physics = resolved.b; a.pos = { ...resolved.a.pos }; b.pos = { ...resolved.b.pos };
      }
    }
    for (const entity of this.state.entities) {
      if (!entity.active || !entity.physics || entity.type === 'projectile' || entity.physics.invMass === 0) continue;
      const resolved = collideBodyVsTiles(
        { ...entity.physics, pos: entity.physics.prevPos },
        this.state.level.tiles, this.state.level.width, this.state.level.height,
        entity.physics.pos, this.state.level.tileSize, this.config.fixedDt,
      );
      entity.physics = { ...entity.physics, pos: resolved.pos, vel: resolved.vel, grounded: resolved.grounded };
      entity.pos = { ...resolved.pos };
    }
    this.state = updateProjectiles(this.state, this.config.fixedDt);

    const attacks: CombatAttack[] = [];
    const frameEvents: Array<{ entity: IsoEntity; event: FrameEvent }> = [];
    this.state.entities = this.state.entities.map(entity => {
      if (!entity.active) return entity;
      const result = stepAnimation(entity, this.config.fixedDt, this.animationClips);
      for (const event of result.events) {
        frameEvents.push({ entity: result.entity, event });
        if (event.type === 'hitbox') attacks.push({ attackerId: entity.id, hitbox: event.data as unknown as Hitbox, sourceEvent: event });
      }
      return result.entity;
    });
    for (const entity of this.state.entities) {
      const attack = projectileAttack(entity);
      if (attack) attacks.push(attack);
    }
    const pendingHitscans = this.pendingHitscans;
    this.pendingHitscans = [];
    for (const shot of pendingHitscans) {
      const attacker = this.state.entities.find(entity => entity.id === shot.attackerId && entity.active);
      if (!attacker?.weapon) continue;
      const result = castWeaponHitscan(attacker, this.state, shot.direction, attacker.weapon);
      if (!result.hit) continue;
      const definition = attacker.weapon.definition;
      attacks.push({
        attackerId: attacker.id,
        hitbox: {
          id: `${definition.id}-shot-${attacker.weapon.shotsFired}`,
          offset: { x: 0, y: 0, z: 16 },
          size: { x: 1, y: 1, z: 1 },
          damage: result.hit.damage,
          knockback: result.hit.knockback,
          hitPause: result.hit.hitPause,
          hitStun: result.hit.hitStun,
          guardStun: result.hit.guardStun,
          flags: result.hit.properties,
        },
        targetId: result.hit.defenderId,
        hurtboxId: result.hit.hurtboxId,
        direction: shot.direction,
        point: result.hit.point,
      });
    }
    const combatHooks = this.createCombatHooks();
    this.state = resolveCombat(this.state, attacks, combatHooks);
    for (const { entity, event } of frameEvents) {
      if (event.type === 'shake') this.state.screenShakes.push({ timer: Number(event.data.duration) || 6, totalFrames: Number(event.data.duration) || 6, intensity: Number(event.data.intensity) || 3, frequency: 2, offset: { x: 0, y: 0 } });
      this.hooks.onFrameEvent?.(entity, event, this.state);
    }
    this.state = tickCombatStates(this.state, combatHooks, this.config.fixedDt);
    this.updateBossPhases();
    this.processFallDeaths();
    this.checkLoseConditions();
    this.processDeathRewards();
    this.updateLoot(input);
    this.updateTriggers(input);
    this.afterFixedStep(this.config.fixedDt);
    this.state.entities = this.state.entities.filter(entity => entity.active || entity.id === this.state.playerId);
    this.state.rngState = rng.getState();
    this.tickScreenShakes();
    this.updateCamera();
    this.recordStep(recordedInput);
    return true;
  }

  private applyInput(entity: IsoEntity, input: InputFrame): void {
    if (!entity.physics || !entity.active) return;
    if ((entity.combat?.stunTimer ?? 0) > 0 || (entity.combat?.guardStunTimer ?? 0) > 0 || entity.combat?.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun')) {
      if (entity.combat) entity.combat.guarding = false;
      return;
    }
    const slowed = entity.combat?.statusEffects.some(effect => effect.type === 'slow') ?? false;
    const move = slowed ? { x: input.move.x * 0.5, y: input.move.y * 0.5 } : input.move;
    const guarding = !!input.guard
      && entity.physics.grounded
      && (entity.combat?.guard ?? 0) > 0;
    if (entity.combat) entity.combat.guarding = guarding;
    entity.physics.moveInput = guarding ? { x: 0, y: 0 } : move;
    entity.physics.jumpPressed = guarding ? false : input.jump;
    if (input.move.x !== 0 || input.move.y !== 0) {
      const updated = updateFacing8(entity, input.move);
      entity.facing8 = updated.facing8; entity.facing = updated.facing;
    }
    if (input.look && (input.look.x !== 0 || input.look.y !== 0)) {
      const updated = updateFacing8(entity, input.look);
      entity.facing8 = updated.facing8; entity.facing = updated.facing;
    }
    if (guarding) {
      entity.physics.vel.x = 0;
      entity.physics.vel.y = 0;
      return;
    }
    if (input.reload) this.reloadWeapon(entity);
    if (input.attack) {
      if (entity.weapon) this.fireWeapon(entity);
      else {
        const currentClip = this.animationClips[entity.anim.currentClip];
        const nextClip = currentClip?.nextClip;
        if (entity.anim.playing && nextClip && this.animationClips[nextClip]
          && entity.anim.frame >= (currentClip?.comboWindowStart ?? 0)) {
          playClipInPlace(entity, nextClip, this.animationClips, true);
        } else if (entity.anim.currentClip !== 'attack' || !entity.anim.playing) {
          playClipInPlace(entity, 'attack', this.animationClips);
        }
      }
    }
    if (input.dash && (entity.anim.currentClip !== 'dash' || !entity.anim.playing) && (entity.combat?.cooldowns.dash ?? 0) <= 0
      && playClipInPlace(entity, 'dash', this.animationClips)) {
      if (entity.combat) {
        entity.combat.cooldowns.dash = 0.75;
        // 本固定步末尾会递减一次无敌计时。
        entity.combat.invulnTimer = Math.max(entity.combat.invulnTimer, DASH_INVULNERABILITY_FRAMES + 1);
      }
      const [dx = 1, dy = 0] = DIR8[entity.facing8]!;
      entity.physics.vel.x += dx * this.config.moveSpeed * 1.5; entity.physics.vel.y += dy * this.config.moveSpeed * 1.5;
    }
    if (input.skillId && input.skillId !== 'special' && entity.skills?.[input.skillId]) {
      this.useSkill(entity, input.skillId, entity.skills[input.skillId]!);
    }
    if (input.special && entity.skills) {
      const name = entity.skills.special ? 'special' : Object.keys(entity.skills)[0];
      if (name) this.useSkill(entity, name, entity.skills[name]!);
    }
  }

  private updateBossPhases(): void {
    this.state = syncBossPhases(this.state, {
      ...this.hooks,
      onBossPhaseChange: (entity, previousPhase, phase, state) => {
        this.state = state;
        this.hooks.onBossPhaseChange?.(entity, previousPhase, phase, state);
      },
    });
  }

  private currentFrame(): number {
    return this.state.frame;
  }

  /** 表现事件只经钩子离开发送，不进入 GameState、快照或校验和。 */
  private emitFrameEvent(entity: IsoEntity, event: FrameEvent): void {
    this.hooks.onFrameEvent?.(entity, event, this.state);
  }

  private emitLevelUpParticles(levels: number): void {
    const player = this.player;
    if (!player || !Number.isSafeInteger(levels) || levels < 1) return;
    this.emitFrameEvent(player, createLevelUpParticleEvent(this.currentFrame(), player.pos, { levels }));
  }

  private updateLoot(input: InputFrame): void {
    const player = this.player;
    if (!input.interact || this.state.status !== 'playing' || !player?.active || !player.combat || player.combat.hp <= 0) return;
    for (const entity of [...this.state.entities]) {
      if (!entity.active || entity.type !== 'loot' || !entity.loot) continue;
      const loot = entity.loot;
      validateLootState(loot);
      if (Math.hypot(player.pos.x - entity.pos.x, player.pos.y - entity.pos.y) > loot.pickupRadius) continue;
      let accepted = false;
      if (loot.kind === 'gold') {
        accepted = this.addCurrency(loot.quantity).accepted;
      } else if (loot.kind === 'potion' || loot.kind === 'equipment') {
        accepted = this.grantItem(loot.itemId!, loot.quantity).accepted;
      } else if (loot.kind === 'key') {
        this.state.flags[loot.flag!] = true;
        accepted = true;
      }
      if (!accepted) continue;
      entity.active = false;
      this.state.stats.itemsCollected++;
      if (loot.kind === 'gold') {
        const count = Math.min(16, 4 + Math.floor(Math.log2(loot.quantity + 1)) * 2);
        this.emitFrameEvent(entity, createGoldParticleEvent(this.currentFrame(), entity.pos, {
          count, seed: (entity.id * 7919 + loot.quantity) >>> 0,
        }));
      }
      this.hooks.onLootPickup?.(entity as LootEntity, player, this.state);
    }
  }

  private tickWeapons(): void {
    this.state.entities = this.state.entities.map(entity => {
      if (!entity.active || !entity.weapon) return entity;
      const weapon = entity.weapon;
      let ammo = weapon.ammo;
      let reserveAmmo = weapon.reserveAmmo;
      let reloadFramesRemaining = Math.max(0, weapon.reloadFramesRemaining - 1);
      if (weapon.reloadFramesRemaining > 0 && reloadFramesRemaining === 0) {
        const refill = Math.min(weapon.definition.magazineSize - ammo, reserveAmmo);
        ammo += refill;
        reserveAmmo -= refill;
      }
      return {
        ...entity,
        weapon: { ...weapon, ammo, reserveAmmo, reloadFramesRemaining, cooldownFrames: Math.max(0, weapon.cooldownFrames - 1) },
      };
    });
  }

  private reloadWeapon(entity: IsoEntity): void {
    const weapon = entity.weapon;
    if (!weapon || weapon.reloadFramesRemaining > 0 || weapon.ammo >= weapon.definition.magazineSize || weapon.reserveAmmo <= 0) return;
    weapon.reloadFramesRemaining = weapon.definition.reloadFrames;
  }

  private fireWeapon(entity: IsoEntity): void {
    const weapon = entity.weapon;
    if (!weapon || weapon.cooldownFrames > 0 || weapon.reloadFramesRemaining > 0 || weapon.ammo <= 0) return;
    const [dx = 1, dy = 0] = DIR8[entity.facing8]!;
    weapon.ammo--;
    weapon.cooldownFrames = weapon.definition.fireInterval;
    weapon.shotsFired++;
    playClipInPlace(entity, 'shoot', this.animationClips, true);
    this.pendingHitscans.push({ attackerId: entity.id, direction: { x: dx, y: dy, z: 0 } });
  }

  private useSkill(entity: IsoEntity, name: string, skill: SkillDefinition): void {
    if (!entity.combat || entity.combat.mp < (skill.mp ?? 0) || (entity.combat.cooldowns[name] ?? 0) > 0) return;
    entity.combat.mp -= skill.mp ?? 0;
    entity.combat.cooldowns[name] = skill.cooldown ?? 0;
    playClipInPlace(entity, skill.animation, this.animationClips, true);
    if (skill.projectile) {
      const [dx = 1, dy = 0] = DIR8[entity.facing8]!;
      const v = skill.projectile.velocity;
      this.spawnProjectile(entity.id, skill.projectile.hitbox, { x: v.x * dx - v.y * dy, y: v.x * dy + v.y * dx, z: v.z }, skill.projectile);
    }
  }

  private processFallDeaths(): void {
    for (const entity of this.state.entities) {
      if (!entity.active || entity.id === this.state.playerId || !entity.combat || entity.combat.hp <= 0 || entity.pos.z >= -200) continue;
      entity.combat.hp = 0;
      entity.active = false;
      entity.anim = { ...entity.anim, currentClip: 'death', playing: false };
      if (entity.type === 'enemy') this.state.stats.kills++;
    }
  }

  private checkLoseConditions(): void {
    const player = this.state.entities.find(entity => entity.id === this.state.playerId);
    if (!player || !player.active || (player.combat?.hp ?? 1) <= 0) {
      this.state.status = 'lost:hp'; this.state.stats.deaths++; this.state.loseContext = { code: 'hp', messageKey: 'lose.hp', finalScore: this.state.stats.kills * 100 };
      this.hooks.onLevelComplete?.(this.state); return;
    }
    if (this.state.timeLimit > 0 && this.state.time >= this.state.timeLimit) {
      this.state.status = 'lost:time'; this.state.loseContext = { code: 'time', messageKey: 'lose.time', remaining: 0, finalScore: this.state.stats.kills * 100 }; return;
    }
    if (player.physics && !player.physics.grounded && player.pos.z < -200) {
      this.state.status = 'lost:fall'; this.state.loseContext = { code: 'fall', messageKey: 'lose.fall', finalScore: this.state.stats.kills * 100 };
    }
  }

  private updateTriggers(input: InputFrame): void {
    const player = this.state.entities.find(entity => entity.id === this.state.playerId);
    if (!player) return;
    for (const trigger of this.state.level.triggers ?? []) {
      const runtime = this.state.triggerStates[trigger.id] ??= { inside: false, fired: false, cooldown: 0 };
      runtime.cooldown = Math.max(0, runtime.cooldown - this.config.fixedDt);
      const decisions = decideTriggers([trigger], player, this.state.flags, input, { [trigger.id]: runtime });
      for (const _decision of decisions) this.applyTriggerActions(trigger.actions);
      if (decisions.length) {
        if (trigger.type === 'once') runtime.fired = true;
        else if (trigger.type === 'toggle') runtime.fired = !runtime.fired;
        runtime.cooldown = trigger.cooldown;
      }
      runtime.inside = pointInside(player.pos, trigger.bounds);
    }
  }

  private applyTriggerActions(actions: LevelTriggerAction[]): void {
    for (const action of actions) {
      switch (action.type) {
        case 'set-flag': this.state.flags[action.flag] = action.value; break;
        case 'despawn': this.despawnEntity(action.entityId); break;
        case 'spawn': {
          const spawn = this.state.level.spawnPoints.find(point => point.id === action.spawnPointId);
          if (!spawn || spawn.conditions?.some(condition => condition.type === 'flag' && this.state.flags[condition.flag] !== condition.value)) break;
          this.spawnEntity(entityFromSpawn(spawn, 0)); break;
        }
        case 'camera-shake': this.state.screenShakes.push({ timer: action.duration, totalFrames: action.duration, intensity: action.intensity, frequency: 3, offset: { x: 0, y: 0 } }); break;
        case 'dialogue': this.hooks.onFrameEvent?.(this.state.entities[0]!, { frame: Math.round(this.state.time * 60), type: 'custom', data: { dialogue: action.id } }, this.state); break;
        case 'win': this.state.status = 'won'; this.hooks.onLevelComplete?.(this.state); break;
      }
    }
  }

  private tickScreenShakes(): void {
    this.state.screenShakes = this.state.screenShakes.map(shake => {
      const timer = Math.max(0, shake.timer - 1);
      const amount = shake.intensity * timer / Math.max(1, shake.totalFrames);
      return { ...shake, timer, offset: { x: Math.sin(timer * shake.frequency) * amount, y: Math.cos(timer * shake.frequency * 0.7) * amount } };
    }).filter(shake => shake.timer > 0);
  }

  private updateCamera(): void {
    const player = this.state.entities.find(entity => entity.id === this.state.playerId);
    if (!player) return;
    const target = worldToScreen(player.pos);
    this.state.cameraTarget = target;
    this.state.camera = { x: this.state.camera.x + (target.x - this.state.camera.x) * this.state.cameraLerp, y: this.state.camera.y + (target.y - this.state.camera.y) * this.state.cameraLerp };
    this.state.camera = clampCameraToBounds(this.state.camera, this.state.level.cameraBounds);
  }

  createSnapshot(): DeterministicSnapshot {
    return {
      version: DEC_ENGINE_VERSION,
      state: structuredClone(this.state),
      config: { ...this.config },
      animationClips: structuredClone(this.animationClips),
      injectedInput: this.injectedInput ? structuredClone(this.injectedInput) : null,
      aigameInput: this.aigameInput ? structuredClone(this.aigameInput) : null,
      aigameControl: this.aigameContract.captureControl(),
      pendingHitscans: structuredClone(this.pendingHitscans),
      rpg: this.createRpgProfile().createSnapshot(),
    };
  }

  validateSnapshot(snapshot: DeterministicSnapshot): void {
    if (!snapshot || snapshot.version !== DEC_ENGINE_VERSION) throw decemberError('快照版本不匹配', 'snapshot-version-mismatch');
    if (!snapshot.state || !snapshot.config || !snapshot.animationClips || !snapshot.rpg || !snapshot.aigameControl) throw new Error('Invalid December snapshot');
    validateAIGameControlState(snapshot.aigameControl);
    if (!validEngineConfig(snapshot.config)) throw new Error('快照引擎配置无效');
    if (!validAnimationClips(snapshot.animationClips)) throw new Error('快照动画配置无效');
    if (!Array.isArray(snapshot.pendingHitscans)) throw new Error('快照待处理攻击无效');
    const rpg = RpgProfile.fromSnapshot(snapshot.rpg);
    if (!snapshot.state.rpg || checksumOf(rpg.state) !== checksumOf(snapshot.state.rpg)) throw new Error('Snapshot RPG state mismatch');
    const { state } = snapshot;
    if (!Array.isArray(state.entities) || !state.level || state.levelId !== state.level.id || !Array.isArray(state.level.spawnPoints) || !Array.isArray(state.level.tiles)) throw new Error('Snapshot is missing its level');
    if (!Number.isSafeInteger(state.playerId) || state.playerId < 1 || !Number.isSafeInteger(state.nextEntityId) || state.nextEntityId < 1) throw new Error('Snapshot entity IDs are invalid');
    if (!Number.isFinite(state.time) || state.time < 0 || !Number.isSafeInteger(state.frame) || state.frame < 0
      || state.time !== state.frame * snapshot.config.fixedDt
      || !Number.isFinite(state.accumulator) || state.accumulator < 0 || !Number.isSafeInteger(state.rngState)) throw new Error('Snapshot runtime state is invalid');
    if (!['playing', 'won', 'lost:hp', 'lost:time', 'lost:fall', 'lost:giveup'].includes(state.status)) throw new Error('Snapshot game status is invalid');
    const ids = new Set<number>();
    let maxId = 0;
    for (const entity of state.entities) {
      if (!entity || !Number.isSafeInteger(entity.id) || entity.id < 1 || ids.has(entity.id) || !finiteVec3(entity.pos) || !validWeaponState(entity.weapon) || !validCombatState(entity.combat)) throw new Error('Snapshot entity data is invalid');
      if (entity.type === 'loot') {
        if (!entity.loot) throw new Error('Snapshot loot state is missing');
        validateLootState(entity.loot);
      } else if (entity.loot) {
        throw new Error('Snapshot non-loot entity has loot state');
      }
      const bossPhase = entity.ai?.bossPhase;
      if (bossPhase && ((bossPhase.phase !== 1 && bossPhase.phase !== 2)
        || !Number.isFinite(bossPhase.threshold) || bossPhase.threshold <= 0 || bossPhase.threshold > 1)) {
        throw new Error('Snapshot boss phase is invalid');
      }
      if (entity.meta.boss !== undefined) resolveBossPhaseConfig(entity.meta.boss as BossPhaseOptions);
      ids.add(entity.id);
      maxId = Math.max(maxId, entity.id);
    }
    if (state.nextEntityId <= maxId) throw new Error('Snapshot nextEntityId is stale');
    const player = state.entities.find(entity => entity.id === state.playerId);
    if (!player?.combat) throw new Error('Snapshot is missing its player combat state');
    const stats = rpg.derivedStats;
    if (player.combat.maxHp !== stats.maxHp || player.combat.maxMp !== stats.maxMp
      || player.combat.attackBonus !== stats.attack || player.combat.defense !== stats.defense
      || player.combat.moveSpeedMultiplier !== stats.moveSpeed) throw new Error('Snapshot player RPG stats are inconsistent');
    const weaponId = rpg.state.equipment.weapon;
    const expectedWeapon = weaponId ? rpg.config.items[weaponId]?.weapon : undefined;
    const rawMarker = player.meta?.rpgWeaponItemId;
    const markedWeaponId = typeof rawMarker === 'string' ? rawMarker : null;
    if (rawMarker !== undefined && typeof rawMarker !== 'string') throw new Error('Snapshot player RPG weapon marker is invalid');
    if (expectedWeapon) {
      if (markedWeaponId !== weaponId) throw new Error('Snapshot player RPG weapon is inconsistent');
      if (!player.weapon || checksumOf(player.weapon.definition) !== checksumOf(expectedWeapon)) throw new Error('Snapshot player RPG weapon definition is inconsistent');
    } else if (markedWeaponId !== null) {
      throw new Error('Snapshot player RPG weapon is inconsistent');
    }
  }

  restoreSnapshot(snapshot: DeterministicSnapshot): void {
    this.validateSnapshot(snapshot);
    this.paused = false;
    const rpg = RpgProfile.fromSnapshot(snapshot.rpg);
    this.config = { ...snapshot.config };
    this.animationClips = structuredClone(snapshot.animationClips);
    this.state = structuredClone(snapshot.state);
    this.state.rpg = rpg.state;
    this.rpgConfig = rpg.config;
    this.injectedInput = snapshot.injectedInput ? structuredClone(snapshot.injectedInput) : null;
    this.aigameInput = snapshot.aigameInput ? structuredClone(snapshot.aigameInput) : null;
    this.aigameContract.restoreControl(snapshot.aigameControl);
    this.pendingHitscans = structuredClone(snapshot.pendingHitscans);
    this.syncPlayerStats();
  }

  computeChecksum(): number {
    return checksumOf({ state: this.state, aigameControl: this.aigameContract.captureControl() });
  }

  startReplayRecording(): void {
    this.recording = true;
    this.replayInitial = this.createSnapshot();
    this.recordedInputs = [];
    this.recordedOperations = [];
    this.recordedRpgChecksums = [];
    this.recordedRpgAIGameControls = [];
    this.recordedAIGameControls = [];
    this.checksums = [this.computeChecksum()];
    this.accumulators = [];
  }

  private recordStep(input: InputFrame): void {
    if (!this.recording) return;
    this.recordedInputs.push(structuredClone(input));
    this.recordedOperations.push({ type: 'input', input: structuredClone(input) });
    this.recordedAIGameControls.push(this.aigameContract.captureControl());
    this.checksums.push(this.computeChecksum());
    this.accumulators.push(this.state.accumulator);
  }

  stopRecording(): EnsoReplay {
    this.recording = false;
    // W-143/D-028：内层 ReplayData 默认带完整性两字段（共享层一套实现，三引擎算法同一）
    const payload: ReplayData = attachReplayIntegrity(structuredClone({
      version: DEC_ENGINE_VERSION,
      levelId: this.state.levelId,
      seed: this.state.rngSeed,
      initialSnapshot: this.replayInitial ?? this.createSnapshot(),
      inputs: this.recordedInputs,
      operations: this.recordedOperations,
      rpgChecksums: this.recordedRpgChecksums,
      rpgAIGameControls: this.recordedRpgAIGameControls,
      aigameControls: this.recordedAIGameControls,
      finalAigameControl: this.aigameContract.captureControl(),
      finalAigameInput: this.aigameInput ? structuredClone(this.aigameInput) : null,
      finalAigameResetBaseline: this.aigameContract.captureResetBaseline(),
      checksums: this.checksums.length ? this.checksums : [this.computeChecksum()],
      accumulators: this.accumulators,
      finalChecksum: this.computeChecksum(),
      accumulator: this.state.accumulator,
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
   * 本方法不承诺抛错后自动回滚（Dec 无 baseline 可回滚；若要统一回滚另立单）。
   *
   * W-266（HB-03）：返回值统一为 `EnsoReplay`——返回本次通过校验并完成重演的信封本身
   * （与入参同一对象，外层/内层完整性均已通过），可再次作为 `replay()` 输入（可观测）；
   * 忽略返回值的旧调用完全兼容。
   */
  replay(envelope: EnsoReplay): EnsoReplay {
    // W-154/D-030：先校信封外层与 meta/clock/seed（不可关），再解出 payload 走原有内层逻辑
    const data = unwrapEngineReplay(envelope);
    if (!data || data.version !== DEC_ENGINE_VERSION || data.levelId !== this.state.levelId || data.seed !== this.state.rngSeed) throw decemberError('回放版本、关卡或种子不匹配', 'replay-version-level-or-seed-mismatch');
    if (!Array.isArray(data.inputs) || !Array.isArray(data.checksums) || !Array.isArray(data.accumulators)) throw decemberError('回放序列数量不匹配', 'replay-sequence-count-mismatch');
    if (data.inputs.length + 1 !== data.checksums.length || data.inputs.length !== data.accumulators.length) throw decemberError('回放序列数量不匹配', 'replay-sequence-count-mismatch');
    if (data.accumulators.some(value => !Number.isFinite(value) || value < 0) || !Number.isFinite(data.accumulator) || data.accumulator < 0) throw decemberError('回放累加器无效', 'replay-accumulator-invalid');
    const operations: ReplayOperation[] = data.operations ?? data.inputs.map(input => ({ type: 'input', input }));
    if (!Array.isArray(operations)) throw annotateErrorWithCode(new Error('回放操作序列无效'), SHARED_ERROR_CODES.REPLAY_INVALID);
    const operationInputs: InputFrame[] = [];
    let rpgOperationCount = 0;
    for (const operation of operations) {
      if (operation?.type === 'input') operationInputs.push(operation.input);
      else if (operation?.type === 'rpg') rpgOperationCount++;
      else throw annotateErrorWithCode(new Error('Unknown December replay operation'), SHARED_ERROR_CODES.REPLAY_INVALID);
    }
    if (operationInputs.length !== data.inputs.length || checksumOf(operationInputs) !== checksumOf(data.inputs)) throw annotateErrorWithCode(new Error('回放输入序列不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    if (!Array.isArray(data.aigameControls) || data.aigameControls.length !== data.inputs.length) throw annotateErrorWithCode(new Error('回放控制状态数量不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    for (const control of data.aigameControls) validateAIGameControlState(control);
    validateAIGameControlState(data.finalAigameControl);
    if (!('finalAigameResetBaseline' in data)) throw annotateErrorWithCode(new Error('回放 AI 重置基线缺失'), SHARED_ERROR_CODES.REPLAY_INVALID);
    if (data.finalAigameResetBaseline !== null) this.validateSnapshot(data.finalAigameResetBaseline);
    if (rpgOperationCount > 0 && (!Array.isArray(data.rpgChecksums) || data.rpgChecksums.length !== rpgOperationCount)) throw annotateErrorWithCode(new Error('回放 RPG 校验数量不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    if (rpgOperationCount > 0 && (!Array.isArray(data.rpgAIGameControls) || data.rpgAIGameControls.length !== rpgOperationCount)) throw annotateErrorWithCode(new Error('回放 RPG 控制状态数量不匹配'), SHARED_ERROR_CODES.REPLAY_SEQUENCE_MISMATCH);
    for (const control of data.rpgAIGameControls ?? []) validateAIGameControlState(control);
    this.restoreSnapshot(data.initialSnapshot);
    this.aigameInput = null;
    this.injectedInput = null;
    this.recording = false;
    if (this.computeChecksum() !== data.checksums[0]) throw annotateErrorWithCode(new Error('回放初始校验失败'), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
    let inputIndex = 0;
    let rpgIndex = 0;
    for (const operation of operations) {
      if (operation.type === 'input') {
        this.aigameContract.restoreControl(data.aigameControls[inputIndex]!);
        // W-226（N-2）：回放逐步重演用 step()；先把 accumulator 归到边界避免混用守卫误伤，
        // 步后立刻回填记录值，保持逐帧 checksum 口径与原局一致。
        this.state.accumulator = 0;
        this.step(operation.input);
        this.state.accumulator = data.accumulators[inputIndex]!;
        if (this.computeChecksum() !== data.checksums[inputIndex + 1]) throw decemberError(`回放校验失败: ${inputIndex + 1}`, 'replay-input-checksum-mismatch');
        inputIndex++;
      } else {
        this.aigameContract.restoreControl(data.rpgAIGameControls![rpgIndex]!);
        this.applyRpgOperation(operation.operation);
        if (data.rpgChecksums && this.computeChecksum() !== data.rpgChecksums[rpgIndex]) throw annotateErrorWithCode(new Error(`回放 RPG 校验失败: ${rpgIndex + 1}`), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
        rpgIndex++;
      }
    }
    this.aigameContract.restoreControl(data.finalAigameControl);
    this.aigameContract.restoreResetBaseline(data.finalAigameResetBaseline);
    this.aigameInput = data.finalAigameInput ? structuredClone(data.finalAigameInput) : null;
    this.state.accumulator = data.accumulator;
    if (this.computeChecksum() !== data.finalChecksum) throw decemberError('回放最终校验失败', 'replay-final-checksum-mismatch');

    // W-143/D-028：完整性校验放在引擎自身校验全部通过之后——见施工报告「判断 3」：
    // 放开头会抢掉引擎自己的具体错误（如『回放校验失败』『不支持的回放版本』），实测 21 条存量用例因此变红；
    // 放这里则存量错误语义不变，而「引擎自己看不出来的篡改」仍会被抓（W-142 缺口正是这类）。
    verifyReplayIntegrity(data);
    return envelope;
  }
}

function playClipInPlace(entity: IsoEntity, name: string, clips: Record<string, AnimationClip>, force = false): boolean {
  const next = playClip(entity, name, clips, force);
  if (next === entity) return false;
  entity.anim = next.anim; entity.animState = next.animState; entity.animFrame = next.animFrame;
  return true;
}
