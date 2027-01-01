/**
 * W-154 · December 顶层回放信封接线（D-030 / W-153）。
 *
 * 产出：把原 `ReplayData` 原样装进 `EnsoReplay.payload`，外层交给 `wrapEnsoReplay`（shared 算法）。
 * 装载：先用 `unwrapEnsoReplay` 校信封形状与整封完整性，再校本引擎的 meta / clock / seed
 * 口径，最后才把 `payload` 交回 `GameEngine.replay()` 走原有内层校验链。
 */

import {
  ENSO_VERSION,
  unwrapEnsoReplay,
  wrapEnsoReplay,
  type EnsoReplay,
  type EnsoReplayClock,
} from '@mildwinter/enso';
import { decemberError } from './errors.js';
import type { ReplayData } from './types.js';

/** 本引擎回放格式版本（06 定稿前契约；见 W-154 §三.2）。 */
export const DECEMBER_REPLAY_FORMAT_VERSION = 1;
/** 产生本回放的 Provider 标识，须与 `DecemberEnsoProvider.describe().id` 一致。 */
export const DECEMBER_ENSO_PROVIDER_ID = 'december';
/** December 实际使用的 PRNG 算法标识（实现见 `./prng.ts`，W-258 起统一 shared mulberry32＋Lemire 映射）。 */
export const DECEMBER_PRNG_ALGORITHM_VERSION = 'december-mulberry32-lemitre-v2';

const ENGINE_CLOCK: EnsoReplayClock = { model: 'enso-logical', mapping: { kind: 'identical' } };

/** 把已带内层完整性的 `ReplayData` 装进协议信封（外层整封完整性由 shared 写入）。 */
export function wrapEngineReplay(payload: ReplayData): EnsoReplay {
  return wrapEnsoReplay({
    meta: {
      replayFormatVersion: DECEMBER_REPLAY_FORMAT_VERSION,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: DECEMBER_PRNG_ALGORITHM_VERSION,
      providerId: DECEMBER_ENSO_PROVIDER_ID,
    },
    clock: { ...ENGINE_CLOCK, mapping: { ...ENGINE_CLOCK.mapping } },
    seed: payload.seed,
    payload,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 校验信封外层与引擎口径，返回 `payload`（原 `ReplayData`，不解读内层）。
 *
 * 失败码（W-154 §三.3）：providerId → `provider-mismatch`；ensoVersion →
 * `enso-version-unsupported`；replayFormatVersion → `format-unsupported`；
 * prngAlgorithmVersion → `prng-algorithm-unknown`；clock / seed 不自洽 → `corrupt`。
 */
export function unwrapEngineReplay(envelope: EnsoReplay): ReplayData {
  const { meta, clock, seed, payload } = unwrapEnsoReplay(envelope);

  if (meta.providerId !== DECEMBER_ENSO_PROVIDER_ID) {
    throw decemberError(`回放信封 provider 不匹配：期望 ${DECEMBER_ENSO_PROVIDER_ID}，收到 ${meta.providerId}`, 'provider-mismatch');
  }
  if (meta.ensoVersion !== ENSO_VERSION) {
    throw decemberError(`不支持的 ENSO 版本：${meta.ensoVersion}（本实现 ${ENSO_VERSION}）`, 'enso-version-unsupported');
  }
  if (meta.replayFormatVersion !== DECEMBER_REPLAY_FORMAT_VERSION) {
    throw decemberError(`不支持的回放格式版本：${meta.replayFormatVersion}（本实现 ${DECEMBER_REPLAY_FORMAT_VERSION}）`, 'format-unsupported');
  }
  if (meta.prngAlgorithmVersion !== DECEMBER_PRNG_ALGORITHM_VERSION) {
    throw decemberError(
      `未知的 PRNG 算法版本：${meta.prngAlgorithmVersion}（本实现 ${DECEMBER_PRNG_ALGORITHM_VERSION}）`,
      'prng-algorithm-unknown',
    );
  }
  if (clock.model !== 'enso-logical' || clock.tickRate !== undefined) {
    throw decemberError('回放信封 clock 声明与 December 引擎不符（应为 enso-logical，无 tickRate）', 'corrupt');
  }
  if (!isRecord(payload) || !('seed' in payload) || payload['seed'] !== seed) {
    throw decemberError('回放信封 seed 与 payload.seed 不一致（或 payload 缺 seed）', 'corrupt');
  }
  return payload as unknown as ReplayData;
}
