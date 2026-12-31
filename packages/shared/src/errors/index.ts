/**
 * 公共错误码表与归类 helper —— W-263（阶段十七 Wave1-B0 · HB-09 地基，纯增量）
 *
 * 定位：**只加常量/类型/helper 与测试，不改任何现有运行时行为。**
 * - 旧 `code` 字符串全部保留不动；本模块不重命名、不批量替换旧错误；
 * - 旧码 → 公共 `canonicalCode` 只做**归类**，供宿主统一错误提示/重试/遥测；
 * - 引擎专属码（turn-* / rpg-* / weapon-* / fighting-* 等）保留命名空间，
 *   不进入公共必选集，`canonicalEngineErrorCode()` 对其返回 `undefined`；
 * - ENSO 协议自身错误（`EnsoLifecycleError` 等）仍归 `packages/enso`，本表只收录
 *   协议面需要跨引擎分类的 `invalid-seed`。
 *
 * 消费方（W-264 快照 / W-265 Provider 暂停态与构造 / W-266 回放 / W-267 Campaign 持久化）引用本模块的
 * `SharedErrorCode`、`SHARED_ERROR_CODES` 与 `createCodedError`/`annotateErrorWithCode`，
 * 不要再各自造一套临时码。
 */

// ---------------------------------------------------------------------------
// 1) 公共码表（canonical）
// ---------------------------------------------------------------------------

/**
 * 公共错误码（canonical）。值即稳定字符串契约，后续批次直接引用。
 *
 * 选码口径：覆盖引擎/快照/回放/持久化公共校验面（G-06/G-08/G-09/G-15 归并）；
 * 同义旧码通过下方 `LEGACY_ENGINE_ERROR_CODE_TO_SHARED` 归到这里的某一条。
 */
export const SHARED_ERROR_CODES = {
  /** 快照结构/字段/版本等通用校验失败（Jan/Nov 旧码 `snapshot-invalid`）。 */
  SNAPSHOT_INVALID: 'snapshot-invalid',
  /** 快照版本不匹配（Dec 旧码同名）。 */
  SNAPSHOT_VERSION_MISMATCH: 'snapshot-version-mismatch',
  /** 快照 checksum 不匹配（Nov 旧码同名）。 */
  SNAPSHOT_CHECKSUM_MISMATCH: 'snapshot-checksum-mismatch',

  /** 回放信封/数据通用不合法（无更具体归类时）。 */
  REPLAY_INVALID: 'replay-invalid',
  /** 回放版本不受支持（Jan/Nov 旧码同名）。 */
  REPLAY_VERSION_UNSUPPORTED: 'replay-version-unsupported',
  /** 回放的 level/seed 适用性不匹配（Dec 旧码 `replay-version-level-or-seed-mismatch`）。 */
  REPLAY_LEVEL_OR_SEED_MISMATCH: 'replay-level-or-seed-mismatch',
  /** 回放序列/输入条数/帧连续性不匹配。 */
  REPLAY_SEQUENCE_MISMATCH: 'replay-sequence-mismatch',
  /** 回放 accumulator 非法（Dec/Nov 旧码同名）。 */
  REPLAY_ACCUMULATOR_INVALID: 'replay-accumulator-invalid',
  /** 回放输入/终帧/操作 checksum 不匹配（族合并）。 */
  REPLAY_CHECKSUM_MISMATCH: 'replay-checksum-mismatch',

  /** 持久化编码失败（旧 reason `serialize-failed`）。 */
  PERSISTENCE_SERIALIZE_FAILED: 'persistence-serialize-failed',
  /** 持久化后端写入失败（旧 reason `backend-write-failed`）。 */
  PERSISTENCE_WRITE_FAILED: 'persistence-write-failed',
  /** 持久化目标不存在（旧 reason `not-found`）。 */
  PERSISTENCE_NOT_FOUND: 'persistence-not-found',
  /** 持久化信封版本不匹配（旧 reason `version-mismatch`）。 */
  PERSISTENCE_VERSION_MISMATCH: 'persistence-version-mismatch',

  /** Provider 标识不匹配（三家旧码同名）。 */
  PROVIDER_MISMATCH: 'provider-mismatch',
  /** ENSO 版本不受支持（三家旧码同名）。 */
  ENSO_VERSION_UNSUPPORTED: 'enso-version-unsupported',
  /** 存档/回放格式不受支持（三家旧码同名）。 */
  FORMAT_UNSUPPORTED: 'format-unsupported',
  /** PRNG 算法未知（三家旧码同名）。 */
  PRNG_ALGORITHM_UNKNOWN: 'prng-algorithm-unknown',
  /** 通用损坏（三家旧码同名）。 */
  CORRUPT: 'corrupt',

  /** 固定步相位错位：`step()` 与 `update()` 混用（W-226，Dec 旧码同名）。 */
  STEP_PHASE_MISALIGNED: 'step-phase-misaligned',
  /** `reset({seed})` 的 seed 非法（三家 `EnsoInvalidSeedError` 同名 `code`）。 */
  INVALID_SEED: 'invalid-seed',
  /** 非法固定步 delta（NaN/Infinity/负数）输入（W-262 HB-01 补正）。 */
  INVALID_DELTA: 'invalid-delta',
} as const;

export type SharedErrorCode = (typeof SHARED_ERROR_CODES)[keyof typeof SHARED_ERROR_CODES];
/** 同义别名；后续工单可任选一个名字引用。 */
export type PublicErrorCode = SharedErrorCode;

/** 全部公共码（有序、冻结），供遥测/文档遍历。 */
export const SHARED_ERROR_CODE_LIST: readonly SharedErrorCode[] = Object.freeze(
  Object.values(SHARED_ERROR_CODES),
) as readonly SharedErrorCode[];

const SHARED_CODE_SET: ReadonlySet<string> = new Set(SHARED_ERROR_CODE_LIST);

/** `value` 是否为一个公共 canonical 码字符串。 */
export function isSharedErrorCode(value: unknown): value is SharedErrorCode {
  return typeof value === 'string' && SHARED_CODE_SET.has(value);
}

// ---------------------------------------------------------------------------
// 2) 旧码 → 公共码映射（旧字符串全部保留，仅归类）
// ---------------------------------------------------------------------------

/**
 * 旧 `code`/`reason` 字符串 → 公共 canonical 码。
 *
 * 约束：
 * - **键是旧字符串原样**（含三引擎 `errors.ts`、provider 的 `invalid-seed`、
 *   persistence 结果 `reason`）；
 * - 引擎专属码**不在本表**（见 `ENGINE_SPECIFIC_ERROR_CODES`），保持命名空间；
 * - 未知码查表返回 `undefined`（见 `canonicalEngineErrorCode`），不静默归到某个默认码。
 */
export const LEGACY_ENGINE_ERROR_CODE_TO_SHARED: Readonly<Record<string, SharedErrorCode>> = Object.freeze({
  // ── 快照 ──
  'snapshot-invalid': 'snapshot-invalid',
  'snapshot-version-mismatch': 'snapshot-version-mismatch',
  'snapshot-checksum-mismatch': 'snapshot-checksum-mismatch',
  // Nov 的 RPG 快照一致性/面板定义不一致属于快照校验面
  'snapshot-rpg-stats-inconsistent': 'snapshot-invalid',
  'snapshot-rpg-weapon-definition-inconsistent': 'snapshot-invalid',
  'rpg-snapshot-invalid': 'snapshot-invalid',
  'fighting-snapshot-checksum-mismatch': 'snapshot-checksum-mismatch',

  // ── 回放 ──
  'replay-version-unsupported': 'replay-version-unsupported',
  'replay-version-level-or-seed-mismatch': 'replay-level-or-seed-mismatch',
  'replay-sequence-count-mismatch': 'replay-sequence-mismatch',
  'replay-ai-input-count-mismatch': 'replay-sequence-mismatch',
  'replay-input-frame-noncontiguous': 'replay-sequence-mismatch',
  'replay-accumulator-invalid': 'replay-accumulator-invalid',
  'replay-trailing-hitpause-invalid': 'replay-invalid',
  'replay-input-checksum-mismatch': 'replay-checksum-mismatch',
  'replay-final-checksum-mismatch': 'replay-checksum-mismatch',
  'replay-rpg-operation-checksum-mismatch': 'replay-checksum-mismatch',
  'fighting-replay-checksum-mismatch': 'replay-checksum-mismatch',

  // ── 持久化（结果是 reason 字符串，不是 thrown code；同样保留原字符串） ──
  'serialize-failed': 'persistence-serialize-failed',
  'backend-write-failed': 'persistence-write-failed',
  'not-found': 'persistence-not-found',
  'version-mismatch': 'persistence-version-mismatch',

  // ── 通用/协议 ──
  'provider-mismatch': 'provider-mismatch',
  'enso-version-unsupported': 'enso-version-unsupported',
  'format-unsupported': 'format-unsupported',
  'prng-algorithm-unknown': 'prng-algorithm-unknown',
  'corrupt': 'corrupt',
  'step-phase-misaligned': 'step-phase-misaligned',
  'invalid-seed': 'invalid-seed',
  // W-262 补正（HB-01）：非法 delta 自映射（与 invalid-seed 同型）
  'invalid-delta': 'invalid-delta',
});

/** 引擎专属错误码：保留命名空间，不进入公共必选集；归类为 `engine` 家族。 */
export const ENGINE_SPECIFIC_ERROR_CODES: readonly string[] = Object.freeze([
  // December 回合/技能
  'turn-blocked-tile-invalid',
  'turn-unit-occupied',
  'turn-unit-on-blocked-tile',
  'turn-unit-ap-invalid',
  'turn-skill-id-mismatch',
  'turn-snapshot-checksum-mismatch',
  'turn-replay-command-checksum-mismatch',
  // November 武器/战斗
  'rpg-weapon-equipped',
  'weapon-definition-invalid',
  'fighting-target-player-only',
]);

/** ENSO 包自有码（协议/生命周期面，仍归 enso；不属于引擎公共码）。 */
export const ENSO_NAMESPACED_ERROR_CODES: readonly string[] = Object.freeze([
  'provider-disposed',
]);

const ENGINE_SPECIFIC_SET: ReadonlySet<string> = new Set(ENGINE_SPECIFIC_ERROR_CODES);
const ENSO_NAMESPACED_SET: ReadonlySet<string> = new Set(ENSO_NAMESPACED_ERROR_CODES);

// ---------------------------------------------------------------------------
// 3) 归类 helper
// ---------------------------------------------------------------------------

/** 粗分类家族（遥测/重试策略用，不含旧码细节）。 */
export type ErrorCodeFamily =
  | 'snapshot'
  | 'replay'
  | 'persistence'
  | 'protocol'
  | 'engine'
  | 'generic'
  | 'unknown';

const FAMILY_BY_SHARED: Readonly<Record<SharedErrorCode, ErrorCodeFamily>> = Object.freeze({
  'snapshot-invalid': 'snapshot',
  'snapshot-version-mismatch': 'snapshot',
  'snapshot-checksum-mismatch': 'snapshot',
  'replay-invalid': 'replay',
  'replay-version-unsupported': 'replay',
  'replay-level-or-seed-mismatch': 'replay',
  'replay-sequence-mismatch': 'replay',
  'replay-accumulator-invalid': 'replay',
  'replay-checksum-mismatch': 'replay',
  'persistence-serialize-failed': 'persistence',
  'persistence-write-failed': 'persistence',
  'persistence-not-found': 'persistence',
  'persistence-version-mismatch': 'persistence',
  'provider-mismatch': 'protocol',
  'enso-version-unsupported': 'protocol',
  'format-unsupported': 'protocol',
  'prng-algorithm-unknown': 'protocol',
  corrupt: 'generic',
  'step-phase-misaligned': 'engine',
  'invalid-seed': 'protocol',
  // W-262 补正（HB-01）：非法 delta 归 engine 家族
  'invalid-delta': 'engine',
});

/** 从字符串/Error/任意对象上读取 `code`（只读，不抛错）。 */
function readCode(value: unknown): string | undefined {
  if (typeof value === 'string') return value.length > 0 ? value : undefined;
  if (value === null || typeof value !== 'object' && typeof value !== 'function') return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

/**
 * 旧码/Error/任意带 `code` 的对象 → 公共 canonical 码。
 *
 * **未知码与引擎专属码返回 `undefined`**（契约固定，不静默归入默认码）：
 * W-264/265/266/267 应先判 `undefined` 再决定是否走公共提示。
 * 已是公共码的输入原样返回。
 */
export function canonicalEngineErrorCode(value: unknown): SharedErrorCode | undefined {
  const code = readCode(value);
  if (code === undefined) return undefined;
  if (isSharedErrorCode(code)) return code;
  return LEGACY_ENGINE_ERROR_CODE_TO_SHARED[code];
}

/** `canonicalEngineErrorCode` 的同义短名。 */
export const canonicalErrorCode = canonicalEngineErrorCode;

/**
 * 粗分类：公共码走其家族；引擎专属码 → `engine`；ENSO 包自有码 → `protocol`；
 * 其余未知 → `unknown`。
 */
export function errorCodeFamily(value: unknown): ErrorCodeFamily {
  const canonical = canonicalEngineErrorCode(value);
  if (canonical !== undefined) return FAMILY_BY_SHARED[canonical];
  const code = readCode(value);
  if (code !== undefined) {
    if (ENGINE_SPECIFIC_SET.has(code)) return 'engine';
    if (ENSO_NAMESPACED_SET.has(code)) return 'protocol';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// 4) coded error 创建 / 标注 helper（兼容旧码，不改 message）
// ---------------------------------------------------------------------------

export interface CodedErrorOptions {
  /** 透传 `Error` 的 `cause`（不参与 code 语义）。 */
  readonly cause?: unknown;
}

/** 本 helper 产出的错误形状（`code` 必在；`canonicalCode` 仅在可归类时存在）。 */
export type CodedErrorWithCode = Error & {
  readonly code: string;
  readonly canonicalCode?: SharedErrorCode;
};

function defineCodedProps(error: Error, code: string, canonical: SharedErrorCode | undefined): void {
  Object.defineProperty(error, 'code', {
    value: code,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  if (canonical !== undefined) {
    Object.defineProperty(error, 'canonicalCode', {
      value: canonical,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  }
}

/**
 * 创建一个带 `code` 的错误（`name` 保持 `Error`，message 原样不改）。
 *
 * - `code` 可以是公共 canonical 码、旧引擎码（原样保留在 `code`，`canonicalCode` 归公共码），
 *   或引擎专属码（`code` 原样保留、不附 `canonicalCode`）；
 * - `code` 属性可枚举、只读；`canonicalCode` 不可枚举、只读；
 * - 空/非字符串 `code` 抛 `TypeError`（编程错误立即暴露）。
 */
export function createCodedError(message: string, code: string, options: CodedErrorOptions = {}): CodedErrorWithCode {
  if (typeof message !== 'string') throw new TypeError('createCodedError: message 必须是字符串');
  if (typeof code !== 'string' || code.length === 0) throw new TypeError('createCodedError: code 必须是非空字符串');
  const error = options.cause === undefined
    ? new Error(message)
    : new Error(message, { cause: options.cause });
  defineCodedProps(error, code, canonicalEngineErrorCode(code));
  return error as CodedErrorWithCode;
}

/**
 * 给**已存在**的错误补公共 `code`（供 W-264/265/266 给裸 Error 标注）：
 * - message / name / stack 一律不动；
 * - 错误上已有 `code` 字符串时**不覆盖**（旧码保留）；若传入不同 `code` 则抛 `TypeError`；
 * - `code` 只在缺失时补，`canonicalCode` 只在可归类时补；
 * - 幂等：重复调用同码不改任何属性。
 */
export function annotateErrorWithCode<T extends Error>(error: T, code?: string): T & CodedErrorWithCode {
  if (error === null || typeof error !== 'object') {
    throw new TypeError('annotateErrorWithCode: error 必须是对象');
  }
  const existing = (error as { code?: unknown }).code;
  if (existing !== undefined && typeof existing !== 'string') {
    throw new TypeError('annotateErrorWithCode: 已存在的 code 不是字符串，拒绝覆盖');
  }
  if (code !== undefined && (typeof code !== 'string' || code.length === 0)) {
    throw new TypeError('annotateErrorWithCode: code 必须是非空字符串');
  }
  if (typeof existing === 'string' && code !== undefined && existing !== code) {
    throw new TypeError(`annotateErrorWithCode: 错误已有 code「${existing}」，拒绝覆盖为「${code}」（旧码必须保留）`);
  }
  const effective = typeof existing === 'string' ? existing : code;
  if (effective === undefined) {
    throw new TypeError('annotateErrorWithCode: 错误上没有 code，且未提供 code');
  }
  const canonical = canonicalEngineErrorCode(effective);
  if (typeof existing !== 'string') {
    defineCodedProps(error, effective, canonical);
    return error as T & CodedErrorWithCode;
  }
  // 已有 code：只补 canonicalCode（不改 code）；若已有 canonicalCode 且与映射不一致则拒绝。
  const currentCanonical = (error as { canonicalCode?: unknown }).canonicalCode;
  if (currentCanonical !== undefined && canonical !== undefined && currentCanonical !== canonical) {
    throw new TypeError('annotateErrorWithCode: 已有 canonicalCode 与 code 的公共映射不一致');
  }
  if (currentCanonical === undefined && canonical !== undefined) {
    Object.defineProperty(error, 'canonicalCode', {
      value: canonical,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  }
  return error as T & CodedErrorWithCode;
}

/** 结构判定（不依赖跨 realm `instanceof`）：对象上有非空字符串 `code`。 */
export function isCodedError(value: unknown): value is { readonly code: string } {
  return readCode(value) !== undefined && (typeof value === 'object' || typeof value === 'function') && value !== null;
}

/** 结构判定：错误自带公共 `canonicalCode`，或其 `code` 可归入公共码表。 */
export function isSharedCodedError(value: unknown): boolean {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  const canonical = (value as { canonicalCode?: unknown }).canonicalCode;
  if (isSharedErrorCode(canonical)) return true;
  return canonicalEngineErrorCode(value) !== undefined;
}
