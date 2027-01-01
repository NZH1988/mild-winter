/**
 * 共享层 · 回放完整性校验（W-143 · D-028 采丙）。
 *
 * 【为什么放在共享层】
 * W-136 刚把四套「状态→稳定字符串」合并成一份 `canonicalize`。本单要的是同一件事的延伸：
 * **回放文件**也需要一个被篡改就能发现的值。若三个引擎各写一份，就是 W-136 刚消灭的
 * 「多套实现」重演——所以算法与三态判定**只在这里实现一次**，三引擎只做接线。
 *
 * 【覆盖范围（本单判断 1：采甲）】
 * `integrityChecksum` = 对「整个 ReplayData 除了它自己与 `integrity` 元信息之外」的所有键算
 * `checksumOf`。与 November 既有的「整 payload checksum」（`november/src/engine/core.ts:2045-2046`
 * 快照校验）同构——一套直觉，不是两套。体量与代价见施工报告（一次性成本，不在逐帧路径上）。
 *
 * 【三态（本单判断 4）】
 * | 形态 | 判定 | 行为 |
 * |---|---|---|
 * | `integrity` 存在、`optedOut:false`、`integrityChecksum` 是整数 | `verified` | 校验，不匹配抛 |
 * | `integrity` 存在、`optedOut:true`、`optOutReason` 非空 | `opted-out` | 跳过，但**留下理由**（不静默） |
 * | `integrity` 与 `integrityChecksum` **都不存在** | `legacy` | 旧回放，跳过（D-028：不强制升级） |
 * | `integrity` 存在但缺校验值/缺理由/版本不认识 | **抛** | 这是"新的但忘了写"，不能与旧回放混同 |
 *
 * 第四行是本模块存在的理由：**「没有字段」既可能是旧回放，也可能是新的漏写**。
 * 只有让新格式必须显式声明（写值 或 写 opt-out 理由），两者才可区分——
 * 否则「干净态下坏实现与好实现不可区分」会在这里重演（W-119 P-1 的教训）。
 *
 * 【本模块不做】不定义 ENSO 回放信封（D-028 三·二：那是丁，另立评估单）；不判定哪些字段该进指纹。
 */

import { checksumOf } from './index.js';

/** 参与 `integrityChecksum` 计算的键（这两个键本身被排除）。 */
const INTEGRITY_KEYS = ['integrityChecksum', 'integrity'] as const;

/** 元信息的格式版本。形状变化时 +1，读到不认识的版本一律抛错（不猜）。 */
export const REPLAY_INTEGRITY_FORMAT_VERSION = 1;

/**
 * 算法标识：`shared` 的 `canonicalize` + `checksumOf`（FNV-1a over 稳定 JSON）。
 *
 * 写进元信息是为了**跨引擎可比**：三个引擎读同一个常量，算出来的值必须相同。
 * 读到别的算法名 → 抛错（无法验证就不要假装验证）。
 */
export const REPLAY_INTEGRITY_ALGORITHM = 'shared-canonicalize-fnv1a' as const;

export type ReplayIntegrityAlgorithm = typeof REPLAY_INTEGRITY_ALGORITHM;

/** 三态判定结果。 */
export type ReplayIntegrityStatus = 'verified' | 'opted-out' | 'legacy';

/** 回放文件里承载完整性元信息的那一块（写进 `ReplayData.integrity`）。 */
export interface ReplayIntegrityMeta {
  /** 格式版本，见 `REPLAY_INTEGRITY_FORMAT_VERSION` */
  readonly formatVersion: number;
  /** 算法标识，见 `REPLAY_INTEGRITY_ALGORITHM` */
  readonly algorithm: string;
  /** 是否显式放弃写校验值（D-028 三·一：默认写、显式 opt-out） */
  readonly optedOut: boolean;
  /** `optedOut: true` 时必填：为什么放弃 */
  readonly optOutReason?: string;
}

/** 回放里可选的完整性两字段（三引擎 `ReplayData` 都加这两个可选字段）。 */
export interface ReplayIntegrityFields {
  readonly integrityChecksum?: number;
  readonly integrity?: ReplayIntegrityMeta;
}

/** 完整性不符：值被改过。 */
export class ReplayIntegrityMismatchError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(
      `回放完整性校验失败：integrityChecksum=${actual}，按内容重算应为 ${expected}` +
        '——文件在导出后被改动过（初始快照/输入序列/逐帧校验和/收尾状态任一被改都会导致此错）',
    );
    this.name = 'ReplayIntegrityMismatchError';
  }
}

/** 形态不符：新格式却漏写、版本不认识、opt-out 无理由等。**与"旧回放"必须区分开**。 */
export class ReplayIntegrityShapeError extends Error {
  constructor(detail: string) {
    super(`回放完整性元信息不合法：${detail}`);
    this.name = 'ReplayIntegrityShapeError';
  }
}

function asRecord(data: unknown, path: string): Record<string, unknown> {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ReplayIntegrityShapeError(`${path} 应为对象，收到 ${data === null ? 'null' : typeof data}`);
  }
  return data as Record<string, unknown>;
}

/** 取出参与校验的 payload（**不含**两个完整性键本身）。浅拷贝：不复制大数组。 */
export function replayIntegrityPayload(data: unknown): Record<string, unknown> {
  const record = asRecord(data, 'replay');
  const payload: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if ((INTEGRITY_KEYS as readonly string[]).includes(key)) continue;
    payload[key] = record[key];
  }
  return payload;
}

/** 计算 payload 的完整性校验值（对整份回放除两个完整性键外的一切）。 */
export function computeReplayIntegrity(data: unknown): number {
  return checksumOf(replayIntegrityPayload(data));
}

/** 给新产出的回放附上完整性两字段（**默认写**：D-028 三·一）。 */
export function attachReplayIntegrity<T extends object>(data: T): T & Required<ReplayIntegrityFields> {
  const payload = replayIntegrityPayload(data);
  const integrityChecksum = checksumOf(payload);
  return {
    ...(payload as T),
    integrityChecksum,
    integrity: {
      formatVersion: REPLAY_INTEGRITY_FORMAT_VERSION,
      algorithm: REPLAY_INTEGRITY_ALGORITHM,
      optedOut: false,
    },
  } as T & Required<ReplayIntegrityFields>;
}

/**
 * 显式 opt-out：**必须给理由**，理由是给后来人看的（"为什么不写校验值"）。
 *
 * 不提供"不给理由"的重载——没有理由的 opt-out 与"忘了写"在文件层面无法区分。
 */
export function attachReplayIntegrityOptOut<T extends object>(
  data: T,
  reason: string,
): T & Required<Pick<ReplayIntegrityFields, 'integrity'>> {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new ReplayIntegrityShapeError('opt-out 必须提供非空理由');
  }
  const payload = replayIntegrityPayload(data);
  return {
    ...(payload as T),
    integrity: {
      formatVersion: REPLAY_INTEGRITY_FORMAT_VERSION,
      algorithm: REPLAY_INTEGRITY_ALGORITHM,
      optedOut: true,
      optOutReason: reason,
    },
  } as T & Required<Pick<ReplayIntegrityFields, 'integrity'>>;
}

/**
 * 校验回放完整性（三引擎 `replay()` 入口调用）。
 *
 * @returns 三态之一；`verified` 已校验通过，`opted-out`/`legacy` 是**明确跳过**（可记录）
 * @throws ReplayIntegrityShapeError 新格式漏写/版本不认识/opt-out 无理由
 * @throws ReplayIntegrityMismatchError 值被改
 */
export function verifyReplayIntegrity(data: unknown): ReplayIntegrityStatus {
  const record = asRecord(data, 'replay');
  const meta = record['integrity'];
  const checksum = record['integrityChecksum'];
  const hasChecksum = checksum !== undefined;

  if (meta === undefined) {
    // 两个键都没有 = 旧回放（D-028：不强制升级）
    if (!hasChecksum) return 'legacy';
    // 兼容形态：只有顶层校验值、没有元信息（早期生产者或手写回放）
    assertChecksum(record, checksum);
    return 'verified';
  }

  const metaRecord = asRecord(meta, 'replay.integrity');
  if (metaRecord['formatVersion'] !== REPLAY_INTEGRITY_FORMAT_VERSION) {
    throw new ReplayIntegrityShapeError(
      `formatVersion=${String(metaRecord['formatVersion'])}，本实现只认 ${REPLAY_INTEGRITY_FORMAT_VERSION}`,
    );
  }
  if (metaRecord['algorithm'] !== REPLAY_INTEGRITY_ALGORITHM) {
    throw new ReplayIntegrityShapeError(
      `algorithm=${String(metaRecord['algorithm'])}，本实现只认 ${REPLAY_INTEGRITY_ALGORITHM}` +
        '（跨引擎可比的前提是同一份实现，见 W-136）',
    );
  }
  const optedOut = metaRecord['optedOut'];
  if (typeof optedOut !== 'boolean') {
    throw new ReplayIntegrityShapeError(`optedOut 应为布尔，收到 ${String(optedOut)}`);
  }

  if (optedOut) {
    const reason = metaRecord['optOutReason'];
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      throw new ReplayIntegrityShapeError('optedOut=true 但没写 optOutReason：无法判断是有意放弃还是忘了写');
    }
    if (hasChecksum) {
      throw new ReplayIntegrityShapeError('optedOut=true 却同时带了 integrityChecksum：两处声明矛盾');
    }
    return 'opted-out';
  }

  if (!hasChecksum) {
    throw new ReplayIntegrityShapeError(
      'integrity 声明 optedOut=false 却没有 integrityChecksum —— 这是「新格式漏写校验值」，' +
        '不是旧回放（旧回放没有 integrity 字段）',
    );
  }

  assertChecksum(record, checksum);
  return 'verified';
}

function assertChecksum(record: Record<string, unknown>, checksum: unknown): void {
  if (typeof checksum !== 'number' || !Number.isInteger(checksum)) {
    throw new ReplayIntegrityShapeError(`integrityChecksum 应为整数，收到 ${String(checksum)}`);
  }
  const expected = computeReplayIntegrity(record);
  if (expected !== checksum) throw new ReplayIntegrityMismatchError(expected, checksum);
}
