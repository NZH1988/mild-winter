/**
 * January 引擎的 ENSO 适配器（W-121）
 *
 * 本文件替代旧的 `aigame.ts`（实测 197 行透传契约）。
 *
 * 三条终极判据（`01` §2.2 分界 B）：
 *   ① `snapshot().state` 里没有引擎类型名（`Entity3D` / `Camera3D` / `PhysicsBody` 之类）
 *   ② 没有直接透传引擎字段（`pos` / `visual` / `animState` / `state.camera` 不会原样出现）
 *   ③ 换掉引擎实现，本文件之外（AI 驱动器、RunLoop）不用改一行——判据③的驱动器用 **January ↔ 弹跳球** 对跑
 *
 * 投影全部委托 `projection.ts`；本文件只负责**协议接线**：describe / snapshot / actions / act / reset。
 *
 * ────────────────────────────────────────────────────────────────
 * 三颗雷的判断（详见施工自检报告 §二，逐条附行号）：
 *   雷 1 `slice(0, 16)`（`aigame.ts:71`）→ **采甲：全量透出**（静默截断违 `01` §4.2；16 是旧契约的渲染取舍）
 *   雷 2 `hitPause` 只投布尔（`aigame.ts:123`）→ **投数值**：
 *        `state.hitPause.timer`（剩余帧）/`totalFrames`/`intensity`，`core.ts:487-490` 每帧 `timer--`、归零置 null，
 *        `combat/index.ts:327` 创建时写入。**不是"声明引擎无此事实"，是引擎真有。**
 *   雷 3（3D 特有）**不整块投 camera**：只挑「瞄准射线」这一组战斗事实，并给 `aimOrigin` 正名——
 *        它在 `math3d.ts:resolveCameraPose` 里就是**相机眼位**（`origin = position`），不是枪口、不是玩家坐标；
 *        投影对外叫 `aim.rayOrigin`，另附 `aim.rayDirection`（单位向量）、`aim.viewYawRadians`、
 *        `aim.viewPitchRadians`、`aim.eyeMode`。机位/目标点/距离/视锥（`position`/`target`/`distance`/`fov`/`near`/`far`）
 *        **一律不投**——那是表现层容器。
 * ────────────────────────────────────────────────────────────────
 */

import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { SHARED_ERROR_CODES } from '@mildwinter/shared/errors';
import type { GameEngine } from '../engine/core.js';
import type { Entity3D, InputFrame } from '../types.js';
import { emptyInput } from '../types.js';
import { createPRNG } from '../prng.js';
import {
  JanProjectionError,
  asRecord,
  readBoolean,
  readNumber,
  readOptionalNumber,
  readOptionalPoint3,
  readPoint3,
  readString,
  readUnitPoint3,
  remainingFrames,
  roundGameUnit,
  sortById,
  sortedFramesRecord,
} from './projection.js';

/** January 支持的全部动作名（对外契约的一部分，不随引擎实现变化）。 */
export const JAN_ENSO_ACTION_KINDS = [
  'wait',
  'up', 'down', 'left', 'right',
  'jump', 'attack', 'special', 'dash', 'guard', 'reload',
  'move', 'look',
] as const;

export type JanEnsoActionKind = (typeof JAN_ENSO_ACTION_KINDS)[number];

/** 持续按住类动作：按住时每帧保持，松开即停。 */
const HELD_ACTIONS = new Set<string>(['up', 'down', 'left', 'right', 'guard']);
/** 边沿触发类动作：按下当帧生效一次。 */
const EDGE_ACTIONS = new Set<string>(['jump', 'attack', 'special', 'dash', 'reload']);

const isActionKind = (kind: string): kind is JanEnsoActionKind =>
  (JAN_ENSO_ACTION_KINDS as readonly string[]).includes(kind);

const finiteAxis = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;

/**
 * W-238：输入态协议投影（`01 §4.2`）——三家同名同形，`snapshot().state.input` 与本文件
 * `captureControl().input` 同形同源（同构映射，不设第二套字段结构）。
 *
 * - `held`：当前按住的持续类动作名，排序且去重；无按住为 `[]`。
 * - `move`：规范化后的持续模拟摇杆值（∈ [-1,1]）——只是摇杆；方向键的贡献在 `held` 里。
 * - `look`：当前待消费的连续朝向轴值（act 参数口径，[-1,1]；引擎内部 ×100 是投递细节，不投影）；
 *   已消费归零为 `{x:0,y:0}`。
 */
export interface EnsoInputProjection {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
}

/** 存档用的控制状态（非协议面）：`input` 与 `snapshot().state.input` 同形（W-238）。 */
export interface JanuaryControlState {
  readonly input: EnsoInputProjection;
}

/**
 * W-235：「一次性 look」的固定步边界清除。
 *
 * look 是连续轴，但消费一次即归零（`01 §4.4-5`：连续轴在下一帧边界生效）；引擎 `applyStep`
 * 在步边界把 `aigameInput.look` 归零。Provider 侧仍需知道边界已经发生，才能清掉自己的待消费
 * look——否则那个陈旧值会被下一次无关动作的 `setAIGameInput` 再次带上（工单实测：look 0.5 →
 * 退 1 步 → jump 额外转 yaw -0.12，再 jump → -0.25）。
 *
 * 做法与 December 的固定步结算包装同思路：对传入 engine 实例的 `step`/`advance` 各包一次
 * （不改引擎源码、不改协议、不改签名）；调用返回后若逻辑帧号 `state.frame` 变了（确已推进
 * 至少一个固定步），通知各 Provider 清掉已被消费的 look。同一 engine 上多个 Provider 共享
 * 一份包装，各自 pendingLook 独立。
 */
const LOOK_BOUNDARY_CONSUMERS = new WeakMap<GameEngine, Set<() => void>>();

function registerLookBoundaryConsumer(engine: GameEngine, onBoundary: () => void): void {
  let consumers = LOOK_BOUNDARY_CONSUMERS.get(engine);
  if (consumers === undefined) {
    const shared = new Set<() => void>();
    consumers = shared;
    LOOK_BOUNDARY_CONSUMERS.set(engine, shared);
    const originalStep = engine.step.bind(engine);
    engine.step = (input?: InputFrame): boolean => {
      const before = engine.state.frame;
      const stepped = originalStep(input);
      if (engine.state.frame !== before) for (const notify of shared) notify();
      return stepped;
    };
    const originalAdvance = engine.advance.bind(engine);
    engine.advance = (deltaSeconds: number): number => {
      const before = engine.state.frame;
      const steps = originalAdvance(deltaSeconds);
      if (engine.state.frame !== before) for (const notify of shared) notify();
      return steps;
    };
  }
  consumers.add(onBoundary);
}

/**
 * W-238：`restoreControl` 的输入态读取——新形（与 `state.input` 同构）或旧形（兼容迁移期旧调用方）。
 *
 * 旧形（`held` + `look` + `analogMove`，三字段旧已存在）与新形字段语义逐一对应；两种形不得混用；
 * 未知键一律拒绝（防字段结构悄悄漂移）。
 */
function parseControlInput(record: Record<string, unknown>): {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
} {
  const keys = Object.keys(record);
  if (keys.includes('input')) {
    if (keys.includes('held') || keys.includes('analogMove') || keys.includes('look')) {
      throw new JanProjectionError('control', 'input 形与旧形（held/look/analogMove）不得混用');
    }
    const extra = keys.filter((key) => key !== 'input');
    if (extra.length > 0) throw new JanProjectionError('control', `未知键 ${extra.join('/')}`);
    const input = asRecord(record['input'], 'control.input');
    const inputKeys = Object.keys(input).sort();
    if (inputKeys.join('/') !== 'held/look/move') {
      throw new JanProjectionError('control.input', `只允许 held/move/look，收到 ${inputKeys.join('/') || '空对象'}`);
    }
    return {
      held: parseControlHeld(input['held'], 'control.input.held'),
      move: parseControlAxis(input['move'], 'control.input.move'),
      look: parseControlAxis(input['look'], 'control.input.look'),
    };
  }
  const extra = keys.filter((key) => key !== 'held' && key !== 'look' && key !== 'analogMove');
  if (extra.length > 0) throw new JanProjectionError('control', `未知键 ${extra.join('/')}`);
  return {
    held: parseControlHeld(record['held'], 'control.held'),
    move: parseControlAxis(record['analogMove'], 'control.analogMove'),
    look: parseControlAxis(record['look'], 'control.look'),
  };
}

/** `held`：只收持续类动作名。 */
function parseControlHeld(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || !HELD_ACTIONS.has(name))) {
    throw new JanProjectionError(path, '应为持续类动作名数组（up/down/left/right/guard）');
  }
  return [...new Set(value as string[])].sort();
}

/** 连续轴两键：x/y 必为有限数，夹到 [-1,1]。 */
function parseControlAxis(value: unknown, path: string): { x: number; y: number } {
  const axis = asRecord(value, path);
  return { x: finiteAxis(readNumber(axis, 'x', path)), y: finiteAxis(readNumber(axis, 'y', path)) };
}

/**
 * W-239：`reset({ seed })` 非法种子的统一错误（`01 §4.5` 不变量 6）——`Error` 实例 +
 * `code: 'invalid-seed'`，三家同名同形；在改任何状态之前抛出（原子失败）。
 */
export class EnsoInvalidSeedError extends Error {
  readonly code = 'invalid-seed';
  constructor(message: string) {
    super(message);
    this.name = 'EnsoInvalidSeedError';
  }
}

/**
 * W-239：种子校验——只收**非负安全整数**；非 number／非有限／负数／非整数／超安全整数一律抛
 * `EnsoInvalidSeedError`。`-0` 归一为 `0`（不把 -0 写进 `rngSeed`）。
 */
function assertValidSeed(seed: unknown, where: string): number {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0) {
    throw new EnsoInvalidSeedError(`${where}：seed 必须为非负安全整数，收到 ${String(seed)}`);
  }
  return seed === 0 ? 0 : seed;
}

/** Provider 构造选项。 */
export interface JanuaryEnsoOptions {
  /** 初始种子（缺省取引擎当前 `rngSeed`）。 */
  readonly seed?: number;
}

export class JanuaryEnsoProvider implements EnsoProvider {
  private readonly held = new Set<string>();
  /**
   * 待消费的连续朝向轴（W-235）：`null` = 无待消费 look（投影为 {x:0,y:0}）。
   * 与旧实现（持久的 `this.look` 每次 pushInput 都重放）不同，它只活到下一个固定步边界：
   * 边界消费后由 `registerLookBoundaryConsumer` 的清零回调置 null，不随后续无关动作重放。
   */
  private pendingLook: { x: number; y: number } | null = null;
  private analogMove = { x: 0, y: 0 };
  private baselineSeed: number;

  constructor(private readonly engine: GameEngine, options: JanuaryEnsoOptions = {}) {
    const seed = options.seed ?? engine.state.rngSeed;
    if (!Number.isSafeInteger(seed) || seed < 0) {
      // W-265 HB-05：与 Dec/Nov 对齐——RangeError + `code:'invalid-seed'`（message 原文不动）。
      throw Object.assign(
        new RangeError(`JanuaryEnsoProvider：seed 必须为非负安全整数，收到 ${String(seed)}`),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
    if (seed !== engine.state.rngSeed) {
      throw Object.assign(
        new RangeError(
          `JanuaryEnsoProvider：传入 seed(${seed}) 与引擎当前 rngSeed(${engine.state.rngSeed}) 不同；` +
            '构造时只记录开局，换种子请用 reset({ seed })',
        ),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
    this.baselineSeed = seed;
    registerLookBoundaryConsumer(engine, () => { this.pendingLook = null; });
  }

  /* ───────────────────────── describe ───────────────────────── */

  describe(): EnsoDescriptor {
    return {
      id: 'january',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: [...JAN_ENSO_ACTION_KINDS],
      deterministic: true,
      summary:
        'January 3D 动作引擎（固定步实时制，第三人称/第一人称可切）。' +
        '★ **坐标轴语义**：position 是三维向量 {x, y, z}，**y 轴向上为正**，xz 是地面平面（与旧契约 ' +
        'coordinates=\'xz-ground-y-up\' 一致），单位是游戏单位（米量级）；' +
        '所有 *Radians 字段是弧度，*Frames 字段是「剩余逻辑帧数」。' +
        '★ **瞄准**：aim 是「射击射线」这一组战斗事实，不是相机对象——' +
        'aim.rayOrigin 是射线起点（**相机眼位**，既不是枪口也不是玩家坐标；旧契约把它叫 aimOrigin，本契约正名为 rayOrigin）、' +
        'aim.rayDirection 是单位方向向量、aim.viewYawRadians/viewPitchRadians 是产生这条射线的视角朝向（由 look 动作驱动）、' +
        'aim.eyeMode 是 first-person/third-person（第一人称时起点贴着头部）。' +
        '相机机位、目标点、距离、视锥（position/target/distance/fov/near/far）属于表现层，**不进快照**。' +
        '动作分四类：持续（up/down/left/right/guard，按住生效、松开即停）、' +
        '边沿（jump/attack/special/dash/reload，按下当帧生效一次）、' +
        '连续轴（move 与 look，参数 x/y 各 −1..1；move 驱动移动、look 驱动 yaw/pitch）、' +
        '离散：本引擎无离散指令动作。wait 是什么都不按。' +
        '同帧多意图规则（非冲突意图不互相覆盖）：同一固定步边界窗口内先后投递的不同边沿动作与连续轴、持续键全部保留，在下一个固定步边界一并生效；' +
        '重复投递同一动作：连续轴重复投递为覆盖（后到覆盖先到，不叠加）；边沿重复投递：同一固定步边界窗口内重复投递同一动作合并为一次（不叠加）；' +
        '持续键为集合幂等（重复按下不叠加）。' +
        'look 是一次性连续输入：缺省 x/y 按 0，只在下一次固定步边界生效一次，边界消费后归零、不随后续无关动作重放；与边沿/持续/move 同窗口投递时互不覆盖。' +
        'snapshot().frame 是引擎逻辑帧号。act() 只受理意图，推进发生在下一次逻辑帧（受理≠生效）。' +
        'pressed 参数：只有字面 false 表示「松开/不触发」（缺省与其它值都视为按下）；持续类（up/down/left/right/guard）松开即停、' +
        'move 松开摇杆归零、look 松开朝向归零、边沿类 pressed:false 受理但不产生新边沿。' +
        '手感：feel.coyoteFrames（离地后仍可跳的剩余帧）、feel.jumpBufferFrames（提前按跳的缓冲剩余帧）、' +
        'feel.stunFrames（硬直剩余帧）、feel.invulnerableFrames（无敌剩余帧，= 引擎 combat.invulnTimer，逐帧递减）、' +
        'feel.controlLockFrames（操控锁剩余帧）。' +
        '命中停顿：timing.hitPauseRemainingFrames > 0 表示全局冻结中，timing.hitPauseTotalFrames 是冻结总帧数，' +
        'timing.hitPauseIntensity 是强度。' +
        '击退不以独立向量保存：引擎把击退直接加到速度上，所以击退事实体现为 velocity 的突变。' +
        'act() 即时拒绝码：not-playing、unknown-kind、invalid-params。' +
        '引擎暂停（engine.setPaused(true)）且未达终局时：snapshot().status.phase = \'paused\'，act() 返回 not-playing（不消费意图、不进回放），actions() 为空；' +
        '终局 won/lost 优先于暂停；暂停中 reset() 仍可用。' +
        '当前输入态投影在 snapshot().state.input（始终建键）：held 为排序去重的持续键名数组、move 为规范化摇杆值、look 为待消费朝向轴值（act 参数口径，消费后归零）；' +
        '存档/回滚须连同输入态一起恢复（captureControl/restoreControl 的 input 与 state.input 同形），只恢复引擎快照不算完整恢复。',
    };
  }

  /* ───────────────────────── snapshot ───────────────────────── */

  snapshot(): EnsoSnapshot {
    const state = this.engine.state;
    return {
      frame: state.frame as EnsoFrame,
      status: this.projectStatus(),
      state: this.projectState(),
    };
  }

  /** 阶段投影：引擎的 `status` 是字符串枚举，`lost:*` 一律映射成 `lost` + reason。 */
  private projectStatus(): EnsoSnapshot['status'] {
    // W-265 HB-04：优先级 终局 won/lost ＞ paused ＞ playing（暂停时已胜负不谎报 paused）。
    const status: string = this.engine.state.status;
    if (status === 'won') return { phase: 'won' };
    if (typeof status === 'string' && status.startsWith('lost')) {
      const reason = status.startsWith('lost:') ? status.slice('lost:'.length) : 'unknown';
      return { phase: 'lost', reason };
    }
    if (status === 'paused' || this.engine.isPaused) return { phase: 'paused' };
    if (status === 'playing') return { phase: 'playing' };
    return { phase: 'lost', reason: 'unknown' };
  }

  private projectState(): Record<string, unknown> {
    const state = this.engine.state;
    const player = this.engine.player;
    // 规则五：实体源是数组，插入序不可依赖；按数值 id 升序（不是字符串比较）
    const active = sortById(state.entities.filter((entity) => entity.active));

    return {
      level: {
        /** 引擎的关卡 id 是数字，投影成字符串（ENSO 契约不出现引擎类型差异） */
        id: String(state.levelId),
        name: readString(state.level, 'name', 'level'),
      },

      player: player ? this.projectPlayer(player) : null,

      /** 雷 1：全量透出（不照抄旧契约的 `slice(0, 16)`） */
      entities: active.map((entity) => this.projectEntity(entity)),

      counts: {
        activeEntities: active.length,
        enemiesAlive: active.filter((entity) => entity.type === 'enemy').length,
        projectilesAlive: active.filter((entity) => entity.type === 'projectile').length,
        itemsOnGround: active.filter((entity) => entity.type === 'item').length,
      },

      /** 雷 2：命中停顿投**数值**（剩余帧 / 总帧 / 强度），不是布尔 */
      timing: {
        hitPauseRemainingFrames: state.hitPause ? remainingFrames(state.hitPause.timer) : 0,
        hitPauseTotalFrames: state.hitPause ? remainingFrames(state.hitPause.totalFrames) : 0,
        hitPauseIntensity: state.hitPause ? roundGameUnit(state.hitPause.intensity) : 0,
        paused: this.engine.isPaused === true,
      },

      progress: {
        kills: state.stats.kills,
        deaths: state.stats.deaths,
      },

      rpg: this.projectRpg(),

      /** W-238：输入态协议投影（`01 §4.2`），始终建键、每次调用新建普通对象（不泄内部引用）。 */
      input: this.projectInput(),
    };
  }

  /**
   * W-238：`state.input` 投影——`held` 排序去重（持续类集合）、`move` 摇杆当前值、`look` 取待消费值
   * （已消费归零 → `{0,0}`，不陈旧重放）。返回全新普通对象/数组，不泄内部 `Set`/引用。
   */
  private projectInput(): EnsoInputProjection {
    const look = this.pendingLook ?? { x: 0, y: 0 };
    return {
      held: [...this.held].sort(),
      move: { x: this.analogMove.x, y: this.analogMove.y },
      look: { x: look.x, y: look.y },
    };
  }

  /**
   * 玩家投影：坐标 + **瞄准射线**（雷 3）+ 手感 + 生命/武器。
   *
   * 注意：`aim` 与 `state.camera` 不是一回事——这里只挑出四个战斗事实，
   * 机位/目标点/距离/视锥都不投（边界 §七「不整块投 camera」）。
   */
  private projectPlayer(entity: Entity3D): Record<string, unknown> {
    const camera = this.engine.state.camera;
    const combat = entity.combat;
    const physics = entity.physics;
    const weapon = entity.weapon;

    return {
      id: entity.id,
      position: readPoint3(entity.pos, 'player.pos'),
      /** 战斗朝向（弧度）：引擎按速度或视角写入，攻击判定用它 */
      facingRadians: roundGameUnit(readNumber(entity, 'facing', 'player')),
      grounded: physics?.grounded === true,

      aim: {
        /** 雷 3 正名：旧契约叫 aimOrigin，实际是相机眼位＝射线起点 */
        rayOrigin: readOptionalPoint3(camera.aimOrigin, 'player.aim.rayOrigin'),
        rayDirection: camera.aimDirection === undefined ? null : readUnitPoint3(camera.aimDirection, 'player.aim.rayDirection'),
        viewYawRadians: roundGameUnit(readNumber(camera, 'yaw', 'player.aim')),
        viewPitchRadians: roundGameUnit(readNumber(camera, 'pitch', 'player.aim')),
        eyeMode: camera.firstPerson === true ? 'first-person' : 'third-person',
      },

      feel: {
        coyoteFrames: remainingFrames(physics?.coyoteFrames ?? 0),
        jumpBufferFrames: remainingFrames(physics?.jumpBufferFrames ?? 0),
        /** 硬直（引擎 combat.stunTimer，每帧递减：combat/index.ts:223） */
        stunFrames: combat ? remainingFrames(combat.stunTimer) : 0,
        /** 无敌（引擎 combat.invulnTimer，每帧递减：combat/index.ts:224；冲刺置 7：core.ts:627） */
        invulnerableFrames: combat ? remainingFrames(combat.invulnTimer) : 0,
        /** 操控锁（引擎 physics.controlLockFrames） */
        controlLockFrames: remainingFrames(physics?.controlLockFrames ?? 0),
        grounded: physics?.grounded === true,
      },

      vitality: combat
        ? {
            hp: roundGameUnit(combat.hp),
            maxHp: roundGameUnit(combat.maxHp),
            guard: roundGameUnit(combat.guard),
            maxGuard: roundGameUnit(combat.maxGuard),
            mp: roundGameUnit(combat.mp),
            maxMp: roundGameUnit(combat.maxMp),
            guarding: combat.guarding === true,
            comboCount: combat.comboCount,
          }
        : null,

      /** 技能冷却：键已排序（规则五），单位是帧（写进字段名，规则六） */
      cooldowns: combat ? sortedFramesRecord(combat.cooldowns, 'player.combat.cooldowns') : {},

      velocity: physics ? readPoint3(physics.vel, 'player.physics.vel') : { x: 0, y: 0, z: 0 },

      weapon: weapon
        ? {
            ammo: weapon.ammo,
            reserveAmmo: weapon.reserveAmmo,
            reloading: weapon.reloadTimer > 0,
            reloadFramesRemaining: remainingFrames(weapon.reloadTimer),
            /** 单位写进字段名（规则六）；不照抄 December 的 `cooldownSeconds`（那里帧被当成秒） */
            cooldownFramesRemaining: remainingFrames(weapon.cooldown),
          }
        : null,
    };
  }

  private projectEntity(entity: Entity3D): Record<string, unknown> {
    const combat = entity.combat;
    const ai = entity.ai;
    const physics = entity.physics;

    return {
      id: entity.id,
      kind: entity.type,
      position: readPoint3(entity.pos, `entities[${entity.id}].pos`),
      facingRadians: roundGameUnit(readNumber(entity, 'facing', `entities[${entity.id}]`)),
      grounded: physics?.grounded === true,
      /** HP 用 null 表示「没有战斗组件」——不是 0，也不写 undefined */
      hp: combat ? roundGameUnit(combat.hp) : null,
      maxHp: combat ? roundGameUnit(combat.maxHp) : null,
      invulnerableFrames: combat ? remainingFrames(combat.invulnTimer) : 0,
      stunFrames: combat ? remainingFrames(combat.stunTimer) : 0,
      ai: ai ? this.projectAi(ai, `entities[${entity.id}].ai`) : null,
    };
  }

  /**
   * AI 黑板投影（**不读 `meta` 杂物袋**，也不投派生量）。
   *
   * `bb.targetId` 在引擎里会被 `delete`（`ai/index.ts:118/188/196`，W-120 的删键口径），
   * 这里一律投影成 `null` 且**保留键**——不写 undefined（D-025 采甲）。
   * `home`/`patrolPoints` 是战术事实；`attackRange`/`aggroRange` 单位写进名字。
   */
  private projectAi(ai: unknown, path: string): Record<string, unknown> {
    const record = asRecord(ai, path);
    const targetId = readOptionalNumber(record, 'targetId', path);
    return {
      targetId: targetId ?? null,
      aggroRangeMeters: roundGameUnit(readNumber(record, 'aggroRange', path)),
      attackRangeMeters: roundGameUnit(readNumber(record, 'attackRange', path)),
      home: readPoint3(record['home'], `${path}.home`),
      patrolIndex: readNumber(record, 'patrolIndex', path),
      patrolPointCount: Array.isArray(record['patrolPoints']) ? record['patrolPoints'].length : 0,
      lastSeen: readOptionalPoint3(record['lastSeenTarget'], `${path}.lastSeenTarget`),
      fleeThreshold: roundGameUnit(readNumber(record, 'fleeThreshold', path)),
      timers: sortedFramesRecord(record['timers'], `${path}.timers`),
    };
  }

  private projectRpg(): Record<string, unknown> {
    const progression = this.engine.progression;
    const state = asRecord(progression.state, 'rpg');
    const inventory = Array.isArray(state['inventory']) ? state['inventory'] : [];
    const equipment = asRecord(state['equipment'] ?? {}, 'rpg.equipment');

    return {
      level: readNumber(state, 'level', 'rpg'),
      xp: readNumber(state, 'xp', 'rpg'),
      xpToNext: progression.xpToNext,
      attributePoints: readNumber(state, 'attributePoints', 'rpg'),
      currency: readNumber(state, 'currency', 'rpg'),
      /** 背包：逐条映射 + 按 itemId 排序（规则五） */
      inventory: inventory
        .map((stack, index) => {
          const record = asRecord(stack, `rpg.inventory[${index}]`);
          return {
            itemId: readString(record, 'itemId', `rpg.inventory[${index}]`),
            quantity: readNumber(record, 'quantity', `rpg.inventory[${index}]`),
          };
        })
        .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0)),
      /** 装备：逐槽映射，槽名排序（规则五） */
      equipment: Object.keys(equipment)
        .sort()
        .map((slot) => {
          const value = equipment[slot];
          return { slot, itemId: typeof value === 'string' ? value : null };
        }),
    };
  }

  /* ───────────────────────── actions ───────────────────────── */

  actions(): readonly EnsoAction[] {
    if (this.projectStatus().phase !== 'playing') return [];
    return JAN_ENSO_ACTION_KINDS.map((kind) => ({ kind, label: kind }));
  }

  /* ───────────────────────── act ───────────────────────── */

  /** 受理≠生效（协议口径 1）：只更新输入态并交给引擎，推进发生在下一次 update。 */
  act(action: EnsoAction): EnsoResult {
    if (this.projectStatus().phase !== 'playing') {
      return { ok: false, rejected: 'not-playing' };
    }
    if (!isActionKind(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }

    const params = action.params ?? {};
    const pressed = params['pressed'] !== false;

    if (HELD_ACTIONS.has(action.kind)) {
      if (pressed) this.held.add(action.kind);
      else this.held.delete(action.kind);
      this.pushInput({});
      return { ok: true };
    }

    if (action.kind === 'move') {
      if (!pressed) {
        this.analogMove = { x: 0, y: 0 };
        this.pushInput({});
        return { ok: true };
      }
      const rawX = params['x'];
      const rawY = params['y'];
      if ((rawX !== undefined && (typeof rawX !== 'number' || !Number.isFinite(rawX)))
        || (rawY !== undefined && (typeof rawY !== 'number' || !Number.isFinite(rawY)))) {
        return { ok: false, rejected: 'invalid-params' };
      }
      this.analogMove = { x: finiteAxis(rawX), y: finiteAxis(rawY) };
      this.pushInput({});
      return { ok: true };
    }

    if (action.kind === 'look') {
      if (!pressed) {
        this.pendingLook = null;
        this.pushInput({ look: { x: 0, y: 0 } });
        return { ok: true };
      }
      const rawX = params['x'];
      const rawY = params['y'];
      if ((rawX !== undefined && (typeof rawX !== 'number' || !Number.isFinite(rawX)))
        || (rawY !== undefined && (typeof rawY !== 'number' || !Number.isFinite(rawY)))) {
        return { ok: false, rejected: 'invalid-params' };
      }
      // 覆盖语义：同一窗口重复投递 look 以最后一次为准，不叠加。
      this.pendingLook = { x: finiteAxis(rawX), y: finiteAxis(rawY) };
      this.pushInput({ look: this.pendingLook });
      return { ok: true };
    }

    if (action.kind === 'wait') {
      this.pushInput({});
      return { ok: true };
    }

    if (!pressed) return { ok: true };
    if (EDGE_ACTIONS.has(action.kind)) {
      this.pushInput({ edge: action.kind as 'jump' | 'attack' | 'special' | 'dash' | 'reload' });
    }
    return { ok: true };
  }

  private pushInput(options: {
    readonly look?: { readonly x: number; readonly y: number };
    readonly edge?: 'jump' | 'attack' | 'special' | 'dash' | 'reload';
  }): void {
    const input: InputFrame = emptyInput();
    input.timestamp = this.engine.state.frame;
    input.move = {
      x: Number(this.held.has('right')) - Number(this.held.has('left')) + this.analogMove.x,
      y: Number(this.held.has('up')) - Number(this.held.has('down')) + this.analogMove.y,
    };
    const length = Math.hypot(input.move.x, input.move.y);
    if (length > 1) {
      input.move.x /= length;
      input.move.y /= length;
    }
    input.guard = this.held.has('guard');
    // W-235：只有「待消费的 look」会被带上——不是旧实现那种持久的 this.look（会在后续无关动作里重放）。
    // 同窗口内的边沿/持续/move 投递都带上同一个 pendingLook，故 look 与它们互不覆盖。
    const look = options.look ?? this.pendingLook ?? { x: 0, y: 0 };
    input.look = { x: look.x * 100, y: look.y * 100 };
    if (options.edge) input[options.edge] = true;
    this.engine.setAIGameInput(input);
  }

  /* ───────────────────────── reset ───────────────────────── */

  /**
   * 重置到开局（`01 §4.5`）——**支持异种子且等价全新开局**（W-239 / Q1 裁 A）。
   *
   * - `seed` 省略：重置到**当前种子**（最近一次合法 `reset({ seed })` 指定的种子，或构造时种子）开局。
   * - `seed` 给出：`S` 为**非负安全整数**时，等价于「以 `S` 和构造时相同初始配置全新创建一局」——
   *   通过引擎的纯初始化口 `createInitialSnapshot(S)` 按目标种子重建干净初始状态（同一关卡配置／
   *   clips／rpg／aiBehaviors／entityTemplates，只换种子；不 hack `state.rngSeed`／`rngState`），
   *   再 `restoreSnapshot`；当前种子更新为 `S`；旧局的输入态（held／move／未消费 look）一并清空。
   * - `seed` 非法（非 number／非有限／负数／非整数／超安全整数）：在**改任何状态之前**抛
   *   `EnsoInvalidSeedError`（`Error` 实例 + `code: 'invalid-seed'`），调用前后状态完全不变。
   */
  reset(options?: { readonly seed?: number }): void {
    // 先校验（非法种子原子失败：此刻尚未动任何状态，也没消耗随机源）
    const seed = assertValidSeed(
      options?.seed === undefined ? this.baselineSeed : options.seed,
      'JanuaryEnsoProvider.reset',
    );

    this.held.clear();
    this.pendingLook = null;
    this.analogMove = { x: 0, y: 0 };
    // W-239：按目标种子重建干净开局（引擎纯初始化口；换种子＝真正的一局新开局）
    this.engine.restoreSnapshot(this.engine.createInitialSnapshot(seed));
    this.baselineSeed = seed;

    // 校验一次：恢复后随机源必须就是该种子的开局状态（否则「同 seed 同开局」是假话）
    const expected = createPRNG(seed).getState();
    if (this.engine.state.rngState !== expected) {
      throw new JanProjectionError(
        'reset',
        `恢复后 rngState=${this.engine.state.rngState}，与 seed ${seed} 的期望 ${expected} 不符`,
      );
    }
  }

  /* ───── 非协议面：供 RunLoop / 回放 / 存档使用 ───── */

  /**
   * 当前输入状态（W-238）：`input` 与 `snapshot().state.input` 同形同源；存档时与快照一起保存。
   */
  captureControl(): JanuaryControlState {
    return { input: this.projectInput() };
  }

  /**
   * W-238：按 `state.input` 投影重建输入态（`01 §4.2` 不变量 3）。
   *
   * - 新形 `{ input: {held,move,look} }`：与 `captureControl()` 同构；look 为零时 `pendingLook = null`
   *   （无待消费 look，不陈旧重放），非零则作为待消费值装回。
   * - 旧形 `{ held, look, analogMove }`：兼容迁移期旧存档/旧调用方。两种形不得混用。
   */
  restoreControl(state: unknown): void {
    const record = asRecord(state, 'control');
    const parsed = parseControlInput(record);
    this.held.clear();
    for (const name of parsed.held) this.held.add(name);
    this.analogMove = { x: parsed.move.x, y: parsed.move.y };
    this.pendingLook = parsed.look.x === 0 && parsed.look.y === 0 ? null : { x: parsed.look.x, y: parsed.look.y };
    // W-238 恢复闭合：January 的 `restoreSnapshot` 会删掉引擎侧 `aigameInput`，而输入帧在本引擎是
    // 「由适配器字段派生」的——不重投一帧，读档后若先推进一步（不先 act）那一步就丢 held/move/look。
    // 这里按重建后的同一份字段重投一帧（内容与不间断运行在存档点的帧逐字段一致）；
    // 零 look 也借此把引擎里可能残留的旧 look 覆盖成 {0,0}。
    this.pushInput({});
  }

  /** 当前视角是否处于第一人称（对 AI 只说事实，不给操作入口——相机切换属表现层）。 */
  isFirstPerson(): boolean {
    return this.engine.state.camera.firstPerson === true;
  }

  /** 供接线方读取暂停态（不进 snapshot 的 playing 判定之外，不给 AI 操作入口）。 */
  isPaused(): boolean {
    return this.engine.isPaused === true;
  }
}

/** 便捷构造（与其它模块的 `createX()` 风格一致）。 */
export function createJanuaryEnsoProvider(
  engine: GameEngine,
  options: JanuaryEnsoOptions = {},
): JanuaryEnsoProvider {
  return new JanuaryEnsoProvider(engine, options);
}
