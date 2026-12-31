/**
 * W-266 · 阶段十七 HB-03：December 回放契约统一（返回值 / 适用性 / 公共码）
 *
 * 覆盖：
 *   1. `replay()` 返回本次重演的信封（EnsoReplay），可再次作为回放输入，状态/checksum 正确；
 *      忽略返回值的旧调用兼容；
 *   2. 适用性 `version + levelId + seed` 复核（Dec 原有三者，旧码 `replay-version-level-or-seed-mismatch` 保留，
 *      canonical 归类 `replay-level-or-seed-mismatch`），失败不改运行态；
 *   3. replay 路径内裸 Error 补公共 code（message 原文不动，抛出时机不变），旧 coded error 保留旧 code。
 */

import { describe, expect, it } from 'vitest';
import { wrapEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { canonicalEngineErrorCode, errorCodeFamily } from '@mildwinter/shared/errors';
import { GameEngine } from '../../src/engine/core.js';
import { input, testLevel } from '../fixtures.js';
import { payloadOf } from '../envelope-helpers.js';

function record(seed = 42): EnsoReplay {
  const engine = new GameEngine(testLevel(), seed);
  engine.startReplayRecording();
  engine.step(input());
  engine.step(input({ move: { x: 1, y: 0 } }));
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

describe('W-266 · December 回放契约统一', () => {
  it('replay() 返回本次重演的信封，可再次作为回放输入；忽略返回值旧调用兼容', () => {
    const envelope = record();
    const finalChecksum = payloadOf(envelope).finalChecksum;
    const restored = new GameEngine(testLevel(), 42);
    const returned = restored.replay(envelope);
    expect(returned).toBe(envelope);
    expect(restored.computeChecksum()).toBe(finalChecksum);
    // 返回值可再次作为回放输入（同一引擎再次重演仍成立）
    expect(() => restored.replay(returned)).not.toThrow();
    expect(restored.computeChecksum()).toBe(finalChecksum);
    // 忽略返回值的旧调用（void 时代写法）可编译且行为不变
    const legacy = new GameEngine(testLevel(), 42);
    expect(() => { legacy.replay(envelope); }).not.toThrow();
    expect(legacy.computeChecksum()).toBe(finalChecksum);
  });

  it('适用性 version + levelId + seed：任一不符均拒，旧码保留且 canonical 归类为 replay-level-or-seed-mismatch', () => {
    const envelope = record();
    const cases: Array<{ label: string; seed: number; env: EnsoReplay }> = [
      { label: 'version', seed: 42, env: rewrap(envelope, { version: '0.0.1' }) },
      { label: 'levelId', seed: 42, env: rewrap(envelope, { levelId: 999 }) },
      { label: 'seed', seed: 43, env: envelope },
    ];
    for (const item of cases) {
      const engine = new GameEngine(testLevel(), item.seed);
      const before = engine.computeChecksum();
      const caught = catchError(() => engine.replay(item.env));
      expect(caught, item.label).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code, item.label).toBe('replay-version-level-or-seed-mismatch');
      expect((caught as { message: string }).message, item.label).toBe('回放版本、关卡或种子不匹配');
      expect(canonicalEngineErrorCode(caught), item.label).toBe('replay-level-or-seed-mismatch');
      expect(errorCodeFamily(caught), item.label).toBe('replay');
      expect(engine.computeChecksum(), item.label).toBe(before);
    }
  });

  it('replay 路径裸 Error 补公共 code（message 原文不变）；旧 coded error 旧码保留', () => {
    const envelope = record();
    // 裸 Error：缺 finalAigameResetBaseline → replay-invalid，message 原文不动
    const missingBaseline = structuredClone(payloadOf(envelope) as unknown as Record<string, unknown>);
    delete missingBaseline['finalAigameResetBaseline'];
    const baselineEnv = wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: missingBaseline as never });
    const caughtBaseline = catchError(() => new GameEngine(testLevel(), 42).replay(baselineEnv));
    expect(caughtBaseline).toBeInstanceOf(Error);
    expect((caughtBaseline as { code?: string }).code).toBe('replay-invalid');
    expect((caughtBaseline as Error).message).toBe('回放 AI 重置基线缺失');
    expect(canonicalEngineErrorCode(caughtBaseline)).toBe('replay-invalid');
    expect(errorCodeFamily(caughtBaseline)).toBe('replay');

    // 裸 Error：初始校验失败 → replay-checksum-mismatch，message 原文不动
    const data = payloadOf(envelope);
    const badInitial = rewrap(envelope, { checksums: [data.checksums[0]! + 1, ...data.checksums.slice(1)] });
    const caughtInitial = catchError(() => new GameEngine(testLevel(), 42).replay(badInitial));
    expect((caughtInitial as { code?: string }).code).toBe('replay-checksum-mismatch');
    expect((caughtInitial as Error).message).toBe('回放初始校验失败');

    // 旧 coded error 旧码保留，canonical 可查
    const badAcc = rewrap(envelope, { accumulators: [Infinity, ...data.accumulators.slice(1)] });
    const caughtAcc = catchError(() => new GameEngine(testLevel(), 42).replay(badAcc));
    expect((caughtAcc as { code?: string }).code).toBe('replay-accumulator-invalid');
    expect(canonicalEngineErrorCode(caughtAcc)).toBe('replay-accumulator-invalid');
    expect(errorCodeFamily(caughtAcc)).toBe('replay');
  });
});
