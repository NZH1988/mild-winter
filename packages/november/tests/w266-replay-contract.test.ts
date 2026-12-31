/**
 * W-266 · 阶段十七 HB-03：November 回放契约统一（返回值 / 适用性 / 公共码）
 *
 * 覆盖：
 *   1. `replay()` 返回本次重演的信封（EnsoReplay），可再次作为回放输入，状态/checksum 正确；
 *      忽略返回值的旧调用兼容；
 *   2. 适用性 `version + levelId + seed`：version 旧码 `replay-version-unsupported` 保留；
 *      levelId 旧裸 Error（message『回放关卡不匹配』原样）补公共码 `replay-level-or-seed-mismatch`；
 *      新增 seed 校验（message『回放种子不匹配』）同码；失败不改运行态；
 *   3. replay 路径内裸 Error 补公共 code（message 原文不动），旧 coded error 保留旧码。
 */

import { describe, expect, it } from 'vitest';
import { wrapEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { canonicalEngineErrorCode, errorCodeFamily } from '@mildwinter/shared/errors';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import type { InputFrame, LevelConfig } from '../src/types';
import { payloadOf } from './envelope-helpers.js';

function makeLevel(): LevelConfig {
  return {
    id: 'w266-replay', name: 'W266 Replay', width: 2000, height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'p', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground', aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1, music: 'bgm-w266',
  };
}

function input(frame: number): InputFrame {
  return { frame, buttons: {} as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function newEngine(seed: number): GameEngine {
  const engine = new GameEngine({ level: makeLevel(), seed });
  for (const entity of engine.state.entities.values()) {
    if (entity.type === 'enemy') delete entity.ai;
  }
  return engine;
}

function record(seed = 42): EnsoReplay {
  const engine = newEngine(seed);
  engine.startReplayRecording();
  engine.injectInput(input(0));
  engine.update(PHYSICS_DT);
  return engine.stopRecording();
}

function rewrap(envelope: EnsoReplay, patch: Record<string, unknown>): EnsoReplay {
  const payload = { ...structuredClone(payloadOf(envelope) as unknown as Record<string, unknown>), ...patch };
  return wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: payload as never });
}

function catchError(fn: () => unknown): unknown {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  return caught;
}

describe('W-266 · November 回放契约统一', () => {
  it('replay() 返回本次重演的信封，可再次作为回放输入；忽略返回值旧调用兼容', () => {
    const envelope = record();
    const finalChecksum = payloadOf(envelope).finalChecksum;
    const restored = newEngine(42);
    const returned = restored.replay(envelope);
    expect(returned).toBe(envelope);
    expect(restored.computeChecksum()).toBe(finalChecksum);
    expect(() => restored.replay(returned)).not.toThrow();
    expect(restored.computeChecksum()).toBe(finalChecksum);
    const legacy = newEngine(42);
    expect(() => { legacy.replay(envelope); }).not.toThrow();
    expect(legacy.computeChecksum()).toBe(finalChecksum);
  });

  it('适用性 version + levelId + seed：错 version 旧码保留；错 levelId / 错 seed 均拒并带公共码 replay-level-or-seed-mismatch', () => {
    const envelope = record();
    // 错 version：旧码 replay-version-unsupported 原样保留
    const versionEngine = newEngine(42);
    const versionBefore = versionEngine.computeChecksum();
    const versionErr = catchError(() => versionEngine.replay(rewrap(envelope, { version: '0.0.0' })));
    expect((versionErr as { code?: string }).code).toBe('replay-version-unsupported');
    expect((versionErr as { message: string }).message).toContain('不支持的回放版本');
    expect(canonicalEngineErrorCode(versionErr)).toBe('replay-version-unsupported');
    expect(errorCodeFamily(versionErr)).toBe('replay');
    expect(versionEngine.computeChecksum()).toBe(versionBefore);

    // 错 levelId：旧裸 Error message 原文不动，补公共码
    const levelEngine = newEngine(42);
    const levelBefore = levelEngine.computeChecksum();
    const levelErr = catchError(() => levelEngine.replay(rewrap(envelope, { levelId: 'w266-other-level' })));
    expect(levelErr).toBeInstanceOf(Error);
    expect((levelErr as { code?: string }).code).toBe('replay-level-or-seed-mismatch');
    expect((levelErr as Error).message).toBe('回放关卡不匹配');
    expect((levelErr as { canonicalCode?: string }).canonicalCode).toBe('replay-level-or-seed-mismatch');
    expect(canonicalEngineErrorCode(levelErr)).toBe('replay-level-or-seed-mismatch');
    expect(errorCodeFamily(levelErr)).toBe('replay');
    expect(levelEngine.computeChecksum()).toBe(levelBefore);

    // 错 seed：新增校验，信封与 payload 自洽但引擎种子不同 → 拒
    const seedEngine = newEngine(43);
    const seedBefore = seedEngine.computeChecksum();
    const seedErr = catchError(() => seedEngine.replay(envelope));
    expect(seedErr).toBeInstanceOf(Error);
    expect((seedErr as { code?: string }).code).toBe('replay-level-or-seed-mismatch');
    expect((seedErr as Error).message).toBe('回放种子不匹配');
    expect((seedErr as { canonicalCode?: string }).canonicalCode).toBe('replay-level-or-seed-mismatch');
    expect(errorCodeFamily(seedErr)).toBe('replay');
    expect(seedEngine.computeChecksum()).toBe(seedBefore);
  });

  it('replay 路径裸 Error 补公共 code（message 原文不变）；旧 coded error 旧码保留、canonical 可查', () => {
    const envelope = record();
    const data = payloadOf(envelope);
    // 裸 Error：初始校验失败 → replay-checksum-mismatch
    const badInitial = rewrap(envelope, { checksums: [data.checksums[0]! + 1, ...data.checksums.slice(1)] });
    const initialErr = catchError(() => newEngine(42).replay(badInitial));
    expect((initialErr as { code?: string }).code).toBe('replay-checksum-mismatch');
    expect((initialErr as Error).message).toBe(`回放初始校验失败: ${data.checksums[0]! + 1}`);
    expect(canonicalEngineErrorCode(initialErr)).toBe('replay-checksum-mismatch');

    // 旧 coded error：旧码保留，canonical 归类
    const badAcc = rewrap(envelope, { accumulator: Infinity });
    const accErr = catchError(() => newEngine(42).replay(badAcc));
    expect((accErr as { code?: string }).code).toBe('replay-accumulator-invalid');
    expect(canonicalEngineErrorCode(accErr)).toBe('replay-accumulator-invalid');
    expect(errorCodeFamily(accErr)).toBe('replay');
    // 旧 Nov 专属码（ai 输入计数）仍保留旧码，canonical 归到 replay-sequence-mismatch
    expect(canonicalEngineErrorCode('replay-ai-input-count-mismatch')).toBe('replay-sequence-mismatch');
  });
});
