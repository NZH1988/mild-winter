import { add3, clamp, emptyInput, mul3, PHYSICS_DT, sub3, vec3 } from '../types.js';
import type { AIBehavior, AnimationClip, Collider, EngineConfig, GameEventHooks, Entity3D, EntityType, FrameEvent, GameState, InputFrame, LevelConfig, LevelTrigger, ReplayData, ReplayOperation, SpawnPoint, TriggerRuntimeState, Vec3, WeaponDefinition, WeaponState } from '../types.js';
import { CAMERA_MAX_DISTANCE, CAMERA_MIN_DISTANCE, CAMERA_ZOOM_SCALE, resolveCameraPose } from '../math3d.js';
import { angleLerp, cameraOrbit, movementToWorld, rotateY, rotateYawPitch } from '../math3d.js';
import { createPRNG, checksum, cloneFidelity } from '../prng.js';
import { attachReplayIntegrity, verifyReplayIntegrity } from '@mildwinter/shared/canonicalize';
import type { EnsoReplay } from '@mildwinter/enso';
import { unwrapEngineReplay, wrapEngineReplay } from '../replay-envelope.js';
import { createAnimState, DEFAULT_CLIPS, playClip, stepAnimation } from '../animation/index.js';
import { applyEnvironmentalDamage, createCombatState, createHurtbox, createWeaponState, fireHitscan, resolveCombat, startReload, tickCombatState, tickWeaponState, tryUseSkill, updateProjectiles } from '../combat/index.js';
import type { ActiveAttack } from '../combat/index.js';
import { aabbFromBody, createPhysicsBody, integrateBody, resolveBodyColliders, separateEntityList } from '../physics/index.js';
import { attack as attackBehavior, chase, createBlackboard, flee, idle, patrol, updateAI } from '../ai/index.js';
import { createEngineRenderFrame } from './render.js';
import { createControlStateBook, validateAIGameControlState } from '../control-state.js';
import type { ControlStateBook } from '../control-state.js';
import { ENEMY_FILTER, JAN_ENGINE_VERSION, PLAYER_FILTER } from '../types.js';
import { RPG_VERSION, RpgProfile, resolveRpgConfig } from '../rpg.js';
import type { DeathReward, DeathRewardResult, EquipmentSlot, JanuaryRpgProfileAccess, RpgAttribute, RpgConfigOptions, RpgOperation, RpgResult, XpGainResult } from '../rpg.js';
import { januaryError } from '../errors.js';
import { annotateErrorWithCode, SHARED_ERROR_CODES } from '@mildwinter/shared/errors';

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  fixedDt: PHYSICS_DT,
  // W-262（阶段十七 HB-01）：默认子步上限统一为 8（原 6）；单次上限只由 maxSubSteps 表达。
  maxSubSteps: 8,
  gravity: 24,
  terminalVelocity: 55,
  moveSpeed: 6,
  acceleration: 42,
  airAcceleration: 14,
  jumpSpeed: 9,
  coyoteFrames: 6,
  jumpBufferFrames: 6,
};

export const DEFAULT_AI_BEHAVIORS: readonly AIBehavior[] = [patrol, chase, attackBehavior, flee, idle];

/**
 * W-262（阶段十七 HB-01）：accumulator 边界归一化容差 = fixedDt × 1e-9。
 *
 * 只吸附浮点运算在「整步边界」附近留下的尾差，远小于任何真实子步相位（如半步余量），
 * 不会抹平不同逻辑相位。与 December W-226 / November W-262 同式。
 */
const JAN_PHASE_EPSILON_RATIO = 1e-9;

function janPhaseTolerance(fixedDt: number): number {
  return fixedDt * JAN_PHASE_EPSILON_RATIO;
}

function normalizeJanPhase(accumulator: number, fixedDt: number): number {
  const tolerance = janPhaseTolerance(fixedDt);
  if (accumulator <= tolerance) return 0;
  if (Math.abs(accumulator - fixedDt) <= tolerance) return fixedDt;
  return accumulator;
}

/** 溢出后余量归一：夹到 [0, fixedDt)，把整步边界噪声归零而不是留成「差一点的一整步」。 */
function normalizeJanRemainder(remainder: number, fixedDt: number): number {
  if (!Number.isFinite(remainder)) return 0;
  const tolerance = janPhaseTolerance(fixedDt);
  if (remainder <= tolerance || fixedDt - remainder <= tolerance) return 0;
  return remainder;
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

export interface GameEngineOptions {
  config?: Partial<EngineConfig>;
  clips?: Record<string, AnimationClip>;
  hooks?: GameEventHooks;
  /** W-138/D-027：必填，引擎不内置回落；level.seed 由游戏层读后显式传入。 */
  seed: number;
  playerSpawnId?: string;
  entityTemplates?: Record<string, Partial<Entity3D>>;
  aiBehaviors?: readonly AIBehavior[];
  winWhenEnemiesDefeated?: boolean;
  rpg?: RpgConfigOptions;
}

export function createEntity(id: number, type: EntityType, pos: Vec3, overrides: Partial<Entity3D> = {}): Entity3D {
  const copy = cloneFidelity(overrides);
  const physics = createPhysicsBody({ ...copy.physics, pos: { ...pos } });
  return {
    facing: 0,
    pitch: 0,
    animState: 'idle',
    animFrame: 0,
    meta: {},
    hurtboxes: [],
    team: type === 'enemy' ? 1 : 0,
    friendlyFire: false,
    tags: [],
    active: true,
    ...copy,
    id,
    type,
    pos: { ...pos },
    physics,
    anim: copy.anim ?? createAnimState(copy.animState ?? 'idle'),
    visual: copy.visual ?? { color: type === 'enemy' ? [0.9, 0.25, 0.2, 1] : [0.25, 0.65, 0.95, 1], emissive: [0, 0, 0, 0], scale: vec3(0.8, 1.8, 0.8), model: 'box', visible: true },
  };
}

export function createBoxCollider(id: number, min: Vec3, max: Vec3, kind: Collider['kind'] = 'box', tag?: string): Collider {
  return {
    id, kind, min: { ...min }, max: { ...max }, oneway: kind === 'platform',
    // W-120：不写 undefined 值（D-025 采甲：构造点条件展开，缺省即缺键）
    ...(tag !== undefined ? { tag } : {}),
  };
}

export function createArenaLevel(overrides: Partial<LevelConfig> = {}): LevelConfig {
  return {
    id: 1,
    name: 'January Arena',
    seed: 1337,
    bounds: { min: vec3(-30, -8, -30), max: vec3(30, 30, 30) },
    spawnPoints: [
      { id: 'player', pos: vec3(0, 0.01, 0), yaw: 0, type: 'player' },
      { id: 'enemy', pos: vec3(0, 0.01, 5), yaw: Math.PI, type: 'enemy', enemyId: 'grunt' },
    ],
    colliders: [
      createBoxCollider(1, vec3(-30, -1, -30), vec3(30, 0, 30), 'box', 'ground'),
      createBoxCollider(2, vec3(-4, 0, -3), vec3(4, 1, -1), 'box', 'cover'),
      createBoxCollider(3, vec3(5, 0, 2), vec3(9, 1, 6), 'platform', 'platform'),
    ],
    navCellSize: 1,
    gravity: 24,
    timeLimit: 0,
    triggers: [],
    ambientColor: [0.28, 0.32, 0.4, 1],
    fogColor: [0.06, 0.08, 0.12, 1],
    fogNear: 24,
    fogFar: 70,
    ...overrides,
  };
}

function finiteVec3(value: Vec3 | undefined): boolean {
  return value !== undefined && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
}

function validWeapon(weapon: WeaponState | undefined): boolean {
  if (!weapon) return true;
  const definition = weapon.definition;
  return !!definition && finiteVec3(definition.knockback) && Array.isArray(definition.flags)
    && [definition.damage, definition.hitPause, definition.hitStun, definition.guardStun].every(value => Number.isFinite(value) && value >= 0)
    && [definition.fireInterval, definition.magazineSize, definition.reserveAmmo, definition.reloadFrames].every(value => Number.isInteger(value) && value >= 0)
    && definition.range > 0 && Number.isFinite(definition.range) && definition.magazineSize > 0 && definition.reloadFrames > 0
    && Number.isInteger(weapon.ammo) && weapon.ammo >= 0 && weapon.ammo <= definition.magazineSize
    && Number.isInteger(weapon.reserveAmmo) && weapon.reserveAmmo >= 0
    && Number.isInteger(weapon.cooldown) && weapon.cooldown >= 0
    && Number.isInteger(weapon.reloadTimer) && weapon.reloadTimer >= 0;
}

function validCombat(combat: Entity3D['combat']): boolean {
  if (!combat) return true;
  return [combat.hp, combat.maxHp, combat.guard, combat.maxGuard, combat.mp, combat.maxMp, combat.attackBonus, combat.defense, combat.moveSpeedMultiplier]
    .every(value => Number.isFinite(value) && value >= 0)
    && combat.maxHp > 0 && combat.hp <= combat.maxHp && combat.moveSpeedMultiplier > 0
    && Array.isArray(combat.statusEffects) && !!combat.cooldowns && typeof combat.cooldowns === 'object';
}

function mergeInput(a: InputFrame | undefined, b: InputFrame | undefined): InputFrame {
  if (!a) return b ? cloneFidelity(b) : emptyInput();
  if (!b) return cloneFidelity(a);
  return {
    move: { ...b.move },
    look: { x: a.look.x + b.look.x, y: a.look.y + b.look.y },
    jump: a.jump || b.jump,
    attack: a.attack || b.attack,
    special: a.special || b.special,
    dash: a.dash || b.dash,
    guard: b.guard,
    reload: a.reload || b.reload,
    cameraZoom: (a.cameraZoom ?? 0) + (b.cameraZoom ?? 0),
    toggleFirstPerson: Boolean(a.toggleFirstPerson || b.toggleFirstPerson),
    timestamp: b.timestamp,
  };
}

function mergeAIGameControls(ai: InputFrame, human: InputFrame): InputFrame {
  const humanMoving = Math.hypot(human.move.x, human.move.y) > 0;
  return {
    move: humanMoving ? { ...human.move } : { ...ai.move },
    look: { x: ai.look.x + human.look.x, y: ai.look.y + human.look.y },
    jump: ai.jump || human.jump,
    attack: ai.attack || human.attack,
    special: ai.special || human.special,
    dash: ai.dash || human.dash,
    guard: ai.guard || human.guard,
    reload: ai.reload || human.reload,
    cameraZoom: (ai.cameraZoom ?? 0) + (human.cameraZoom ?? 0),
    toggleFirstPerson: Boolean(ai.toggleFirstPerson || human.toggleFirstPerson),
    timestamp: human.timestamp,
  };
}

export class GameEngine {
  state: GameState;
  config: EngineConfig;
  clips: Record<string, AnimationClip>;
  hooks: GameEventHooks;
  lastFrameEvents: FrameEvent[] = [];
  private readonly aigameContract: ControlStateBook;
  private options: GameEngineOptions;
  /** W-239：构造时的关卡配置（克隆留档）——供 `createInitialSnapshot(seed)` 按同一配置重建干净开局。 */
  private readonly initialLevel: LevelConfig;
  private rpg: RpgProfile;
  private rng: ReturnType<typeof createPRNG>;
  private pendingInput?: InputFrame;
  private paused = false;
  private aigameInput?: InputFrame;
  private recording = false;
  private recordingInputs: InputFrame[] = [];
  private recordingChecksums: number[] = [];
  private recordingOperations: ReplayOperation[] = [];
  private recordingOperationChecksums: number[] = [];
  private initialRecordingSnapshot?: ReplayData['initialSnapshot'];
  private initialRecordingPendingInput?: InputFrame;
  private initialRecordingAigameControl?: ReplayData['initialAigameControl'];
  private initialRecordingAigameInput?: ReplayData['initialAigameInput'];
  private hadEnemies = false;
  private playerSpawnId?: string;
  private simulationDepth = 0;

  constructor(level: LevelConfig, options: GameEngineOptions) {
    // W-138/D-027：校验必须在任何 options 属性访问之前——JS 宿主/JSON.parse/as any
    // 漏传整个 options 时，先读 options.aiBehaviors 会抛 TypeError 而非 seed 错误。
    if (!options || !Number.isSafeInteger(options.seed)) {
      const seed = options?.seed;
      throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    const resolvedConfig: EngineConfig = { ...DEFAULT_ENGINE_CONFIG, gravity: level.gravity, ...options.config };
    // W-270（阶段十七 HB-13）：时钟配置非法时在触碰任何实例状态之前早爆。
    assertValidEngineConfig(resolvedConfig);
    this.options = { ...options, aiBehaviors: [...(options.aiBehaviors ?? DEFAULT_AI_BEHAVIORS)] };
    this.initialLevel = cloneFidelity(level);
    const rpg = new RpgProfile(resolveRpgConfig(options.rpg));
    this.config = resolvedConfig;
    this.clips = cloneFidelity(options.clips ?? DEFAULT_CLIPS);
    this.hooks = options.hooks ?? {};
    // W-138/D-027：拆掉 options.seed ?? level.seed 回落；level.seed 由应用读后显式传入。
    this.rng = createPRNG(options.seed);
    const spawn = level.spawnPoints.find(point => point.id === options.playerSpawnId && point.type === 'player')
      ?? level.spawnPoints.find(point => point.type === 'player');
    // W-120：不写 undefined 值（D-025 采甲：赋值型改「有值才赋」，读法为真值判断）
    if (spawn) this.playerSpawnId = spawn.id;
    const playerPos = spawn?.pos ?? vec3();
    this.state = {
      version: JAN_ENGINE_VERSION,
      levelId: level.id,
      level: cloneFidelity(level),
      status: 'playing',
      time: 0,
      timeLimit: level.timeLimit,
      entities: [],
      playerId: 1,
      camera: { position: vec3(0, 6, -10), target: add3(playerPos, vec3(0, 1, 0)), yaw: 0, pitch: 0.45, distance: 10, fov: Math.PI / 3, near: 0.1, far: 150, firstPerson: false },
      rngSeed: options.seed,
      rngState: this.rng.getState(),
      nextEntityId: 1,
      accumulator: 0,
      frame: 0,
      timeScale: 1,
      flags: {},
      stats: { deaths: 0, kills: 0, damageDealt: 0, damageTaken: 0, itemsCollected: 0 },
      rpg: rpg.state,
      triggerStates: Object.fromEntries(level.triggers.map(trigger => [trigger.id, { inside: false, fired: false, cooldown: 0 } satisfies TriggerRuntimeState])),
      hitPause: null,
      screenShakes: [],
    };
    this.rpg = rpg;
    this.loadSpawnPoints();
    this.syncPlayerStats();
    this.updateCamera();
    this.aigameContract = createControlStateBook();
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

  /**
   * W-239：按目标种子与构造时同一配置生成「干净开局」快照——**纯初始化口**（`01 §4.5` 不变量 3/6）。
   *
   * 直接走构造器的初始化路径（同一份构造关卡配置／clips／rpg／aiBehaviors／entityTemplates／
   * playerSpawnId／config，只换种子）：以该种子新建实例后取 `getSnapshot()`，因此与「以该种子全新
   * 创建一局」逐字段一致（`rngSeed`／`rngState` 与按种子生成的初始布局／实体都是该种子的干净初态），
   * 不是只改旧快照的随机数字段。
   *
   * 纯：不读写本引擎的任何运行时状态；**不向宿主重放 `onEntityCreate`**（构造临时实例时 hooks 传空对象，
   * 初始状态不依赖钩子）；不消耗本引擎的随机源。适配器 `reset({ seed })` 取得本快照后 `restoreSnapshot` 即完成重置。
   */
  createInitialSnapshot(seed: number): ReplayData['initialSnapshot'] {
    if (!Number.isSafeInteger(seed)) {
      throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}——漏传或 NaN/Infinity 会静默变成 0，导致所有实例共用同一随机序列`);
    }
    const fresh = new GameEngine(cloneFidelity(this.initialLevel), { ...this.options, seed, hooks: {} });
    return fresh.getSnapshot();
  }

  /**
   * W-235：与 December 同口径——ENSO 同帧多意图会连续多次 setAIGameInput（如 jump 后接 move），
   * 尚未被固定步边界消费的边沿位（jump/attack/special/dash/reload）不清除：后到的非冲突投递
   * 不得吞掉已受理的边沿。已消费的边沿由 applyStep 清零，不会被下一次 setAIGameInput 复活。
   * 录制回放同样记录合并后的输入（否则回放会丢掉被保留的边沿）。
   */
  setAIGameInput(input: InputFrame): void {
    const next = cloneFidelity(input);
    if (this.aigameInput) {
      next.jump ||= this.aigameInput.jump;
      next.attack ||= this.aigameInput.attack;
      next.special ||= this.aigameInput.special;
      next.dash ||= this.aigameInput.dash;
      next.reload ||= this.aigameInput.reload;
    }
    this.aigameInput = next;
    if (this.recording) {
      this.recordingOperationChecksums.push(checksum(this.state));
      this.recordingOperations.push({ type: 'aigame', control: this.aigameContract.captureControl(), input: cloneFidelity(next) });
    }
  }

  get player(): Entity3D | undefined {
    return this.state.entities.find(entity => entity.id === this.state.playerId);
  }

  get progression(): JanuaryRpgProfileAccess {
    const engine = this;
    return {
      get config() { return cloneFidelity(engine.rpg.config); },
      get state() { return cloneFidelity(engine.rpg.state); },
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
    return this.runRpgOperation({ type: 'use', itemId }, () => this.rpg.useItem(itemId, this.player?.combat));
  }

  spendAttribute(attribute: RpgAttribute): RpgResult {
    return this.runRpgOperation({ type: 'spend-attribute', attribute }, () => this.rpg.spendAttribute(attribute));
  }

  claimDeathReward(entityId: number | string, reward?: DeathReward): DeathRewardResult {
    const id = String(entityId);
    // W-120：RpgOperation 归属 shared 包（类型不在本包），exactOptionalPropertyTypes 下
    // 不能把 undefined 写进 reward 键，故按「有值才带键」构造。
    const operation: RpgOperation = reward !== undefined
      ? { type: 'death-reward', entityId: id, reward }
      : { type: 'death-reward', entityId: id };
    return this.runRpgOperation(operation, () => this.rpg.claimDeathReward(id, reward));
  }

  private runRpgOperation<T extends RpgResult>(operation: RpgOperation, apply: () => T): T {
    if (this.recording && this.simulationDepth === 0) {
      this.recordingOperations.push({ type: 'rpg', operation: cloneFidelity(operation) });
      this.recordingOperationChecksums.push(checksum(this.state));
    }
    const result = apply();
    if (result.accepted) this.syncPlayerStats();
    return result;
  }

  private applyRpgOperation(operation: RpgOperation): RpgResult | XpGainResult {
    let result: RpgResult | XpGainResult;
    switch (operation.type) {
      case 'gain-xp': result = this.rpg.gainXp(operation.amount); break;
      case 'grant-item': result = this.rpg.addItem(operation.itemId, operation.quantity); break;
      case 'remove-item': result = this.rpg.removeItem(operation.itemId, operation.quantity); break;
      case 'buy': result = this.rpg.buyItem(operation.itemId, operation.quantity); break;
      case 'sell': result = this.rpg.sellItem(operation.itemId, operation.quantity); break;
      case 'equip': result = this.rpg.equipItem(operation.itemId); break;
      case 'unequip': result = this.rpg.unequipItem(operation.slot); break;
      case 'use': result = this.rpg.useItem(operation.itemId, this.player?.combat); break;
      case 'spend-attribute': result = this.rpg.spendAttribute(operation.attribute); break;
      case 'death-reward': result = this.rpg.claimDeathReward(operation.entityId, operation.reward); break;
      default: throw new Error('Unknown January RPG operation');
    }
    if (result.accepted) this.syncPlayerStats();
    return result;
  }

  private syncPlayerStats(): void {
    const player = this.player;
    if (!player?.combat) return;
    const stats = this.rpg.derivedStats;
    const combat = player.combat;
    const hpGain = Math.max(0, stats.maxHp - combat.maxHp);
    const mpGain = Math.max(0, stats.maxMp - combat.maxMp);
    combat.maxHp = stats.maxHp;
    combat.maxMp = stats.maxMp;
    combat.hp = clamp(combat.hp + hpGain, 0, combat.maxHp);
    combat.mp = clamp(combat.mp + mpGain, 0, combat.maxMp);
    combat.attackBonus = stats.attack;
    combat.defense = stats.defense;
    combat.moveSpeedMultiplier = stats.moveSpeed;
    const itemId = this.rpg.state.equipment.weapon;
    const weapon = itemId ? this.rpg.config.items[itemId]?.weapon : undefined;
    const markedItemId = typeof player.meta.rpgWeaponItemId === 'string' ? player.meta.rpgWeaponItemId : null;
    if (weapon && itemId) {
      if (!player.weapon || markedItemId !== itemId) player.weapon = createWeaponState(weapon);
      player.meta.rpgWeaponItemId = itemId;
    } else if (itemId) {
      if (markedItemId && this.rpg.config.items[markedItemId]?.weapon) delete player.weapon;
      player.meta.rpgWeaponItemId = itemId;
    } else if (markedItemId) {
      delete player.weapon;
      delete player.meta.rpgWeaponItemId;
    }
  }

  private claimEntityDeathReward(entity: Entity3D): DeathRewardResult {
    const rewardId = entity.meta.rewardId;
    const reward = entity.type === 'enemy' && typeof rewardId === 'string'
      ? this.rpg.config.rewards[rewardId]
      : undefined;
    return this.claimDeathReward(entity.id, reward);
  }

  private processDeathRewards(): void {
    for (const entity of this.state.entities) {
      if (entity.combat && entity.combat.hp <= 0) this.claimEntityDeathReward(entity);
    }
  }

  random(): number {
    const value = this.rng.next();
    this.state.rngState = this.rng.getState();
    return value;
  }

  registerClip(clip: AnimationClip): void {
    this.clips[clip.name] = cloneFidelity(clip);
  }

  queueInput(input: InputFrame): void {
    if (this.recording) {
      this.recordingOperations.push({ type: 'input', input: cloneFidelity(input) });
      this.recordingOperationChecksums.push(checksum(this.state));
    }
    this.pendingInput = mergeInput(this.pendingInput, input);
  }

  setInput(input: InputFrame): void {
    this.queueInput(input);
  }

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.state.accumulator = 0;
  }

  /** 暂停中精确推进一个固定步；未暂停时不动作。 */
  stepOnce(): boolean {
    if (!this.paused) return false;
    this.state.accumulator = 0;
    return this.step();
  }

  advance(deltaSeconds: number): number {
    // W-262（阶段十七 HB-01／原单补正）：非法 deltaTime（NaN／Infinity／负数）一律抛错（RangeError + 公共码 invalid-delta），不再静默返回 0。
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
      throw annotateErrorWithCode(new RangeError('deltaSeconds 必须是非负有限数'), SHARED_ERROR_CODES.INVALID_DELTA);
    }
    if (this.paused || this.state.status !== 'playing') return 0;
    if (this.recording) this.recordingOperations.push({ type: 'advance', deltaSeconds });
    const fixedDt = this.config.fixedDt;
    // W-262：取消 0.25s 预夹断——单次推进上限只由 maxSubSteps 表达；累加后做边界归一化。
    this.state.accumulator = normalizeJanPhase(this.state.accumulator + deltaSeconds * this.state.timeScale, fixedDt);
    let steps = 0;
    while (this.state.accumulator >= fixedDt && steps < this.config.maxSubSteps) {
      this.state.accumulator = normalizeJanPhase(this.state.accumulator - fixedDt, fixedDt);
      this.simulationDepth++;
      try {
        this.applyStep(emptyInput());
      } finally {
        this.simulationDepth--;
      }
      steps++;
    }
    // W-262：超限 discard——只留 [0, fixedDt) 小数余量并做边界归一，不再清零丢相位。
    if (steps === this.config.maxSubSteps && this.state.accumulator >= fixedDt) {
      this.state.accumulator = normalizeJanRemainder(this.state.accumulator % fixedDt, fixedDt);
    }
    if (this.recording) this.recordingOperationChecksums.push(checksum(this.state));
    return steps;
  }

  step(input?: InputFrame): boolean {
    // W-262（阶段十七 HB-01）：step() 仅允许在固定步边界调用；非边界响亮报错，抛前不改任何真值
    // （含不写回放记录数组），不静默制造 time/accumulator 的永久相位错位。
    if (this.state.accumulator > janPhaseTolerance(this.config.fixedDt)) {
      throw januaryError(
        `step() 只能在固定步边界调用（accumulator 应为 0），当前为 ${String(this.state.accumulator)}；` +
        '请先用 advance() 完成当前步边界，或统一改用 advance() 推进',
        'step-phase-misaligned',
      );
    }
    if (this.recording) this.recordingOperations.push({ type: 'step', ...(input ? { input: cloneFidelity(input) } : {}) });
    this.simulationDepth++;
    let stepped: boolean;
    try {
      stepped = this.applyStep(input);
    } finally {
      this.simulationDepth--;
    }
    if (this.recording) this.recordingOperationChecksums.push(checksum(this.state));
    return stepped;
  }

  private applyStep(input?: InputFrame): boolean {
    if (this.state.status !== 'playing') return false;
    const supplied = mergeInput(input, this.pendingInput);
    const controlled = this.aigameInput ? mergeAIGameControls(this.aigameInput, supplied) : supplied;
    // W-120：不写 undefined 值（D-025 采甲：赋值型改删键；读法均为真值判断）
    delete this.pendingInput;
    if (this.state.hitPause) {
      this.pendingInput = mergeInput(this.pendingInput, supplied);
      this.state.hitPause.timer--;
      if (this.state.hitPause.timer <= 0) this.state.hitPause = null;
      return false;
    }
    const applied = cloneFidelity(controlled);
    if (this.aigameInput) {
      this.aigameInput.jump = false;
      this.aigameInput.attack = false;
      this.aigameInput.special = false;
      this.aigameInput.dash = false;
      this.aigameInput.reload = false;
      this.aigameInput.cameraZoom = 0;
      this.aigameInput.toggleFirstPerson = false;
      this.aigameInput.look = { x: 0, y: 0 };
    }
    this.lastFrameEvents = [];
    this.state.frame++;
    // W-262（阶段十七 HB-01）：time 恒由整数逻辑步计数派生，禁止浮点累加漂移。
    this.state.time = this.state.frame * this.config.fixedDt;
    this.state.rngState = this.rng.getState();
    if (this.recording) {
      this.recordingInputs.push(applied);
      this.recordingChecksums.push(checksum(this.state));
    }

    const player = this.player;
    if (!player) return false;
    if (player.ai) player.aiInput = updateAI(player, this.state, this.options.aiBehaviors ?? [], this.config.fixedDt);
    const playerInput = player.aiInput ?? applied;
    this.applyPlayerInput(playerInput);
    this.applyEntityInput(player, playerInput, true);

    const traversedAttacks: ActiveAttack[] = [];
    for (let index = 0; index < this.state.entities.length; index++) {
      const entity = this.state.entities[index]!;
      if (!entity.active) continue;
      if (entity.type !== 'projectile') {
        if (entity.id !== player.id) {
          if (entity.ai) entity.aiInput = updateAI(entity, this.state, this.options.aiBehaviors ?? [], this.config.fixedDt);
          this.applyEntityInput(entity, entity.aiInput ?? emptyInput(), false);
        }
        const controlBlocked = !entity.physics || entity.physics.controlLockFrames > 0 || (entity.combat?.stunTimer ?? 0) > 0
          || entity.combat?.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun');
        if (controlBlocked && entity.physics) entity.physics.moveInput = vec3();
        if (entity.physics) {
          const slow = entity.combat?.statusEffects.filter(effect => effect.type === 'slow').reduce((sum, effect) => sum + effect.stacks, 0) ?? 0;
          const speed = this.config.moveSpeed * Math.max(0.1, entity.combat?.moveSpeedMultiplier ?? 1) * Math.max(0.3, 1 - slow * 0.15);
          integrateBody(entity.physics, this.state.level.colliders, { ...this.config, moveSpeed: speed }, this.config.fixedDt, this.state.level.bounds);
          entity.pos = { ...entity.physics.pos };
          if (Math.hypot(entity.physics.vel.x, entity.physics.vel.z) > 0.2 && !controlBlocked && !(entity.id === player.id && entity.weapon)) entity.facing = Math.atan2(entity.physics.vel.x, entity.physics.vel.z);
        }
      }
      const animated = stepAnimation(entity, this.clips, this.config.fixedDt);
      this.state.entities[index] = animated.entity;
      for (const hitbox of animated.hitboxes) {
        traversedAttacks.push({
          attacker: animated.entity,
          hitbox,
          center: add3(animated.entity.pos, rotateYawPitch(add3(vec3(0, 0.9, 0), hitbox.offset), animated.entity.facing, animated.entity.pitch)),
        });
      }
      this.emitEvents(animated.entity, animated.events);
    }

    separateEntityList(this.state.entities);
    for (const entity of this.state.entities) {
      if (entity.physics && entity.type !== 'projectile') {
        resolveBodyColliders(entity.physics, this.state.level.colliders);
        entity.pos = { ...entity.physics.pos };
      }
    }
    updateProjectiles(this.state, this.config.fixedDt);
    resolveCombat(this.state, this.clips, this.hooks, traversedAttacks);
    for (const entity of this.state.entities) {
      if (!entity.active || !entity.combat) continue;
      if (tickWeaponState(entity, this.config.fixedDt)) {
        this.emitEvents(entity, [{ frame: this.state.frame, id: this.state.frame * 1000 + this.lastFrameEvents.length, type: 'custom', data: { event: 'reload-complete', entityId: entity.id, ammo: entity.weapon!.ammo, reserveAmmo: entity.weapon!.reserveAmmo } }]);
      }
      if (tickCombatState(entity, this.config.fixedDt, this.state)) {
        this.state.stats.kills++;
        this.hooks.onDeath?.(entity, this.state);
      }
    }
    this.processDeathRewards();
    this.updateTriggers(playerInput);
    this.updateEffects();
    this.checkOutcome();
    this.cleanupEntities();
    this.checkVictory();
    this.updateCamera();
    this.state.rngState = this.rng.getState();
    if (this.recording) this.recordingChecksums[this.recordingChecksums.length - 1] = checksum(this.state);
    return true;
  }

  private applyPlayerInput(input: InputFrame): void {
    if (this.state.status !== 'playing') return;
    const camera = this.state.camera;
    camera.yaw -= input.look.x * 0.0025;
    camera.pitch = clamp(camera.pitch + input.look.y * 0.002, -0.12, 1.15);
    const zoom = Number.isFinite(input.cameraZoom) ? input.cameraZoom! : 0;
    camera.distance = clamp(camera.distance - zoom * CAMERA_ZOOM_SCALE, CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE);
    if (input.toggleFirstPerson) camera.firstPerson = !camera.firstPerson;
  }

  private applyEntityInput(entity: Entity3D, input: InputFrame, cameraRelative: boolean): void {
    if (!entity.physics || !entity.active) return;
    const blocked = entity.physics.controlLockFrames > 0 || (entity.combat?.stunTimer ?? 0) > 0
      || entity.combat?.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun');
    const controlYaw = cameraRelative ? this.state.camera.yaw : entity.facing;
    if (cameraRelative && entity.weapon) {
      entity.facing = controlYaw;
      entity.pitch = -this.state.camera.pitch;
    }
    const length = Math.hypot(input.move.x, input.move.y);
    if (!blocked && length > 0.08) {
      if (!(cameraRelative && entity.weapon)) entity.facing = angleLerp(entity.facing, controlYaw - Math.atan2(input.move.x, input.move.y), 0.45);
      entity.physics.moveInput = movementToWorld(input.move, controlYaw);
    } else {
      entity.physics.moveInput = vec3();
    }
    if (blocked) return;
    if (input.jump) entity.physics.jumpBufferFrames = this.config.jumpBufferFrames;
    entity.physics.jumpPressed = input.jump;
    if (entity.combat) entity.combat.guarding = input.guard && entity.combat.guard > 0;
    if (input.reload) startReload(entity);
    if (input.attack) {
      if (entity.weapon) {
        const aim = this.config.useCameraAim && entity.id === this.state.playerId
          ? resolveCameraPose(entity.pos, this.state.camera).aim
          : undefined;
        const shot = fireHitscan(entity, this.state, this.hooks, aim);
        if (shot) this.emitEvents(entity, [{ frame: this.state.frame, id: this.state.frame * 1000 + this.lastFrameEvents.length, type: 'custom', data: { event: 'hitscan', entityId: entity.id, origin: shot.muzzleOrigin, aimOrigin: shot.origin, direction: shot.direction, endpoint: shot.endpoint, targetId: shot.target?.id ?? null, damage: shot.hit?.damage ?? 0 } }]);
      } else this.playEntityClip(entity, 'attack');
    }
    if (input.dash && (entity.combat?.cooldowns.dash ?? 0) <= 0) {
      const forward = rotateY(vec3(0, 0, 1), entity.facing);
      entity.physics.vel = add3(entity.physics.vel, mul3(forward, 18));
      entity.physics.controlLockFrames = 8;
      if (entity.combat) { entity.combat.cooldowns.dash = 45; entity.combat.invulnTimer = Math.max(entity.combat.invulnTimer, 7); }
      this.playEntityClip(entity, 'dash', true);
    }
    if (input.special && entity.skills) {
      const name = Object.keys(entity.skills).sort()[0];
      if (name && tryUseSkill(entity, name)) {
        this.playEntityClip(entity, entity.skills[name]!.animation, true);
        const projectile = entity.skills[name]!.projectile;
        if (projectile) this.spawnSkillProjectile(entity, name, projectile);
      }
    }
  }

  private playEntityClip(entity: Entity3D, name: string, force = false): void {
    const played = playClip(entity, this.clips, name, force);
    if (played === entity) return;
    entity.anim = played.anim;
    entity.animState = played.animState;
    entity.animFrame = played.animFrame;
  }

  private spawnSkillProjectile(owner: Entity3D, name: string, definition: NonNullable<NonNullable<Entity3D['skills']>[string]['projectile']>): void {
    const id = this.state.nextEntityId++;
    const forward = rotateYawPitch(vec3(0, 0, 1), owner.facing, owner.pitch);
    const pos = add3(add3(owner.pos, vec3(0, 1.15, 0)), mul3(forward, 1));
    const projectile = createEntity(id, 'projectile', pos, {
      facing: owner.facing,
      pitch: owner.pitch,
      team: owner.team,
      friendlyFire: owner.friendlyFire,
      visual: { color: [0.3, 0.8, 1, 1], emissive: [0.2, 0.6, 1, 1], scale: mul3(definition.hitbox.size, 0.5), model: 'sphere', visible: true },
      animState: 'idle',
      projectile: {
        ownerId: owner.id,
        hitbox: cloneFidelity({ ...definition.hitbox, flags: [...definition.hitbox.flags, 'projectile' as const] }),
        velocity: rotateYawPitch(definition.velocity, owner.facing, owner.pitch),
        gravity: definition.gravity ? { ...definition.gravity } : vec3(),
        lifetime: definition.lifetime ?? 180,
        hitTargets: [],
        despawnOnHit: definition.despawnOnHit ?? true,
        pierce: definition.pierce ?? 0,
      },
      meta: { skill: name },
    });
    this.state.entities.push(projectile);
    this.hooks.onEntityCreate?.(projectile, this.state);
  }

  private emitEvents(entity: Entity3D, events: FrameEvent[]): void {
    for (const event of events) {
      const emitted = { ...event, frame: this.state.frame, id: event.id, data: cloneFidelity(event.data) };
      this.lastFrameEvents.push(emitted);
      this.hooks.onFrameEvent?.(entity, emitted, this.state);
      if (emitted.type === 'shake') this.state.screenShakes.push({ timer: Number(emitted.data.duration ?? 12), totalFrames: Number(emitted.data.duration ?? 12), intensity: Number(emitted.data.intensity ?? 4), frequency: Number(emitted.data.frequency ?? 1), offset: vec3() });
    }
  }

  private updateEffects(): void {
    for (const shake of this.state.screenShakes) {
      shake.timer--;
      const envelope = Math.max(0, shake.timer / Math.max(1, shake.totalFrames));
      shake.offset = vec3(Math.sin(this.state.frame * shake.frequency) * shake.intensity * envelope, Math.cos(this.state.frame * shake.frequency * 1.3) * shake.intensity * envelope, 0);
    }
    this.state.screenShakes = this.state.screenShakes.filter(shake => shake.timer > 0);
  }

  private cleanupEntities(): void {
    const retained: Entity3D[] = [];
    const killY = this.state.level.bounds.min.y - 10;
    for (const entity of this.state.entities) {
      const alive = (entity.combat?.hp ?? 1) > 0;
      if (entity.active && alive && entity.pos.y < killY) {
        entity.active = false;
        applyEnvironmentalDamage(entity, this.state);
        if (entity.type === 'enemy') this.state.stats.kills++;
        this.claimEntityDeathReward(entity);
        this.hooks.onDeath?.(entity, this.state);
      }
      if (entity.active && (entity.combat?.hp ?? 1) > 0) retained.push(entity);
      else this.hooks.onEntityDestroy?.(entity.id, this.state);
    }
    this.state.entities = retained;
  }

  private checkOutcome(): void {
    const player = this.player;
    if (!player || this.state.status !== 'playing') return;
    if (player.combat && player.combat.hp <= 0) {
      this.state.status = 'lost:hp';
      this.state.stats.deaths++;
      this.state.loseContext = { code: 'hp', messageKey: 'defeat', finalScore: this.state.stats.kills * 100 };
    } else if (player.pos.y < this.state.level.bounds.min.y - 10) {
      this.state.status = 'lost:fall';
      this.state.stats.deaths++;
      this.state.loseContext = { code: 'fall', messageKey: 'fall', finalScore: this.state.stats.kills * 100 };
    } else if (this.state.timeLimit > 0 && this.state.time >= this.state.timeLimit) {
      this.state.status = 'lost:time';
      this.state.loseContext = { code: 'time', messageKey: 'timeout', finalScore: this.state.stats.kills * 100 };
    }
  }

  private checkVictory(): void {
    if (this.state.status !== 'playing' || this.options.winWhenEnemiesDefeated === false || !this.hadEnemies) return;
    if (this.state.entities.some(entity => entity.type === 'enemy' && entity.active && (entity.combat?.hp ?? 1) > 0)) return;
    this.state.status = 'won';
    this.hooks.onLevelComplete?.(this.state);
  }

  private updateTriggers(input: InputFrame): void {
    const player = this.player;
    if (!player) return;
    const playerBox = player.physics ? aabbFromBody(player.physics) : { min: sub3(player.pos, vec3(0.4, 0.9, 0.4)), max: add3(player.pos, vec3(0.4, 0.9, 0.4)) };
    for (const trigger of this.state.level.triggers) {
      const runtime = this.state.triggerStates[trigger.id]!;
      runtime.cooldown = Math.max(0, runtime.cooldown - 1);
      const inside = playerBox.min.x < trigger.bounds.max.x && playerBox.max.x > trigger.bounds.min.x
        && playerBox.min.y < trigger.bounds.max.y && playerBox.max.y > trigger.bounds.min.y
        && playerBox.min.z < trigger.bounds.max.z && playerBox.max.z > trigger.bounds.min.z;
      let condition = false;
      if (trigger.condition.type === 'enter') condition = inside && !runtime.inside && trigger.condition.tags.some(tag => player.tags.includes(tag));
      if (trigger.condition.type === 'leave') condition = !inside && runtime.inside && trigger.condition.tags.some(tag => player.tags.includes(tag));
      if (trigger.condition.type === 'press') condition = input[trigger.condition.button];
      if (trigger.condition.type === 'flag') condition = this.state.flags[trigger.condition.flag] === trigger.condition.value;
      runtime.inside = inside;
      const available = trigger.type === 'repeat' ? runtime.cooldown <= 0 : trigger.type === 'toggle' ? runtime.cooldown <= 0 : !runtime.fired;
      if (!condition || !available) continue;
      runtime.fired = trigger.type === 'toggle' ? !runtime.fired : true;
      runtime.cooldown = trigger.cooldown;
      this.hooks.onTrigger?.(trigger, this.state);
      for (const action of trigger.actions) this.applyTriggerAction(action);
    }
  }

  private applyTriggerAction(action: LevelTrigger['actions'][number]): void {
    if (action.type === 'spawn') this.spawnAt(action.spawnPointId);
    if (action.type === 'despawn') {
      const entity = this.state.entities.find(item => item.id === action.entityId);
      if (entity) entity.active = false;
    }
    if (action.type === 'set-flag') this.state.flags[action.flag] = action.value;
    if (action.type === 'camera-shake') this.state.screenShakes.push({ timer: action.duration, totalFrames: action.duration, intensity: action.intensity, frequency: 1, offset: vec3() });
    if (action.type === 'dialogue') this.lastFrameEvents.push({ frame: this.state.frame, id: this.state.frame * 1000 + this.lastFrameEvents.length, type: 'custom', data: { dialogue: action.id } });
    if (action.type === 'win') { this.state.status = 'won'; this.hooks.onLevelComplete?.(this.state); }
  }

  private loadSpawnPoints(): void {
    for (const spawn of this.state.level.spawnPoints) {
      if (spawn.type === 'player' && spawn.id !== this.playerSpawnId) continue;
      this.spawnAt(spawn.id, spawn);
    }
    this.hadEnemies = this.state.entities.some(entity => entity.type === 'enemy');
  }

  private spawnAt(id: string, knownSpawn?: SpawnPoint): Entity3D | undefined {
    const spawn = knownSpawn ?? this.state.level.spawnPoints.find(point => point.id === id);
    if (!spawn || spawn.conditions?.some(condition => this.state.flags[condition.flag] !== condition.value)) return undefined;
    if (spawn.type === 'player' && this.player) return undefined;
    const template = spawn.type === 'player'
      ? { type: 'player' as const, team: 0, combat: createCombatState(), physics: createPhysicsBody({ collisionFilter: { ...PLAYER_FILTER } }), hurtboxes: [createHurtbox()] }
      : spawn.type === 'enemy'
        ? { type: 'enemy' as const, team: 1, combat: createCombatState({ hp: 60, maxHp: 60 }), physics: createPhysicsBody({ collisionFilter: { ...ENEMY_FILTER } }), hurtboxes: [createHurtbox()] }
        : { type: spawn.type === 'item' ? 'item' as const : 'prop' as const };
    const overrides = spawn.enemyId ? this.options.entityTemplates?.[spawn.enemyId] : undefined;
    const entityId = this.state.nextEntityId++;
    const entity = createEntity(entityId, spawn.type === 'enemy' ? 'enemy' : spawn.type === 'player' ? 'player' : spawn.type === 'item' ? 'item' : 'prop', spawn.pos, { ...template, ...cloneFidelity(overrides ?? {}), facing: spawn.yaw ?? 0, meta: { spawnPointId: spawn.id, ...(overrides?.meta ?? {}) } });
    if (spawn.type === 'enemy' && entity.ai === undefined) entity.ai = createBlackboard(entity, this.state);
    if (spawn.type === 'player') {
      this.state.playerId = entity.id;
      entity.physics!.collisionFilter = { ...PLAYER_FILTER };
      entity.skills = {
        special: { animation: 'attack', mp: 20, cooldown: 60, projectile: { hitbox: { id: 'bolt', offset: vec3(), size: vec3(0.5, 0.5, 0.5), damage: 16, knockback: vec3(4, 1, 4), hitPause: 3, hitStun: 8, guardStun: 10, flags: ['projectile'] }, velocity: vec3(0, 0, 20), lifetime: 120 } },
        ...entity.skills,
      };
    }
    this.state.entities.push(entity);
    this.hooks.onEntityCreate?.(entity, this.state);
    return entity;
  }

  refreshCamera(): void {
    const player = this.player;
    if (!player) return;
    const camera = this.state.camera;
    if (this.config.useCameraAim) {
      const pose = resolveCameraPose(player.pos, camera);
      camera.position = pose.position;
      camera.target = pose.target;
      camera.distance = pose.distance;
      camera.aimOrigin = pose.aim.origin;
      camera.aimDirection = pose.aim.direction;
      return;
    }
    camera.target = add3(camera.target, mul3(sub3(add3(player.pos, vec3(0, 1.1, 0)), camera.target), 0.18));
    camera.position = cameraOrbit(camera);
  }

  private updateCamera(): void {
    this.refreshCamera();
  }

  createRenderFrame() {
    return createEngineRenderFrame(this);
  }

  getSnapshot(): ReplayData['initialSnapshot'] {
    return { version: JAN_ENGINE_VERSION, state: cloneFidelity(this.state), config: { ...this.config }, animationClips: cloneFidelity(this.clips), rpg: this.rpg.createSnapshot() };
  }

  restoreSnapshot(snapshot: ReplayData['initialSnapshot']): void {
    this.validateSnapshot(snapshot);
    this.paused = false;
    const rpg = new RpgProfile(snapshot.rpg.config, snapshot.rpg.state);
    this.config = { ...snapshot.config };
    this.clips = cloneFidelity(snapshot.animationClips);
    this.state = cloneFidelity(snapshot.state);
    this.state.rpg = rpg.state;
    this.rpg = rpg;
    this.rng.setState(this.state.rngState);
    this.syncPlayerStats();
    // W-120：不写 undefined 值（D-025 采甲：赋值型改删键）
    delete this.pendingInput;
    delete this.aigameInput;
    this.lastFrameEvents = [];
  }

  validateSnapshot(snapshot: ReplayData['initialSnapshot']): void {
    if (!snapshot || snapshot.version !== JAN_ENGINE_VERSION || !snapshot.state || !snapshot.config || !snapshot.animationClips || !snapshot.rpg) throw januaryError('Invalid January snapshot', 'snapshot-invalid');
    // W-264（阶段十七 HB-02）：RPG 快照版本与当前 RPG_VERSION 比对（与 Dec RpgProfile.fromSnapshot 同口径；
    // 旧实现直接 new RpgProfile(config,state)，不读外层 rpg.version，篡改版本可进入运行态）。
    if (snapshot.rpg.version !== RPG_VERSION || snapshot.rpg.config?.version !== RPG_VERSION) {
      throw annotateErrorWithCode(
        new Error(`Snapshot RPG version is invalid: expected ${RPG_VERSION}, got rpg.version=${String(snapshot.rpg.version)}, rpg.config.version=${String(snapshot.rpg.config?.version)}`),
        SHARED_ERROR_CODES.SNAPSHOT_INVALID,
      );
    }
    const rpg = new RpgProfile(snapshot.rpg.config, snapshot.rpg.state);
    if (checksum(rpg.state) !== checksum(snapshot.state.rpg)) throw new Error('Snapshot RPG state mismatch');
    const { state, config } = snapshot;
    if (!Array.isArray(state.entities) || !state.level || !Array.isArray(state.level.colliders) || !Array.isArray(state.level.spawnPoints) || !Array.isArray(state.level.triggers)) throw new Error('Snapshot is missing its level');
    if (!Number.isInteger(state.playerId) || state.playerId < 1 || !Number.isInteger(state.nextEntityId) || state.nextEntityId < 1) throw new Error('Snapshot entity IDs are invalid');
    // W-262（阶段十七 HB-01）：state.time 必须等于 frame × fixedDt（时间由整数帧派生，与 December 同式）。
    // W-264（阶段十七 HB-02）：补公共错误码 `snapshot-invalid`（message 保留原前缀并带诊断值）。
    const expectedTime = state.frame * config.fixedDt;
    if (!Number.isInteger(state.frame) || state.frame < 0 || !Number.isFinite(state.time) || state.time < 0
      || state.time !== expectedTime) {
      throw annotateErrorWithCode(
        new Error(`Snapshot time is invalid: frame=${String(state.frame)}, fixedDt=${String(config.fixedDt)}, expected=${String(expectedTime)}, got=${String(state.time)}`),
        SHARED_ERROR_CODES.SNAPSHOT_INVALID,
      );
    }
    if (!Number.isFinite(state.accumulator) || state.accumulator < 0 || !Number.isInteger(state.rngState)) throw new Error('Snapshot runtime state is invalid');
    if (!Number.isFinite(config.fixedDt) || config.fixedDt <= 0 || !Number.isInteger(config.maxSubSteps) || config.maxSubSteps <= 0) throw new Error('Snapshot config is invalid');
    if (config.useCameraAim !== undefined && typeof config.useCameraAim !== 'boolean') throw new Error('Snapshot camera config is invalid');
    const camera = state.camera;
    if (!camera || !finiteVec3(camera.position) || !finiteVec3(camera.target) || !Number.isFinite(camera.yaw) || !Number.isFinite(camera.pitch) || !Number.isFinite(camera.distance) || camera.distance < CAMERA_MIN_DISTANCE || camera.distance > CAMERA_MAX_DISTANCE || !Number.isFinite(camera.fov) || camera.fov <= 0 || camera.firstPerson !== undefined && typeof camera.firstPerson !== 'boolean') throw new Error('Snapshot camera is invalid');
    if (config.useCameraAim && (!finiteVec3(camera.aimOrigin) || !finiteVec3(camera.aimDirection) || Math.hypot(camera.aimDirection!.x, camera.aimDirection!.y, camera.aimDirection!.z) <= 1e-8)) throw new Error('Snapshot camera aim is invalid');
    if (![config.gravity, config.terminalVelocity, config.moveSpeed, config.acceleration, config.airAcceleration, config.jumpSpeed].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Snapshot physics config is invalid');
    if (state.levelId !== state.level.id) throw new Error('Snapshot level mismatch');
    const ids = new Set<number>();
    let maxId = 0;
    for (const entity of state.entities) {
      if (!entity || !Number.isInteger(entity.id) || entity.id < 1 || ids.has(entity.id) || !finiteVec3(entity.pos) || !validWeapon(entity.weapon) || !validCombat(entity.combat)) throw new Error('Snapshot entity data is invalid');
      ids.add(entity.id);
      maxId = Math.max(maxId, entity.id);
    }
    if (state.nextEntityId <= maxId) throw new Error('Snapshot nextEntityId is stale');
    if (state.status === 'playing' && !ids.has(state.playerId)) throw new Error('Snapshot is missing its player');
    const player = state.entities.find(entity => entity.id === state.playerId);
    if (player?.combat) {
      const stats = rpg.derivedStats;
      if (player.combat.maxHp !== stats.maxHp || player.combat.maxMp !== stats.maxMp
        || player.combat.attackBonus !== stats.attack || player.combat.defense !== stats.defense
        || player.combat.moveSpeedMultiplier !== stats.moveSpeed) throw new Error('Snapshot player RPG stats are inconsistent');
      const weaponId = rpg.state.equipment.weapon;
      const markedWeaponId = typeof player.meta.rpgWeaponItemId === 'string' ? player.meta.rpgWeaponItemId : null;
      if (weaponId !== markedWeaponId) throw new Error('Snapshot player RPG weapon is inconsistent');
      const expectedWeapon: WeaponDefinition | undefined = weaponId ? rpg.config.items[weaponId]?.weapon : undefined;
      if (expectedWeapon && (!player.weapon || checksum(player.weapon.definition) !== checksum(expectedWeapon))) throw new Error('Snapshot player RPG weapon definition is inconsistent');
    }
  }

  startRecording(): void {
    this.recording = true;
    this.recordingInputs = [];
    this.recordingChecksums = [];
    this.recordingOperations = [];
    this.recordingOperationChecksums = [];
    this.initialRecordingSnapshot = this.getSnapshot();
    // W-120：不写 undefined 值（D-025 采甲：赋值型改「有值才赋」）
    if (this.pendingInput) this.initialRecordingPendingInput = cloneFidelity(this.pendingInput);
    else delete this.initialRecordingPendingInput;
    this.initialRecordingAigameControl = this.aigameContract.captureControl();
    this.initialRecordingAigameInput = this.aigameInput ? cloneFidelity(this.aigameInput) : null;
  }

  stopRecording(): EnsoReplay {
    if (!this.initialRecordingSnapshot) throw new Error('Recording has not started');
    const data: ReplayData = {
      version: JAN_ENGINE_VERSION,
      levelId: this.state.levelId,
      seed: this.state.rngSeed,
      initialSnapshot: this.initialRecordingSnapshot,
      // W-120：不写 undefined 值（D-025 采甲：构造点条件展开，缺省即缺键）
      ...(this.initialRecordingPendingInput !== undefined
        ? { initialPendingInput: cloneFidelity(this.initialRecordingPendingInput) }
        : {}),
      initialAigameControl: this.initialRecordingAigameControl ?? this.aigameContract.captureControl(),
      initialAigameInput: cloneFidelity(this.initialRecordingAigameInput ?? null),
      operations: cloneFidelity(this.recordingOperations),
      operationChecksums: [...this.recordingOperationChecksums],
      inputs: cloneFidelity(this.recordingInputs),
      checksums: [...this.recordingChecksums],
      finalAigameControl: this.aigameContract.captureControl(),
      finalAigameInput: this.aigameInput ? cloneFidelity(this.aigameInput) : null,
      finalAigameResetBaseline: this.aigameContract.captureResetBaseline(),
      finalChecksum: checksum(this.state),
      accumulator: this.state.accumulator,
    };
    this.recording = false;
    // W-143/D-028：内层 ReplayData 默认带完整性两字段（共享层一套实现，三引擎算法同一）
    const payload: ReplayData = attachReplayIntegrity(data);
    // W-154/D-030：原 ReplayData 原样装进协议信封；外层整封完整性由 wrapEnsoReplay 写
    return wrapEngineReplay(payload);
  }

  /**
   * 从初始快照重放固定步输入，并逐帧校验状态。
   *
   * W-143/D-028 语义声明：replay 抛错（含完整性校验失败 ReplayIntegrityMismatchError /
   * ReplayIntegrityShapeError，或既有 checksum / 版本校验失败）后，engine 的 state 已被
   * 改写为「用输入重放到抛错点」的中间态、不可信——调用方须 reset() 后再使用。
   * 本方法不承诺抛错后自动回滚（Jan provider 虽有 finalAigameResetBaseline 可回滚，
   * 但 replay 本身不做；若要统一自动回滚另立单）。
   */
  replay(envelope: EnsoReplay, verify = true): EnsoReplay {
    // W-154/D-030：先校信封外层与 meta/clock/seed（不可关），再解出 payload 走原有内层逻辑
    const data = unwrapEngineReplay(envelope);
    if (!data || data.version !== JAN_ENGINE_VERSION) throw januaryError(`不支持的回放版本: ${data?.version}`, 'replay-version-unsupported');
    // W-266（HB-03）：适用性校验统一为 version + levelId + seed（原只校 version）。
    if (data.levelId !== this.state.levelId) {
      throw annotateErrorWithCode(new Error('回放关卡不匹配'), SHARED_ERROR_CODES.REPLAY_LEVEL_OR_SEED_MISMATCH);
    }
    if (data.seed !== this.state.rngSeed) {
      throw annotateErrorWithCode(new Error('回放种子不匹配'), SHARED_ERROR_CODES.REPLAY_LEVEL_OR_SEED_MISMATCH);
    }
    if (!('finalAigameResetBaseline' in data)) throw annotateErrorWithCode(new Error('Replay AI reset baseline is missing'), SHARED_ERROR_CODES.REPLAY_INVALID);
    if (data.finalAigameResetBaseline !== null) this.validateSnapshot(data.finalAigameResetBaseline);
    validateAIGameControlState(data.initialAigameControl);
    validateAIGameControlState(data.finalAigameControl);
    this.validateSnapshot(data.initialSnapshot);
    this.restoreSnapshot(data.initialSnapshot);
    // W-120：不写 undefined 值（D-025 采甲：赋值型改「有值才赋」）
    if (data.initialPendingInput) this.pendingInput = cloneFidelity(data.initialPendingInput);
    else delete this.pendingInput;
    this.aigameContract.restoreControl(data.initialAigameControl);
    if (data.initialAigameInput) this.aigameInput = cloneFidelity(data.initialAigameInput);
    else delete this.aigameInput;
    const previousRecording = {
      active: this.recording,
      inputs: this.recordingInputs,
      checksums: this.recordingChecksums,
      operations: this.recordingOperations,
      operationChecksums: this.recordingOperationChecksums,
    };
    this.recording = true;
    this.recordingInputs = [];
    this.recordingChecksums = [];
    this.recordingOperations = [];
    this.recordingOperationChecksums = [];
    try {
      for (const operation of data.operations ?? data.inputs.map(input => ({ type: 'step' as const, input }))) {
        if (operation.type === 'input') this.queueInput(operation.input);
        else if (operation.type === 'advance') this.advance(operation.deltaSeconds);
        else if (operation.type === 'step') this.step(operation.input);
        else if (operation.type === 'rpg') {
          this.recordingOperationChecksums.push(checksum(this.state));
          this.applyRpgOperation(operation.operation);
        } else if (operation.type === 'aigame') {
          this.recordingOperationChecksums.push(checksum(this.state));
          validateAIGameControlState(operation.control);
          this.aigameContract.restoreControl(operation.control);
          this.aigameInput = cloneFidelity(operation.input);
        } else throw annotateErrorWithCode(new Error('Unknown January replay operation'), SHARED_ERROR_CODES.REPLAY_INVALID);
      }
      const inputs = cloneFidelity(this.recordingInputs);
      const checksums = [...this.recordingChecksums];
      const operationChecksums = [...this.recordingOperationChecksums];
      this.aigameContract.restoreControl(data.finalAigameControl);
      this.aigameContract.restoreResetBaseline(data.finalAigameResetBaseline);
      // W-120：不写 undefined 值（D-025 采甲：赋值型改「有值才赋」）
      if (data.finalAigameInput) this.aigameInput = cloneFidelity(data.finalAigameInput);
      else delete this.aigameInput;
      if (verify) {
        if (checksum(inputs) !== checksum(data.inputs)) throw annotateErrorWithCode(new Error('Replay input checksum mismatch'), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
        for (let i = 0; i < checksums.length; i++) {
          if (data.checksums[i] !== undefined && data.checksums[i] !== checksums[i]) throw annotateErrorWithCode(new Error(`Replay checksum mismatch at frame ${i + 1}`), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
        }
        if (data.operationChecksums && checksum(operationChecksums) !== checksum(data.operationChecksums)) throw annotateErrorWithCode(new Error('Replay operation checksum mismatch'), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
        if (data.finalChecksum !== checksum(this.state)) throw annotateErrorWithCode(new Error('Replay final checksum mismatch'), SHARED_ERROR_CODES.REPLAY_CHECKSUM_MISMATCH);
        if (data.accumulator !== this.state.accumulator) throw annotateErrorWithCode(new Error('Replay accumulator mismatch'), SHARED_ERROR_CODES.REPLAY_INVALID);
      }
      // W-143/D-028：完整性校验放在引擎自身校验全部通过之后——见施工报告「判断 3」（放开头会抢掉存量错误语义）
      verifyReplayIntegrity(data);
      const rebuilt: ReplayData = attachReplayIntegrity({ ...cloneFidelity(data), inputs, checksums, operationChecksums, finalChecksum: checksum(this.state), accumulator: this.state.accumulator });
      // W-154/D-030：重放后的新内层同样装回信封返回
      return wrapEngineReplay(rebuilt);
    } finally {
      this.recording = previousRecording.active;
      this.recordingInputs = previousRecording.inputs;
      this.recordingChecksums = previousRecording.checksums;
      this.recordingOperations = previousRecording.operations;
      this.recordingOperationChecksums = previousRecording.operationChecksums;
    }
  }
}
