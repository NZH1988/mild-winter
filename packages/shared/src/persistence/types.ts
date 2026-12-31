/**
 * persistence 公共接口 —— 03 §4.4 写死；W-103（失败可解释）。
 *
 * 本模块提供有版本、有命名空间、失败可解释的存取接口：
 *   - load 三种失败 reason 严格区分（not-found / corrupt / version-mismatch），
 *     对调用方含义完全不同（开新档 / 提示用户不得静默覆盖 / 可迁移或明确拒绝）；
 *   - 绝对禁止读失败静默降级为默认值——静默降级比失败更危险（03 §4.4 边界）；
 *   - 后端构造注入（03 §3.2 D-009）：内存 / localStorage / 文件等后端由调用方注入，
 *     本模块不触碰任何全局存储变量。
 *
 * 依赖叶子：不依赖任何其他共享模块（03 §3.1 DAG）。
 */

/** 存储后端抽象：Persistence 层只见原始字符串，序列化职责在本层（信封契约见 index.ts） */
export interface PersistenceBackend {
  /** 读取原始字符串；key 不存在返回 null（不抛错） */
  get(key: string): string | null;
  /** 写入原始字符串；后端自身失败（如配额超限）直接抛出，由 Persistence.save 翻译为 SaveResult */
  set(key: string, value: string): void;
  /** 删除 key；key 不存在时为幂等 no-op（不抛错） */
  remove(key: string): void;
  /** 当前存储中的全部 key（无序；由 Persistence 层按命名空间过滤并排序） */
  keys(): string[];
}

export interface PersistenceOptions {
  /**
   * 命名空间：key 前缀隔离单位，必须匹配 [A-Za-z0-9_-]+（不含分隔符 `.`，
   * 防跨命名空间前缀混叠——设计判断见自检报告 §二）。
   */
  readonly namespace: string;
  /** 当前存档版本号：正整数；load 时与信封 version 不符即 version-mismatch（迁移未实现，不猜测兼容） */
  readonly version: number;
  /** 存储后端：构造注入（03 §3.2 D-009） */
  readonly backend: PersistenceBackend;
}

export interface Persistence {
  save(slot: string, snapshot: unknown): SaveResult;
  load(slot: string): LoadResult;
  list(): string[];
  remove(slot: string): void;
}

/** 读结果：成功带 data；失败带三选一 reason 与可读 detail——任何失败都不得伪装成成功 */
export type LoadResult =
  | { ok: true; data: unknown }
  | {
      ok: false;
      reason: 'not-found' | 'corrupt' | 'version-mismatch';
      detail: string;
    };

/**
 * 写结果：失败可解释原则同样覆盖写路径（设计判断见自检报告 §二）。
 * serialize-failed：snapshot 无法 JSON 序列化（含顶层 undefined）；
 * backend-write-failed：后端写入抛错（如 localStorage 配额超限）。
 */
export type SaveResult =
  | { ok: true; slot: string }
  | {
      ok: false;
      reason: 'serialize-failed' | 'backend-write-failed';
      detail: string;
    };
