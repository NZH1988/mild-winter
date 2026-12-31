/** January 引擎（Jan.）核心类型契约 — Y-up 真实 3D 战斗 */

import type { RpgOperation, RpgSnapshot, RpgState } from './rpg.js';
// W-143/D-028：回放完整性元信息（共享层一套实现）
import type { ReplayIntegrityMeta } from '@mildwinter/shared/canonicalize';

export interface Vec2 { x: number; y: number }
export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }
export type RGB = [number, number, number, number];
export type Mat4 = Float32Array;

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
export const cross3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
export const len2 = (v: Vec2): number => Math.hypot(v.x, v.y);
export const len3 = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);
export const dist3 = (a: Vec3, b: Vec3): number => len3(sub3(a, b));
export const norm2 = (v: Vec2): Vec2 => { const l = len2(v); return l === 0 ? vec2() : mul2(v, 1 / l); };
export const norm3 = (v: Vec3): Vec3 => { const l = len3(v); return l === 0 ? vec3() : mul3(v, 1 / l); };
export const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });

export const JAN_ENGINE_VERSION = '0.5.4';
export const PHYSICS_DT = 1 / 60;

export interface Aabb { min: Vec3; max: Vec3 }
export interface CollisionFilter { category: number; mask: number; group: number }
export const DEFAULT_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const PLAYER_FILTER: CollisionFilter = { category: 0x0001, mask: 0xFFFF, group: 0 };
export const ENEMY_FILTER: CollisionFilter = { category: 0x0002, mask: 0xFFFD, group: 0 };
export const PROJECTILE_FILTER: CollisionFilter = { category: 0x0004, mask: 0xFFFF, group: 0 };
export function shouldCollide(a: CollisionFilter, b: CollisionFilter): boolean {
  if (a.group !== 0 && a.group === b.group) return a.group > 0;
  return (a.category & b.mask) !== 0 && (b.category & a.mask) !== 0;
}

export interface PhysicsBody {
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  aabb: Aabb;
  grounded: boolean;
  wasGrounded: boolean;
  coyoteFrames: number;
  jumpBufferFrames: number;
  mass: number;
  invMass: number;
  friction: number;
  restitution: number;
  moveInput: Vec3;
  jumpPressed: boolean;
  platformId?: number;
  controlLockFrames: number;
  collisionFilter: CollisionFilter;
}

export type EntityType = 'player' | 'enemy' | 'projectile' | 'item' | 'prop' | 'trigger';
export type GameStatus = 'playing' | 'won' | 'lost:hp' | 'lost:time' | 'lost:fall' | 'lost:giveup';
export type SpawnType = 'player' | 'enemy' | 'item' | 'checkpoint';
export interface SpawnPoint {
  id: string;
  pos: Vec3;
  yaw?: number;
  type: SpawnType;
  enemyId?: string;
  conditions?: Array<{ type: 'flag'; flag: string; value: boolean }>;
}
export interface Collider {
  id: number;
  kind: 'box' | 'platform';
  min: Vec3;
  max: Vec3;
  tag?: string;
  oneway?: boolean;
}
export type TriggerCondition =
  | { type: 'enter' | 'leave'; tags: string[] }
  | { type: 'press'; button: 'jump' | 'attack' | 'special' | 'dash' | 'guard' | 'reload' }
  | { type: 'flag'; flag: string; value: boolean };
export type TriggerAction =
  | { type: 'spawn'; spawnPointId: string }
  | { type: 'despawn'; entityId: number }
  | { type: 'set-flag'; flag: string; value: boolean }
  | { type: 'camera-shake'; intensity: number; duration: number }
  | { type: 'dialogue'; id: string }
  | { type: 'win' };
export interface LevelTrigger {
  id: string;
  bounds: Aabb;
  type: 'once' | 'repeat' | 'toggle';
  condition: TriggerCondition;
  actions: TriggerAction[];
  cooldown: number;
}
export interface LevelConfig {
  id: number;
  name: string;
  seed: number;
  bounds: Aabb;
  spawnPoints: SpawnPoint[];
  colliders: Collider[];
  navCellSize: number;
  gravity: number;
  timeLimit: number;
  parTime?: number;
  triggers: LevelTrigger[];
  ambientColor: RGB;
  fogColor: RGB;
  fogNear: number;
  fogFar: number;
}
export interface TriggerRuntimeState { inside: boolean; fired: boolean; cooldown: number }
export interface LoseContext { code: 'hp' | 'time' | 'fall' | 'giveup'; messageKey: string; finalScore: number }
export interface GameStats { deaths: number; kills: number; damageDealt: number; damageTaken: number; itemsCollected: number }

export interface InputFrame {
  move: Vec2;
  look: Vec2;
  jump: boolean;
  attack: boolean;
  special: boolean;
  dash: boolean;
  guard: boolean;
  reload: boolean;
  cameraZoom?: number;
  toggleFirstPerson?: boolean;
  timestamp: number;
}
export interface AIGameControlState {
  held: string[];
  analogMove: Vec2;
}
export const emptyInput = (): InputFrame => ({ move: vec2(), look: vec2(), jump: false, attack: false, special: false, dash: false, guard: false, reload: false, timestamp: 0 });

export interface FrameEvent {
  frame: number;
  id: number;
  type: 'hitbox' | 'hurtbox' | 'sound' | 'particle' | 'shake' | 'custom';
  data: Record<string, unknown>;
}
export interface AnimationEvent { frame: number; type: FrameEvent['type']; data?: Record<string, unknown> }
export interface ActiveHitbox extends Hitbox { start: number; end: number }
export interface AnimationClip {
  name: string;
  frames: number;
  fps: number;
  loop: boolean;
  events: AnimationEvent[];
  cancelInto?: string[];
  hurtboxes?: Hurtbox[];
  hitboxes?: ActiveHitbox[];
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

export type HitProperty = 'unblockable' | 'grab' | 'projectile' | 'launch' | 'dash' | 'heavy' | 'freeze' | 'burn';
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
}
export interface Hurtbox {
  id: string;
  offset: Vec3;
  size: Vec3;
  invulnerable: boolean;
  armor: number;
  properties: HurtProperty[];
}
export type StatusType = 'burn' | 'poison' | 'stun' | 'freeze' | 'slow' | 'regen' | 'armor';
export interface StatusEffect {
  id: string;
  type: StatusType;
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
  invulnTimer: number;
  guarding: boolean;
  comboCount: number;
  attackBonus: number;
  defense: number;
  moveSpeedMultiplier: number;
  lastHitBy?: number;
  statusEffects: StatusEffect[];
}
export interface WeaponDefinition {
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
  cooldown: number;
  reloadTimer: number;
}
export const DEFAULT_WEAPON: WeaponDefinition = {
  damage: 20, range: 80, fireInterval: 8, magazineSize: 12, reserveAmmo: 48, reloadFrames: 60,
  knockback: vec3(3, 0.5, 3), hitPause: 2, hitStun: 8, guardStun: 10, flags: [],
};
export interface ProjectileState {
  ownerId: number;
  hitbox: Hitbox;
  velocity: Vec3;
  gravity: Vec3;
  lifetime: number;
  hitTargets: number[];
  despawnOnHit: boolean;
  pierce: number;
  worldHitTime?: number;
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
export interface EntityVisual {
  color: RGB;
  emissive: RGB;
  scale: Vec3;
  model: 'box' | 'sphere' | 'cylinder';
  visible: boolean;
}
export interface Entity3D {
  id: number;
  type: EntityType;
  pos: Vec3;
  facing: number;
  pitch: number;
  physics?: PhysicsBody;
  visual: EntityVisual;
  spriteKey?: string;
  animState: string;
  animFrame: number;
  anim: AnimState;
  meta: Record<string, unknown>;
  combat?: CombatState;
  weapon?: WeaponState;
  ai?: AIBlackboard;
  aiInput?: InputFrame;
  projectile?: ProjectileState;
  skills?: Record<string, SkillDefinition>;
  hurtboxes: Hurtbox[];
  team: number;
  friendlyFire: boolean;
  tags: string[];
  active: boolean;
}
export interface AIBlackboard {
  targetId?: number;
  home: Vec3;
  patrolPoints: Vec3[];
  patrolIndex: number;
  aggroRange: number;
  attackRange: number;
  lastSeenTarget?: Vec3;
  fleeThreshold: number;
  timers: Record<string, number>;
}
export interface AIBehavior {
  name: string;
  weight: number;
  condition: (entity: Entity3D, state: GameState, bb: AIBlackboard) => boolean;
  execute: (entity: Entity3D, state: GameState, bb: AIBlackboard) => InputFrame;
}
export interface BakedLevel { config: LevelConfig; walkable: Uint8Array; navGrid: Uint16Array }

export interface AimRay { origin: Vec3; direction: Vec3 }
export interface Camera3D {
  position: Vec3;
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
  fov: number;
  near: number;
  far: number;
  firstPerson?: boolean;
  aimOrigin?: Vec3;
  aimDirection?: Vec3;
}
export interface ScreenShake { timer: number; totalFrames: number; intensity: number; frequency: number; offset: Vec3 }
export interface HitPauseState { timer: number; totalFrames: number; intensity: number; attackerId: number; defenderId: number }
export interface GameState {
  version: string;
  levelId: number;
  level: LevelConfig;
  status: GameStatus;
  time: number;
  timeLimit: number;
  entities: Entity3D[];
  playerId: number;
  camera: Camera3D;
  rngSeed: number;
  rngState: number;
  nextEntityId: number;
  accumulator: number;
  frame: number;
  timeScale: number;
  flags: Record<string, boolean>;
  stats: GameStats;
  rpg: RpgState;
  triggerStates: Record<string, TriggerRuntimeState>;
  hitPause: HitPauseState | null;
  screenShakes: ScreenShake[];
  loseContext?: LoseContext;
}
export interface UVTransform {
  /** UV offset in atlas/texture coordinates. */
  offset?: readonly [number, number];
  /** UV scale; values below one select a sub-rectangle (for example an atlas frame). */
  scale?: readonly [number, number];
  /** Rotation in radians, applied around the UV origin before offset/scale. */
  rotation?: number;
}

/** Presentation-only material data. It is deliberately absent from EntityVisual/GameState. */
export interface RenderMaterial {
  textureId?: string;
  uvTransform?: UVTransform;
  /** Discard fragments below this alpha; useful for textured particle quads. */
  alphaTest?: number;
  /** Skip scene lighting while retaining fog. */
  unlit?: boolean;
}

export interface RenderGait {
  phase: number;
  speed: number;
  grounded: boolean;
  verticalVelocity: number;
}

export interface RenderEntity {
  id: number;
  type: EntityType;
  pos: Vec3;
  yaw: number;
  pitch: number;
  scale: Vec3;
  color: RGB;
  emissive: RGB;
  model: EntityVisual['model'] | 'quad';
  /** Presentation-only articulated model ID; absent from simulation state. */
  modelId?: string;
  /** Presentation-only clip time in seconds, independent of simulation animation clocks. */
  animationTime?: number;
  /** Presentation-only locomotion pose; never enters snapshots or replay checksums. */
  gait?: RenderGait;
  visible: boolean;
  animation: string;
  frame: number;
  textureId?: string;
  uvTransform?: UVTransform;
  material?: RenderMaterial;
  /** Camera-facing quad, used only by presentation particles/HUD-like effects. */
  billboard?: boolean;
  hp?: number;
  maxHp?: number;
}
export interface RenderFrame {
  frame: number;
  time: number;
  status: GameStatus;
  camera: Camera3D;
  entities: RenderEntity[];
  /** Optional presentation-only scene geometry. When supplied, colliders are not drawn again. */
  decorations?: RenderEntity[];
  colliders: Collider[];
  ambientColor: RGB;
  fogColor: RGB;
  fogNear: number;
  fogFar: number;
  events: FrameEvent[];
}
export interface EngineConfig {
  fixedDt: number;
  maxSubSteps: number;
  gravity: number;
  terminalVelocity: number;
  moveSpeed: number;
  acceleration: number;
  airAcceleration: number;
  jumpSpeed: number;
  coyoteFrames: number;
  jumpBufferFrames: number;
  useCameraAim?: boolean;
}
export interface GameEventHooks {
  onEntityCreate?: (entity: Entity3D, state: GameState) => void;
  onEntityDestroy?: (entityId: number, state: GameState) => void;
  onHit?: (attacker: Entity3D, defender: Entity3D, hitbox: Hitbox, state: GameState) => void;
  onDeath?: (entity: Entity3D, state: GameState) => void;
  onLevelComplete?: (state: GameState) => void;
  onFrameEvent?: (entity: Entity3D, event: FrameEvent, state: GameState) => void;
  onTrigger?: (trigger: LevelTrigger, state: GameState) => void;
}
export interface PRNG {
  next: () => number;
  nextInt: (min: number, max: number) => number;
  nextFloat: () => number;
  getState: () => number;
  setState: (state: number) => void;
}
export interface DeterministicSnapshot {
  version: string;
  state: GameState;
  config: EngineConfig;
  animationClips: Record<string, AnimationClip>;
  rpg: RpgSnapshot;
}
export type ReplayOperation =
  | { type: 'input'; input: InputFrame }
  | { type: 'step'; input?: InputFrame }
  | { type: 'advance'; deltaSeconds: number }
  | { type: 'rpg'; operation: RpgOperation }
  | { type: 'aigame'; control: AIGameControlState; input: InputFrame };
export interface ReplayData {
  version: string;
  levelId: number;
  seed: number;
  initialSnapshot: DeterministicSnapshot;
  initialPendingInput?: InputFrame;
  initialAigameControl: AIGameControlState;
  initialAigameInput: InputFrame | null;
  operations?: ReplayOperation[];
  operationChecksums?: number[];
  inputs: InputFrame[];
  checksums: number[];
  finalAigameControl: AIGameControlState;
  finalAigameInput: InputFrame | null;
  finalAigameResetBaseline: DeterministicSnapshot | null;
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

/* ───────────────── headless 最小 DOM / WebGL 形状（W-120） ─────────────────
 *
 * 新仓是 headless：tsconfig 的 lib 只有 ES2022，**没有 DOM**；旧仓 january-engine 带 "DOM"。
 * 旧代码里的 window / document / navigator / KeyboardEvent / MouseEvent / Gamepad /
 * HTMLCanvasElement / WebGLRenderingContext / WebGL{Texture,Buffer,Shader,Program,UniformLocation} /
 * TexImageSource 搬进来后一律 TS2304。
 *
 * 【三条硬边界】
 *   ① 不给 tsconfig 的 lib 加 DOM；
 *   ② 不引 jsdom / happy-dom；
 *   ③ 不用 as any 绕过。
 * 做法：**只声明代码真正用到的成员**，不抄整份 DOM / WebGL 类型。
 *
 * 【为什么放 types.ts 而不是新开 dom-min.ts】
 * 工单 §五 第 5 条把「文件数与源一致（19）」钉成硬验收 —— 新开文件会变成 20 个。
 * 故就近放进本文件（January 的类型中枢），文件数保持 19。判断与 W-115（December）、W-118（November）同源。
 */

import type { MinimalKeyboardEvent, MinimalGamepad } from '@mildwinter/shared/minimal-dom';

/** 键盘事件：January 只读 code 并调用 preventDefault。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias。 */
export type { MinimalKeyboardEvent };

/** 鼠标移动事件：January 只读 movementX / movementY（指针锁定下的视角增量）。 */
export interface MinimalMouseEvent {
  movementX: number;
  movementY: number;
}

/** 失焦事件：January 的 blur 回调不用参数。 */
export interface MinimalBlurEvent {
  readonly type?: string;
}

/** window 事件名 → 事件类型映射（January 只绑这四个）。 */
export interface MinimalWindowEventMap {
  keydown: MinimalKeyboardEvent;
  keyup: MinimalKeyboardEvent;
  blur: MinimalBlurEvent;
  mousemove: MinimalMouseEvent;
}

/** window：January 只用它绑事件 + 读 devicePixelRatio。 */
export interface MinimalWindow {
  readonly devicePixelRatio?: number;
  addEventListener<K extends keyof MinimalWindowEventMap>(type: K, listener: (event: MinimalWindowEventMap[K]) => void): void;
  removeEventListener<K extends keyof MinimalWindowEventMap>(type: K, listener: (event: MinimalWindowEventMap[K]) => void): void;
}

/** document：January 只读 pointerLockElement（指针锁定目标）。 */
export interface MinimalDocument {
  readonly pointerLockElement: MinimalElement | null;
}

/** 元素：只做身份比较（document.pointerLockElement === canvas）。 */
export interface MinimalElement {
  readonly nodeName?: string;
}

/** 手柄：January 只读 axes 与 buttons[i].pressed。
 *  W-177（D-037）：三份逐字一致，收拢到 shared/minimal-dom 原样契约，此处 alias。 */
export type { MinimalGamepad } from '@mildwinter/shared/minimal-dom';

/** navigator：January 只用 getGamepads()。 */
export interface MinimalNavigator {
  getGamepads(): ArrayLike<MinimalGamepad | null>;
}

/* ── WebGL：句柄在 DOM 侧是不透明对象，headless 下取最小不透明句柄 ── */

export type MinimalWebGLTexture = object;
export type MinimalWebGLBuffer = object;
export type MinimalWebGLShader = object;
export type MinimalWebGLProgram = object;
export type MinimalWebGLUniformLocation = object;

/** texImage2D 的像素源：DOM 侧是 TexImageSource 联合，January 只当不透明源用。 */
export type MinimalTexImageSource = object;

/** 浮点向量参数：DOM 侧 Float32List = Float32Array | number[]（January 的 UVTransform 用了只读元组，故放宽到 readonly number[]）。 */
export type MinimalFloat32List = Float32Array | readonly number[];

/** WebGL 上下文丢失/恢复事件：January 只调 preventDefault。 */
export interface MinimalWebGLContextEvent {
  readonly type?: string;
  preventDefault(): void;
}

/** 图片元素：January 的 renderer 只用 width/height/crossOrigin/onload/onerror/src。 */
export interface MinimalImageElement {
  width: number;
  height: number;
  crossOrigin: string | null;
  onload: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
  src: string;
}

/**
 * WebGL 1 上下文：January 只用下列成员（逐个对照 renderer/index.ts 的调用点列出）。
 * 常量与 DOM 同名同义（都是数值枚举），故名字保留原样便于对照。
 */
export interface MinimalWebGLRenderingContext {
  /* 常量 */
  readonly NO_ERROR: number;
  readonly COLOR_BUFFER_BIT: number;
  readonly DEPTH_BUFFER_BIT: number;
  readonly TEXTURE0: number;
  readonly TEXTURE_2D: number;
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly LINK_STATUS: number;
  readonly COMPILE_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly ELEMENT_ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly FLOAT: number;
  readonly RGBA: number;
  readonly UNSIGNED_BYTE: number;
  readonly UNSIGNED_SHORT: number;
  readonly DEPTH_TEST: number;
  readonly LEQUAL: number;
  readonly CULL_FACE: number;
  readonly BACK: number;
  readonly CCW: number;
  readonly BLEND: number;
  readonly SRC_ALPHA: number;
  readonly ONE_MINUS_SRC_ALPHA: number;
  readonly ONE: number;
  readonly UNPACK_FLIP_Y_WEBGL: number;
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL: number;
  readonly TEXTURE_MIN_FILTER: number;
  readonly TEXTURE_MAG_FILTER: number;
  readonly TEXTURE_WRAP_S: number;
  readonly TEXTURE_WRAP_T: number;
  readonly LINEAR: number;
  readonly CLAMP_TO_EDGE: number;
  readonly TRIANGLES: number;

  /* 状态 */
  isContextLost(): boolean;
  getError(): number;
  viewport(x: number, y: number, width: number, height: number): void;
  clearColor(red: number, green: number, blue: number, alpha: number): void;
  clearDepth(depth: number): void;
  clear(mask: number): void;
  enable(cap: number): void;
  depthFunc(func: number): void;
  depthMask(flag: boolean): void;
  cullFace(mode: number): void;
  frontFace(mode: number): void;
  blendFuncSeparate(srcRGB: number, dstRGB: number, srcAlpha: number, dstAlpha: number): void;
  activeTexture(texture: number): void;
  pixelStorei(pname: number, param: number): void;

  /* 着色器与程序 */
  createShader(type: number): MinimalWebGLShader | null;
  deleteShader(shader: MinimalWebGLShader | null): void;
  shaderSource(shader: MinimalWebGLShader, source: string): void;
  compileShader(shader: MinimalWebGLShader): void;
  getShaderParameter(shader: MinimalWebGLShader, pname: number): boolean;
  getShaderInfoLog(shader: MinimalWebGLShader): string | null;
  createProgram(): MinimalWebGLProgram | null;
  deleteProgram(program: MinimalWebGLProgram | null): void;
  attachShader(program: MinimalWebGLProgram, shader: MinimalWebGLShader): void;
  detachShader(program: MinimalWebGLProgram, shader: MinimalWebGLShader): void;
  linkProgram(program: MinimalWebGLProgram): void;
  getProgramParameter(program: MinimalWebGLProgram, pname: number): boolean;
  getProgramInfoLog(program: MinimalWebGLProgram): string | null;
  useProgram(program: MinimalWebGLProgram | null): void;
  getAttribLocation(program: MinimalWebGLProgram, name: string): number;
  getUniformLocation(program: MinimalWebGLProgram, name: string): MinimalWebGLUniformLocation | null;

  /* uniform 家族 */
  uniform1f(location: MinimalWebGLUniformLocation | null, x: number): void;
  uniform1i(location: MinimalWebGLUniformLocation | null, x: number): void;
  uniform2fv(location: MinimalWebGLUniformLocation | null, v: MinimalFloat32List): void;
  uniform3f(location: MinimalWebGLUniformLocation | null, x: number, y: number, z: number): void;
  uniform4fv(location: MinimalWebGLUniformLocation | null, v: MinimalFloat32List): void;
  uniformMatrix3fv(location: MinimalWebGLUniformLocation | null, transpose: boolean, v: MinimalFloat32List): void;
  uniformMatrix4fv(location: MinimalWebGLUniformLocation | null, transpose: boolean, v: MinimalFloat32List): void;

  /* 缓冲与顶点 */
  createBuffer(): MinimalWebGLBuffer | null;
  deleteBuffer(buffer: MinimalWebGLBuffer | null): void;
  bindBuffer(target: number, buffer: MinimalWebGLBuffer | null): void;
  bufferData(target: number, data: ArrayBufferView | null, usage: number): void;
  enableVertexAttribArray(index: number): void;
  disableVertexAttribArray(index: number): void;
  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): void;
  vertexAttrib4f(index: number, x: number, y: number, z: number, w: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;

  /* 纹理 */
  createTexture(): MinimalWebGLTexture | null;
  deleteTexture(texture: MinimalWebGLTexture | null): void;
  bindTexture(target: number, texture: MinimalWebGLTexture | null): void;
  texParameteri(target: number, pname: number, param: number): void;
  texImage2D(
    target: number, level: number, internalformat: number, width: number, height: number, border: number,
    format: number, type: number, pixels: ArrayBufferView | null,
  ): void;
  texImage2D(
    target: number, level: number, internalformat: number, format: number, type: number, source: MinimalTexImageSource,
  ): void;
}

/**
 * 画布：January 的 renderer 用它拿 WebGL 上下文、读 client 尺寸、监听上下文丢失/恢复。
 * clientWidth / clientHeight 在 DOM 侧是只读 number，这里照抄。
 * 继承 MinimalElement：DOM 侧 HTMLCanvasElement 本身就是 Element，
 * input 层要比较 `document.pointerLockElement !== canvas`（同型可比较）。
 */
export interface MinimalCanvas extends MinimalElement {
  width: number;
  height: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  getContext(contextId: 'webgl', attributes?: Record<string, unknown>): MinimalWebGLRenderingContext | null;
  addEventListener(type: 'webglcontextlost' | 'webglcontextrestored', listener: (event: MinimalWebGLContextEvent) => void): void;
  removeEventListener(type: 'webglcontextlost' | 'webglcontextrestored', listener: (event: MinimalWebGLContextEvent) => void): void;
}
