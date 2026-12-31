/** W-154 测试辅助：信封 payload 取用与重封（三个引擎同构，各包一份）。 */
import { wrapEnsoReplay, type EnsoReplay, type EnsoReplayClock, type EnsoReplayMeta } from '@mildwinter/enso';
import type { ReplayData } from '../src/types.js';

/** 取信封里的原 ReplayData（payload），供原有 payload 层断言。 */
export function payloadOf(envelope: EnsoReplay): ReplayData {
  return envelope.payload as ReplayData;
}

/** 保持 meta / clock / seed 不变，重封改过的 payload（外层完整性由 shared 重算）。 */
export function withPayload(envelope: EnsoReplay, payload: ReplayData): EnsoReplay {
  return wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload });
}

/** 换 meta 字段后重封（值不符但外层完整性合法，用于测 meta 拒绝）。 */
export function withMeta(envelope: EnsoReplay, patch: Partial<EnsoReplayMeta>): EnsoReplay {
  return wrapEnsoReplay({ meta: { ...envelope.meta, ...patch }, clock: envelope.clock, seed: envelope.seed, payload: envelope.payload });
}

/** 换 clock 后重封。 */
export function withClock(envelope: EnsoReplay, clock: EnsoReplayClock): EnsoReplay {
  return wrapEnsoReplay({ meta: envelope.meta, clock, seed: envelope.seed, payload: envelope.payload });
}

/** 换 seed 后重封。 */
export function withSeed(envelope: EnsoReplay, seed: unknown): EnsoReplay {
  return wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed, payload: envelope.payload });
}
