/**
 * January · ENSO 适配器的语义投影层（W-121）
 *
 * 本文件只做一件事：**把 3D 引擎状态翻译成 AI 能读的事实**。
 *
 * 六条硬约束（`docs/语义投影正反例.md`）：
 *   - 规则一：逐字段映射，禁止 `{ ...engineObject }` 整对象扩散
 *   - 规则二：禁止从杂物袋深挖 —— **本适配器连 `meta` 都不读**（W-121 §五：不许照抄 December 的键名兜底函数）
 *   - 规则三：表现层数据不入快照（`visual` / `animState` / `animFrame` / `anim` / 相机机位与视锥一律不读）
 *   - 规则四：快照单位是游戏单位，引擎常量（`fixedDt`、重力）不得进契约
 *   - 规则五：集合出口显式排序（January 的实体源是**数组**，插入序同样不可依赖）
 *   - 规则六：语义单位写进字段名（角度一律 `*Radians`、帧一律 `*Frames`、距离一律 `*Meters`）
 *
 * **本文件不 import 任何引擎常量，也不 import 引擎实现**——只 import 类型。
 */

import {
  asRecord as sharedAsRecord,
  readNumber as sharedReadNumber,
  readOptionalNumber as sharedReadOptionalNumber,
  readString as sharedReadString,
  readBoolean as sharedReadBoolean,
  remainingFrames as sharedRemainingFrames,
} from '@mildwinter/shared/projection-guards';

/** 投影失败：数据形状不符时抛出，绝不静默吐出半份事实（`01` §7 失败语义）。 */
export class JanProjectionError extends Error {
  constructor(field: string, detail: string) {
    super(`January 快照投影失败：${field} ${detail}`);
    this.name = 'JanProjectionError';
  }
}

/* ───────────────── 基础守卫（逐字段校验，不信任输入形状） ───────────────── */

// W-271（HB-10）：基础守卫收 shared 纯函数（`@mildwinter/shared/projection-guards`），
// Error 品牌经工厂注入——JanProjectionError 的 name/类/message/抛出结构零变；
// `remainingFrames` 统一走共享实现（非有限数返回 0，与 December 现行防御同式）。
const janErrorFactory = (field: string, detail: string): Error => new JanProjectionError(field, detail);

export function asRecord(source: unknown, path: string): Record<string, unknown> {
  return sharedAsRecord(source, path, janErrorFactory);
}

export function readNumber(source: unknown, key: string, path: string): number {
  return sharedReadNumber(asRecord(source, path), key, path, janErrorFactory);
}

export function readOptionalNumber(source: unknown, key: string, path: string): number | undefined {
  return sharedReadOptionalNumber(asRecord(source, path), key, path, janErrorFactory);
}

export function readString(source: unknown, key: string, path: string): string {
  return sharedReadString(asRecord(source, path), key, path, janErrorFactory);
}

export function readBoolean(source: unknown, key: string, path: string): boolean {
  return sharedReadBoolean(asRecord(source, path), key, path, janErrorFactory);
}

/** 剩余帧数归一：负数与浮点一律夹到「非负整数帧」，非有限数（NaN/±Inf）返回 0（W-271）。 */
export const remainingFrames = sharedRemainingFrames;

/** 游戏单位取整（两位小数），避免浮点尾数进入 AI 契约。 */
export function roundGameUnit(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 三维坐标（规则六：字段名声明单位，`z` 轴的语义在 `describe().summary` 里写清）。
 *
 * January 的轴口径与旧契约 `meta.coordinates: 'xz-ground-y-up'` 一致：
 * **y 是「上」，xz 是地面平面**；单位是游戏单位（米量级，`DEFAULT_WEAPON.range = 80`）。
 */
export interface JanPoint3 {
  /** 地面平面第一轴（向右为正） */
  readonly x: number;
  /** **竖直轴，向上为正** */
  readonly y: number;
  /** 地面平面第二轴（指向屏幕内为正） */
  readonly z: number;
}

export function readPoint3(source: unknown, path: string): JanPoint3 {
  const record = asRecord(source, path);
  return {
    x: roundGameUnit(readNumber(record, 'x', path)),
    y: roundGameUnit(readNumber(record, 'y', path)),
    z: roundGameUnit(readNumber(record, 'z', path)),
  };
}

export function readOptionalPoint3(source: unknown, path: string): JanPoint3 | null {
  if (source === undefined || source === null) return null;
  return readPoint3(source, path);
}

/**
 * 单位向量（`aimDirection`）：
 * 只做长度校验与两位小数取整，**不重算方向**——重算会把投影变成第二真相。
 */
export function readUnitPoint3(source: unknown, path: string): JanPoint3 {
  const point = readPoint3(source, path);
  const length = Math.hypot(point.x, point.y, point.z);
  if (length <= 1e-6) {
    throw new JanProjectionError(path, '应为非零向量（引擎保证瞄准方向长度 > 0）');
  }
  return point;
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
      throw new JanProjectionError(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);
    }
    out[key] = remainingFrames(value);
  }
  return out;
}

/**
 * 集合出口排序：按数值 id 升序（规则五）。
 *
 * January 的实体 id 是**数字**（`Entity3D.id: number`），所以排序是数值比较，
 * **不能照抄 November/December 的字符串比较**——字符串比较会把 10 排到 9 前面。
 */
export function sortById<T extends { readonly id: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.id - b.id);
}
