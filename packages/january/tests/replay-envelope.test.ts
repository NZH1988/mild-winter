/**
 * W-154 · January 顶层 stopRecording / replay 接 EnsoReplay 信封。
 *
 * 覆盖：产出信封（meta/clock/seed/payload + 内层两字段）、provider 同源、往返、
 * replay() 返回重封信封、外层篡改、重封后的 meta/clock/seed 拒绝、三态、
 * raw ReplayData 拒绝、两层独立、EnsoProvider 五方法不变。
 */

import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoReplayShapeError,
  validateEnsoReplay,
  wrapEnsoReplay,
  type EnsoReplay,
} from '@mildwinter/enso';
import {
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  computeReplayIntegrity,
  verifyReplayIntegrity,
} from '@mildwinter/shared/canonicalize';
import { GameEngine, createArenaLevel } from '../src/engine/core.js';
import { createJanuaryEnsoProvider } from '../src/enso/index.js';
import { checksum } from '../src/prng.js';
import { JAN_ENGINE_VERSION, emptyInput, vec3 } from '../src/types.js';
import type { ReplayData } from '../src/types.js';
import { payloadOf, withClock, withMeta, withPayload, withSeed } from './envelope-helpers.js';

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function newEngine(): GameEngine {
  const level = createArenaLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(0, 0.01, 0) }],
  });
  return new GameEngine(level, { seed: level.seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

function newProvider() {
  return createJanuaryEnsoProvider(newEngine());
}

/** 真走录制路径产出信封。 */
function record(): EnsoReplay {
  const engine = newEngine();
  engine.startRecording();
  engine.step({ ...emptyInput(), jump: true });
  engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
  return engine.stopRecording();
}

describe('W-154 · January stopRecording / replay 接 EnsoReplay 信封', () => {
  it('stopRecording 产出合法信封：meta / clock / seed / payload 与内层两字段', () => {
    const envelope = record();
    expect(validateEnsoReplay(envelope)).toBe('verified');
    expect(envelope.meta).toEqual({
      replayFormatVersion: 1,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: 'january-mulberry32-lemitre-v2',
      providerId: 'january',
    });
    expect(envelope.meta.providerId).toBe(newProvider().describe().id);
    expect(envelope.meta.ensoVersion).toBe(newProvider().describe().ensoVersion);
    expect(envelope.clock).toEqual({ model: 'enso-logical', mapping: { kind: 'identical' } });

    const payload = payloadOf(envelope);
    expect(envelope.seed).toBe(payload.seed);
    expect(payload.version).toBe(JAN_ENGINE_VERSION);
    expect(payload.inputs).toHaveLength(2);
    expect(payload.integrityChecksum).toBe(computeReplayIntegrity(payload));
    expect(verifyReplayIntegrity(payload)).toBe('verified');
  });

  it('EnsoProvider 五方法不变，不新增 replay / stopRecording', () => {
    const provider = newProvider() as unknown as Record<string, unknown>;
    for (const name of ['describe', 'snapshot', 'actions', 'act', 'reset']) {
      expect(typeof provider[name]).toBe('function');
    }
    expect(provider['replay']).toBeUndefined();
    expect(provider['stopRecording']).toBeUndefined();
  });

  it('往返：stopRecording → 新引擎 replay 成功，终态一致', () => {
    const engine = newEngine();
    engine.startRecording();
    engine.step({ ...emptyInput(), jump: true });
    engine.step({ ...emptyInput(), attack: true });
    const envelope = engine.stopRecording();

    const restored = newEngine();
    expect(() => restored.replay(envelope)).not.toThrow();
    expect(checksum(restored.state)).toBe(checksum(engine.state));
    expect(restored.getSnapshot()).toEqual(engine.getSnapshot());
  });

  it('replay() 返回重封的新信封：内外两层均 verified', () => {
    const envelope = record();
    const replayed = newEngine().replay(envelope);
    expect(replayed).not.toBe(envelope);
    expect(validateEnsoReplay(replayed)).toBe('verified');
    expect(verifyReplayIntegrity(payloadOf(replayed))).toBe('verified');
    expect(replayed.meta).toEqual(envelope.meta);
    expect(replayed.clock).toEqual(envelope.clock);
    expect(replayed.seed).toBe(envelope.seed);
  });

  it('外层被改且未重封（payload / meta.providerId / seed / clock / 未知顶层键）→ 整封完整性拒绝', () => {
    const envelope = record();
    const payload = payloadOf(envelope);
    expect(() => newEngine().replay({ ...envelope, payload: { ...structuredClone(payload), injectedField: 1 } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, meta: { ...envelope.meta, providerId: 'december' } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, seed: (envelope.seed as number) + 1 })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, clock: { ...envelope.clock, model: 'runtime-tick' as const } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, injectedField: 1 } as unknown as EnsoReplay)).toThrow(ReplayIntegrityMismatchError);
  });

  it('重封后 meta 不符 → 对应错误码拒绝', () => {
    const envelope = record();
    expectCode(() => newEngine().replay(withMeta(envelope, { providerId: 'december' })), 'provider-mismatch');
    expectCode(() => newEngine().replay(withMeta(envelope, { ensoVersion: '9.9' })), 'enso-version-unsupported');
    expectCode(() => newEngine().replay(withMeta(envelope, { replayFormatVersion: 2 })), 'format-unsupported');
    expectCode(() => newEngine().replay(withMeta(envelope, { prngAlgorithmVersion: 'unknown-mulberry32-v0' })), 'prng-algorithm-unknown');
  });

  it('W-258：旧 v1 信封字节不改，重放仍被 prng-algorithm-unknown 响亮拒收', () => {
    const envelope = record();
    // 模拟旧版生产器：meta 中 PRNG 版本保持 v1 字面量，不修改信封任何字段，只按旧口径重封外层后原样重放。
    const legacyV1 = wrapEnsoReplay({
      meta: { ...envelope.meta, prngAlgorithmVersion: 'january-mulberry32-v1' },
      clock: envelope.clock,
      seed: envelope.seed,
      payload: envelope.payload,
    });
    const frozenOldBytes = JSON.parse(JSON.stringify(legacyV1)) as EnsoReplay;
    expectCode(() => newEngine().replay(frozenOldBytes), 'prng-algorithm-unknown');
  });

  it('重封后 clock / seed 不自洽 → corrupt 拒绝', () => {
    const envelope = record();
    expectCode(() => newEngine().replay(withClock(envelope, { model: 'runtime-tick', mapping: { kind: 'identical' } })), 'corrupt');
    expectCode(() => newEngine().replay(withClock(envelope, { model: 'enso-logical', mapping: { kind: 'identical' }, tickRate: 60 })), 'corrupt');
    expectCode(() => newEngine().replay(withSeed(envelope, (envelope.seed as number) + 1)), 'corrupt');
  });

  it('信封三态：legacy / opt-out 可重放；新格式漏写与坏形状被拒', () => {
    const envelope = record();
    const legacy = structuredClone(envelope) as unknown as Record<string, unknown>;
    delete legacy['integrityChecksum'];
    delete legacy['integrity'];
    expect(() => newEngine().replay(legacy as unknown as EnsoReplay)).not.toThrow();

    const opted = wrapEnsoReplay(
      { meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: envelope.payload },
      { optOutReason: 'W-154 测试显式放弃信封校验' },
    );
    expect(validateEnsoReplay(opted)).toBe('opted-out');
    expect(() => newEngine().replay(opted)).not.toThrow();

    const forgot = structuredClone(envelope) as unknown as Record<string, unknown>;
    delete forgot['integrityChecksum'];
    expect(() => newEngine().replay(forgot as unknown as EnsoReplay)).toThrow(ReplayIntegrityShapeError);

    const malformed = { ...envelope, meta: undefined } as unknown as EnsoReplay;
    expect(() => newEngine().replay(malformed)).toThrow(EnsoReplayShapeError);
  });

  it('原始 ReplayData 直接传入 → 按信封形状错误拒绝（无旧兼容入口）', () => {
    const payload = payloadOf(record());
    expect(() => newEngine().replay(payload as unknown as EnsoReplay)).toThrow(EnsoReplayShapeError);
  });

  it('内层被改且外层重封 → 内层 W-143 仍拒（两层独立）', () => {
    const envelope = record();
    const payload = { ...structuredClone(payloadOf(envelope)), injectedField: 1 } as unknown as ReplayData;
    expect(() => newEngine().replay(withPayload(envelope, payload))).toThrow(ReplayIntegrityMismatchError);
  });
});
