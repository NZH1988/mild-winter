/**
 * January 存档占位（W-120 · 工单 §七·3 做法③，沿用 W-115 §四、W-118 同款）。
 *
 * 【为什么不硬接旧 API】
 * 旧仓这里引的是 `@aigames/shared` 的**根导出**（`encodeSaveValue` / `decodeSaveValue` /
 * `CampaignSaveData` / `SerializedSaveValue`）。新仓的 shared 根导出已在 W-110 移除，
 * 且新仓没有 `CampaignSaveData` / `SerializedSaveValue` 这两个类型。
 * January 的存档语义本来就要在 W-121（ENSO 适配器）里重新定义成 ENSO 快照的一部分，
 * **本单硬接旧 API 会在 W-121 全部作废** —— 所以改成「依赖注入占位」：
 * 编码/解码由宿主（W-121 的 ENSO 适配器）注入，本文件只保留版本校验与信封形状。
 *
 * 【与旧仓编码语义的一处实质差异（W-121 要知道）】
 * 旧 shared 的 `encodeSaveValue` 把 `undefined` 编码成 `{ type: 'undefined' }`（**保留**）；
 * 新 shared 的 `saveValueCodec.encode` 对 `undefined` **直接抛错**（拒绝写档）。
 * 所以旧仓 `tests/campaign-save.test.ts` 里「undefined 键被保留」那条断言在新契约下不成立，
 * 该用例按 W-120 验收 11 改写（不删除）——见 packages/january/tests/campaign-save.test.ts。
 *
 * 【本单验收第 7 条与本文件的关系】
 * 验收 7 要求「快照可过标准 codec、任意深度无 undefined」——那是对**快照内容**的要求，
 * 由本单清 undefined 债保证；本文件只提供编解码的接线位，不参与内容判断。
 *
 * 【本文件相对旧仓的差异范围】
 * ① 旧 import 断开；② `encodeCampaignSnapshot` / `decodeCampaignSnapshot` 多一个 `codec` 参数
 * （注入式，不写任何编码逻辑）；③ `JanuaryCampaignSave` 的信封形状在本地声明，不再依赖
 * 已移除的 shared 根导出。**未引入任何新的存档语义。**
 */

import { JAN_ENGINE_VERSION } from './types.js';
import type { ReplayData } from './types.js';
import { createCampaignEnvelope } from '@mildwinter/shared/canonicalize';
import { saveValueCodec } from '@mildwinter/shared/persistence';

export const JANUARY_CAMPAIGN_ENGINE = 'january-engine';
export const JANUARY_CAMPAIGN_ENGINE_VERSION = JAN_ENGINE_VERSION;
export type CampaignSnapshot = ReplayData['initialSnapshot'];

/** 存档信封：与旧 shared 的 CampaignSaveData<TMetadata, CampaignSnapshot> 同形，本地声明。 */
export type JanuaryCampaignSave<TMetadata = unknown> = {
  engine: string;
  engineVersion: string;
  metadata: TMetadata;
  snapshot: CampaignSnapshot;
};

/**
 * 值编解码器（W-267 HB-06）：默认 shared `saveValueCodec`，调用方可注入覆盖。
 * 原 TODO(W-121)「等 ENSO 适配器接线」与 W-119 同款且早已过时，本单一并清除。
 */
export type JanuaryCampaignCodec = {
  encode: (v: unknown) => unknown;
  decode: (v: unknown) => unknown;
};

/** 仓库标准 codec（与 December 同款；显式导出便于宿主复用/覆盖判断）。 */
export const januaryCampaignCodec: JanuaryCampaignCodec = saveValueCodec;

const envelope = createCampaignEnvelope<CampaignSnapshot>({
  label: 'January',
  engineVersion: JAN_ENGINE_VERSION,
  versionMismatchMessage: 'January 快照版本不匹配',
  invalidSnapshotMessage: 'January 存档快照无效',
});

export function encodeCampaignSnapshot(
  snapshot: CampaignSnapshot,
  codec: JanuaryCampaignCodec = januaryCampaignCodec,
): unknown {
  return envelope.encodeSnapshot(snapshot, codec);
}

export function decodeCampaignSnapshot(
  value: unknown,
  codec: JanuaryCampaignCodec = januaryCampaignCodec,
): CampaignSnapshot {
  return envelope.decodeSnapshot(value, codec);
}
