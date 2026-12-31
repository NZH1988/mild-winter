/**
 * W-154 · November 顶层 stopRecording / exportReplay / replay 接 EnsoReplay 信封。
 *
 * 覆盖：产出信封（meta/clock/seed/payload + 内层两字段）、exportReplay 同口径、
 * provider 同源、往返、外层篡改、重封后的 meta/clock/seed 拒绝、三态、raw ReplayData 拒绝、
 * 两层独立、EnsoProvider 五方法不变。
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
import { GameEngine } from '../src/engine/core.js';
import { createNovemberEnsoProvider } from '../src/enso/index.js';
import { NOV_ENGINE_VERSION } from '../src/types.js';
import type { LevelConfig, ReplayData } from '../src/types.js';
import { payloadOf, withClock, withMeta, withPayload, withSeed } from './envelope-helpers.js';

const DT = 1 / 60;

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function makeLevel(): LevelConfig {
  return {
    id: 'w154',
    name: 'w154',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 200, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 1200, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

function idle(frame: number): any {
  const buttons: Record<string, unknown> = {};
  for (const name of ['left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload', 'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu']) {
    buttons[name] = { pressed: false, released: false, held: false, heldFrames: 0 };
  }
  return { frame, buttons, stick: { x: 0, y: 0 } };
}

function newEngine(): GameEngine {
  return new GameEngine({ level: makeLevel(), seed: 7 });
}

function newProvider() {
  return createNovemberEnsoProvider(newEngine());
}

/** 真走录制路径产出信封。 */
function record(): EnsoReplay {
  const engine = newEngine();
  engine.startReplayRecording();
  for (let i = 0; i < 3; i += 1) {
    engine.injectInput(idle(engine.state.frame));
    engine.update(DT);
  }
  return engine.stopRecording();
}

describe('W-154 · November stopRecording / exportReplay / replay 接 EnsoReplay 信封', () => {
  it('stopRecording 产出合法信封：meta / clock / seed / payload 与内层两字段', () => {
    const envelope = record();
    expect(validateEnsoReplay(envelope)).toBe('verified');
    expect(envelope.meta).toEqual({
      replayFormatVersion: 1,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: 'november-mulberry32-lemitre-v2',
      providerId: 'november',
    });
    expect(envelope.meta.providerId).toBe(newProvider().describe().id);
    expect(envelope.meta.ensoVersion).toBe(newProvider().describe().ensoVersion);
    expect(envelope.clock).toEqual({ model: 'enso-logical', mapping: { kind: 'identical' } });

    const payload = payloadOf(envelope);
    expect(envelope.seed).toBe(payload.seed);
    expect(payload.version).toBe(NOV_ENGINE_VERSION);
    expect(payload.inputs).toHaveLength(3);
    expect(payload.integrityChecksum).toBe(computeReplayIntegrity(payload));
    expect(verifyReplayIntegrity(payload)).toBe('verified');
  });

  it('exportReplay() 也返回 EnsoReplay（不留原始 ReplayData 公共出口）', () => {
    const engine = newEngine();
    engine.startReplayRecording();
    engine.injectInput(idle(0));
    engine.update(DT);
    const envelope = engine.exportReplay();
    expect(validateEnsoReplay(envelope)).toBe('verified');
    expect(verifyReplayIntegrity(payloadOf(envelope))).toBe('verified');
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
    engine.startReplayRecording();
    engine.injectInput(idle(engine.state.frame));
    engine.update(DT);
    engine.injectInput(idle(engine.state.frame));
    engine.update(DT);
    const envelope = engine.stopRecording();

    const restored = newEngine();
    expect(() => restored.replay(envelope)).not.toThrow();
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
  });

  it('外层被改且未重封（payload / meta.providerId / seed / clock / 未知顶层键）→ 整封完整性拒绝', () => {
    const envelope = record();
    const payload = payloadOf(envelope);
    expect(() => newEngine().replay({ ...envelope, payload: { ...structuredClone(payload), injectedField: 1 } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, meta: { ...envelope.meta, providerId: 'january' } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, seed: (envelope.seed as number) + 1 })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, clock: { ...envelope.clock, model: 'runtime-tick' as const } })).toThrow(ReplayIntegrityMismatchError);
    expect(() => newEngine().replay({ ...envelope, injectedField: 1 } as unknown as EnsoReplay)).toThrow(ReplayIntegrityMismatchError);
  });

  it('重封后 meta 不符 → 对应错误码拒绝', () => {
    const envelope = record();
    expectCode(() => newEngine().replay(withMeta(envelope, { providerId: 'january' })), 'provider-mismatch');
    expectCode(() => newEngine().replay(withMeta(envelope, { ensoVersion: '9.9' })), 'enso-version-unsupported');
    expectCode(() => newEngine().replay(withMeta(envelope, { replayFormatVersion: 2 })), 'format-unsupported');
    expectCode(() => newEngine().replay(withMeta(envelope, { prngAlgorithmVersion: 'unknown-mulberry32-v0' })), 'prng-algorithm-unknown');
  });

  it('W-258：旧 v1 信封字节不改，重放仍被 prng-algorithm-unknown 响亮拒收', () => {
    const envelope = record();
    // 模拟旧版生产器：meta 中 PRNG 版本保持 v1 字面量，不修改信封任何字段，只按旧口径重封外层后原样重放。
    const legacyV1 = wrapEnsoReplay({
      meta: { ...envelope.meta, prngAlgorithmVersion: 'november-mulberry32-v1' },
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
