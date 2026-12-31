/**
 * 共享层 · Campaign 存档信封工厂（W-267 · 阶段十七 HB-06）。
 *
 * 解决什么问题：三引擎各自手写 `encodeCampaignSnapshot` / `decodeCampaignSnapshot`，
 * Dec 有默认 `saveValueCodec`，Nov/Jan 没有——单参调用直接裸 `TypeError`；错误也不可分类。
 *
 * 本工厂只做「与引擎无关」的那层：
 *   - 默认 `saveValueCodec`、允许调用方注入覆盖（调用方优先）；
 *   - 复用 W-264 `campaign-integrity`（attach/verify/strip）作为**唯一**外层完整性，不造第二套；
 *   - 错误统一走 W-263 公共码：缺/非法 codec → `format-unsupported`；编码失败 →
 *     `persistence-serialize-failed`；解码失败 → `corrupt`；版本/形态 → `snapshot-*`；
 *   - codec 自身抛出的 Error **保留原 message/name/stack 与抛出时机**，只补 `code`（不吞错）；
 *   - **信任域分层（吸收 W-264 O1）**：Campaign 外层是「强制 verified」，与 Replay 的
 *     `attachReplayIntegrityOptOut`（允许 opt-out）不是同一信任策略；本工厂只调用
 *     `attachCampaignIntegrity`/`verifyCampaignIntegrity`，**绝不**把 replay opt-out 信封
 *     当 campaign 外层复用，也不读取/接受 `optedOut` 之类的 replay 元信息。
 *
 * 不改变各引擎 `CampaignSnapshot` 类型、公开函数名与既有序列化字节/默认结果；
 * 不放宽 `saveValueCodec` 对 undefined/BigInt/NaN/Date 等坏值的拒绝规则。
 */

import {
  attachCampaignIntegrity,
  stripCampaignIntegrity,
  verifyCampaignIntegrity,
} from './campaign-integrity.js';
import { saveValueCodec } from '../persistence/index.js';
import {
  SHARED_ERROR_CODES,
  annotateErrorWithCode,
  createCodedError,
  isCodedError,
} from '../errors/index.js';

/** 值编解码器：把快照变成 JSON 安全值，再还原。失败应抛错。 */
export interface CampaignValueCodec {
  encode: (value: unknown) => unknown;
  decode: (value: unknown) => unknown;
}

export interface CampaignEnvelopeOptions {
  /** 引擎名（仅用于错误消息前缀，如 'December'）。 */
  readonly label: string;
  /** 引擎快照版本（`snapshot.version` 必须严格等于它）。 */
  readonly engineVersion: string;
  /** 编码侧版本不符的消息（保持各引擎原文）。 */
  readonly versionMismatchMessage: string;
  /** 解码侧形态/版本无效的消息（保持各引擎原文）。 */
  readonly invalidSnapshotMessage: string;
}

export interface CampaignEnvelope<T extends { readonly version: string }> {
  /** 默认 codec（shared `saveValueCodec`）；引擎可原样再导出以保持旧 API。 */
  readonly defaultCodec: CampaignValueCodec;
  encodeSnapshot(snapshot: T, codec?: CampaignValueCodec): unknown;
  decodeSnapshot(value: unknown, codec?: CampaignValueCodec): T;
}

function isCampaignValueCodec(value: unknown): value is CampaignValueCodec {
  return value !== null && typeof value === 'object'
    && typeof (value as { encode?: unknown }).encode === 'function'
    && typeof (value as { decode?: unknown }).decode === 'function';
}

/** 解析 codec：缺省 → 默认；显式注入 → 调用方优先；非法 → 公共码错误（不静默回退默认）。 */
function resolveCodec(label: string, codec: CampaignValueCodec | undefined): CampaignValueCodec {
  if (codec === undefined) return saveValueCodec;
  if (!isCampaignValueCodec(codec)) {
    throw createCodedError(
      `${label}：Campaign codec 非法（需同时提供 encode/decode 函数），收到 ${codec === null ? 'null' : typeof codec}`,
      SHARED_ERROR_CODES.FORMAT_UNSUPPORTED,
    );
  }
  return codec;
}

/**
 * codec 抛出的错误：保留原对象（message/name/stack/抛出时机不变），只补公共 `code`；
 * 非 Error 或已带 code 的情况原样透传（不吞错、不改写）。
 */
function annotateAndRethrow(error: unknown, code: typeof SHARED_ERROR_CODES[keyof typeof SHARED_ERROR_CODES]): never {
  if (error instanceof Error && !isCodedError(error)) {
    annotateErrorWithCode(error, code);
  }
  throw error;
}

export function createCampaignEnvelope<T extends { readonly version: string }>(
  options: CampaignEnvelopeOptions,
): CampaignEnvelope<T> {
  const { label, engineVersion, versionMismatchMessage, invalidSnapshotMessage } = options;

  const encodeSnapshot = (snapshot: T, codec?: CampaignValueCodec): unknown => {
    // 顺序与三引擎原实现一致：先版本校验，再 codec 编码，最后附外层完整性。
    if (!snapshot || snapshot.version !== engineVersion) {
      throw createCodedError(versionMismatchMessage, SHARED_ERROR_CODES.SNAPSHOT_VERSION_MISMATCH);
    }
    const resolved = resolveCodec(label, codec);
    let encoded: unknown;
    try {
      encoded = resolved.encode(snapshot);
    } catch (error) {
      annotateAndRethrow(error, SHARED_ERROR_CODES.PERSISTENCE_SERIALIZE_FAILED);
    }
    return attachCampaignIntegrity(encoded as object);
  };

  const decodeSnapshot = (value: unknown, codec?: CampaignValueCodec): T => {
    // 顺序与三引擎原实现一致：先形态/版本校验，再外层完整性，再 codec 解码，最后本体形态校验。
    if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== engineVersion) {
      throw createCodedError(invalidSnapshotMessage, SHARED_ERROR_CODES.SNAPSHOT_INVALID);
    }
    verifyCampaignIntegrity(value);
    const resolved = resolveCodec(label, codec);
    let snapshot: unknown;
    try {
      snapshot = resolved.decode(value);
    } catch (error) {
      annotateAndRethrow(error, SHARED_ERROR_CODES.CORRUPT);
    }
    if (!snapshot || typeof snapshot !== 'object' || (snapshot as { version?: unknown }).version !== engineVersion) {
      throw createCodedError(invalidSnapshotMessage, SHARED_ERROR_CODES.SNAPSHOT_INVALID);
    }
    return stripCampaignIntegrity(snapshot as T);
  };

  return { defaultCodec: saveValueCodec, encodeSnapshot, decodeSnapshot };
}
