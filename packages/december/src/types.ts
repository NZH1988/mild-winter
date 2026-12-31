/** December 引擎（Dec.）核心类型契约 — 等距 2.5D 战斗 */

import type { RpgOperation, RpgSnapshot, RpgState } from './rpg.js';
// W-143/D-028：回放完整性元信息（共享层一套实现）
import type { ReplayIntegrityMeta } from '@mildwinter/shared/canonicalize';

export interface Vec2 { x: number; y: number }
export interface Vec3 { x: number; y: number; z: number }

export const vec2 = (x = 0, y = 0): Vec2 => ({ x, y });
export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const add2 = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const add3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub2 = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const mul2 = (v: Vec2, s: number): Vec2 => ({ x: v.x * s, y: v.y * s });
export const mul3 = (v: Vec3, s: number): Vec3 => ({ x: v.x * s, y: v.y * s, z: v.z * s });
export const dot2 = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const len2 = (v: Vec2): number => Math.hypot(v.x, v.y);
export const len3 = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);
export const norm2 = (v: Vec2): Vec2 => { const l = len2(v); return l === 0 ? vec2() : mul2(v, 1 / l); };
export const norm3 = (v: Vec3): Vec3 => { const l = len3(v); return l === 0 ? vec3() : mul3(v, 1 / l); };

export const ISO_TILE_WIDTH = 88;
export const ISO_TILE_HEIGHT = 44;
export const ISO_HALF_W = ISO_TILE_WIDTH / 2;
export const ISO_HALF_H = ISO_TILE_HEIGHT / 2;
export const WORLD_TILE_SIZE = 64;
export const WORLD_Z_STEP = 32;
export const DECEMBER_ENGINE_VERSION = '0.9.0';
/** 兼容既有导入名；快照与回放统一使用 December 引擎版本。 */
export const DEC_ENGINE_VERSION = DECEMBER_ENGINE_VERSION;
export const PHYSICS_DT = 1 / 60;

export function worldToScreen(pos: Vec3): Vec2 {
  return { x: (pos.x - pos.y) * ISO_HALF_W, y: (pos.x + pos.y) * ISO_HALF_H - pos.z };
}

export function screenToWorldPlane(sx: number, sy: number): Vec2 {
  return { x: (sx / ISO_HALF_W + sy / ISO_HALF_H) / 2, y: (sy / ISO_HALF_H - sx / ISO_HALF_W) / 2 };
}

export function worldToTile(pos: Vec3, tileSize = WORLD_TILE_SIZE): Vec2 {
  return { x: Math.floor(pos.x / tileSize), y: Math.floor(pos.y / tileSize) };
}

export interface IsoAABB { min: Vec3; max: Vec3 }

export interface CollisionFilter {
  category: number;
  mask: number;
  group: number;
}

export const DEFAULT_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const PLAYER_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const ENEMY_FILTER: CollisionFilter = { category: 0x0002, mask: 0xFFFD, group: 0 };
export const PROJECTILE_FILTER: CollisionFilter = { category: 0x0004, mask: 0xFFFF, group: 0 };

export function shouldCollide(a: CollisionFilter, b: CollisionFilter): boolean {
  if (a.group !== 0 && a.group === b.group) return a.group > 0;
  return (a.category & b.mask) !== 0 && (b.category & a.mask) !== 0;
}

export interface IsoPhysicsBody {
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  aabb: IsoAABB;
  grounded: boolean;
  wasGrounded: boolean;
  coyoteFrames: number;
  jumpBufferFrames: number;
  mass: number;
  invMass: number;
  friction: number;
  restitution: number;
  moveInput: Vec2;
  jumpPressed: boolean;
  collisionFilter: CollisionFilter;
}

export interface IsoEntityDepth {
  layer: number;
  offset: number;
  targetLayer?: number;
  transitionFrames: number;
}

export type EntityType = 'player' | 'enemy' | 'projectile' | 'item' | 'loot' | 'prop' | 'trigger';
export type GameStatus = 'playing' | 'won' | 'lost:hp' | 'lost:time' | 'lost:fall' | 'lost:giveup';
export type TileType = 'empty' | 'floor' | 'wall' | 'slope' | 'water' | 'ladder' | 'oneway';
export type LootKind = 'gold' | 'potion' | 'equipment' | 'key';
export type LootRarity = 'common' | 'magic' | 'rare' | 'legendary';

export interface LootStateOptions {
  kind: LootKind;
  rarity?: LootRarity;
  itemId?: string | null;
  quantity?: number;
  flag?: string | null;
  pickupRadius?: number;
  /** 渲染悬浮只读取此相位与模拟时间，不维护墙钟或渲染计数。 */
  phase?: number;
}

/** 全部字段可 JSON 序列化；拾取前后的权威状态都保存在实体快照中。 */
export interface LootState {
  kind: LootKind;
  rarity: LootRarity;
  itemId: string | null;
  quantity: number;
  flag: string | null;
  pickupRadius: number;
  phase: number;
}

export interface LootSpawnOptions extends LootStateOptions {
  pos: Vec3;
}

export interface IsoTile {
  type: TileType;
  height: number;
  slope?: { dir: 0 | 1 | 2 | 3; steepness: number };
  oneway?: boolean;
}

export interface SpawnPoint {
  id: string;
  pos: Vec3;
  type: 'player' | 'enemy' | 'item' | 'loot' | 'checkpoint';
  enemyId?: string;
  loot?: LootStateOptions;
  conditions?: Array<{ type: 'flag'; flag: string; value: boolean }>;
}

export type LevelTriggerCondition =
  | { type: 'enter' | 'leave'; tags: string[] }
  | { type: 'press'; button: 'jump' | 'attack' | 'special' | 'dash' | 'guard' | 'reload' | 'interact' }
  | { type: 'flag'; flag: string; value: boolean };

export type LevelTriggerAction =
  | { type: 'spawn'; spawnPointId: string }
  | { type: 'despawn'; entityId: number }
  | { type: 'set-flag'; flag: string; value: boolean }
  | { type: 'camera-shake'; intensity: number; duration: number }
  | { type: 'dialogue'; id: string }
  | { type: 'win' };

export interface LevelTrigger {
  id: string;
  bounds: IsoAABB;
  type: 'once' | 'repeat' | 'toggle';
  condition: LevelTriggerCondition;
  actions: LevelTriggerAction[];
  cooldown: number;
}

export interface DepthLayerConfig {
  depth: number;
  parallax: number;
  offset?: Vec2;
  tags?: string[];
  enabled: boolean;
  image?: string;
  opacity?: number;
}

export interface IsoLevelConfig {
  id: number;
  name: string;
  /** W-138/D-027：内容层种子，由游戏层读后显式传给引擎；引擎不内置回落。 */
  seed?: number;
  width: number;
  height: number;
  tileSize: number;
  tiles: IsoTile[];
  /** 世界坐标静态覆盖盒；参与视线与投射物碰撞，并进入确定性快照。 */
  covers?: IsoAABB[];
  spawnPoints: SpawnPoint[];
  cameraBounds?: { min: Vec2; max: Vec2 };
  depthLayers: DepthLayerConfig[];
  parTime?: number;
  timeLimit?: number;
  triggers?: LevelTrigger[];
  music?: string;
}

export interface LoseContext {
  code: 'hp' | 'time' | 'fall' | 'giveup';
  messageKey: string;
  remaining?: number;
  finalScore: number;
}

export interface GameStats {
  deaths: number;
  kills: number;
  damageDealt: number;
  damageTaken: number;
  itemsCollected: number;
}

export interface ScreenShake {
  timer: number;
  totalFrames: number;
  intensity: number;
  frequency: number;
  offset: Vec2;
}

export interface HitPauseState {
  timer: number;
  totalFrames: number;
  intensity: number;
  attackerId: number;
  defenderId: number;
}

export interface TriggerRuntimeState {
  inside: boolean;
  fired: boolean;
  cooldown: number;
}

export interface GameState {
  levelId: number;
  status: GameStatus;
  time: number;
  /** W-226 A-1：已推进固定步的整数逻辑计数；时间与帧号均由它派生，不再从浮点累加时间反推 */
  frame: number;
  timeLimit: number;
  entities: IsoEntity[];
  playerId: number;
  camera: Vec2;
  cameraTarget: Vec2;
  cameraLerp: number;
  loseContext?: LoseContext;
  rngSeed: number;
  rngState: number;
  level: IsoLevelConfig;
  nextEntityId: number;
  accumulator: number;
  timeScale: number;
  flags: Record<string, boolean>;
  stats: GameStats;
  rpg: RpgState;
  triggerStates: Record<string, TriggerRuntimeState>;
  hitPause: HitPauseState | null;
  screenShakes: ScreenShake[];
}

export interface InputFrame {
  move: Vec2;
  jump: boolean;
  attack: boolean;
  special: boolean;
  dash: boolean;
  guard: boolean;
  reload: boolean;
  /** 可选单步边沿：拾取半径内所有可接收 loot 只结算一次。 */
  interact?: boolean | undefined;
  /** 可选单步瞄准方向；有值时覆盖移动朝向，但不改变移动输入。 */
  look?: Vec2 | undefined;
  /** 可选实体技能名；与 special 等价地只消费一个固定步。 */
  skillId?: string | undefined;
  timestamp: number;
}

export interface AIGameControlState {
  held: string[];
  analogMove: Vec2;
}

export type DamageType = 'physical' | 'magical' | 'true' | 'dot' | 'blocked';

export interface FrameEvent {
  frame: number;
  type: 'hitbox' | 'hurtbox' | 'sound' | 'particle' | 'damage-float' | 'shake' | 'custom';
  data: Record<string, unknown>;
}

export interface AnimationClip {
  name: string;
  frames: number;
  fps: number;
  loop: boolean;
  events: FrameEvent[];
  cancelInto?: string[];
  nextClip?: string;
  comboWindowStart?: number;
  hurtboxes?: Hurtbox[];
}

export interface AnimState {
  currentClip: string;
  frame: number;
  timer: number;
  playing: boolean;
  speed: number;
  cycle: number;
  eventSerial: number;
  eventsFired: string[];
  hitTargets: number[];
}

export type HitProperty = 'unblockable' | 'grab' | 'projectile' | 'launch' | 'dash' | 'heavy' | 'freeze' | 'burn' | 'no-attack-bonus';
export type HurtProperty = 'head' | 'body' | 'foot' | 'grab-immune' | 'projectile-immune';

export interface Hitbox {
  id: string;
  offset: Vec3;
  size: Vec3;
  damage: number;
  knockback: Vec3;
  hitPause: number;
  hitStun: number;
  guardStun: number;
  flags: HitProperty[];
  properties?: HitProperty[];
  damageType?: DamageType;
  critical?: boolean;
}

export interface Hurtbox {
  id: string;
  offset: Vec3;
  size: Vec3;
  invulnerable: boolean;
  armor: number;
  properties: HurtProperty[];
}

export interface WeaponDefinition {
  id: string;
  damage: number;
  range: number;
  fireInterval: number;
  magazineSize: number;
  reserveAmmo: number;
  reloadFrames: number;
  knockback: Vec3;
  hitPause: number;
  hitStun: number;
  guardStun: number;
  flags: HitProperty[];
}

export interface WeaponState {
  definition: WeaponDefinition;
  ammo: number;
  reserveAmmo: number;
  cooldownFrames: number;
  reloadFramesRemaining: number;
  shotsFired: number;
}

export const DEFAULT_WEAPON: WeaponDefinition = {
  id: 'december-service-pistol',
  damage: 20,
  range: 700,
  fireInterval: 8,
  magazineSize: 12,
  reserveAmmo: 48,
  reloadFrames: 45,
  knockback: { x: 120, y: -30, z: 30 },
  hitPause: 3,
  hitStun: 8,
  guardStun: 8,
  flags: ['projectile'],
};

export function validateWeaponDefinition(definition: WeaponDefinition): void {
  if (!definition || typeof definition.id !== 'string' || definition.id.length === 0
    || !definition.knockback || !Array.isArray(definition.flags)
    || !['damage', 'range', 'hitPause', 'hitStun', 'guardStun'].every(key => Number.isFinite(definition[key as keyof WeaponDefinition]) as boolean)) {
    throw new Error('武器数值必须为有限数');
  }
  if (!Object.values(definition.knockback).every(Number.isFinite) || definition.damage < 0 || definition.range <= 0) throw new Error('武器伤害、射程或击退无效');
  for (const value of [definition.fireInterval, definition.magazineSize, definition.reserveAmmo, definition.reloadFrames, definition.hitPause, definition.hitStun, definition.guardStun]) {
    if (!Number.isInteger(value) || value < 0) throw new Error('武器帧数必须为非负整数');
  }
  if (definition.fireInterval < 1 || definition.magazineSize < 1 || definition.reloadFrames < 1) throw new Error('武器射速、弹匣或换弹帧数无效');
}

export function createWeaponState(overrides: Partial<WeaponDefinition> = {}): WeaponState {
  const definition: WeaponDefinition = {
    ...DEFAULT_WEAPON,
    ...overrides,
    knockback: { ...(overrides.knockback ?? DEFAULT_WEAPON.knockback) },
    flags: [...(overrides.flags ?? DEFAULT_WEAPON.flags)],
  };
  validateWeaponDefinition(definition);
  return {
    definition,
    ammo: definition.magazineSize,
    reserveAmmo: definition.reserveAmmo,
    cooldownFrames: 0,
    reloadFramesRemaining: 0,
    shotsFired: 0,
  };
}

export interface StatusEffect {
  id: string;
  type: 'burn' | 'poison' | 'stun' | 'freeze' | 'slow' | 'regen' | 'armor' | 'damage-reduction';
  stacks: number;
  duration: number;
  tickRate: number;
  sourceId: number;
}

export interface CombatState {
  hp: number;
  maxHp: number;
  guard: number;
  maxGuard: number;
  mp: number;
  maxMp: number;
  cooldowns: Record<string, number>;
  stunTimer: number;
  hitPauseTimer: number;
  invulnTimer: number;
  guarding: boolean;
  guardStunTimer: number;
  attackBonus: number;
  defense: number;
  moveSpeedMultiplier: number;
  comboCount: number;
  lastHitBy?: number;
  critChance?: number;
  lifestealPercent?: number;
  statusEffects: StatusEffect[];
}

export interface ProjectileState {
  ownerId: number;
  hitbox: Hitbox;
  velocity: Vec3;
  gravity: Vec3;
  lifetime: number;
  hitTargets: number[];
  despawnOnHit: boolean;
  pierce: number;
}

export interface SkillDefinition {
  animation: string;
  mp?: number;
  cooldown?: number;
  projectile?: {
    hitbox: Hitbox;
    velocity: Vec3;
    gravity?: Vec3;
    lifetime?: number;
    despawnOnHit?: boolean;
    pierce?: number;
  };
}

export interface IsoEntity {
  id: number;
  type: EntityType;
  pos: Vec3;
  depth: IsoEntityDepth;
  physics?: IsoPhysicsBody | undefined;
  spriteKey?: string;
  animState: string;
  animFrame: number;
  anim: AnimState;
  facing: 1 | -1;
  facing8: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  meta: Record<string, unknown>;
  combat?: CombatState | undefined;
  weapon?: WeaponState;
  loot?: LootState;
  ai?: AIBlackboard | undefined;
  aiInput?: InputFrame;
  projectile?: ProjectileState | undefined;
  skills?: Record<string, SkillDefinition>;
  hurtboxes: Hurtbox[];
  team: number;
  friendlyFire: boolean;
  tags: string[];
  active: boolean;
  zIndex: number;
}

export type BossPhase = 1 | 2;

export interface BossPhaseConfig {
  phase2Threshold: number;
  phase1Weights: Record<string, number>;
  phase2Weights: Record<string, number>;
}

export interface BossPhaseOptions {
  phase2Threshold?: number;
  phase1Weights?: Record<string, number>;
  phase2Weights?: Record<string, number>;
}

export interface BossPhaseState {
  phase: BossPhase;
  threshold: number;
}

export interface LootEntity extends IsoEntity {
  type: 'loot';
  loot: LootState;
}

export interface AIBlackboard {
  targetId?: number | undefined;
  patrolPoints: Vec2[];
  patrolIndex: number;
  aggroRange: number;
  attackRange: number;
  lastSeenTarget?: Vec2;
  fleeThreshold: number;
  timers: Record<string, number>;
  bossPhase?: BossPhaseState;
}

export interface AIBehavior {
  name: string;
  weight: number;
  phaseWeights?: Partial<Record<BossPhase, number>>;
  condition: (entity: IsoEntity, state: GameState, bb: AIBlackboard) => boolean;
  execute: (entity: IsoEntity, state: GameState, bb: AIBlackboard) => InputFrame;
}

export interface BakedLevel {
  config: IsoLevelConfig;
  walkable: Uint8Array;
  navGrid: Uint16Array;
  covers: IsoAABB[];
}

export interface PRNG {
  next: () => number;
  nextInt: (min: number, max: number) => number;
  nextFloat: () => number;
  getState: () => number;
  setState: (state: number) => void;
}

export interface EngineConfig {
  fixedDt: number;
  maxSubSteps: number;
  gravity: number;
  terminalVelocity: number;
  moveSpeed: number;
  acceleration: number;
  jumpSpeed: number;
  coyoteFrames: number;
  jumpBufferFrames: number;
}

export interface GameEventHooks {
  onEntityCreate?: (entity: IsoEntity, state: GameState) => void;
  onEntityDestroy?: (entityId: number, state: GameState) => void;
  onHit?: (attacker: IsoEntity, defender: IsoEntity, hitbox: Hitbox, state: GameState) => void;
  onDeath?: (entity: IsoEntity, state: GameState) => void;
  onLootPickup?: (loot: LootEntity, collector: IsoEntity, state: GameState) => void;
  onBossPhaseChange?: (entity: IsoEntity, previousPhase: BossPhase, phase: BossPhase, state: GameState) => void;
  onLevelComplete?: (state: GameState) => void;
  onFrameEvent?: (entity: IsoEntity, event: FrameEvent, state: GameState) => void;
}

export interface DeterministicSnapshot {
  version: string;
  state: GameState;
  config: EngineConfig;
  animationClips: Record<string, AnimationClip>;
  injectedInput: InputFrame | null;
  aigameInput: InputFrame | null;
  aigameControl: AIGameControlState;
  pendingHitscans: Array<{ attackerId: number; direction: Vec3 }>;
  rpg: RpgSnapshot;
}

export type ReplayOperation =
  | { type: 'input'; input: InputFrame }
  | { type: 'rpg'; operation: RpgOperation };

export interface ReplayData {
  version: string;
  levelId: number;
  seed: number;
  initialSnapshot: DeterministicSnapshot;
  inputs: InputFrame[];
  operations?: ReplayOperation[];
  rpgChecksums?: number[];
  rpgAIGameControls?: AIGameControlState[];
  aigameControls: AIGameControlState[];
  finalAigameControl: AIGameControlState;
  finalAigameInput: InputFrame | null;
  finalAigameResetBaseline: DeterministicSnapshot | null;
  checksums: number[];
  accumulators: number[];
  finalChecksum: number;
  accumulator: number;

  /* ───────────────── W-143 / D-028：回放完整性（可选） ─────────────────
   * 有 integrityChecksum 就校验，不匹配抛；无则跳过（旧回放兼容）。
   * 新产出的回放**默认写**（见 stopRecording）；显式放弃要写进 integrity 元信息。
   * 算法与三态判定**只在 `@mildwinter/shared/canonicalize` 实现一次**（W-136 的教训）。
   */
  /** 对「除它自己与 integrity 外的整份回放」算出的校验值 */
  integrityChecksum?: number;
  /** 完整性元信息：格式版本 / 算法 / 是否显式 opt-out（含理由） */
  integrity?: ReplayIntegrityMeta;
}

/* ───────────────── headless 最小 DOM 形状（W-115） ─────────────────
 *
 * 新仓是 headless：tsconfig 的 lib 只有 ES2022，**没有 DOM**。
 * 旧仓 isometric-battle-engine 的 tsconfig 带 "DOM"，所以旧代码里的
 * window / KeyboardEvent / Gamepad / HTMLCanvasElement / CanvasRenderingContext2D / Image
 * 这些名字在旧仓直接可用，搬进新仓后一律 TS2304（本次 21 处）。
 *
 * 【三条硬边界】
 *   ① 不给 tsconfig 的 lib 加 DOM；
 *   ② 不引 jsdom / happy-dom；
 *   ③ 不用 as any 绕过。
 * 做法：**只声明代码真正用到的成员**，不抄整份 DOM 类型。
 *
 * 【为什么放在 types.ts 而不是新开 dom-min.ts】
 * 工单 §3.1 举例说可以放 `dom-min.ts`，但 §六 第 6 条把「文件数与源一致（20 个 .ts）」
 * 钉成硬验收 —— 新开文件会变成 21 个。故就近放进本文件（December 的类型中枢），
 * 文件数保持 20，且这些类型随 `export * from './types.js'` 对外可见，
 * 供 W-116 的 DOM 适配层直接复用。
 */

import type { MinimalKeyboardEvent, MinimalGamepad } from '@mildwinter/shared/minimal-dom';

/** 键盘事件：December 只读 code，并调用 preventDefault。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias 消费者零改动。 */
export type { MinimalKeyboardEvent };

/** 事件目标：December 只用 add/removeEventListener。 */
export interface MinimalEventTarget {
  addEventListener(type: string, listener: (event: MinimalKeyboardEvent) => void): void;
  removeEventListener(type: string, listener: (event: MinimalKeyboardEvent) => void): void;
}

/** window：December 只把它当事件目标用。 */
export interface MinimalWindow extends MinimalEventTarget {}

/** 手柄：December 只读 axes 与 buttons[i].pressed。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias。 */
export type { MinimalGamepad };

/** 图片与画布共用的尺寸形状（drawImage 的源、视差缩放都要 width/height）。 */
export interface MinimalCanvasImage {
  width: number;
  height: number;
}

/** 画布：December 只读 width/height。 */
export interface MinimalCanvas extends MinimalCanvasImage {}

/** Canvas 2D 上下文：December 用到的成员逐一列出（无多余成员）。 */
export interface MinimalCanvasRenderingContext2D {
  save(): void;
  restore(): void;
  globalAlpha: number;
  /** 只写不读；DOM 侧可能是 string | CanvasGradient | CanvasPattern，故放宽到 object。 */
  fillStyle: string | object;
  strokeStyle: string | object;
  font: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  fill(): void;
  stroke(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  fillText(text: string, x: number, y: number): void;
  drawImage(image: MinimalCanvasImage, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(image: MinimalCanvasImage, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
}

/** 图片元素：December 只用 width/height 与 onload/onerror/src。 */
export interface MinimalImageElement extends MinimalCanvasImage {
  onload: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
  src: string;
}
