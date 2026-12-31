/**
 * December 战役存档信封（W-115 搬入，W-116 接线）。
 *
 * 【历史】旧仓这里引 `@aigames/shared` 根导出的 `encodeSaveValue` / `decodeSaveValue`
 * （单参数版）。新仓 shared 的根导出已在 W-110 移除，且新 codec 是三参数树遍历 +
 * `EncodeResult` 结果对象。W-115 先把本文件降级成「依赖注入占位」，把接线留给 W-116。
 *
 * 【W-116 接线（本次）】注入改为可选，默认走 `@mildwinter/shared/persistence` 的
 * `saveValueCodec`（tagged-codec 的值门面）。语义变化**只有一处**，且是 W-108 的既定口径：
 * `undefined` / `BigInt` / `NaN` / `Date` / `RegExp` / 循环引用**不再被静默吞掉**，
 * 而是 `encode` 抛错（旧实现里 `{ optional: undefined }` 能往返，是因为旧 codec 不拦）。
 *
 * 【为什么默认值不是硬绑定】`DecemberCampaignCodec` 仍是注入点：
 * 宿主想用自己的信封/加密/迁移层，传第二个参数即可；不传时用仓库标准 codec。
 */

import { createCampaignEnvelope } from '@mildwinter/shared/canonicalize';
import { saveValueCodec } from '@mildwinter/shared/persistence';
import { DEC_ENGINE_VERSION, type DeterministicSnapshot } from './types.js';

export const DECEMBER_CAMPAIGN_ENGINE = 'december-engine';
export const DECEMBER_CAMPAIGN_ENGINE_VERSION = DEC_ENGINE_VERSION;
export type CampaignSnapshot = DeterministicSnapshot;

/** 存档信封：与旧 shared 的 CampaignSaveData<TMetadata, CampaignSnapshot> 同形，本地声明。 */
export type DecemberCampaignSave<TMetadata = unknown> = {
  engine: string;
  engineVersion: string;
  metadata: TMetadata;
  snapshot: CampaignSnapshot;
};

/** 值编解码器：`encode` 把快照变成 JSON 安全值，`decode` 还原。失败应抛错。 */
export type DecemberCampaignCodec = {
  encode: (v: unknown) => unknown;
  decode: (v: unknown) => unknown;
};

/** 仓库标准 codec（见文件头「W-116 接线」）。 */
export const decemberCampaignCodec: DecemberCampaignCodec = saveValueCodec;

const envelope = createCampaignEnvelope<CampaignSnapshot>({
  label: 'December',
  engineVersion: DEC_ENGINE_VERSION,
  versionMismatchMessage: 'December 快照版本不匹配',
  invalidSnapshotMessage: 'December 存档快照无效',
});

// W-267（阶段十七 HB-06）：复用 shared `createCampaignEnvelope`（默认 codec + W-264 外层完整性），
// 函数名/类型/默认 codec 保持原样；单参与显式注入 codec 的行为一致。
export function encodeCampaignSnapshot(
  snapshot: CampaignSnapshot,
  codec: DecemberCampaignCodec = decemberCampaignCodec,
): unknown {
  return envelope.encodeSnapshot(snapshot, codec);
}

export function decodeCampaignSnapshot(
  value: unknown,
  codec: DecemberCampaignCodec = decemberCampaignCodec,
): CampaignSnapshot {
  return envelope.decodeSnapshot(value, codec);
}
