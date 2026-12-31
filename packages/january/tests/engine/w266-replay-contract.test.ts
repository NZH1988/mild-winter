/**
 * W-266 · 阶段十七 HB-03：January 回放契约统一（返回值 / 适用性 / 公共码）
 *
 * 覆盖：
 *   1. `replay()` 保留现语义：返回重封的新信封（EnsoReplay），可再次作为回放输入，状态/checksum 正确；
 *   2. 适用性 `version + levelId + seed`（原只校 version）：新增 levelId / seed 校验，
 *      message『回放关卡不匹配』/『回放种子不匹配』+ 公共码 `replay-level-or-seed-mismatch`；
 *      version 旧码 `replay-version-unsupported` 保留；失败不改运行态；
 *   3. replay 路径裸 Error（原无 code）补公共 code，message 原文不动、抛出时机不变。
 */

import { describe, expect, it } from 'vitest';
import { wrapEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { canonicalEngineErrorCode, errorCodeFamily } from '@mildwinter/shared/errors';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { checksum } from '../../src/prng.js';
import { emptyInput, vec3 } from '../../src/types.js';
import { payloadOf } from '../envelope-helpers.js';

function createEngine(seed = 42): GameEngine {
  return new GameEngine(createArenaLevel({
    spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
  }), { seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

function record(seed = 42): EnsoReplay {
  const engine = createEngine(seed);
  engine.startRecording();
  engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
  engine.step({ ...emptyInput(), jump: true });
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

describe('W-266 · January 回放契约统一', () => {
  it('replay() 保留现语义：返回重封的新信封，可再次作为回放输入，状态/checksum 正确', () => {
    const original = createEngine(42);
    original.startRecording();
    original.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    original.step({ ...emptyInput(), jump: true });
    const envelope = original.stopRecording();
    const final = checksum(original.state);

    const restored = createEngine(42);
    const returned = restored.replay(envelope);
    expect(returned).not.toBe(envelope);
    expect(checksum(restored.state)).toBe(final);
    expect(payloadOf(returned).finalChecksum).toBe(final);
    expect(payloadOf(returned).levelId).toBe(payloadOf(envelope).levelId);
    expect(payloadOf(returned).seed).toBe(payloadOf(envelope).seed);
    // 返回值可再次作为回放输入（旧调用语义保留）
    expect(() => restored.replay(returned)).not.toThrow();
    expect(checksum(restored.state)).toBe(final);
    // 忽略返回值的旧调用兼容
    const legacy = createEngine(42);
    expect(() => { legacy.replay(envelope); }).not.toThrow();
    expect(checksum(legacy.state)).toBe(final);
  });

  it('适用性 version + levelId + seed：错 version / 错 levelId / 错 seed 均拒且公共归类可查、状态不变', () => {
    const envelope = record();

    // 错 version：旧码 replay-version-unsupported 保留
    const versionEngine = createEngine(42);
    const versionBefore = checksum(versionEngine.state);
    const versionErr = catchError(() => versionEngine.replay(rewrap(envelope, { version: '0.0.0' })));
    expect((versionErr as { code?: string }).code).toBe('replay-version-unsupported');
    expect(canonicalEngineErrorCode(versionErr)).toBe('replay-version-unsupported');
    expect(errorCodeFamily(versionErr)).toBe('replay');
    expect(checksum(versionEngine.state)).toBe(versionBefore);

    // 错 levelId（新增校验）
    const levelEngine = createEngine(42);
    const levelBefore = checksum(levelEngine.state);
    const levelErr = catchError(() => levelEngine.replay(rewrap(envelope, { levelId: 999 })));
    expect(levelErr).toBeInstanceOf(Error);
    expect((levelErr as { code?: string }).code).toBe('replay-level-or-seed-mismatch');
    expect((levelErr as { canonicalCode?: string }).canonicalCode).toBe('replay-level-or-seed-mismatch');
    expect((levelErr as Error).message).toBe('回放关卡不匹配');
    expect(canonicalEngineErrorCode(levelErr)).toBe('replay-level-or-seed-mismatch');
    expect(errorCodeFamily(levelErr)).toBe('replay');
    expect(checksum(levelEngine.state)).toBe(levelBefore);

    // 错 seed（新增校验）：信封与 payload 自洽，但引擎种子不同
    const seedEngine = createEngine(43);
    const seedBefore = checksum(seedEngine.state);
    const seedErr = catchError(() => seedEngine.replay(envelope));
    expect(seedErr).toBeInstanceOf(Error);
    expect((seedErr as { code?: string }).code).toBe('replay-level-or-seed-mismatch');
    expect((seedErr as { canonicalCode?: string }).canonicalCode).toBe('replay-level-or-seed-mismatch');
    expect((seedErr as Error).message).toBe('回放种子不匹配');
    expect(errorCodeFamily(seedErr)).toBe('replay');
    expect(checksum(seedEngine.state)).toBe(seedBefore);
  });

  it('replay 路径裸 Error 补公共 code（message 原文不变、抛出时机不变）', () => {
    const envelope = record();
    const data = payloadOf(envelope);

    // 裸 Error：输入被篡改 → 'Replay input checksum mismatch' + replay-checksum-mismatch
    const tampered = structuredClone(data);
    tampered.inputs[0]!.move.x = -1;
    const tamperErr = catchError(() => createEngine(42).replay(wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: tampered })));
    expect((tamperErr as { code?: string }).code).toBe('replay-checksum-mismatch');
    expect((tamperErr as Error).message).toBe('Replay input checksum mismatch');
    expect(canonicalEngineErrorCode(tamperErr)).toBe('replay-checksum-mismatch');
    expect(errorCodeFamily(tamperErr)).toBe('replay');

    // 裸 Error：缺 finalAigameResetBaseline → replay-invalid
    const missingBaseline = structuredClone(data) as unknown as Record<string, unknown>;
    delete missingBaseline['finalAigameResetBaseline'];
    const baselineErr = catchError(() => createEngine(42).replay(wrapEnsoReplay({
      meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: missingBaseline as never,
    })));
    expect((baselineErr as { code?: string }).code).toBe('replay-invalid');
    expect((baselineErr as Error).message).toBe('Replay AI reset baseline is missing');
    expect(canonicalEngineErrorCode(baselineErr)).toBe('replay-invalid');
    expect(errorCodeFamily(baselineErr)).toBe('replay');
  });
});
