/** November 引擎（Nov.）核心类型契约 — 2D 横板战斗引擎 */

import type { RpgOperation, RpgSnapshot, RpgState } from './rpg.js';
// W-143/D-028：回放完整性元信息（共享层一套实现）
import type { ReplayIntegrityMeta } from '@mildwinter/shared/canonicalize';
import { novemberError } from './errors.js';

export const NOV_ENGINE_VERSION = '0.8.2';
export const NOV_PARRY_WINDOW_FRAMES = 6;
export const NOV_PARRY_COUNTER_FRAMES = 24;
export const NOV_PARRY_HITSTOP_FRAMES = 12;
export const NOV_PARRY_FAIL_FRAMES = 18;

// ===== 基础数学 =====
export interface Vec2 { x: number; y: number }
export interface AABB { min: Vec2; max: Vec2 }
export interface Circle { center: Vec2; radius: number }
export interface Polygon { points: Vec2[] } // 凸多边形，顺时针

export const vec2 = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (v: Vec2, s: number): Vec2 => ({ x: v.x * s, y: v.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const len2 = (v: Vec2): number => dot(v, v);
export const len = (v: Vec2): number => Math.sqrt(len2(v));
export const norm = (v: Vec2): Vec2 => { const l = len(v); return l === 0 ? { x: 0, y: 0 } : mul(v, 1 / l); };
export const perp = (v: Vec2): Vec2 => ({ x: -v.y, y: v.x }); // 逆时针 90°

// ===== 随机种子 =====
export interface PRNGState { seed: number; state: number }
export interface Seedable { seed: number }

// ===== 输入 =====
export type ButtonName = 
  | 'left' | 'right' | 'up' | 'down'
  | 'jump' | 'dash' | 'attack' | 'heavy' | 'guard' | 'reload' | 'skill1' | 'skill2' | 'skill3' | 'skill4'
  | 'pause' | 'menu';

export interface ButtonState {
  pressed: boolean;      // 本帧按下
  released: boolean;     // 本帧释放
  held: boolean;         // 持续按住
  heldFrames: number;    // 持续帧数
}

export interface InputFrame {
  frame: number;                 // 逻辑帧号
  buttons: Record<ButtonName, ButtonState>;
  stick: Vec2;                   // 摇杆/方向键归一化
  rawStick?: Vec2;               // 原始值
}

export interface AIGameControlSnapshot {
  held: ButtonName[];
  analogMove: Vec2;
  released: ButtonName[];
}

// ===== 物理 =====
export interface PhysicsBody {
  id: string;
  pos: Vec2;
  prevPos: Vec2;           // 上一帧位置（物理层每步更新，供后续功能使用）
  vel: Vec2;
  acc: Vec2;               // 施加的加速度（重力/推力）
  aabb: AABB;              // 相对 pos 的碰撞盒
  localAABB: AABB;         // 本地坐标 AABB（相对 pos）
  mass: number;            // 0 = 静态/动平台
  invMass: number;         // 1/mass，预计算
  restitution: number;     // 0~1 弹性
  friction: number;        // 摩擦系数
  grounded: boolean;       // 是否着地
  wasGrounded: boolean;    // 上一帧着地
  coyoteFrames: number;    // 郊狼时间帧数
  jumpBufferFrames: number; // 跳跃缓冲帧数
  platformId?: string;     // 所在移动平台 ID
  ignorePlatforms: string[]; // 忽略的平台（单向平台下落时）
  collisionFilter: CollisionFilter;
  /** 运行时扩展数据（出界标记等） */
  data?: Record<string, unknown>;
  /** 空中状态（由战斗系统设置） */
  airborne?: boolean;
  /** 倒地状态（由战斗系统设置） */
  knockdown?: boolean;
}

export interface CollisionFilter {
  category: number;        // 位掩码：所属类别
  mask: number;            // 位掩码：可碰撞类别
  group: number;           // 组索引：同组正/负碰撞
}

export const DEFAULT_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const PLAYER_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const ENEMY_FILTER: CollisionFilter = { category: 0x0002, mask: 0xFFFD, group: 0 };
export const PROJECTILE_FILTER: CollisionFilter = { category: 0x0004, mask: 0xFFFB, group: 0 };
export const PLATFORM_FILTER: CollisionFilter = { category: 0x0010, mask: 0x0001, group: 0 };
export const TRIGGER_FILTER: CollisionFilter = { category: 0x0100, mask: 0x0000, group: 0 };

export interface Contact {
  a: string;               // body A id
  b: string;               // body B id
  normal: Vec2;            // 从 A 指向 B 的分离法线
  depth: number;           // 重叠深度
  point: Vec2;             // 接触点（世界坐标）
  tangent: Vec2;           // 切向量
  friction: number;        // 合成摩擦
  restitution: number;     // 合成弹性
}

// ===== 动画 =====
export interface FrameData {
  duration: number;        // 帧持续时间（秒）
  hitboxes: Hitbox[];      // 该帧攻击盒
  hurtboxes: Hurtbox[];    // 该帧受击盒
  pushboxes: Pushbox[];    // 该帧推挤盒
  events: FrameEvent[];    // 事件帧
  cancelable: boolean;     // 是否可取消
  nextFrame?: string;      // 默认下一帧
}

export interface AnimData {
  name: string;
  frames: FrameData[];
  loop: boolean;
  speed: number;           // 播放速度倍率
  events: Record<string, FrameEvent[]>; // 全局事件帧
}

export interface Hitbox {
  id: string;
  shape: 'aabb' | 'circle' | 'polygon';
  offset: Vec2;            // 相对实体中心
  size: Vec2 | Vec2[];      // AABB 半尺寸 / 圆半径 / 多边形顶点
  damage: number;
  knockback: Vec2;         // 基础击退向量（会按朝向翻转）
  hitstun: number;         // 硬直帧数
  hitpause: number;        // 击中停顿帧数
  element?: string;        // 元素属性
  properties: HitProperty[];
}

export interface Hurtbox {
  id: string;
  shape: 'aabb' | 'circle' | 'polygon';
  offset: Vec2;
  size: Vec2 | Vec2[];
  invulnerable: boolean;   // 无敌
  armor: number;           // 护甲值
  properties: HurtProperty[];
}

export interface Pushbox {
  id: string;
  shape: 'aabb' | 'circle';
  offset: Vec2;
  size: Vec2;
}

export type HitProperty = 'grab' | 'launch' | 'slide' | 'freeze' | 'burn' | 'poison' | 'stun' | 'armor-break' | 'unblockable' | 'projectile' | 'heavy';
export type HurtProperty = 'head' | 'body' | 'foot' | 'grab-immune' | 'projectile-immune';

export interface WeaponDefinition {
  id: string;
  damage: number;
  range: number;
  fireInterval: number;
  magazineSize: number;
  reserveAmmo: number;
  reloadFrames: number;
  knockback: Vec2;
  hitstun: number;
  hitpause: number;
  properties: HitProperty[];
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
  id: 'service-pistol',
  damage: 20,
  range: 700,
  fireInterval: 8,
  magazineSize: 12,
  reserveAmmo: 48,
  reloadFrames: 45,
  knockback: { x: 120, y: -30 },
  hitstun: 8,
  hitpause: 3,
  properties: ['projectile'],
};

export function createWeaponState(overrides: Partial<WeaponDefinition> = {}): WeaponState {
  const definition: WeaponDefinition = {
    ...DEFAULT_WEAPON,
    ...overrides,
    knockback: { ...(overrides.knockback ?? DEFAULT_WEAPON.knockback) },
    properties: [...(overrides.properties ?? DEFAULT_WEAPON.properties)],
  };
  const validCounts = [definition.fireInterval, definition.magazineSize, definition.reserveAmmo, definition.reloadFrames]
    .every(value => Number.isInteger(value) && value >= 0);
  if (!definition.id.trim()
    || !Number.isFinite(definition.damage) || definition.damage < 0
    || !Number.isFinite(definition.range) || definition.range <= 0
    || !validCounts || definition.fireInterval < 1 || definition.magazineSize < 1 || definition.reloadFrames < 1
    || !Number.isFinite(definition.knockback.x) || !Number.isFinite(definition.knockback.y)
    || !Number.isFinite(definition.hitstun) || definition.hitstun < 0
    || !Number.isFinite(definition.hitpause) || definition.hitpause < 0) {
    throw novemberError('武器定义包含无效数值', 'weapon-definition-invalid');
  }
  return {
    definition,
    ammo: definition.magazineSize,
    reserveAmmo: definition.reserveAmmo,
    cooldownFrames: 0,
    reloadFramesRemaining: 0,
    shotsFired: 0,
  };
}

export interface FrameEvent {
  type: 'sfx' | 'vfx' | 'shake' | 'spawn' | 'state-change' | 'cancel-window' | 'invinc-start' | 'invinc-end';
  data: Record<string, unknown>;
  once: boolean;           // 仅触发一次
}

export interface AnimState {
  current: string;         // 当前动画名
  frameIndex: number;      // 当前帧索引
  frameTime: number;       // 当前帧已用时间
  speed: number;           // 播放速度
  eventsFired: Set<string>; // 已触发事件 ID
  hitTargets: Set<string>;  // 当前攻击实例已命中的目标
  cancelWindow: boolean;   // 是否在取消窗口
  hitPauseRemaining: number; // 击中停顿剩余帧
  hitPauseTimer: number;   // 击中停顿计时器
  lastAttackResult?: 'hit' | 'block' | 'whiff' | 'parry' | 'parry-fail';
}

export interface CancelRule {
  from: string;
  to: string[];
  window: [number, number]; // 相对帧索引 [start, end]
  conditions?: CancelCondition[];
}

export type CancelCondition = 
  | { type: 'on-hit' }
  | { type: 'on-block' }
  | { type: 'on-whiff' }
  | { type: 'meter', min: number };

// ===== 战斗 =====
export interface CombatState {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  attack: number;          // RPG 同步后的攻击力；默认保留旧值 10
  defense: number;         // RPG 同步后的防御力；默认保留旧值 5
  critRate: number;        // 共享 RPG 暂未定义暴击，默认保留旧值 0.1
  moveSpeedMultiplier: number;
  meter: number;           // 超级/技能槽
  maxMeter: number;
  guard: number;
  maxGuard: number;
  guarding: boolean;
  guardStunFrames: number;
  /** 精准格挡输入窗口；由固定步推进并进入快照。 */
  parryWindowFrames?: number;
  /** 精准格挡成功后的可行动反击窗口；由固定步推进并进入快照。 */
  counterWindowFrames?: number;
  /** 精准格挡失败/破防硬直窗口；与美术帧表长度无关。 */
  parryFailFrames?: number;
  cooldowns: Record<string, number>;
  invincFrames: number;    // 无敌剩余帧
  armorFrames: number;     // 破甲/护甲帧
  hitstunFrames: number;   // 硬直剩余帧
  hitstopFrames: number;   // 击中停顿剩余帧
  knockdown: boolean;      // 倒地
  airborne: boolean;       // 空中
  comboCount: number;      // 连击数
  lastHitBy?: string;      // 最后攻击者 ID
  statusEffects: StatusEffect[];
}

export interface StatusEffect {
  id: string;
  type: 'burn' | 'poison' | 'stun' | 'freeze' | 'slow' | 'haste' | 'regen' | 'armor' | 'power';
  stacks: number;
  duration: number;        // 剩余帧数
  tickRate?: number;       // DOT/HOT 间隔帧
  sourceId: string;
}

export interface DamageInfo {
  amount: number;
  type: 'physical' | 'magical' | 'true' | 'heal';
  element?: string;
  knockback: Vec2;
  hitstun: number;
  hitpause: number;
  properties: HitProperty[];
  sourceId: string;
  sourceAnim: string;
  sourceFrame: number;
}

// ===== AI =====
export interface AIBlackboard {
  entityId: string;
  targetId?: string;
  homePos: Vec2;
  patrolPoints: Vec2[];
  patrolIndex: number;
  aggroRange: number;
  loseRange: number;
  lastSeenTarget?: Vec2;
  lastSeenFrame?: number;
  state: 'idle' | 'patrol' | 'chase' | 'attack' | 'flee' | 'stunned' | 'combat' | 'kite' | 'search';
  timers: Record<string, number>;
  custom: Record<string, any>;
}

export interface BehaviorNode {
  type: 'sequence' | 'selector' | 'parallel' | 'decorator' | 'action' | 'condition';
  children?: BehaviorNode[];
  decorator?: DecoratorType;
  action?: string;         // 动作名
  condition?: string;      // 条件名
  params?: Record<string, unknown>;
}

export type DecoratorType = 'inverter' | 'repeater' | 'until-fail' | 'until-success' | 'cooldown';

// ===== 实体 =====
export type EntityType = 'player' | 'enemy' | 'projectile' | 'item' | 'prop' | 'trigger' | 'camera-target';

/** 深度层配置（伪 3D / 伪 3D 横版增补集） */
export interface DepthLayerConfig {
  /** 层深度：越小越远（背景），越大越近（前景） */
  depth: number;
  /** 视差系数：0 = 固定背景，1 = 跟随相机，>1 = 比相机快（前景） */
  parallax: number;
  /** 渲染偏移（像素） */
  offset?: Vec2;
  /** 该层实体标签（用于自动分层） */
  tags?: string[];
  /** 是否启用 */
  enabled: boolean;
  /** 背景图资源路径 */
  image?: string;
  /** 透明度 0~1 */
  opacity?: number;
}

/** 实体深度信息（伪 3D 增补集） */
export interface EntityDepth {
  /** 当前所在深度层 */
  layer: number;
  /** 层内偏移（用于跳跃/落地过渡动画） */
  offset: number;
  /** 目标层（跳跃/下落时插值目标） */
  targetLayer?: number;
  /** 层切换计时器（帧） */
  transitionFrames: number;
}

export interface ProjectileState {
  ownerId: string;
  hitbox: Hitbox;
  velocity: Vec2;
  gravity: Vec2;
  lifetime: number;
  hitTargets: Set<string>;
  despawnOnHit: boolean;
}

export interface Entity {
  id: string;
  type: EntityType;
  physics: PhysicsBody;
  /** 朝向（1 向右 / −1 向左）——W-149：从 data 散袋升为正式字段，拼错即编译报错 */
  facing: number;
  anim: AnimState;
  combat?: CombatState;
  weapon?: WeaponState;
  ai?: AIBlackboard;
  projectile?: ProjectileState;
  data: Record<string, unknown>; // 自定义数据
  tags: string[];              // 查询标签
  active: boolean;
  zIndex: number;              // 渲染层级（层内排序）
  /** 伪 3D 深度信息（增补集，默认 undefined 兼容纯 2D） */
  depth?: EntityDepth;
}

// ===== 关卡 =====
export interface LevelConfig {
  id: string | number;
  name: string;
  /** W-138/D-027：内容层种子，由游戏层读后显式传给引擎；引擎不内置回落。 */
  seed?: number;
  width: number;
  height: number;
  gravity: Vec2;
  spawnPoints: SpawnPoint[];
  staticColliders: StaticCollider[];
  platforms: Platform[];
  triggers: Trigger[];
  parallaxLayers: ParallaxLayer[];
  /** 伪 3D 深度层配置（增补集，默认 undefined 兼容纯 2D） */
  depthLayers?: DepthLayerConfig[];
  music: string;
  ambientSound?: string;
  cameraBounds: AABB;
  cameraLerp: number;
  /** 相机深度插值系数（增补集） */
  cameraDepthLerp?: number;
}

export interface SpawnPoint {
  id: string;
  pos: Vec2;
  type: 'player' | 'enemy' | 'item' | 'checkpoint';
  enemyId?: string;
  itemId?: string;
  conditions?: SpawnCondition[];
}

export interface StaticCollider {
  id: string;
  aabb: AABB;
  friction: number;
  restitution: number;
  oneWay: boolean;           // 单向平台
  oneWayDir: 'up' | 'down' | 'left' | 'right';
  surfaceType: 'ground' | 'wall' | 'ceiling' | 'slope' | 'ice' | 'conveyor';
  conveyorVel?: Vec2;
}

export interface Platform {
  id: string;
  aabb: AABB;
  path: Vec2[];              // 移动路径（相对起点）
  speed: number;
  loop: boolean;
  waitTime: number;          // 端点等待时间
  syncGroup?: string;        // 同步组
  /** 运行时：当前路径偏移 */
  pathOffset?: number;
  /** 运行时：当前位置 */
  currentPos?: Vec2;
  /** 运行时：上一帧位置，用于承载实体 */
  prevCurrentPos?: Vec2;
}

export interface Trigger {
  id: string;
  aabb: AABB;
  type: 'once' | 'repeat' | 'toggle';
  condition: TriggerCondition;
  actions: TriggerAction[];
  cooldown: number;
}

export type SpawnCondition = 
  | { type: 'flag', flag: string, value: boolean }
  | { type: 'item', itemId: string, count: number }
  | { type: 'level', min: number, max: number };

export type TriggerCondition = 
  | { type: 'enter', tags: string[] }
  | { type: 'leave', tags: string[] }
  | { type: 'press', button: ButtonName }
  | { type: 'flag', flag: string, value: boolean };

export type TriggerAction = 
  | { type: 'spawn', spawnPointId: string }
  | { type: 'despawn', entityId: string }
  | { type: 'set-flag', flag: string, value: boolean }
  | { type: 'play-music', track: string }
  | { type: 'camera-shake', intensity: number, duration: number }
  | { type: 'dialogue', id: string };

export interface ParallaxLayer {
  image: string;
  speed: number;             // 相对相机速度 0~1
  offset: Vec2;
  repeat: boolean;
  zIndex: number;
}

// ===== 游戏状态 =====
export interface CameraState {
  pos: Vec2;
  target: Vec2;
  zoom: number;
  shake: { intensity: number; duration: number; timer: number };
  bounds: AABB;
  lerp: number;
  deadzone: AABB;            // 玩家在死区内相机不跟随
}

export interface GameState {
  frame: number;             // 逻辑帧计数
  seed: number;              // 确定性种子
  rngState: number;          // PRNG 内部状态
  entities: Map<string, Entity>;
  level: LevelConfig;
  camera: CameraState;
  paused: boolean;
  timeScale: number;         // 时间缩放（慢动作/加速）
  flags: Map<string, boolean>;
  inventory: Map<string, number>;
  stats: GameStats;
  rpg: RpgState;
}

export interface GameStats {
  playTime: number;          // 总游玩帧数
  deaths: number;
  kills: number;
  damageDealt: number;
  damageTaken: number;
  itemsCollected: number;
  secretsFound: number;
}

// ===== 确定性契约 =====
export interface SerializedTriggerState {
  id: string;
  cooldown: number;
  active: boolean;
  lastActivatedFrame: number;
}

export interface HitPauseSnapshot {
  active: boolean;
  timer: number;
  totalFrames: number;
  intensity: number;
  attackerId: string;
  defenderId: string;
}

export interface ScreenShakeSnapshot {
  active: boolean;
  timer: number;
  intensity: number;
  frequency: number;
  offset: Vec2;
  decay: number;
}

/**
 * W-227：快照中的动画状态。
 * 运行时 `eventsFired`／`hitTargets` 是原生 Set，裸 JSON.stringify 会塌成 `{}`；快照出口统一写成
 * 排序去重的字符串数组（固定序、不依赖遍历/插入序），恢复时重建 Set。
 */
export type SnapshotAnimState = Omit<AnimState, 'eventsFired' | 'hitTargets'> & {
  eventsFired: string[];
  hitTargets: string[];
};

/** W-227：快照中的投射物状态——`hitTargets` 是与 anim 两个 Set 同根因的第三处原生 Set，同样数组化。 */
export type SnapshotProjectileState = Omit<ProjectileState, 'hitTargets'> & {
  hitTargets: string[];
};

/** W-227：快照中的实体形态——与运行时 Entity 的唯一差别是三个 Set 字段的 JSON 安全数组形态。 */
export type SnapshotEntity = Omit<Entity, 'anim' | 'projectile'> & {
  anim: SnapshotAnimState;
  projectile?: SnapshotProjectileState;
};

export interface DeterministicSnapshot {
  version: string;
  checksum: number;
  frame: number;
  seed: number;
  rngState: number;
  entities: SnapshotEntity[];
  level: LevelConfig;
  camera: CameraState;
  flags: [string, boolean][];
  inventory: [string, number][];
  /** @deprecated 暂停属于驱动层，不进入新快照。 */
  paused?: boolean;
  timeScale: number;
  engineTimeScale: number;
  stats: GameStats;
  triggerStates: SerializedTriggerState[];
  pendingSpawns: unknown[];
  pendingDialogue: string | null;
  cameraShake: unknown;
  hitPause: HitPauseSnapshot | null;
  screenShakes: ScreenShakeSnapshot[];
  accumulator: number;
  nextEntityId: number;
  injectedInput: InputFrame | null;
  aigameInput?: InputFrame | null;
  aigameControl: AIGameControlSnapshot;
  pendingFightMoves: [string, string][];
  rpg: RpgSnapshot;
}

export interface ReplayOperation {
  type: 'rpg';
  tick: number;
  operation: RpgOperation;
}

export type ReplayControl =
  | { tick: number; type: 'pause'; value: boolean }
  | { tick: number; type: 'timeScale'; value: number }
  | { tick: number; type: 'fightMove'; entityId: string; animationName: string };

export interface ReplayData {
  seed: number;
  levelId: string;
  initialSnapshot: DeterministicSnapshot;
  inputs: InputFrame[];
  aigameInputs: Array<InputFrame | null>;
  aigameControls: AIGameControlSnapshot[];
  finalAigameInput: InputFrame | null;
  finalAigameControl: AIGameControlSnapshot;
  finalAigameResetBaseline: DeterministicSnapshot | null;
  checksums: number[];
  operations: ReplayOperation[];
  operationChecksums: number[];
  accumulators: number[];
  controls: ReplayControl[];
  hitPauseTicks: number[];
  trailingHitPauseTicks: number;
  accumulator: number;
  finalChecksum: number;
  version: string;

  /* ───────────────── W-143 / D-028：回放完整性（可选） ─────────────────
   * 有 integrityChecksum 就校验，不匹配抛；无则跳过（旧回放兼容）。
   * 新产出的回放**默认写**（见 exportReplay/stopRecording）；显式放弃要写进 integrity 元信息。
   * 算法与三态判定**只在 @mildwinter/shared/canonicalize 实现一次**（W-136 的教训）。
   */
  /** 对「除它自己与 integrity 外的整份回放」算出的校验值 */
  integrityChecksum?: number;
  /** 完整性元信息：格式版本 / 算法 / 是否显式 opt-out（含理由） */
  integrity?: ReplayIntegrityMeta;
}

// ===== 工具类型 =====
export type EntityMap = Map<string, Entity>;
export type FlagMap = Map<string, boolean>;
export type InventoryMap = Map<string, number>;

export function createEntityMap(): EntityMap { return new Map(); }
export function createFlagMap(): FlagMap { return new Map(); }
export function createInventoryMap(): InventoryMap { return new Map(); }

/* ───────────────── headless 最小 DOM 形状（W-118） ─────────────────
 *
 * 新仓是 headless：tsconfig 的 lib 只有 ES2022，**没有 DOM**；旧仓 2d-battle-engine 带 "DOM"。
 * 旧代码里的 window / KeyboardEvent / GamepadEvent / Gamepad / HTMLCanvasElement /
 * CanvasRenderingContext2D / HTMLImageElement / Image / CanvasImageSource 搬进来后一律 TS2304。
 *
 * 【三条硬边界】
 *   ① 不给 tsconfig 的 lib 加 DOM；
 *   ② 不引 jsdom / happy-dom；
 *   ③ 不用 as any 绕过。
 * 做法：**只声明代码真正用到的成员**，不抄整份 DOM 类型。
 *
 * 【为什么放 types.ts 而不是新开 dom-min.ts】
 * 工单 §五 第 5 条把「文件数与源一致（38）」钉成硬验收 —— 新开文件会变成 39 个。
 * 故就近放进本文件（November 的类型中枢），文件数保持 38，且随 `export *` 对外可见，
 * 供 W-119 的 DOM 适配层复用。判断与 W-115（December）同源。
 */

import type { MinimalKeyboardEvent, MinimalGamepad } from '@mildwinter/shared/minimal-dom';

/** 键盘事件：November 只读 code 并调用 preventDefault。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias。 */
export type { MinimalKeyboardEvent };

/** 手柄事件：November 只读 gamepad.index。 */
export interface MinimalGamepadEvent {
  gamepad: { index: number };
}

/** 失焦事件：November 的 blur 回调不用参数。 */
export interface MinimalBlurEvent {
  readonly type?: string;
}

/** window 事件名 → 事件类型映射（November 只绑这五个）。 */
export interface MinimalWindowEventMap {
  keydown: MinimalKeyboardEvent;
  keyup: MinimalKeyboardEvent;
  blur: MinimalBlurEvent;
  gamepadconnected: MinimalGamepadEvent;
  gamepaddisconnected: MinimalGamepadEvent;
}

/** window：November 只用它绑事件。 */
export interface MinimalWindow {
  addEventListener<K extends keyof MinimalWindowEventMap>(type: K, listener: (event: MinimalWindowEventMap[K]) => void): void;
  removeEventListener<K extends keyof MinimalWindowEventMap>(type: K, listener: (event: MinimalWindowEventMap[K]) => void): void;
}

/** 手柄：November 只读 axes 与 buttons[i].pressed。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias。 */
export type { MinimalGamepad };

/** 图片元素：November 只用 width/height/onload/onerror/src。 */
export interface MinimalImageElement {
  width: number;
  height: number;
  onload: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
  src: string;
}

/**
 * drawImage 的源：DOM 侧是 CanvasImageSource 联合（图片/画布/视频/位图…），
 * November 只把图片当源用，故在 headless 下取最小图片形状。
 */
export type MinimalCanvasImageSource = MinimalImageElement;

/** 画布：November 只读 width/height 并取 2d context。 */
export interface MinimalCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): MinimalCanvasRenderingContext2D | null;
}

/** Canvas 2D 上下文：November 用到的成员逐一列出（无多余成员）。 */
export interface MinimalCanvasRenderingContext2D {
  canvas: MinimalCanvas;
  globalAlpha: number;
  /** 只写不读；DOM 侧可能是 string | CanvasGradient | CanvasPattern，故放宽到 object。 */
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  imageSmoothingEnabled: boolean;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  stroke(): void;
  drawImage(image: MinimalCanvasImageSource, dx: number, dy: number): void;
  drawImage(image: MinimalCanvasImageSource, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
}