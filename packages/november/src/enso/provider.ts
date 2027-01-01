/**
 * November 引擎的 ENSO 适配器（W-119）
 *
 * 本文件替代旧的 `aigame.ts`（208 行透传契约）。
 *
 * 三条终极判据（`01` §2.2 分界 B）：
 *   ① `snapshot().state` 里没有引擎类型名（`PhysicsBody` / `AnimState` / `CombatState` 之类）
 *   ② 没有直接透传引擎字段（`physics.pos` / `anim.current` / `combat.hitstunFrames` 不会原样出现）
 *   ③ 换掉引擎实现，本文件之外（AI 驱动器、RunLoop）不用改一行——判据③的驱动器用 **November ↔ 弹跳球** 对跑
 *
 * 投影全部委托 `projection.ts`；本文件只负责**协议接线**：describe / snapshot / actions / act / reset。
 *
 * ────────────────────────────────────────────────────────────────
 * 本单四处**设计判断**（详见施工自检报告 §二，逐条附代码行号）：
 *   1. `slice(0,16)` 截断 → **采甲：全量透出**（16 是旧契约的渲染取舍，且截断是静默的，违 `01` §4.2）
 *   2. `hitPause` → **投剩余帧数**，且**不取** `anim.hitPauseRemaining`/`hitPauseTimer`
 *      （那两个字段只被初始化、再无写入＝死字段，`core.ts:459-460/505-506/610`）；
 *      真实来源是引擎级 `hitPause.timer`（`combat/hit-pause.ts:7` + `core.ts:724-725` 每帧递减）
 *   3. `special` / `skill1` → **统一成一个名字**：契约只出现 `special`，`skill1` 是其引擎按钮名
 *   4. 无敌 → **投剩余帧数 `invulnerableFrames`**（`combat.invincFrames`，`core.ts:1813` 每帧递减），
 *      **不投**从帧表推出来的布尔——那把表现层结构焊进契约（规则三）。
 *      这一条与工单 §四「只投布尔 + 声明无剩余帧」相反，报告 §二·4 给了代码反证，已事先报派单方。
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
import type { ButtonName, ButtonState, InputFrame } from '../types.js';
import { createPRNG } from '../prng.js';
import {
  NovProjectionError,
  asRecord,
  readEngineFacing,
  readNumber,
  readOptionalNumber,
  readOptionalPoint,
  readOptionalString,
  readPoint,
  readString,
  remainingFrames,
  roundGameUnit,
  sortById,
  sortedFramesRecord,
} from './projection.js';

/** November 支持的全部动作名（对外契约的一部分，不随引擎实现变化）。 */
export const NOVEMSO_ACTION_KINDS = [
  'wait',
  'up', 'down', 'left', 'right',
  'jump', 'attack', 'heavy', 'dash', 'guard', 'reload',
  'special', 'skill2', 'skill3', 'skill4',
  'move',
] as const;

export type NovEnsoActionKind = (typeof NOVEMSO_ACTION_KINDS)[number];

/** 持续按住类动作：按住时每帧保持，松开即停。 */
const HELD_ACTIONS = new Set<string>(['up', 'down', 'left', 'right', 'guard']);
/** 边沿触发类动作：按下当帧生效一次。 */
const EDGE_ACTIONS = new Set<string>(['jump', 'attack', 'heavy', 'dash', 'reload']);

/**
 * 动作名 → 引擎按钮名。
 *
 * `special` 是**唯一**映射到 `skill1` 的名字（雷 3 的统一口径）：
 * 契约里绝不出现 `skill1`，AI 只看到 `special`；`describe().summary` 里写明两者是同一件事。
 */
const SKILL_BUTTON: Readonly<Record<string, ButtonName>> = {
  special: 'skill1',
  skill2: 'skill2',
  skill3: 'skill3',
  skill4: 'skill4',
};

const BUTTON_NAMES: readonly ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

const isActionKind = (kind: string): kind is NovEnsoActionKind =>
  (NOVEMSO_ACTION_KINDS as readonly string[]).includes(kind);

const finiteAxis = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;

/** W-303：引擎快照 `aigameInput` 中可重建的持续输入态语义。 */
interface EngineInputSemantic {
  readonly held: readonly ButtonName[];
  readonly move: { readonly x: number; readonly y: number };
}

const ENGINE_INPUT_EPSILON = 1e-9;

const normalizeStick = (x: number, y: number): { x: number; y: number } => {
  const length = Math.hypot(x, y);
  const scale = length > 1 ? 1 / length : 1;
  return { x: x * scale, y: y * scale };
};

const semanticEqual = (a: EngineInputSemantic | null, b: EngineInputSemantic | null): boolean => {
  if (a === null || b === null) return a === b;
  if (a.held.length !== b.held.length) return false;
  for (let i = 0; i < a.held.length; i += 1) {
    if (a.held[i] !== b.held[i]) return false;
  }
  return Math.abs(a.move.x - b.move.x) <= ENGINE_INPUT_EPSILON
    && Math.abs(a.move.y - b.move.y) <= ENGINE_INPUT_EPSILON;
};

/**
 * W-238：输入态协议投影（`01 §4.2`）——三家同名同形，`snapshot().state.input` 与本文件
 * `captureControl().input` 同形同源（同构映射，不设第二套字段结构）。
 *
 * - `held`：当前按住的持续类动作名，排序且去重；无按住为 `[]`。
 * - `move`：规范化后的持续模拟摇杆值（∈ [-1,1]）——只是摇杆；方向键的贡献在 `held` 里。
 * - `look`：November 无朝向轴，恒为 `{x:0,y:0}`。
 */
export interface EnsoInputProjection {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
}

/** 存档用的控制状态（非协议面）：`input` 与 `snapshot().state.input` 同形（W-238）。 */
export interface NovemberControlState {
  readonly input: EnsoInputProjection;
}

/**
 * W-238：`restoreControl` 的输入态读取——新形（与 `state.input` 同构）或旧形（兼容迁移期旧调用方）。
 *
 * 新形 `input.look` 必须为 `{x:0,y:0}`（November 无朝向轴，不能静默吞掉非零值）。
 * 两种形不得混用；未知键一律拒绝（防字段结构悄悄漂移）。
 */
function parseControlInput(record: Record<string, unknown>): {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
} {
  const keys = Object.keys(record);
  if (keys.includes('input')) {
    if (keys.includes('held') || keys.includes('analogMove')) {
      throw new NovProjectionError('control', 'input 形与旧形（held/analogMove）不得混用');
    }
    const extra = keys.filter((key) => key !== 'input');
    if (extra.length > 0) throw new NovProjectionError('control', `未知键 ${extra.join('/')}`);
    const input = asRecord(record['input'], 'control.input');
    const inputKeys = Object.keys(input).sort();
    if (inputKeys.join('/') !== 'held/look/move') {
      throw new NovProjectionError('control.input', `只允许 held/move/look，收到 ${inputKeys.join('/') || '空对象'}`);
    }
    const held = parseControlHeld(input['held'], 'control.input.held');
    const move = parseControlAxis(input['move'], 'control.input.move');
    const look = parseControlAxis(input['look'], 'control.input.look');
    if (look.x !== 0 || look.y !== 0) {
      throw new NovProjectionError('control.input.look', `November 无朝向轴，look 只能为 {x:0,y:0}，收到 {x:${look.x},y:${look.y}}`);
    }
    return { held, move };
  }
  const extra = keys.filter((key) => key !== 'held' && key !== 'analogMove');
  if (extra.length > 0) throw new NovProjectionError('control', `未知键 ${extra.join('/')}`);
  return {
    held: parseControlHeld(record['held'], 'control.held'),
    move: parseControlAxis(record['analogMove'], 'control.analogMove'),
  };
}

/** `held`：只收持续类动作名。 */
function parseControlHeld(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || !HELD_ACTIONS.has(name))) {
    throw new NovProjectionError(path, '应为持续类动作名数组（up/down/left/right/guard）');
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
 * `EnsoInvalidSeedError`。`-0` 归一为 `0`（不把 -0 写进 `seed`/`rngState`）。
 */
function assertValidSeed(seed: unknown, where: string): number {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0) {
    throw new EnsoInvalidSeedError(`${where}：seed 必须为非负安全整数，收到 ${String(seed)}`);
  }
  return seed === 0 ? 0 : seed;
}

/** Provider 构造选项。 */
export interface NovemberEnsoOptions {
  /** 初始种子（缺省取引擎当前种子）。用于 `reset()` 的开局一致性。 */
  readonly seed?: number;
}

export class NovemberEnsoProvider implements EnsoProvider {
  private readonly held = new Set<ButtonName>();
  private analogMove = { x: 0, y: 0 };
  private baselineSeed: number;
  /** W-303：最近一次已知的引擎侧 `aigameInput` 持续输入语义；用于识别 restoreSnapshot 等外部恢复。 */
  private engineInputMirror: EngineInputSemantic | null = null;
  private hasEngineInputMirror = false;

  constructor(private readonly engine: GameEngine, options: NovemberEnsoOptions = {}) {
    const seed = options.seed ?? engine.state.seed;
    if (!Number.isSafeInteger(seed) || seed < 0) {
      // W-265 HB-05：与 Dec/Jan 对齐——RangeError + `code:'invalid-seed'`（message 原文不动）。
      throw Object.assign(
        new RangeError(`NovemberEnsoProvider：seed 必须为非负安全整数，收到 ${String(seed)}`),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
    this.baselineSeed = seed;
    if (seed !== engine.state.seed) {
      throw Object.assign(
        new RangeError(
          `NovemberEnsoProvider：传入 seed(${seed}) 与引擎当前种子(${engine.state.seed}) 不同；` +
            '构造时只记录开局（W-239 起换种子请用 reset({ seed })）',
        ),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
  }

  /* ───────────────────────── describe ───────────────────────── */

  describe(): EnsoDescriptor {
    return {
      id: 'november',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: [...NOVEMSO_ACTION_KINDS],
      deterministic: true,
      summary:
        'November 2D 横板动作战斗引擎（固定步实时制）。' +
        'snapshot().frame 是引擎逻辑帧号（每 update 一次 +1）。' +
        '动作分四类：持续（up/down/left/right/guard，按住生效，松开即停）、' +
        '边沿（jump/attack/heavy/dash/reload，按下当帧生效一次）、' +
        '技能（special 与 skill2/skill3/skill4，四个技能槽，同属边沿类：按下当帧触发一次）、' +
        '连续轴/模拟摇杆（move，参数 x/y 各 −1..1）、离散：本引擎无离散指令动作。wait 是什么都不按。' +
        '同帧多意图规则（非冲突意图不互相覆盖）：同一固定步边界窗口内先后投递的不同边沿/技能动作与持续键、摇杆全部保留，在下一个固定步边界一并生效；' +
        '重复投递同一动作：连续轴重复投递为覆盖（后到覆盖先到，不叠加）；边沿重复投递：同一固定步边界窗口内重复投递同一动作合并为一次（不叠加）；' +
        '持续键为集合幂等（重复按下不叠加、松开即停）。' +
        '★ special 与引擎内部按钮名 skill1 是同一件事的两个历史叫法：本契约只暴露 special，不出现 skill1。' +
        'act() 只受理意图，实际推进发生在下一次逻辑帧（协议口径 1：受理≠生效）。' +
        'pressed 参数：只有字面 false 表示「松开/不触发」（缺省与其它值都视为按下）；持续类（up/down/left/right/guard）松开即停、' +
        'move 松开摇杆归零、边沿与技能类 pressed:false 受理但不产生新边沿、不触发技能。' +
        '坐标：x 向右为正、y 向下为正，单位像素；速度为像素/帧；所有 *Frames 字段为「剩余逻辑帧数」。' +
        '无敌：player.feel.invulnerableFrames > 0 表示当前无敌（这是实体状态层的无敌剩余帧）。' +
        '帧数据里的 invulnerable 属性属于表现层结构（动画帧表），不进本契约——所以本契约不提供「按帧表推断的无敌布尔」。' +
        '命中停顿：timing.hitPauseRemainingFrames > 0 表示全局冻结中（此时整个模拟暂停推进，动作会排队），' +
        '实体内 feel.hitstopFrames 是该实体自己的停顿剩余帧（两者是不同事实）。' +
        '手感窗口：feel.coyoteFrames（离地后仍可跳的剩余帧）、feel.jumpBufferFrames（提前按跳的缓冲剩余帧）、' +
        'hitstunFrames（硬直）、guardStunFrames（破防硬直）。' +
        '击退不以独立向量保存：引擎把击退直接加到速度上（combat/knockback.ts），所以击退事实体现为 velocity 的突变——' +
        '要观测击退就比相邻帧 velocity，别找不存在的 knockback 字段。' +
        'act() 即时拒绝码：not-playing（非 playing，如 KO 或暂停）、unknown-kind（不在 actionKinds 内）、invalid-params（参数类型/范围不对）。' +
        '引擎暂停（engine.setPaused(true) 或存档 state.paused=true）且未达终局时：snapshot().status.phase = \'paused\'，act() 返回 not-playing（不消费意图、不进回放），actions() 为空；' +
        '终局（KO/player-absent）优先于暂停；暂停中 reset() 仍可用。' +
        '当前输入态投影在 snapshot().state.input（始终建键）：held 为排序去重的持续键名数组、move 为规范化摇杆值、第三键（朝向轴）恒 {x:0,y:0}（November 无朝向轴，不提供该轴输入）；' +
        '输入态（held/move）随引擎快照存读：restoreSnapshot 后 Provider 按快照内 aigameInput 重建持续输入态，不残留读档前按键；' +
        'captureControl/restoreControl 仍提供与 state.input 同形的显式控制态存取。' +
        '冲刺（dash）：速度 400 px/s，窗口 15 固定步（触发帧 1 步 + dash 动画 14 步），方向取 player.facing；窗口结束、取消或受击后回归走速或停步。',
    };
  }

  /* ───────────────────────── snapshot ───────────────────────── */

  snapshot(): EnsoSnapshot {
    this.syncEngineInput();
    const state = this.engine.state;
    return {
      frame: state.frame as EnsoFrame,
      status: this.projectStatus(),
      state: this.projectState(),
    };
  }

  /**
   * 阶段投影。
   *
   * 引擎的 `paused` 有两个来源：`engine.isPaused`（驱动层）与 `state.paused`（存档位）。
   * KO 判定照旧契约：玩家不存在 / 不活跃 / hp<=0。
   */
  private projectStatus(): EnsoSnapshot['status'] {
    const player = this.playerEntity();
    if (!player || !player.active) return { phase: 'lost', reason: 'player-absent' };
    if ((player.combat?.hp ?? 1) <= 0) return { phase: 'lost', reason: 'ko' };
    if (this.engine.isPaused) return { phase: 'paused' };
    return { phase: 'playing' };
  }

  private projectState(): Record<string, unknown> {
    const state = this.engine.state;
    const player = this.playerEntity();
    // 规则五：实体源是 Map，迭代序＝插入序；先展开成数组，再按 id 显式排序
    const active = sortById(
      [...state.entities.values()].filter((entity) => entity.active),
    );

    return {
      level: {
        id: String(state.level.id),
        name: readString(state.level, 'name', 'level'),
        widthPx: roundGameUnit(readNumber(state.level, 'width', 'level')),
        heightPx: roundGameUnit(readNumber(state.level, 'height', 'level')),
      },

      player: player ? this.projectPlayer(player) : null,

      /**
       * 雷 1：**全量透出**（不照抄旧契约的 `slice(0, 16)`）。
       *
       * AI 需要完整事实；16 是旧契约的渲染/性能取舍，且静默截断会让 AI 不知道世界比它看到的大。
       */
      entities: active.map((entity) => this.projectEntity(entity)),

      counts: {
        activeEntities: active.length,
        enemiesAlive: active.filter((entity) => entity.type === 'enemy').length,
        projectilesAlive: active.filter((entity) => entity.type === 'projectile').length,
        itemsOnGround: active.filter((entity) => entity.type === 'item').length,
      },

      timing: {
        /** 雷 2：全局命中停顿的**剩余帧数**（真实来源见 hitPauseRemainingFrames()） */
        hitPauseRemainingFrames: this.hitPauseRemainingFrames(),
        paused: this.engine.isPaused,
      },

      progress: {
        kills: state.stats.kills,
        deaths: state.stats.deaths,
        playTimeFrames: state.stats.playTime,
      },

      rpg: this.projectRpg(),

      /** W-238：输入态协议投影（`01 §4.2`），始终建键、每次调用新建普通对象（不泄内部引用）。 */
      input: this.projectInput(),
    };
  }

  /**
   * W-238：`state.input` 投影——`held` 排序去重（持续类集合）、`move` 摇杆当前值、`look` 恒 `{0,0}`
   * （November 无朝向轴）。返回全新普通对象/数组，不泄内部 `Set`/引用。
   */
  private projectInput(): EnsoInputProjection {
    return {
      held: [...this.held].sort(),
      move: { x: this.analogMove.x, y: this.analogMove.y },
      look: { x: 0, y: 0 },
    };
  }

  private playerEntity(): import('../types.js').Entity | undefined {
    return [...this.engine.state.entities.values()].find((entity) => entity.type === 'player');
  }

  private projectPlayer(entity: import('../types.js').Entity): Record<string, unknown> {
    const combat = entity.combat;
    const physics = entity.physics;

    return {
      id: entity.id,
      position: readPoint(physics.pos, 'player.physics.pos'),
      /** 朝向：1 向右、−1 向左（引擎用 ±1 表示，不是 8 向） */
      facing: readEngineFacing(entity.facing),
      grounded: physics.grounded === true,

      /**
       * 手感窗口。
       *
       * ★ 击退**不在这里**：November 的 CombatState 没有 knockback 字段
       * （`types.ts` 的 knockback 只出现在 Hitbox / WeaponDefinition / HitInfo 上），
       * 引擎在 combat/knockback.ts 里把击退**直接加到速度**上。
       * 所以击退事实＝elocity 的突变，不投独立向量（投一个引擎里不存在的字段＝假事实）。
       */
      feel: {
        coyoteFrames: remainingFrames(physics.coyoteFrames),
        jumpBufferFrames: remainingFrames(physics.jumpBufferFrames),
        /** ★ 判断 4：无敌剩余帧（`combat.invincFrames`，每帧递减） */
        invulnerableFrames: combat ? remainingFrames(combat.invincFrames) : 0,
        armorFrames: combat ? remainingFrames(combat.armorFrames) : 0,
        hitstunFrames: combat ? remainingFrames(combat.hitstunFrames) : 0,
        hitstopFrames: combat ? remainingFrames(combat.hitstopFrames) : 0,
        guardStunFrames: combat ? remainingFrames(combat.guardStunFrames) : 0,
        guarding: combat?.guarding === true,
        knockdown: combat?.knockdown === true,
        /** 可选窗口字段：缺失即「无窗口」，投影成 0，绝不留 undefined 键（D-025 采甲） */
        parryWindowFrames: remainingFrames(combat?.parryWindowFrames ?? 0),
        counterWindowFrames: remainingFrames(combat?.counterWindowFrames ?? 0),
        parryFailFrames: remainingFrames(combat?.parryFailFrames ?? 0),
      },

      vitality: combat
        ? {
            hp: roundGameUnit(combat.hp),
            maxHp: roundGameUnit(combat.maxHp),
            guard: roundGameUnit(combat.guard),
            maxGuard: roundGameUnit(combat.maxGuard),
            mp: roundGameUnit(combat.mp),
            maxMp: roundGameUnit(combat.maxMp),
            meter: roundGameUnit(combat.meter),
            maxMeter: roundGameUnit(combat.maxMeter),
          }
        : null,

      attack: combat
        ? {
            power: roundGameUnit(combat.attack),
            defense: roundGameUnit(combat.defense),
            critRate: roundGameUnit(combat.critRate),
            moveSpeedMultiplier: roundGameUnit(combat.moveSpeedMultiplier),
          }
        : null,

      /** 技能冷却：键已排序（规则五），单位是帧（写进字段名，规则六） */
      cooldowns: combat ? sortedFramesRecord(combat.cooldowns, 'player.combat.cooldowns') : {},

      velocity: readPoint(physics.vel, 'player.physics.vel'),

      weapon: entity.weapon
        ? {
            id: entity.weapon.definition.id,
            ammo: entity.weapon.ammo,
            reserveAmmo: entity.weapon.reserveAmmo,
            reloading: entity.weapon.reloadFramesRemaining > 0,
            reloadFramesRemaining: remainingFrames(entity.weapon.reloadFramesRemaining),
            /**
             * 单位写进字段名（规则六）。
             *
             * 注意：**不照抄 December 的 `cooldownSeconds`**——W-116 那里把「帧」赋给了名为「秒」的字段，
             * 未做换算；November 侧不复制这个错。
             */
            cooldownFramesRemaining: remainingFrames(entity.weapon.cooldownFrames),
          }
        : null,
    };
  }

  private projectEntity(entity: import('../types.js').Entity): Record<string, unknown> {
    const combat = entity.combat;
    const ai = entity.ai;
    const physics = entity.physics;

    return {
      id: entity.id,
      kind: entity.type,
      position: readPoint(physics.pos, `entities[${entity.id}].physics.pos`),
      velocity: readPoint(physics.vel, `entities[${entity.id}].physics.vel`),
      grounded: physics.grounded === true,
      /** HP 用 null 表示「没有战斗组件」——不是 0，也不写 undefined */
      hp: combat ? roundGameUnit(combat.hp) : null,
      maxHp: combat ? roundGameUnit(combat.maxHp) : null,
      /** 击退向量与无敌剩余帧：与玩家同一口径 */
      invulnerableFrames: combat ? remainingFrames(combat.invincFrames) : 0,
      hitstunFrames: combat ? remainingFrames(combat.hitstunFrames) : 0,
      ai: ai ? this.projectAi(ai, `entities[${entity.id}].ai`) : null,
    };
  }

  /**
   * AI 黑板的投影（**不读 `custom` 杂物袋**，规则二）。
   *
   * `custom.targetDistance` 之类派生量不投：双方坐标都在快照里，AI 自己能算；
   * 投一份引擎算出但可能过期的副本，等于制造两个真相。
   * `ai.targetId` 为 `undefined`（引擎在 `core.ts:516` 会写）时投影成 `null`——不写 undefined 键（D-025 采甲）。
   */
  private projectAi(ai: unknown, path: string): Record<string, unknown> {
    const record = asRecord(ai, path);
    const targetId = readOptionalString(record, 'targetId', path);
    return {
      state: readString(record, 'state', path),
      targetId: targetId ?? null,
      aggroRangePx: roundGameUnit(readNumber(record, 'aggroRange', path)),
      loseRangePx: roundGameUnit(readNumber(record, 'loseRange', path)),
      home: readPoint(record['homePos'], `${path}.homePos`),
      patrolIndex: readNumber(record, 'patrolIndex', path),
      patrolPointCount: Array.isArray(record['patrolPoints']) ? record['patrolPoints'].length : 0,
      lastSeen: readOptionalPoint(record['lastSeenTarget'], `${path}.lastSeenTarget`),
      lastSeenFrame: readOptionalNumber(record, 'lastSeenFrame', path) ?? null,
      timers: sortedFramesRecord(record['timers'], `${path}.timers`),
    };
  }

  private projectRpg(): Record<string, unknown> {
    const rpg = asRecord(this.engine.state.rpg, 'rpg');
    const inventory = Array.isArray(rpg['inventory']) ? rpg['inventory'] : [];
    const equipment = asRecord(rpg['equipment'] ?? {}, 'rpg.equipment');

    return {
      level: readNumber(rpg, 'level', 'rpg'),
      xp: readNumber(rpg, 'xp', 'rpg'),
      xpToNext: this.engine.progression.xpToNext,
      attributePoints: readNumber(rpg, 'attributePoints', 'rpg'),
      currency: readNumber(rpg, 'currency', 'rpg'),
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
      /** 装备：逐槽映射，槽名排序（规则五）；不扩散引擎 equipment 对象 */
      equipment: Object.keys(equipment)
        .sort()
        .map((slot) => {
          const value = equipment[slot];
          return { slot, itemId: typeof value === 'string' ? value : null };
        }),
    };
  }

  /**
   * 全局命中停顿剩余帧（雷 2 的数值来源）。
   *
   * **为什么不用 `entity.anim.hitPauseRemaining`**：那两个字段全仓只被初始化成 0
   * （`core.ts:459-460 / 505-506 / 610`），再无写入——投它等于给 AI 一个永远是 0 的谜语。
   * 真实来源是引擎级 `HitPauseState.timer`（`combat/hit-pause.ts:7`，`core.ts:724-725` 每帧递减）。
   *
   * 取法：`isHitPauseActive()` 便宜，不在停顿就直接 0；在停顿才读一次引擎快照拿 `timer`，
   * 代价只发生在停顿的那几帧（`triggerHitPause` 的帧数来自招式 `hitpause`，通常 1–8 帧）。
   */
  private hitPauseRemainingFrames(): number {
    if (!this.engine.isHitPauseActive()) return 0;
    const snapshot = this.engine.createSnapshot();
    const hitPause = snapshot.hitPause;
    return hitPause ? remainingFrames(hitPause.timer) : 0;
  }

  /* ───────────────────────── actions ───────────────────────── */

  actions(): readonly EnsoAction[] {
    if (this.projectStatus().phase !== 'playing') return [];
    return NOVEMSO_ACTION_KINDS.map((kind) => ({ kind, label: kind }));
  }

  /* ───────────────────────── act ───────────────────────── */

  /** 受理≠生效（协议口径 1）：只更新输入态并交给引擎，推进发生在下一次 update。 */
  act(action: EnsoAction): EnsoResult {
    this.syncEngineInput();
    if (this.projectStatus().phase !== 'playing') {
      return { ok: false, rejected: 'not-playing' };
    }
    if (!isActionKind(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }

    const params = action.params ?? {};
    const pressed = params['pressed'] !== false;

    if (HELD_ACTIONS.has(action.kind)) {
      const button = action.kind as ButtonName;
      if (pressed) this.held.add(button);
      else this.held.delete(button);
      this.pushInput();
      return { ok: true };
    }

    if (action.kind === 'move') {
      const rawX = params['x'];
      const rawY = params['y'];
      if (!pressed) {
        this.analogMove = { x: 0, y: 0 };
        this.pushInput();
        return { ok: true };
      }
      // 参数校验失败返回 invalid-params（拒绝是正常结果，不抛错）
      if ((rawX !== undefined && (typeof rawX !== 'number' || !Number.isFinite(rawX)))
        || (rawY !== undefined && (typeof rawY !== 'number' || !Number.isFinite(rawY)))) {
        return { ok: false, rejected: 'invalid-params' };
      }
      this.analogMove = { x: finiteAxis(rawX), y: finiteAxis(rawY) };
      this.pushInput();
      return { ok: true };
    }

    if (action.kind === 'wait') {
      this.pushInput();
      return { ok: true };
    }

    if (!pressed) return { ok: true };

    const skillButton = SKILL_BUTTON[action.kind];
    const input = this.buildInput();
    if (skillButton) input.buttons[skillButton].pressed = true;
    else if (EDGE_ACTIONS.has(action.kind)) input.buttons[action.kind as ButtonName].pressed = true;
    this.engine.setAIGameInput(input);
    this.recordEngineMirror();
    return { ok: true };
  }

  private pushInput(): void {
    this.engine.setAIGameInput(this.buildInput());
    this.recordEngineMirror();
  }

  /** W-303：把 Provider 当前持续输入态记为引擎侧镜像（Provider 自己刚写入引擎后调用）。 */
  private recordEngineMirror(): void {
    this.engineInputMirror = this.currentInputSemantic();
    this.hasEngineInputMirror = true;
  }

  private currentInputSemantic(): EngineInputSemantic {
    return {
      held: [...this.held].sort() as ButtonName[],
      move: { x: this.analogMove.x, y: this.analogMove.y },
    };
  }

  private applyEngineInput(semantic: EngineInputSemantic | null): void {
    this.held.clear();
    if (semantic) {
      for (const name of semantic.held) this.held.add(name);
      this.analogMove = { x: semantic.move.x, y: semantic.move.y };
    } else {
      this.analogMove = { x: 0, y: 0 };
    }
  }

  /**
   * W-303：从引擎快照内既有 `aigameInput` 重建持续输入态（`held` / `analogMove`）。
   *
   * `held` 直接取持续类按钮的 `held` 位；`analogMove` 优先取 `rawStick`（Provider 写入的原始摇杆值，
   * 未与方向键叠加归一化），并用「held 方向贡献 + 候选 move 归一化 === 当前 stick」校验；
   * 旧快照或缺失 `rawStick` 时退化为 `stick - held 方向贡献`，保证续跑得到同一 `stick`。
   */
  private readEngineInputSemantic(): EngineInputSemantic | null {
    const frame = this.engine.createSnapshot().aigameInput;
    if (!frame) return null;
    const held: ButtonName[] = [];
    for (const name of BUTTON_NAMES) {
      if (HELD_ACTIONS.has(name) && frame.buttons?.[name]?.held === true) held.push(name);
    }
    held.sort();
    const stick = {
      x: typeof frame.stick?.x === 'number' && Number.isFinite(frame.stick.x) ? frame.stick.x : 0,
      y: typeof frame.stick?.y === 'number' && Number.isFinite(frame.stick.y) ? frame.stick.y : 0,
    };
    const heldX = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
    const heldY = (held.includes('down') ? 1 : 0) - (held.includes('up') ? 1 : 0);
    const raw = frame.rawStick;
    if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const candidate = { x: finiteAxis(raw.x), y: finiteAxis(raw.y) };
      const normalized = normalizeStick(heldX + candidate.x, heldY + candidate.y);
      if (Math.abs(normalized.x - stick.x) <= ENGINE_INPUT_EPSILON
        && Math.abs(normalized.y - stick.y) <= ENGINE_INPUT_EPSILON) {
        return { held, move: candidate };
      }
    }
    return {
      held,
      move: { x: finiteAxis(stick.x - heldX), y: finiteAxis(stick.y - heldY) },
    };
  }

  /**
   * W-303：若引擎侧输入帧被外部恢复（典型：`engine.restoreSnapshot(saved)`）导致语义变化，
   * 用快照内既有输入状态重建 Provider 的 `held`/`analogMove`；正常推进不改变该语义，不触发重建。
   */
  private syncEngineInput(): void {
    const current = this.readEngineInputSemantic();
    if (!this.hasEngineInputMirror) {
      this.engineInputMirror = current;
      this.hasEngineInputMirror = true;
      this.applyEngineInput(current);
      return;
    }
    if (semanticEqual(current, this.engineInputMirror)) return;
    this.engineInputMirror = current;
    this.applyEngineInput(current);
  }

  /**
   * 构造引擎输入帧（全 16 个按钮都显式给出，不依赖引擎的缺省补丁）。
   *
   * 摇杆做归一化：斜向移动不应比正向快（与旧契约同口径）。
   */
  private buildInput(): InputFrame {
    const buttons = Object.fromEntries(
      BUTTON_NAMES.map((name) => [name, {
        pressed: false,
        released: false,
        held: this.held.has(name),
        heldFrames: this.held.has(name) ? 1 : 0,
      }]),
    ) as Record<ButtonName, ButtonState>;

    for (const name of this.held) buttons[name].pressed = false; // 持续键不产生边沿

    const x = Number(this.held.has('right')) - Number(this.held.has('left')) + this.analogMove.x;
    const y = Number(this.held.has('down')) - Number(this.held.has('up')) + this.analogMove.y;
    const length = Math.hypot(x, y);
    const scale = length > 1 ? 1 / length : 1;

    return {
      frame: this.engine.state.frame,
      buttons,
      stick: { x: x * scale, y: y * scale },
      /** W-303：保留未叠加方向键、未归一化的原始摇杆值，供快照恢复时精确重建 analogMove。 */
      rawStick: { x: this.analogMove.x, y: this.analogMove.y },
    };
  }

  /* ───────────────────────── reset ───────────────────────── */

  /**
   * 重置到开局（`01 §4.5`）——**支持异种子且等价全新开局**（W-239 / Q1 裁 A）。
   *
   * - `seed` 省略：重置到**当前种子**（最近一次合法 `reset({ seed })` 指定的种子，或构造时种子）开局。
   * - `seed` 给出：`S` 为**非负安全整数**时，等价于「以 `S` 和构造时相同初始配置全新创建一局」——
   *   通过引擎的纯初始化口 `createInitialSnapshot(S)`（与 `new GameEngine(...)` 同一初始化路径，
   *   seed 在快照 checksum 内、必须重建，不是伪造快照）取得该种子的干净开局快照，再 `restoreSnapshot`；
   *   当前种子更新为 `S`；旧局的输入态（held／move／未消费边沿）一并清空。
   * - `seed` 非法（非 number／非有限／负数／非整数／超安全整数）：在**改任何状态之前**抛
   *   `EnsoInvalidSeedError`（`Error` 实例 + `code: 'invalid-seed'`），调用前后状态完全不变。
   */
  reset(options?: { readonly seed?: number }): void {
    // 先校验（非法种子原子失败：此刻尚未动任何状态，也没消耗随机源）
    const seed = assertValidSeed(
      options?.seed === undefined ? this.baselineSeed : options.seed,
      'NovemberEnsoProvider.reset',
    );

    this.held.clear();
    this.analogMove = { x: 0, y: 0 };
    // W-239：按目标种子重建干净开局（引擎纯初始化口；换种子＝真正的一局新开局）
    this.engine.restoreSnapshot(this.engine.createInitialSnapshot(seed));
    this.engineInputMirror = null;
    this.hasEngineInputMirror = true;
    this.baselineSeed = seed;
    // 校验一次：恢复后 rng 必须回到该种子开局状态（否则「同 seed 同开局」这条不变量是假的）
    const expected = createPRNG(seed).getState();
    if (this.engine.state.rngState !== expected) {
      throw new NovProjectionError(
        'reset',
        `恢复后 rngState=${this.engine.state.rngState}，与 seed ${seed} 的期望 ${expected} 不符`,
      );
    }
  }

  /* ───── 非协议面：供 RunLoop / 回放 / 存档使用 ───── */

  /**
   * 当前输入状态（W-238）：`input` 与 `snapshot().state.input` 同形同源；存档时与快照一起保存。
   */
  captureControl(): NovemberControlState {
    this.syncEngineInput();
    return { input: this.projectInput() };
  }

  /**
   * W-238：按 `state.input` 投影重建输入态（`01 §4.2` 不变量 3）。
   *
   * - 新形 `{ input: {held,move,look} }`：与 `captureControl()` 同构；`look` 必须 `{0,0}`（无朝向轴）。
   * - 旧形 `{ held, analogMove }`：兼容迁移期旧存档/旧调用方。两种形不得混用。
   */
  restoreControl(state: unknown): void {
    const record = asRecord(state, 'control');
    const parsed = parseControlInput(record);
    // W-303：显式控制态恢复以调用方传入的 state.input 为准；同时记录当前引擎输入镜像，
    // 避免紧随其后的 snapshot()/act() 同步把显式恢复值覆盖回旧的引擎输入帧。
    const engineSemantic = this.readEngineInputSemantic();
    this.held.clear();
    for (const name of parsed.held) this.held.add(name as ButtonName);
    this.analogMove = { x: parsed.move.x, y: parsed.move.y };
    this.engineInputMirror = engineSemantic;
    this.hasEngineInputMirror = true;
  }
}

/** 便捷构造（与其它模块的 `createX()` 风格一致）。 */
export function createNovemberEnsoProvider(
  engine: GameEngine,
  options: NovemberEnsoOptions = {},
): NovemberEnsoProvider {
  return new NovemberEnsoProvider(engine, options);
}
