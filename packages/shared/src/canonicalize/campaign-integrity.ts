/**
 * 共享层 · Campaign 快照/信封外层完整性（W-264 · 阶段十七 HB-02）。
 *
 * 【定位】引擎本体校验（validateSnapshot / restoreSnapshot）防的是「快照字段自相矛盾/版本不符」；
 * 本模块防的是「序列化后的快照/信封在传输、落盘或被外部改写」。两层独立：
 * - 外层完整性：覆盖整个已编码快照对象（除 `integrityChecksum` / `integrity` 两个外层键自身），
 *   任何字段（含 Dec/Jan 的 camera、Nov 既有 snapshot.checksum）被改动都会在解码前被拒；
 * - 引擎本体校验：外层即使被正确重算（攻击者知道算法）也不能替代；decode 后仍由引擎
 *   `validateSnapshot` / `restoreSnapshot` 做字段合法性校验（time / RPG version / Nov checksum 等）。
 *
 * 【与既有 replay integrity 的关系（不造第二套）】
 * 直接复用 `@mildwinter/shared/canonicalize` 的 `replay-integrity` 基础设施：
 * 相同 FNV-1a over canonicalize（`shared-canonicalize-fnv1a`）、相同格式版本 1、相同外层两键、
 * 相同的 `verifyReplayIntegrity` 校验实现。本模块只做三件 replay 层没有的严格化：
 * 1. **必填且不可 opt-out**：Campaign 快照必须同时带 `integrity` 与 `integrityChecksum`，
 *    `legacy`（两键都缺）与 `opted-out` 均拒收，避免「删掉完整性字段即可绕过」；
 * 2. **公共错误码**（W-263）：形态缺失/不合法 → `snapshot-invalid`；版本或算法不认识 →
 *    `format-unsupported`；校验值不符（篡改）→ `snapshot-checksum-mismatch`；
 * 3. **剥离外层键**：解码后移除两个外层键，返回原引擎快照对象，不改三引擎 snapshot shape。
 *
 * 【覆盖域】`campaignIntegrityPayload` = 编码后快照对象除 `integrityChecksum`、`integrity` 外的全部
 * 自有可枚举键；值为 canonicalize 可归一化的任意 JSON 安全值（含 saveValueCodec 的 tagged Set/Map）。
 * 【信任边界】FNV-1a 是完整性校验，不是密钥学签名/MAC：它能发现传输/落盘篡改与意外损坏，
 * 不能防知道算法并主动重算校验值的恶意攻击者；防重算后的坏字段由引擎本体校验负责。
 * 本模块不替代引擎本体校验，也不定义 W-267 的 Campaign 完整信封/默认 codec（W-267 复用本机制）。
 */

import {
  REPLAY_INTEGRITY_ALGORITHM,
  REPLAY_INTEGRITY_FORMAT_VERSION,
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  attachReplayIntegrity,
  computeReplayIntegrity,
  replayIntegrityPayload,
  verifyReplayIntegrity,
  type ReplayIntegrityFields,
  type ReplayIntegrityMeta,
} from './replay-integrity.js';
import { createCodedError, SHARED_ERROR_CODES } from '../errors/index.js';

/** 外层完整性格式版本（与 shared replay-integrity 同一套格式版本，不是第二套算法版本）。 */
export const CAMPAIGN_INTEGRITY_FORMAT_VERSION = REPLAY_INTEGRITY_FORMAT_VERSION;
/** 外层完整性算法标识（与 shared replay-integrity 同一套 FNV-1a over stable JSON）。 */
export const CAMPAIGN_INTEGRITY_ALGORITHM = REPLAY_INTEGRITY_ALGORITHM;
/** 外层完整性键：Campaign 快照对象保留这两个顶层键承载完整性元信息。 */
export const CAMPAIGN_INTEGRITY_KEYS = ['integrityChecksum', 'integrity'] as const;

export type CampaignIntegrityAlgorithm = typeof CAMPAIGN_INTEGRITY_ALGORITHM;
export type CampaignIntegrityMeta = ReplayIntegrityMeta;
export type CampaignIntegrityFields = ReplayIntegrityFields;
export type CampaignIntegrityStatus = 'verified';

function asCampaignRecord(value: unknown, label = 'campaign snapshot'): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw createCodedError(
      `${label} 应为对象，收到 ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`,
      SHARED_ERROR_CODES.SNAPSHOT_INVALID,
    );
  }
  return value as Record<string, unknown>;
}

/** 取出参与外层校验的载荷（排除 `integrityChecksum` / `integrity` 两个外层键）。 */
export function campaignIntegrityPayload(value: unknown): Record<string, unknown> {
  return replayIntegrityPayload(asCampaignRecord(value));
}

/** 计算外层完整性校验值（覆盖除两个外层键外的全部编码后快照内容）。 */
export function computeCampaignIntegrity(value: unknown): number {
  return computeReplayIntegrity(asCampaignRecord(value));
}

/** 给已编码的 Campaign 快照附上外层完整性（格式与 replay-integrity 完全一致，默认写）。 */
export function attachCampaignIntegrity<T extends object>(
  encoded: T,
): T & Required<CampaignIntegrityFields> {
  const record = asCampaignRecord(encoded, 'campaign encoded snapshot');
  return attachReplayIntegrity(record) as T & Required<CampaignIntegrityFields>;
}

/**
 * 校验 Campaign 快照外层完整性（解码前调用，校验对象必须是 codec 编码后的原始值）。
 *
 * @throws 带公共 `code` 的错误：形态缺失/不合法 → `snapshot-invalid`；
 *         formatVersion/algorithm 不认识 → `format-unsupported`；
 *         校验值不符（篡改）→ `snapshot-checksum-mismatch`。
 */
export function verifyCampaignIntegrity(value: unknown): CampaignIntegrityStatus {
  const record = asCampaignRecord(value);
  const hasMeta = record['integrity'] !== undefined;
  const hasChecksum = record['integrityChecksum'] !== undefined;
  if (!hasMeta || !hasChecksum) {
    throw createCodedError(
      `Campaign 快照外层完整性元信息缺失（integrity=${hasMeta ? '有' : '无'}，` +
        `integrityChecksum=${hasChecksum ? '有' : '无'}）——Campaign 快照必须带外层完整性，拒绝 legacy/绕过`,
      SHARED_ERROR_CODES.SNAPSHOT_INVALID,
    );
  }

  let status: ReturnType<typeof verifyReplayIntegrity>;
  try {
    status = verifyReplayIntegrity(record);
  } catch (error) {
    if (error instanceof ReplayIntegrityMismatchError) {
      throw createCodedError(
        `Campaign 快照外层完整性校验失败：integrityChecksum=${error.actual}，按内容重算应为 ${error.expected}` +
          '——快照（含任意字段）在导出/落盘后被改动过',
        SHARED_ERROR_CODES.SNAPSHOT_CHECKSUM_MISMATCH,
        { cause: error },
      );
    }
    if (error instanceof ReplayIntegrityShapeError) {
      const isFormat = /formatVersion=|algorithm=/.test(error.message);
      throw createCodedError(
        `Campaign 快照外层完整性元信息不合法：${error.message}`,
        isFormat ? SHARED_ERROR_CODES.FORMAT_UNSUPPORTED : SHARED_ERROR_CODES.SNAPSHOT_INVALID,
        { cause: error },
      );
    }
    throw error;
  }

  if (status !== 'verified') {
    throw createCodedError(
      `Campaign 快照外层完整性校验未通过（status=${status}）——Campaign 快照必须为 verified，不接受 legacy/opt-out`,
      SHARED_ERROR_CODES.SNAPSHOT_INVALID,
    );
  }
  return 'verified';
}

/** 剥离两个外层完整性键，返回原引擎快照对象（不修改输入，浅拷贝顶层）。 */
export function stripCampaignIntegrity<T extends object>(value: T): T {
  return campaignIntegrityPayload(value) as T;
}