/**
 * 共享层 · `projection-guards` 模块（W-271 · 阶段十七 Wave2 · HB-10）。
 *
 * 三引擎 ENSO 语义投影层的**通用纯函数守卫**：无引擎依赖（不 import 引擎类型/常量），
 * 错误抛出由调用方注入（各家保留自己的 `*ProjectionError` 品牌/类/message/抛出结构）。
 *
 * 口径（W-271 工单 §一）：
 * - 本模块只收「真正通用」的形状守卫：record / number / optional-number / string /
 *   optional-string / boolean / array-as-record-list；
 * - 不强统三家坐标系/单位/字段集合（那些是各家 projection 的领域逻辑）；
 * - 全部函数**先校验后返回**，与三家现行行为逐字节同构（message 原文由调用方传入不变）。
 */

/** 引擎侧错误工厂：`(field, detail) => Error`，由各家注入自己的 `*ProjectionError`。 */
export type ProjectionErrorFactory = (field: string, detail: string) => Error;

/** 校验 `source` 为非 null、非数组的普通对象；不符抛注入的错误（message 原文与三家一致）。 */
export function asRecord(
  source: unknown,
  path: string,
  errorFactory: ProjectionErrorFactory,
): Record<string, unknown> {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw errorFactory(path, `应为对象，收到 ${source === null ? 'null' : typeof source}`);
  }
  return source as Record<string, unknown>;
}

/** 读有限数；缺失/非数/非有限抛注入的错误。 */
export function readNumber(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errorFactory: ProjectionErrorFactory,
): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw errorFactory(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);
  }
  return value;
}

/** 读「有限数或缺失」（undefined/null → undefined）。 */
export function readOptionalNumber(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errorFactory: ProjectionErrorFactory,
): number | undefined {
  const value = source[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw errorFactory(`${path}.${key}`, `应为有限数或缺失，收到 ${String(value)}`);
  }
  return value;
}

/** 读非空字符串。 */
export function readString(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errorFactory: ProjectionErrorFactory,
): string {
  const value = source[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw errorFactory(`${path}.${key}`, `应为非空字符串，收到 ${String(value)}`);
  }
  return value;
}

/** 读「字符串或缺失」（undefined/null → undefined；非字符串（含空串以外类型错）照抛）。 */
export function readOptionalString(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errorFactory: ProjectionErrorFactory,
): string | undefined {
  const value = source[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw errorFactory(`${path}.${key}`, `应为字符串或缺失，收到 ${String(value)}`);
  }
  return value;
}

/** 读布尔。 */
export function readBoolean(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errorFactory: ProjectionErrorFactory,
): boolean {
  const value = source[key];
  if (typeof value !== 'boolean') {
    throw errorFactory(`${path}.${key}`, `应为布尔，收到 ${String(value)}`);
  }
  return value;
}

/** 校验 `source` 为数组（元素是否为 record 由调用方逐项 asRecord）；不符抛注入的错误。 */
export function asArray(source: unknown, path: string, errorFactory: ProjectionErrorFactory): readonly unknown[] {
  if (!Array.isArray(source)) {
    throw errorFactory(path, `应为数组，收到 ${Array.isArray(source) ? 'array' : typeof source}`);
  }
  return source;
}

/**
 * 剩余帧数归一（W-271 · HB-10）：**非有限数（NaN/±Infinity）一律返回 0**；
 * 有限负数/浮点夹到「非负整数帧」（`Math.max(0, Math.floor(value))`，与三家现行规则一致）。
 * 纯函数、无状态；三家 `remainingFrames` 统一委托此实现（Dec 现行防御与此同式）。
 */
export function remainingFrames(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}
