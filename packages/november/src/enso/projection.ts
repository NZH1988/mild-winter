/**
 * November · ENSO 适配器的语义投影层（W-119）
 *
 * 本文件只做一件事：**把引擎状态翻译成 AI 能读的事实**。
 *
 * 六条硬约束（`docs/语义投影正反例.md`）：
 *   - 规则一：逐字段映射，禁止 `{ ...engineObject }` 整对象扩散
 *   - 规则二：禁止从杂物袋（November 叫 `data`，不叫 `meta`）深挖；本适配器**不读 `data`**
 *   - 规则三：表现层数据不入快照（`anim` / 相机 / 粒子 / 帧表一律不读）
 *   - 规则四：快照单位是游戏单位，引擎常量（帧率、固定步长）不得进契约
 *   - 规则五：集合出口显式排序（November 的实体源是 `Map`，迭代序＝插入序，必须排序后再投影）
 *   - 规则六：语义单位写进字段名（`*Frames` 一律是「剩余逻辑帧」）
 *
 * **本文件不 import 任何引擎常量，也不 import 引擎实现**——只 import 类型。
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
export class NovProjectionError extends Error {
  constructor(field: string, detail: string) {
    super(`November 快照投影失败：${field} ${detail}`);
    this.name = 'NovProjectionError';
  }
}

/* ───────────────── 基础守卫（逐字段校验，不信任输入形状） ───────────────── */

// W-271（HB-10）：基础守卫收 shared 纯函数（`@mildwinter/shared/projection-guards`），
// Error 品牌经工厂注入——NovProjectionError 的 name/类/message/抛出结构零变；
// `remainingFrames` 统一走共享实现（非有限数返回 0，与 December 现行防御同式）。
const novErrorFactory = (field: string, detail: string): Error => new NovProjectionError(field, detail);

export function asRecord(source: unknown, path: string): Record<string, unknown> {
  return sharedAsRecord(source, path, novErrorFactory);
}

export function readNumber(source: unknown, key: string, path: string): number {
  return sharedReadNumber(asRecord(source, path), key, path, novErrorFactory);
}

export function readOptionalNumber(source: unknown, key: string, path: string): number | undefined {
  return sharedReadOptionalNumber(asRecord(source, path), key, path, novErrorFactory);
}

export function readString(source: unknown, key: string, path: string): string {
  return sharedReadString(asRecord(source, path), key, path, novErrorFactory);
}

export function readOptionalString(source: unknown, key: string, path: string): string | undefined {
  return sharedReadOptionalString(asRecord(source, path), key, path, novErrorFactory);
}

export function readBoolean(source: unknown, key: string, path: string): boolean {
  return sharedReadBoolean(asRecord(source, path), key, path, novErrorFactory);
}

/** 剩余帧数归一：负数与浮点一律夹到「非负整数帧」，非有限数（NaN/±Inf）返回 0（W-271）。 */
export const remainingFrames = sharedRemainingFrames;

/** 游戏单位取整（两位小数），避免浮点尾数进入 AI 契约。 */
export function roundGameUnit(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 平面坐标：显式单位命名（规则六），禁止透传引擎的 `pos` / `vel` 对象。
 *
 * November 是 2D，坐标轴口径为「x 向右为正、y 向下为正」（旧契约 `meta.coordinates: 'xy-y-down'`）。
 */
export interface NovPoint {
  /** 水平轴，向右为正（游戏单位：像素） */
  readonly x: number;
  /** 纵轴，**向下为正**（游戏单位：像素） */
  readonly y: number;
}

export function readPoint(source: unknown, path: string): NovPoint {
  const record = asRecord(source, path);
  return {
    x: roundGameUnit(readNumber(record, 'x', path)),
    y: roundGameUnit(readNumber(record, 'y', path)),
  };
}

export function readOptionalPoint(source: unknown, path: string): NovPoint | null {
  if (source === undefined || source === null) return null;
  return readPoint(source, path);
}

/**
 * 数值字典出口统一排序（规则五）。
 *
 * 冷却表 / AI 计时器都是 `Record<string, number>`，键序不该由引擎的插入顺序决定。
 */
export function sortedFramesRecord(source: unknown, path: string): Record<string, number> {
  const record = asRecord(source, path);
  const out: Record<string, number> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new NovProjectionError(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);
    }
    out[key] = remainingFrames(value);
  }
  return out;
}

/**
 * 集合出口排序：按 id 升序（规则五）。
 *
 * November 的 `state.entities` 是 `Map`，迭代序＝插入序——插入序会随生成顺序变化，
 * AI 看到的实体序列就不稳定。**这里必须显式排序，不能照抄 December 的数组写法就以为等价。**
 */
export function sortById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * 朝向（1 向右 / −1 向左）。
 *
 * W-149：`facing` 已从 `Entity.data` 散袋升为 `Entity.facing` 正式字段（工单 §三·3.1 采甲），
 * 原「规则二唯一例外：只读 data 散袋 facing 一键」的让步随之消失——投影直接读正式字段，
 * 不再接触 `Entity.data`。出口仍归一到 1 | −1（引擎内朝向可为任意非零有限数）。
 */
export function readEngineFacing(facing: number): 1 | -1 {
  if (!Number.isFinite(facing) || facing === 0) return 1;
  return facing > 0 ? 1 : -1;
}
