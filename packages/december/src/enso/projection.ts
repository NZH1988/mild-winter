/**
 * December · ENSO 适配器的语义投影层（W-116 · D-023 采丙）
 *
 * 本文件只做一件事：**把引擎状态翻译成 AI 能读的事实**。
 *
 * 三条硬约束（来自 `docs/语义投影正反例.md`）：
 *   - 规则一：逐字段映射，禁止 `{ ...engineObject }` 整对象扩散
 *   - 规则二：禁止从 `meta` 袋深挖；此处用「取出即校验转接口」的兜底形态（D-023 采丙）
 *   - 规则三：表现层数据不入快照（`anim` / 相机 / 粒子一律不读）
 *   - 规则四：快照单位是游戏单位，引擎常量（`PHYSICS_DT` 等）不得进契约
 *   - 规则五：集合出口显式排序
 *   - 规则六：语义单位写进字段名
 *
 * **本文件不 import 任何引擎常量**——只 import 类型。
 */

import {
  asRecord as sharedAsRecord,
  readNumber as sharedReadNumber,
  readOptionalNumber as sharedReadOptionalNumber,
  readString as sharedReadString,
  readOptionalString as sharedReadOptionalString,
  readBoolean as sharedReadBoolean,
  remainingFrames as sharedRemainingFrames,
} from '@mildwinter/shared/projection-guards';

/** 投影失败：数据形状不符时抛出，绝不静默吐出半份事实（`01` §7 失败语义）。 */
export class DecProjectionError extends Error {
  constructor(field: string, detail: string) {
    super(`December 快照投影失败：${field} ${detail}`);
    this.name = 'DecProjectionError';
  }
}

/* ───────────────── 基础守卫（逐字段校验，不信任输入形状） ───────────────── */

// W-271（HB-10）：基础守卫收 shared 纯函数（`@mildwinter/shared/projection-guards`），
// Error 品牌经工厂注入——DecProjectionError 的 name/类/message/抛出结构零变；
// `remainingFrames` 委托共享实现（其非有限守卫与 Dec W-152 §3.3 现行防御逐字节同式）。
const decErrorFactory = (field: string, detail: string): Error => new DecProjectionError(field, detail);

export function asRecord(source: unknown, path: string): Record<string, unknown> {
  return sharedAsRecord(source, path, decErrorFactory);
}

export function readNumber(source: unknown, key: string, path: string): number {
  return sharedReadNumber(asRecord(source, path), key, path, decErrorFactory);
}

export function readOptionalNumber(source: unknown, key: string, path: string): number | undefined {
  return sharedReadOptionalNumber(asRecord(source, path), key, path, decErrorFactory);
}

export function readString(source: unknown, key: string, path: string): string {
  return sharedReadString(asRecord(source, path), key, path, decErrorFactory);
}

export function readOptionalString(source: unknown, key: string, path: string): string | undefined {
  return sharedReadOptionalString(asRecord(source, path), key, path, decErrorFactory);
}

export function readBoolean(source: unknown, key: string, path: string): boolean {
  return sharedReadBoolean(asRecord(source, path), key, path, decErrorFactory);
}

/**
 * 集合出口统一排序（规则五）。
 *
 * 不依赖引擎遍历序：`Object.entries` 的插入顺序在不同构造路径下可能不同，
 * 排序后 AI 看到的序列才是稳定的。
 */
export function sortedEntries(source: unknown, path: string): Record<string, number> {
  const record = asRecord(source, path);
  const out: Record<string, number> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new DecProjectionError(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);
    }
    out[key] = value;
  }
  return out;
}

/** 坐标三元组：显式单位命名（规则六），禁止透传引擎的 `pos` 对象。 */
export interface DecPoint {
  /** 水平轴，向左为负（游戏单位：像素） */
  readonly x: number;
  /** 水平轴，向上为负（等距投影前的屏幕纵向，游戏单位：像素） */
  readonly y: number;
  /** 高度，向上为正（游戏单位：像素） */
  readonly z: number;
}

export function readPoint(source: unknown, path: string): DecPoint {
  const record = asRecord(source, path);
  return {
    x: readNumber(record, 'x', path),
    y: readNumber(record, 'y', path),
    z: readNumber(record, 'z', path),
  };
}

/* ───────────────── 规则二：meta 袋的取出即校验（D-023 采丙） ───────────────── */

/**
 * Boss 状态的**中间 schema**。
 *
 * 为什么需要它：`torchbearerBossState` 由游戏层写进 `entity.meta`（`m3.ts:652` 等四处），
 * 它本身是有名字有类型的一等结构（`boss.ts:31` 的 `TorchbearerBossState`，11 个字段），
 * 但**摆放位置不对**（在杂物抽屉里）。
 *
 * 本单不越界改引擎（D-023 裁定），所以在这里做三件事：
 *   ① 定义稳定的中间 schema（本接口）
 *   ② 取出后**逐字段校验**，不符即抛
 *   ③ 之后所有读取都走这个接口，**不再触碰 `meta`**
 *
 * 引擎侧升级方向（D-023 三）：游戏层把该结构写进快照 `state` 的有名位置，
 * 适配器届时改为直读，本兜底即可删除。
 */
export interface DecBossState {
  /** 当前阶段编号（1 起） */
  readonly phase: number;
  /** 当前行为名；无行为时为 null */
  readonly behavior: string | null;
  /** 当前行为已持续秒数 */
  readonly behaviorElapsedSeconds: number;
  /** 时间轴上的步骤序号 */
  readonly timelineIndex: number;
  /** 行为方向（仅 ground-rift 有意义，其余为 null） */
  readonly behaviorDirection: readonly [number, number] | null;
  /** 各技能冷却剩余（秒），键已排序 */
  readonly cooldowns: Readonly<Record<string, number>>;
}

/**
 * 从 `meta.torchbearerBossState` 取出并校验为 `DecBossState`。
 *
 * **校验失败即抛**——这是 D-023 采丙的核心：兜底不等于降级，
 * 结构不符时宁可让快照投影失败，也不静默吐 `undefined`。
 */
export function readBossState(meta: unknown, path: string): DecBossState | null {
  const raw = asRecord(meta, path)['torchbearerBossState'];
  if (raw === undefined || raw === null) return null;

  const state = asRecord(raw, `${path}.torchbearerBossState`);
  const phase = readNumber(state, 'phase', `${path}.torchbearerBossState`);
  const timelineIndex = readNumber(state, 'timelineIndex', `${path}.torchbearerBossState`);
  const behaviorElapsedSeconds = readNumber(state, 'elapsedSeconds', `${path}.torchbearerBossState`);

  const rawBehavior = state['currentBehavior'];
  if (rawBehavior !== null && typeof rawBehavior !== 'string') {
    throw new DecProjectionError(`${path}.torchbearerBossState.currentBehavior`, `应为字符串或 null，收到 ${String(rawBehavior)}`);
  }
  const behavior = rawBehavior as string | null;

  // 方向只在 ground-rift 行为下有意义——其余行为即使引擎里留着旧值也不透出，
  // 否则 AI 会以为"当前行为有方向"（规则六：不给 AI 留谜语）。
  let behaviorDirection: readonly [number, number] | null = null;
  if (behavior === 'ground-rift') {
    const dir = state['behaviorDirection'];
    if (dir !== undefined && dir !== null) {
      const d = asRecord(dir, `${path}.torchbearerBossState.behaviorDirection`);
      behaviorDirection = [
        readNumber(d, 'x', `${path}.torchbearerBossState.behaviorDirection`),
        readNumber(d, 'y', `${path}.torchbearerBossState.behaviorDirection`),
      ];
    }
  }

  const rawCooldowns = state['cooldowns'];
  const cooldowns = rawCooldowns === undefined || rawCooldowns === null
    ? {}
    : sortedEntries(rawCooldowns, `${path}.torchbearerBossState.cooldowns`);

  return { phase, behavior, behaviorElapsedSeconds, timelineIndex, behaviorDirection, cooldowns };
}

/** 导航状态中间 schema（同样的取出即校验形态）。 */
export interface DecNavigationState {
  /** 目标点；无目标时为 null */
  readonly target: readonly [number, number] | null;
  /** 寻路模式 */
  readonly mode: 'click' | 'drag';
  /** 是否正在沿路径移动 */
  readonly active: boolean;
  /** 路径剩余点数（不暴露总长与索引——AI 需要的是「还剩多远」） */
  readonly pathRemainingPoints: number;
}

export function readNavigationState(meta: unknown, path: string): DecNavigationState | null {
  const raw = asRecord(meta, path)['torchbearerNavigation'];
  if (raw === undefined || raw === null) return null;

  const nav = asRecord(raw, `${path}.torchbearerNavigation`);
  const pathLength = Array.isArray(nav['path']) ? nav['path'].length : 0;
  const rawIndex = nav['pathIndex'];
  const pathIndex = typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : 0;

  let target: readonly [number, number] | null = null;
  const rawTarget = nav['target'];
  if (rawTarget !== undefined && rawTarget !== null) {
    const t = asRecord(rawTarget, `${path}.torchbearerNavigation.target`);
    target = [
      readNumber(t, 'x', `${path}.torchbearerNavigation.target`),
      readNumber(t, 'y', `${path}.torchbearerNavigation.target`),
    ];
  }

  const mode = nav['mode'] === 'drag' ? 'drag' : 'click';
  const active = nav['active'] === true;
  const pathRemainingPoints = Math.max(0, pathLength - Math.max(0, Math.min(pathLength, Math.floor(pathIndex))));

  return { target, mode, active, pathRemainingPoints };
}

/** 瞄准状态中间 schema。 */
export interface DecAimState {
  readonly target: readonly [number, number] | null;
  readonly active: boolean;
}

export function readAimState(meta: unknown, path: string): DecAimState | null {
  const raw = asRecord(meta, path)['torchbearerAim'];
  if (raw === undefined || raw === null) return null;

  const aim = asRecord(raw, `${path}.torchbearerAim`);
  let target: readonly [number, number] | null = null;
  const rawTarget = aim['target'];
  if (rawTarget !== undefined && rawTarget !== null) {
    const t = asRecord(rawTarget, `${path}.torchbearerAim.target`);
    target = [
      readNumber(t, 'x', `${path}.torchbearerAim.target`),
      readNumber(t, 'y', `${path}.torchbearerAim.target`),
    ];
  }
  return { target, active: aim['active'] === true };
}

/* ───────────────── 规则四：逻辑帧替代 PHYSICS_DT 换算 ───────────────── */

/**
 * 由累计时间与固定步长推出逻辑帧号。
 *
 * **替代原来的 `Math.round(engine.state.time / PHYSICS_DT)`。**
 *
 * 区别：
 *   - 原写法把引擎常量 `PHYSICS_DT` 焊进契约（规则四违例）
 *   - 这里 `stepSeconds` 由**调用方传入**（Provider 构造时明示），
 *     而 `frame` 是 ENSO 的逻辑帧号，与引擎实现解耦
 *
 * 用 `Math.floor(t / step + 1e-9)` 而非 `Math.round`：
 * 帧号应表示「已经推进了多少个完整步」，`round` 在 0.5 边界上会多算一帧。
 */
export function logicalFrame(elapsedSeconds: number, stepSeconds: number): number {
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new DecProjectionError('stepSeconds', `必须为有限正数，收到 ${String(stepSeconds)}`);
  }
  return Math.max(0, Math.floor(elapsedSeconds / stepSeconds + 1e-9));
}

/**
 * 由**整数固定步计数**换算逻辑帧号（W-226 A-1）。
 *
 * Provider 改用本函数后不再从浮点累加的 `state.time` 反推帧号：
 *   - 默认 `stepSeconds === fixedDt` 时直接返回步数（零浮点误差，100,000 步不漂）；
 *   - 其它 `stepSeconds` 用整数步数单次乘法换算，不做多次时间累加。
 * `logicalFrame(elapsedSeconds, stepSeconds)` 保留给仍按秒换算的调用方。
 */
export function logicalFrameFromSteps(steps: number, fixedDt: number, stepSeconds: number): number {
  if (!Number.isSafeInteger(steps) || steps < 0) {
    throw new DecProjectionError('steps', `必须为非负安全整数，收到 ${String(steps)}`);
  }
  if (!Number.isFinite(fixedDt) || fixedDt <= 0) {
    throw new DecProjectionError('fixedDt', `必须为有限正数，收到 ${String(fixedDt)}`);
  }
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new DecProjectionError('stepSeconds', `必须为有限正数，收到 ${String(stepSeconds)}`);
  }
  if (stepSeconds === fixedDt) return steps;
  return Math.max(0, Math.floor(steps * (fixedDt / stepSeconds) + 1e-9));
}

/**
 * 剩余帧数归一（W-152 §3.3 → W-271 统一）：非有限数（NaN/±Infinity）返回 0；
 * 有限负数/浮点夹到「非负整数帧」。W-271 起三引擎统一委托 shared 纯函数，
 * Dec 现行防御（W-152 §3.3）与共享实现逐字节同式，行为零变。
 */
export const remainingFrames = sharedRemainingFrames;

/** 游戏单位取整（两位小数），避免浮点尾数进入 AI 契约。 */
export function roundGameUnit(value: number): number {
  return Math.round(value * 100) / 100;
}
