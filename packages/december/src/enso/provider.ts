/**
 * December 引擎的 ENSO 适配器（W-116）
 *
 * 本文件替代旧的 `aigame.ts`（287 行透传实现）。
 *
 * **本单要证明的不是「适配器写得了」，是「换掉引擎，AI 代码不用改」。**
 *
 * 三条终极判据（`01` §2.2 分界 B）：
 *   ① `snapshot().state` 里没有引擎类型名（PhysicsBody / Vec3 / IsoEntity 之类）
 *   ② 没有直接透传引擎字段（`physics.pos` 之类不会原样出现）
 *   ③ 换掉引擎实现，本文件之外（AI 驱动器、RunLoop）不用改一行
 *
 * 投影全部委托给 `projection.ts`——本文件只负责**协议接线**：
 *   describe / snapshot / actions / act / reset 五个方法，以及输入帧构造。
 *
 * 与旧实现的差别（按 D-023 采丙）：
 *   - 删掉 `tick: Math.round(time / PHYSICS_DT)` → 改用 `frame`（逻辑帧）+ 构造时声明的 `stepSeconds`
 *   - 删掉 `attackSpeed: round(anim.speed)` → 表现层数据不进快照（规则三）
 *   - `meta` 袋深挖改为「取出即校验转中间 schema」（规则二）
 *   - 整对象扩散改为逐字段映射（规则一）
 */

import { ENSO_VERSION } from '@mildwinter/enso';
import type {
  EnsoAction,
  EnsoDescriptor,
  EnsoFrame,
  EnsoProvider,
  EnsoResult,
  EnsoSnapshot,
} from '@mildwinter/enso';
import { SHARED_ERROR_CODES } from '@mildwinter/shared/errors';
import type { GameEngine } from '../engine/core.js';
import type { InputFrame, Vec2 } from '../types.js';
import { emptyInput } from '../input/index.js';
import { RPG_ATTRIBUTES, type RpgAttribute } from '../rpg.js';
import {
  DecProjectionError,
  asRecord,
  logicalFrameFromSteps,
  readAimState,
  readBossState,
  readNavigationState,
  readNumber,
  readOptionalNumber,
  readOptionalString,
  readPoint,
  readString,
  remainingFrames,
  roundGameUnit,
  sortedEntries,
  type DecBossState,
} from './projection.js';

/** December 支持的全部动作名（对外契约的一部分，不随引擎实现变化）。 */
export const DECENSO_ACTION_KINDS = [
  'wait', 'up', 'down', 'left', 'right', 'jump', 'attack', 'special',
  'dash', 'guard', 'reload', 'interact', 'move', 'look', 'skill', 'pickup',
  'equip', 'use', 'allocate', 'allocate-skill',
] as const;

export type DecEnsoActionKind = (typeof DECENSO_ACTION_KINDS)[number];

/** 持续按住类动作：按住时每帧保持，松开即停。 */
const HELD_ACTIONS = new Set<string>(['up', 'down', 'left', 'right', 'guard']);
/**
 * W-235：原 `EDGE_ACTIONS` 曾把 `look` 写进边沿清单、却从未被 `act()` 使用（死成员，`act` 在 `look`
 * 连续轴分支提前拦截）——与 summary 一起误导 AI 把 look 当边沿。已删除该死成员；边沿清单只写进 summary。
 * 离散指令：不进输入帧，直接调用引擎方法。 */
const DISCRETE_ACTIONS = new Set<string>(['equip', 'use', 'allocate', 'allocate-skill']);

/** 离散指令队列项：act 只入队，固定步边界按 FIFO 结算（D-003 / `01` §4.4）。 */
export type PendingRpgIntent =
  | { readonly kind: 'equip'; readonly itemId: string }
  | { readonly kind: 'use'; readonly itemId: string }
  | { readonly kind: 'allocate'; readonly attribute: RpgAttribute }
  | { readonly kind: 'allocate-skill'; readonly skillId: string };

type DiscreteIntent = PendingRpgIntent;

/**
 * W-238：输入态协议投影（`01 §4.2`）——三家同名同形，`snapshot().state.input` 与本文件
 * `captureControl().input` 同形同源（同构映射，不设第二套字段结构）。
 *
 * - `held`：当前按住的持续类动作名，排序且去重；无按住为 `[]`。
 * - `move`：规范化后的持续模拟摇杆值（∈ [-1,1]）——**只是摇杆**，方向键的贡献在 `held` 里，
 *   两者在引擎 `buildInput` 合成后才归一化（投影取摇杆原值，才能无损重建）。
 * - `look`：当前待消费的连续朝向轴值；已消费归零或无该轴为 `{x:0,y:0}`。
 */
export interface EnsoInputProjection {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
}

/**
 * 存档用的控制状态（非协议面）。`input` 与 `snapshot().state.input` 同形（W-238）；
 * `pendingRpgIntents` 仅在有未结算意图时出现（W-224 O1）。
 */
export interface DecemberControlState {
  readonly input: EnsoInputProjection;
  readonly pendingRpgIntents?: readonly PendingRpgIntent[];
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

const isActionKind = (kind: string): kind is DecEnsoActionKind =>
  (DECENSO_ACTION_KINDS as readonly string[]).includes(kind);

/**
 * x/y 轴参数校验（W-224 A-6，与 November/January 对齐）：可省略（按 0）；显式给出时
 * 必须是非 NaN/±Infinity 的 number，否则 `invalid-params`。合法但超界的有限数**不是**
 * invalid-params——由 `finiteAxis` 夹到 [-1,1]。
 */
const isValidAxis = (value: unknown): boolean =>
  value === undefined || (typeof value === 'number' && Number.isFinite(value));

const finiteAxis = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;

/**
 * 「固定步边界」捕获（W-224 A-2）。
 *
 * December 引擎只暴露 `protected afterFixedStep`，没有公开的逐步钩子；Provider 在构造时对
 * **传入的 engine 实例**做一次 `update`/`step` 包装（不改引擎源码、不改 ENSO 协议）：
 * - `update(dt)`：只在「本次调用确定会跑至少一个固定步」（`accumulator + dt×timeScale ≥ stepSeconds`、
 *   playing 且未暂停）时，在步**开始前**结算；dt 非法交给原实现抛错，绝不先改真值。
 * - `step(input?)`：显式单步同样在步前结算（playing 时）。
 * 同一 engine 上多个 Provider 共享一份包装（Set 注册），各队列独立结算；构造后请勿再替换
 * engine.update/step（存档/回放/宿主直接用同一 engine）。
 */
const FIXED_STEP_SETTLERS = new WeakMap<GameEngine, Set<() => void>>();

function registerFixedStepSettler(engine: GameEngine, stepSeconds: number, settle: () => void): void {
  let settlers = FIXED_STEP_SETTLERS.get(engine);
  if (settlers === undefined) {
    const shared = new Set<() => void>();
    settlers = shared;
    FIXED_STEP_SETTLERS.set(engine, shared);
    const originalUpdate = engine.update.bind(engine);
    const originalStep = engine.step.bind(engine);
    engine.update = (deltaTime: number): void => {
      if (
        Number.isFinite(deltaTime) && deltaTime >= 0
        && engine.state.status === 'playing' && !engine.isPaused
        && engine.state.accumulator + deltaTime * engine.state.timeScale >= stepSeconds - stepSeconds * 1e-9
      ) {
        for (const settleFn of shared) settleFn();
      }
      originalUpdate(deltaTime);
    };
    engine.step = (input?: InputFrame): void => {
      // W-226：step() 在非边界会响亮抛错；边界未到时不结算，避免抛错前先改真值。
      if (engine.state.status === 'playing' && engine.state.accumulator <= engine.fixedDt * 1e-9) {
        for (const settleFn of shared) settleFn();
      }
      originalStep(input);
    };
  }
  settlers.add(settle);
}

/** 校验 `control.pendingRpgIntents` 的单项（纯 JSON；未知键/缺字段/非法值一律拒绝）。 */
function parsePendingIntent(value: unknown, index: number): PendingRpgIntent {
  const path = `control.pendingRpgIntents[${index}]`;
  const record = asRecord(value, path);
  const keys = Object.keys(record).sort();
  const only = (allowed: readonly string[]): void => {
    const expected = [...allowed].sort();
    if (keys.length !== expected.length || keys.some((key, position) => key !== expected[position])) {
      throw new DecProjectionError(path, `只允许 ${allowed.join('/')}，收到 ${keys.join('/') || '空对象'}`);
    }
  };
  const kind = record['kind'];
  if (kind === 'equip' || kind === 'use') {
    only(['kind', 'itemId']);
    const itemId = record['itemId'];
    if (typeof itemId !== 'string' || itemId.length === 0) throw new DecProjectionError(`${path}.itemId`, '应为非空字符串');
    return { kind, itemId };
  }
  if (kind === 'allocate') {
    only(['kind', 'attribute']);
    const attribute = record['attribute'];
    if (typeof attribute !== 'string' || !RPG_ATTRIBUTES.includes(attribute as RpgAttribute)) {
      throw new DecProjectionError(`${path}.attribute`, '应为合法属性名');
    }
    return { kind: 'allocate', attribute: attribute as RpgAttribute };
  }
  if (kind === 'allocate-skill') {
    only(['kind', 'skillId']);
    const skillId = record['skillId'];
    if (typeof skillId !== 'string' || skillId.length === 0) throw new DecProjectionError(`${path}.skillId`, '应为非空字符串');
    return { kind: 'allocate-skill', skillId };
  }
  throw new DecProjectionError(`${path}.kind`, '应为 equip/use/allocate/allocate-skill');
}

/**
 * W-238：`restoreControl` 的输入态读取——新形（与 `state.input` 同构）或旧形（兼容迁移期旧调用方）。
 *
 * 返回 `look: undefined` 表示旧形没给 look：此时不触碰引擎待消费 look（旧行为不变）。
 * 两种形不得混用；未知键一律拒绝（防字段结构悄悄漂移）。
 */
function parseControlInput(record: Record<string, unknown>): {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look?: { readonly x: number; readonly y: number };
} {
  const keys = Object.keys(record);
  if (keys.includes('input')) {
    if (keys.includes('held') || keys.includes('analogMove')) {
      throw new DecProjectionError('control', 'input 形与旧形（held/analogMove）不得混用');
    }
    const extra = keys.filter((key) => key !== 'input' && key !== 'pendingRpgIntents');
    if (extra.length > 0) throw new DecProjectionError('control', `未知键 ${extra.join('/')}`);
    const input = asRecord(record['input'], 'control.input');
    const inputKeys = Object.keys(input).sort();
    if (inputKeys.join('/') !== 'held/look/move') {
      throw new DecProjectionError('control.input', `只允许 held/move/look，收到 ${inputKeys.join('/') || '空对象'}`);
    }
    return {
      held: parseControlHeld(input['held'], 'control.input.held'),
      move: parseControlAxis(input['move'], 'control.input.move'),
      look: parseControlAxis(input['look'], 'control.input.look'),
    };
  }
  const extra = keys.filter((key) => key !== 'held' && key !== 'analogMove' && key !== 'pendingRpgIntents');
  if (extra.length > 0) throw new DecProjectionError('control', `未知键 ${extra.join('/')}`);
  return {
    held: parseControlHeld(record['held'], 'control.held'),
    move: parseControlAxis(record['analogMove'], 'control.analogMove'),
  };
}

/** `held`：只收持续类动作名（排序去重由集合出口统一口径保证）。 */
function parseControlHeld(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || !HELD_ACTIONS.has(name))) {
    throw new DecProjectionError(path, '应为持续类动作名数组（up/down/left/right/guard）');
  }
  return [...new Set(value as string[])].sort();
}

/** 连续轴两键（move/look）：x/y 必为有限数，夹到 [-1,1]。 */
function parseControlAxis(value: unknown, path: string): { x: number; y: number } {
  const axis = asRecord(value, path);
  return { x: finiteAxis(readNumber(axis, 'x', path)), y: finiteAxis(readNumber(axis, 'y', path)) };
}

/** Provider 构造选项——`stepSeconds` 明示固定步长，替代引擎常量。 */
export interface DecemberEnsoOptions {
  /**
   * 引擎固定步长（秒）。
   *
   * **由调用方声明，而不是从引擎 import `PHYSICS_DT`**——规则四要求引擎常量不焊进契约。
   * 声明后它进入 `describe().summary`，AI 据此理解 `frame` 的时间含义。
   */
  readonly stepSeconds: number;
  /** 初始种子（缺省取引擎当前 rngSeed）。 */
  readonly seed?: number;
}

export class DecemberEnsoProvider implements EnsoProvider {
  private readonly stepSeconds: number;
  private readonly held = new Set<string>();
  private analogMove: Vec2 = { x: 0, y: 0 };
  /** RPG 离散意图队列：act 入队，下一个固定步边界按 FIFO 结算（边界前 snapshot 不变）。 */
  private readonly pendingDiscrete: DiscreteIntent[] = [];
  private baselineSeed: number;

  constructor(private readonly engine: GameEngine, options: DecemberEnsoOptions) {
    if (!Number.isFinite(options.stepSeconds) || options.stepSeconds <= 0) {
      throw new RangeError(`DecemberEnsoProvider：stepSeconds 必须为有限正数，收到 ${String(options.stepSeconds)}`);
    }
    this.stepSeconds = options.stepSeconds;
    // W-265 HB-05：构造 seed 校验与 Nov/Jan 对齐——非法/与引擎当前种子不一致
    // 均抛 RangeError + `code:'invalid-seed'`（instanceof RangeError 成立），
    // message 保留传入值与当前值；换种子仍走 W-239 reset({ seed })。
    const seed = options.seed ?? engine.state.rngSeed;
    if (!Number.isSafeInteger(seed) || seed < 0) {
      throw Object.assign(
        new RangeError(`DecemberEnsoProvider：构造 seed 必须为非负安全整数，收到 ${String(seed)}`),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
    if (seed !== engine.state.rngSeed) {
      throw Object.assign(
        new RangeError(
          `DecemberEnsoProvider：传入 seed(${seed}) 与引擎当前种子(${engine.state.rngSeed}) 不同；` +
            '构造时只记录开局（W-239 起换种子请用 reset({ seed })）',
        ),
        { code: SHARED_ERROR_CODES.INVALID_SEED },
      );
    }
    this.baselineSeed = seed;
    registerFixedStepSettler(engine, this.stepSeconds, () => this.settleDiscrete());
  }

  /* ───────────────────────── describe ───────────────────────── */

  describe(): EnsoDescriptor {
    return {
      id: 'december',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: [...DECENSO_ACTION_KINDS],
      deterministic: true,
      summary:
        `December 等距动作战斗引擎（固定步实时制）。` +
        `逻辑帧 = ${this.stepSeconds} 秒/帧；snapshot().frame 是逻辑帧号，不是引擎内部 tick。` +
        `动作分四类：持续（up/down/left/right/guard，按住生效、松开即停）、` +
        `连续轴（move、look：参数 x/y 各 −1..1，显式给非有限数/非 number → invalid-params，有限超界值夹到 [-1,1]；move 松开摇杆归零、look 松开朝向归零）、` +
        `边沿（jump/attack/special/dash/reload/interact/skill/pickup，按下当帧生效一次）、` +
        `离散指令（equip/use 需 itemId，allocate 需 attribute，allocate-skill 需 skillId）——act 只入队，` +
        `RPG 状态在下一个固定步边界按入队顺序结算，边界前 snapshot 不变；引擎侧 precondition（如背包里没有该道具）` +
        `在边界结算时评估，不改变 act 的受理结果。` +
        `同帧多意图规则（非冲突意图不互相覆盖）：同一固定步边界窗口内先后投递的不同边沿动作与连续轴、持续键全部保留，在下一个固定步边界一并生效；` +
        `重复投递同一动作：连续轴重复投递为覆盖（后到覆盖先到，不叠加）；边沿重复投递：同一固定步边界窗口内重复投递同一动作合并为一次（不叠加）；` +
        `持续键为集合幂等（重复按下不叠加、松开即停）；离散指令重复投递：全部按到达顺序排队、逐条结算（不去重）。` +
        `look 是一次性连续输入：x/y 可省略（按 0，与 January 一致）；只在下一次固定步边界生效一次，边界消费后归零、不随后续无关动作重放；与边沿／持续／move 同窗口投递时互不覆盖。` +
        `act() 只受理意图，效果在下一个固定步边界生效（协议口径 3）。` +
        `pressed 参数：只有字面 false 表示「松开/不触发」（缺省与其它值都视为按下）；持续类松开即停、move 松开摇杆归零、look 松开朝向归零、离散指令 pressed:false 不入队。` +
        `快照单位：位置为游戏像素（x 向右为正、y 向上为负、z 向上为正），速度为像素/秒，冷却为秒，所有 *Frames 字段为剩余逻辑帧数。` +
        `状态字段判读：hp/maxHp/guard/maxGuard/mp/maxMp 为数值；player.feel.invulnerableFrames > 0 表示当前无敌；` +
        `timing.hitPauseRemainingFrames > 0 表示全局命中停顿中（此时整个模拟冻结，动作会排队到停顿结束）；` +
        `player.feel.stunFrames > 0 为硬直、guardStunFrames > 0 为破防硬直、coyoteFrames/jumpBufferFrames 为跳跃手感窗口剩余；` +
        `player.velocity 是当前速度，被击退时会在这里看到突变；player.statusEffects 列出冻结/减速/持续伤害等效果及其剩余帧。` +
        `act() 即时拒绝码：not-playing（非 playing 阶段）、unknown-kind（不在 actionKinds 内）、invalid-params（缺 itemId/attribute/skillId 或类型不对、move/look 参数非有限数）。` +
        `引擎暂停（宿主 setPaused(true)）且未达终局时：snapshot().status.phase = 'paused'，act() 返回 not-playing（不消费意图、不进回放），actions() 为空；` +
        `终局 won/lost 优先于暂停（暂停时已胜负仍报终局）；暂停中 reset() 仍可用。` +
        `precondition（引擎侧条件不满足，如背包里没有该道具）不是 act() 返回码——只在固定步边界结算时评估，不满足则不产生状态效果。` +
        `act 受理后到固定步边界前的待结算 RPG 意图投影在 snapshot().state.pendingRpgIntents（仅非空时出现、纯 JSON；存档 control 同含，恢复后边界只结算一次）。` +
        `当前输入态投影在 snapshot().state.input（始终建键）：held 为排序去重的持续键名数组、move 为规范化摇杆值、look 为待消费朝向轴值（消费后归零）；` +
        `存档/回滚须连同输入态一起恢复（captureControl/restoreControl 的 input 与 state.input 同形），只恢复引擎快照不算完整恢复。`,
    };
  }

  /* ───────────────────────── snapshot ───────────────────────── */

  snapshot(): EnsoSnapshot {
    const state = this.engine.state;
    const status = this.projectStatus(state.status);

    return {
      // W-226 A-1：帧号由引擎整数逻辑步计数换算，不从浮点累加 state.time 反推。
      frame: this.currentLogicalFrame() as EnsoFrame,
      status,
      state: this.withPendingIntents(this.projectState()),
    };
  }

  /** W-224 O1：待结算 RPG 意图的纯 JSON 投影——只在非空时出现；空队列时快照与旧形完全一致。 */
  private withPendingIntents(state: Record<string, unknown>): Record<string, unknown> {
    if (this.pendingDiscrete.length === 0) return state;
    return { ...state, pendingRpgIntents: this.projectionOfPending() };
  }

  private projectionOfPending(): PendingRpgIntent[] {
    return this.pendingDiscrete.map((intent) => ({ ...intent }));
  }

  private projectStatus(raw: string): EnsoSnapshot['status'] {
    // W-265 HB-04：优先级 终局 won/lost ＞ paused ＞ playing（暂停时已胜负不谎报 paused）。
    if (raw === 'won') return { phase: 'won' };
    // 引擎的 lost 带后缀（lost:hp / lost:time）——投影为统一 lost + 原因（规则六）
    if (typeof raw === 'string' && raw.startsWith('lost')) {
      return { phase: 'lost', reason: raw.startsWith('lost:') ? raw.slice('lost:'.length) : raw };
    }
    if (raw === 'paused' || this.engine.isPaused) return { phase: 'paused' };
    if (raw === 'playing') return { phase: 'playing' };
    return { phase: 'lost', reason: raw };
  }

  private projectState(): Record<string, unknown> {
    const state = this.engine.state;
    const player = state.entities.find((entity) => entity.id === state.playerId);
    const active = state.entities.filter((entity) => entity.active);

    return {
      level: {
        id: state.levelId,
        name: readOptionalString(state.level, 'name', 'level') ?? `level-${state.levelId}`,
        timeLimitSeconds: roundGameUnit(state.timeLimit),
      },

      player: player ? this.projectPlayer(player) : null,

      entities: this.projectEntities(active),

      counts: {
        activeEntities: active.length,
        enemiesAlive: active.filter((entity) => entity.type === 'enemy').length,
        lootOnGround: active.filter((entity) => entity.type === 'loot').length,
        projectilesAlive: active.filter((entity) => entity.type === 'projectile').length,
      },

      progress: {
        kills: state.stats.kills,
        itemsCollected: state.stats.itemsCollected,
      },

      timing: {
        /**
         * 命中停顿剩余帧（§5.1 第 3 项）。
         *
         * 注意：**不是** `combat.hitPauseTimer`——那是引擎里一个从初始化后
         * 再没被读写的死字段（`core.ts:47` 初始化为 0，全仓无第二处引用）。
         * 真正的冻结是全局的 `state.hitPause`（`core.ts:687-689` 每帧递减并置 null）。
         * 投影死字段等于给 AI 一个永远是 0 的谜语（规则六）。
         */
        hitPauseRemainingFrames: state.hitPause ? remainingFrames(state.hitPause.timer) : 0,
        paused: this.engine.isPaused,
      },

      rpg: this.projectRpg(state.rpg),

      /** W-238：输入态协议投影（`01 §4.2`），始终建键、每次调用新建普通对象（不泄内部引用）。 */
      input: this.projectInput(),
    };
  }

  /**
   * W-238：`state.input` 投影——`held` 排序去重（持续类集合）、`move` 摇杆当前值、`look` 取引擎
   * 未消费的待消费值（已消费删键 → `{0,0}`；不陈旧重放）。返回全新普通对象/数组，不泄内部 `Set`/引用。
   */
  private projectInput(): EnsoInputProjection {
    const look = this.engine.getAIGameInput()?.look ?? null;
    return {
      held: [...this.held].sort(),
      move: { x: this.analogMove.x, y: this.analogMove.y },
      look: look === null ? { x: 0, y: 0 } : { x: look.x, y: look.y },
    };
  }

  private projectPlayer(entity: import('../types.js').IsoEntity): Record<string, unknown> {
    const combat = entity.combat;
    return {
      id: entity.id,
      /** 玩家站位：游戏单位坐标（不做引擎反算） */
      position: readPoint(entity.pos, 'player.pos'),
      /** 角色朝向（8 向，0 为向上，顺时针） */
      facing: entity.facing8,
      /** 是否站在地面上（跳跃相关动作的前提） */
      grounded: entity.physics?.grounded === true,

      vitality: {
        hp: combat ? roundGameUnit(combat.hp) : 0,
        maxHp: combat ? roundGameUnit(combat.maxHp) : 0,
        guard: combat ? roundGameUnit(combat.guard) : 0,
        maxGuard: combat ? roundGameUnit(combat.maxGuard) : 0,
        mp: combat ? roundGameUnit(combat.mp) : 0,
        maxMp: combat ? roundGameUnit(combat.maxMp) : 0,
      },

      attack: {
        bonusDamage: combat ? roundGameUnit(combat.attackBonus) : 0,
        defense: combat ? roundGameUnit(combat.defense) : 0,
        critChance: combat?.critChance ?? 0,
        lifestealPercent: combat?.lifestealPercent ?? 0,
        comboCount: combat?.comboCount ?? 0,
      },

      /**
       * 手感状态（W-116 §5.1）。
       *
       * 名称为「剩余帧数」——单位写进字段名（规则六）。
       *
       * §5.1 原表把第 5 项写成「`knockback`（击退向量）· `types.ts:311`」，但**该行定位有误**：
       * `types.ts:311` 是 `Hitbox.knockback`（招式的**定义**，不是状态）；
       * 击退在 `combat/index.ts:276-278` 直接加进 `physics.vel`，引擎里没有独立的击退状态。
       * 因此可还原的事实是**速度**——`velocity` 一栏就是它（击退正在生效时速度会突变）。
       */
      feel: {
        invulnerableFrames: combat ? remainingFrames(combat.invulnTimer) : 0,
        stunFrames: combat ? remainingFrames(combat.stunTimer) : 0,
        guardStunFrames: combat ? remainingFrames(combat.guardStunTimer) : 0,
        guarding: combat?.guarding === true,
        coyoteFrames: this.readFeelNumber(entity, 'coyoteFrames'),
        jumpBufferFrames: this.readFeelNumber(entity, 'jumpBufferFrames'),
      },

      /** 当前速度（游戏单位/秒）——击退生效时在这里看得见 */
      velocity: entity.physics ? readPoint(entity.physics.vel, 'player.physics.vel') : { x: 0, y: 0, z: 0 },

      /** 状态效果：AI 判断「我现在能不能动」要用（冻结/硬直/减速）。按 type+id 排序（规则五）。 */
      statusEffects: combat
        ? [...combat.statusEffects]
            .sort((a, b) => (a.type === b.type ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.type < b.type ? -1 : 1))
            .map((effect) => ({
              type: effect.type,
              stacks: effect.stacks,
              /** 剩余帧（引擎按帧递减） */
              remainingFrames: remainingFrames(effect.duration),
            }))
        : [],

      /** 技能冷却：键已排序（规则五），单位秒 */
      cooldowns: combat ? sortedEntries(combat.cooldowns, 'player.combat.cooldowns') : {},

      weapon: entity.weapon
        ? {
            id: entity.weapon.definition.id,
            ammo: entity.weapon.ammo,
            reserveAmmo: entity.weapon.reserveAmmo,
            reloading: entity.weapon.reloadFramesRemaining > 0,
            /** W-141：单位写进字段名（规则六）——值是引擎的整数帧，名就必须是 Frames。
             *  W-116 曾把帧赋给名为 Seconds 的字段（差 60 倍）；采甲案改名不改值，
             *  与 November / January 的 cooldownFramesRemaining 家族口径对齐。 */
            cooldownFramesRemaining: remainingFrames(entity.weapon.cooldownFrames),
          }
        : null,

      navigation: readNavigationState(entity.meta, 'player.meta'),
      aim: readAimState(entity.meta, 'player.meta'),
    };
  }

  /**
   * 手感帧数可能挂在 `meta`（游戏层写入）或 `physics`（引擎侧）。
   * 两处都按「取出即校验」处理：有值则必须是有限数，否则抛。
   */
  private readFeelNumber(entity: import('../types.js').IsoEntity, key: string): number {
    for (const source of [entity.meta, entity.physics]) {
      if (!source || typeof source !== 'object') continue;
      const value = (source as Record<string, unknown>)[key];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new DecProjectionError(`player.${key}`, `应为有限数或缺失，收到 ${String(value)}`);
      }
      return remainingFrames(value);
    }
    return 0;
  }

  private projectEntities(entities: readonly import('../types.js').IsoEntity[]): readonly Record<string, unknown>[] {
    // 规则五：按 id 排序，不依赖引擎遍历序
    return [...entities]
      .sort((a, b) => a.id - b.id)
      .map((entity) => this.projectEntity(entity));
  }

  private projectEntity(entity: import('../types.js').IsoEntity): Record<string, unknown> {
    const combat = entity.combat;
    const base = {
      id: entity.id,
      type: entity.type,
      team: entity.team,
      position: readPoint(entity.pos, `entities[${entity.id}].pos`),
      hp: combat ? roundGameUnit(combat.hp) : null,
      maxHp: combat ? roundGameUnit(combat.maxHp) : null,
      invulnerableFrames: combat ? remainingFrames(combat.invulnTimer) : 0,
    };

    // 敌人补充：Boss 状态（规则二兜底形态）与已触发标记
    if (entity.type === 'enemy') {
      return {
        ...base,
        /** 敌人种类名（游戏层写入 meta，取出即校验） */
        kind: readOptionalString(entity.meta, 'enemyId', `entities[${entity.id}].meta`) ?? null,
        boss: this.projectBossOrNull(entity),
      };
    }

    // 掉落物：逐字段映射，不扩散 LootState
    if (entity.type === 'loot' && entity.loot) {
      const loot = entity.loot;
      return {
        ...base,
        loot: {
          kind: loot.kind,
          quantity: loot.quantity,
          itemId: loot.itemId ?? null,
          /** 是否已被拾取（引擎 meta 的 used 标记） */
          picked: entity.meta['used'] === true,
        },
      };
    }

    // 道具/机关：楼层与是否已使用
    if (entity.type === 'item' || entity.type === 'prop') {
      return {
        ...base,
        prop: {
          kind: readOptionalString(entity.meta, 'propKind', `entities[${entity.id}].meta`) ?? null,
          used: entity.meta['used'] === true,
          floorIndex: readOptionalNumber(entity.meta, 'torchbearerFloorIndex', `entities[${entity.id}].meta`) ?? null,
        },
      };
    }

    return base;
  }

  private projectBossOrNull(entity: import('../types.js').IsoEntity): DecBossState | null {
    const boss = readBossState(entity.meta, `entities[${entity.id}].meta`);
    if (!boss) return null;
    return {
      ...boss,
      behaviorElapsedSeconds: roundGameUnit(boss.behaviorElapsedSeconds),
      cooldowns: sortedEntries(boss.cooldowns, `entities[${entity.id}].boss.cooldowns`),
    };
  }

  private projectRpg(rpg: unknown): Record<string, unknown> {
    const state = asRecord(rpg, 'rpg');
    const inventory = Array.isArray(state['inventory']) ? state['inventory'] : [];
    const equipment = asRecord(state['equipment'] ?? {}, 'rpg.equipment');

    return {
      level: readNumber(state, 'level', 'rpg'),
      xp: readNumber(state, 'xp', 'rpg'),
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
      /** 装备：逐槽映射，槽名排序（规则五）；不扩散 engine 的 equipment 对象 */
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
    if (this.projectStatus(this.engine.state.status).phase !== 'playing') return [];
    return DECENSO_ACTION_KINDS.map((kind) => ({ kind, label: kind }));
  }

  /* ───────────────────────── act ───────────────────────── */

  /** 受理≠生效：只记录意图（持续键 / 摇杆 / 输入帧），实际推进由引擎在下一帧做。 */
  act(action: EnsoAction): EnsoResult {
    if (this.projectStatus(this.engine.state.status).phase !== 'playing') {
      return { ok: false, rejected: 'not-playing' };
    }
    if (!isActionKind(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }

    const params = action.params ?? {};
    const pressed = params['pressed'] !== false;

    // 持续按住类
    if (HELD_ACTIONS.has(action.kind)) {
      if (pressed) this.held.add(action.kind);
      else this.held.delete(action.kind);
      this.pushInput();
      return { ok: true };
    }

    // 模拟摇杆：非有限数/非 number（显式给出时）→ invalid-params；省略按 0；有限超界夹取
    if (action.kind === 'move') {
      if (!pressed) {
        this.analogMove = { x: 0, y: 0 };
        this.pushInput();
        return { ok: true };
      }
      if (!isValidAxis(params['x']) || !isValidAxis(params['y'])) {
        return { ok: false, rejected: 'invalid-params' };
      }
      this.analogMove = { x: finiteAxis(params['x']), y: finiteAxis(params['y']) };
      this.pushInput();
      return { ok: true };
    }

    // 离散指令：act 只入队并返回受理；参数非法才拒绝。RPG 状态在固定步边界结算（D-003）。
    if (DISCRETE_ACTIONS.has(action.kind)) {
      if (!pressed) return { ok: true };
      if (action.kind === 'equip' || action.kind === 'use') {
        const itemId = params['itemId'];
        if (typeof itemId !== 'string' || itemId.length === 0) {
          return { ok: false, rejected: 'invalid-params' };
        }
        this.pendingDiscrete.push({ kind: action.kind, itemId });
        return { ok: true };
      }
      if (action.kind === 'allocate') {
        const attribute = params['attribute'];
        if (typeof attribute !== 'string' || !RPG_ATTRIBUTES.includes(attribute as RpgAttribute)) {
          return { ok: false, rejected: 'invalid-params' };
        }
        this.pendingDiscrete.push({ kind: 'allocate', attribute: attribute as RpgAttribute });
        return { ok: true };
      }
      const skillId = params['skillId'];
      if (typeof skillId !== 'string' || skillId.length === 0) {
        return { ok: false, rejected: 'invalid-params' };
      }
      this.pendingDiscrete.push({ kind: 'allocate-skill', skillId });
      return { ok: true };
    }

    // look 是连续数值轴：pressed:false 按 01 通用约定把 look 归零（与 January 一致），
    // 因此必须在通用 pressed 早退之前处理。
    if (action.kind === 'look') {
      const input = this.buildInput();
      if (!pressed) {
        input.look = { x: 0, y: 0 };
        this.engine.setAIGameInput(input);
        return { ok: true };
      }
      if (!isValidAxis(params['x']) || !isValidAxis(params['y'])) {
        return { ok: false, rejected: 'invalid-params' };
      }
      // 缺省 x/y 按 0（与 January 对齐；不再回落到移动方向）。
      input.look = { x: finiteAxis(params['x']), y: finiteAxis(params['y']) };
      this.engine.setAIGameInput(input);
      return { ok: true };
    }

    // 边沿动作：不需要额外参数的直接置位；需要参数的先行校验
    if (!pressed) return { ok: true };

    if (action.kind === 'skill') {
      const skillId = params['skillId'];
      if (typeof skillId !== 'string' || skillId.length === 0) {
        return { ok: false, rejected: 'invalid-params' };
      }
      const input = this.buildInput();
      input.skillId = skillId;
      this.engine.setAIGameInput(input);
      return { ok: true };
    }

    const input = this.buildInput();
    if (action.kind === 'pickup') input.interact = true;
    else if (action.kind === 'jump') input.jump = true;
    else if (action.kind === 'attack') input.attack = true;
    else if (action.kind === 'special') input.special = true;
    else if (action.kind === 'dash') input.dash = true;
    else if (action.kind === 'reload') input.reload = true;
    else if (action.kind === 'interact') input.interact = true;
    this.engine.setAIGameInput(input);
    return { ok: true };
  }

  /**
   * 固定步边界结算（W-224 A-2）：按入队顺序把离散指令交给引擎，每条恰好执行一次。
   * 边界前 snapshot 不变；边界结算时引擎侧 precondition 不满足则该条无状态效果（act 不受理结果不变）。
   */
  private settleDiscrete(): void {
    if (this.pendingDiscrete.length === 0) return;
    const intents = this.pendingDiscrete.splice(0, this.pendingDiscrete.length);
    for (const intent of intents) {
      if (intent.kind === 'equip') this.engine.equipItem(intent.itemId);
      else if (intent.kind === 'use') this.engine.useItem(intent.itemId);
      else if (intent.kind === 'allocate') this.engine.spendAttribute(intent.attribute);
      else this.engine.allocateSkill(intent.skillId);
    }
  }

  private pushInput(): void {
    this.engine.setAIGameInput(this.buildInput());
  }

  /** W-226 A-1：当前逻辑帧号（整数步计数 × 固定步长 / stepSeconds），不从浮点 time 反推。 */
  private currentLogicalFrame(): number {
    return logicalFrameFromSteps(this.engine.state.frame, this.engine.fixedDt, this.stepSeconds);
  }

  /**
   * 构造引擎输入帧。
   *
   * **`emptyInput` 的参数是逻辑帧号**——原实现用 `Math.round(time / PHYSICS_DT)`，
   * 这里改用整数步计数换算的 `currentLogicalFrame()`，不再引用引擎常量（规则四）。
   */
  private buildInput(): InputFrame {
    const frame = this.currentLogicalFrame();
    const input = emptyInput(frame);
    input.move.x = Number(this.held.has('right')) - Number(this.held.has('left')) + this.analogMove.x;
    input.move.y = Number(this.held.has('down')) - Number(this.held.has('up')) + this.analogMove.y;
    input.guard = this.held.has('guard');

    // 归一化：斜向移动不应比正向快
    const length = Math.hypot(input.move.x, input.move.y);
    if (length > 1) {
      input.move.x /= length;
      input.move.y /= length;
    }
    return input;
  }

  /* ───────────────────────── reset ───────────────────────── */

  /**
   * 重置到开局（`01 §4.5`）——**支持异种子且等价全新开局**（W-239 / Q1 裁 A）。
   *
   * - `seed` 省略：重置到**当前种子**（最近一次合法 `reset({ seed })` 指定的种子，或构造时种子）开局。
   * - `seed` 给出：`S` 为**非负安全整数**时，等价于「以 `S` 和构造时相同初始配置全新创建一局」——
   *   通过引擎的纯初始化口 `createInitialSnapshot(S)` 按目标种子重建干净初始状态（不 hack
   *   `state.rngSeed`／`rngState`，不丢构造时的关卡配置与 rpg 配置），再 `restoreSnapshot`；
   *   当前种子更新为 `S`；旧局的输入态（held／move／待消费 look／未结算离散意图）一并清空。
   * - `seed` 非法（非 number／非有限／负数／非整数／超安全整数）：在**改任何状态之前**抛
   *   `EnsoInvalidSeedError`（`Error` 实例 + `code: 'invalid-seed'`），调用前后状态完全不变。
   */
  reset(options?: { readonly seed?: number }): void {
    // 先校验（非法种子原子失败：此刻尚未动任何状态，也没消耗随机源）
    const seed = assertValidSeed(
      options?.seed === undefined ? this.baselineSeed : options.seed,
      'DecemberEnsoProvider.reset',
    );

    this.held.clear();
    this.analogMove = { x: 0, y: 0 };
    this.pendingDiscrete.length = 0; // 未到边界的离散意图随重开丢弃（D-003：意图不跨局）
    // W-239：按目标种子重建干净开局（引擎纯初始化口；换种子＝真正的一局新开局，含 rng 状态）
    this.engine.restoreSnapshot(this.engine.createInitialSnapshot(seed));
    this.baselineSeed = seed;
  }

  /* ───── 非协议面：供 RunLoop / 测试 / 存档使用 ───── */

  /**
   * 当前输入状态（W-238）：`input` 与 `snapshot().state.input` 同形同源；`pendingRpgIntents`
   * 仅在有未结算意图时出现（W-224 O1）。存档时随快照一起保存；恢复须把 `input` 一起重建。
   */
  captureControl(): DecemberControlState {
    return {
      input: this.projectInput(),
      ...(this.pendingDiscrete.length > 0 ? { pendingRpgIntents: this.projectionOfPending() } : {}),
    };
  }

  /**
   * W-238：按 `state.input` 投影重建输入态（`01 §4.2` 不变量 3）。
   *
   * - 新形 `{ input: {held,move,look}, pendingRpgIntents? }`：与 `captureControl()` 同构，look 一并归位
   *   （非零装回引擎待消费槽；零则清掉引擎里的陈旧 look——回滚后旧 look 不复活）。
   * - 旧形 `{ held, analogMove, pendingRpgIntents? }`：兼容迁移期旧存档/旧调用方；旧形没有 look 概念，
   *   不触碰引擎待消费 look（与旧行为一致）。两种形不得混用。
   */
  restoreControl(state: unknown): void {
    const record = asRecord(state, 'control');
    const parsed = parseControlInput(record);

    this.held.clear();
    for (const name of parsed.held) this.held.add(name);
    this.analogMove = { x: parsed.move.x, y: parsed.move.y };
    if (parsed.look !== undefined) {
      this.engine.restoreAIGameLook(parsed.look.x === 0 && parsed.look.y === 0 ? null : parsed.look);
    }

    // W-224 O1：恢复未结算 RPG 意图（control 中缺省=空队列；恢复到边界只结算一次）。
    this.pendingDiscrete.length = 0;
    const pending = record['pendingRpgIntents'];
    if (pending !== undefined) {
      if (!Array.isArray(pending)) throw new DecProjectionError('control.pendingRpgIntents', '应为数组');
      for (let index = 0; index < pending.length; index += 1) {
        this.pendingDiscrete.push(parsePendingIntent(pending[index], index));
      }
    }
  }
}

/** 便捷构造（与其它模块的 `createX()` 风格一致）。 */
export function createDecemberEnsoProvider(
  engine: GameEngine,
  options: DecemberEnsoOptions,
): DecemberEnsoProvider {
  return new DecemberEnsoProvider(engine, options);
}
