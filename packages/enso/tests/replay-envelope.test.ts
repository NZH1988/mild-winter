/**
 * ENSO 回放信封（W-153）测试。
 *
 * 覆盖：默认写整封完整性 / 显式 opt-out / 三态（有则校、无则跳）/
 * 篡改 payload、meta.providerId、seed、clock 必拒 / 内层 W-143 字段原样保留 /
 * 承诺边界（起始状态真实性不在承诺内）/ enso→shared 单向（只引 canonicalize 纯模块）。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  EnsoReplayShapeError,
  validateEnsoReplay,
  unwrapEnsoReplay,
  wrapEnsoReplay,
  type EnsoReplay,
  type EnsoReplayFrame,
} from '../src/index.js';
import {
  REPLAY_INTEGRITY_ALGORITHM,
  REPLAY_INTEGRITY_FORMAT_VERSION,
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  computeReplayIntegrity,
} from '@mildwinter/shared/canonicalize';

function sampleFrame(overrides: Partial<EnsoReplayFrame> = {}): EnsoReplayFrame {
  return {
    meta: {
      replayFormatVersion: 1,
      ensoVersion: '1.0',
      prngAlgorithmVersion: 'v1',
      providerId: 'november-engine',
    },
    clock: { model: 'runtime-tick', tickRate: 60, mapping: { kind: 'identical' } },
    seed: 42,
    payload: {
      // 内层 payload 的 W-143 两字段：原样保留、不搬家
      integrityChecksum: 123456,
      integrity: {
        formatVersion: REPLAY_INTEGRITY_FORMAT_VERSION,
        algorithm: REPLAY_INTEGRITY_ALGORITHM,
        optedOut: false,
      },
      initialSnapshot: { frame: 0 },
      actions: [],
      checks: { finalSnapshotChecksum: 'abc', actionCount: 0 },
    },
    ...overrides,
  };
}

describe('W-153 · EnsoReplay 回放信封', () => {
  it('wrap 默认写 integrityChecksum + integrity（D-028：默认写）', () => {
    const replay = wrapEnsoReplay(sampleFrame());
    expect(typeof replay.integrityChecksum).toBe('number');
    expect(Number.isInteger(replay.integrityChecksum)).toBe(true);
    expect(replay.integrity).toEqual({
      formatVersion: REPLAY_INTEGRITY_FORMAT_VERSION,
      algorithm: REPLAY_INTEGRITY_ALGORITHM,
      optedOut: false,
    });
    expect(validateEnsoReplay(replay)).toBe('verified');
  });

  it('checksum 覆盖整封（meta + clock + seed + payload），与 shared computeReplayIntegrity 同值', () => {
    const replay = wrapEnsoReplay(sampleFrame());
    expect(replay.integrityChecksum).toBe(computeReplayIntegrity(replay));
    // 改 meta.providerId 后按同算法重算 → 值改变，证明 meta 在覆盖范围内（不是只盖 payload）
    const changed = { ...replay, meta: { ...replay.meta, providerId: 'other-engine' } };
    expect(computeReplayIntegrity(changed)).not.toBe(replay.integrityChecksum);
  });

  it.each([
    ['payload', () => ({ payload: { ...(sampleFrame().payload as Record<string, unknown>), tampered: true } })],
    ['meta.providerId', () => ({ meta: { ...sampleFrame().meta, providerId: 'tampered-engine' } })],
    ['seed', () => ({ seed: 43 })],
    ['clock.model', () => ({ clock: { ...sampleFrame().clock, model: 'enso-logical' as const } })],
  ])('篡改 %s → validate/unwrap 必拒（ReplayIntegrityMismatchError）', (_label, makeChange) => {
    const replay = { ...wrapEnsoReplay(sampleFrame()), ...makeChange() } as EnsoReplay;
    expect(() => validateEnsoReplay(replay)).toThrow(ReplayIntegrityMismatchError);
    expect(() => unwrapEnsoReplay(replay)).toThrow(ReplayIntegrityMismatchError);
  });

  it('显式 opt-out（给理由）→ opted-out；空白理由被拒', () => {
    const replay = wrapEnsoReplay(sampleFrame(), { optOutReason: 'W-153 测试：显式放弃' });
    expect('integrityChecksum' in replay).toBe(false);
    expect(replay.integrity?.optedOut).toBe(true);
    expect(replay.integrity?.optOutReason).toBe('W-153 测试：显式放弃');
    expect(validateEnsoReplay(replay)).toBe('opted-out');

    expect(() => wrapEnsoReplay(sampleFrame(), { optOutReason: '   ' })).toThrow(ReplayIntegrityShapeError);
  });

  it('三态：两键皆无（legacy）→ 跳过校验（有则校、无则跳）', () => {
    const legacy = sampleFrame() as unknown as EnsoReplay;
    expect(validateEnsoReplay(legacy)).toBe('legacy');
  });

  it('内层 payload 的 W-143 两字段原样保留、不搬家、不改值', () => {
    const frame = sampleFrame();
    const replay = wrapEnsoReplay(frame);
    expect(replay.payload).toEqual(frame.payload);
    const inner = replay.payload as Record<string, unknown>;
    expect(inner['integrityChecksum']).toBe(123456);
    expect(inner['integrity']).toEqual((frame.payload as Record<string, unknown>)['integrity']);
  });

  it('unwrap 返回四字段与完整性三态', () => {
    const frame = sampleFrame();
    const replay = wrapEnsoReplay(frame);
    const unwrapped = unwrapEnsoReplay(replay);
    expect(unwrapped.meta).toEqual(frame.meta);
    expect(unwrapped.clock).toEqual(frame.clock);
    expect(unwrapped.seed).toBe(42);
    expect(unwrapped.payload).toEqual(frame.payload);
    expect(unwrapped.integrityStatus).toBe('verified');
  });

  it('形状不合法 → EnsoReplayShapeError（缺字段/类型错/时钟声明非法）', () => {
    const { seed: _seed, ...noSeed } = sampleFrame();
    const { payload: _payload, ...noPayload } = sampleFrame();
    const badCases: unknown[] = [
      null,
      [],
      { ...sampleFrame(), meta: { ...sampleFrame().meta, providerId: '' } },
      { ...sampleFrame(), meta: { ...sampleFrame().meta, replayFormatVersion: '1' } },
      { ...sampleFrame(), clock: { model: 'free-run', mapping: { kind: 'identical' } } },
      { ...sampleFrame(), clock: { model: 'runtime-tick', mapping: { kind: 'offset' } } },
      { ...sampleFrame(), clock: { model: 'runtime-tick', tickRate: 0, mapping: { kind: 'identical' } } },
      noSeed,
      noPayload,
    ];
    for (const bad of badCases) {
      expect(() => validateEnsoReplay(bad)).toThrow(EnsoReplayShapeError);
    }
  });

  it('承诺边界：生成者伪造 initialSnapshot 时信封仍 verified（只保没被改，不保起始状态真实）', () => {
    const forged = sampleFrame({
      payload: { initialSnapshot: { hp: 999999 }, actions: [], checks: { finalSnapshotChecksum: '', actionCount: 0 } },
    });
    const replay = wrapEnsoReplay(forged);
    // 信封是被动防篡改：它只能证明「打包后没被改过」，不能证明「起始状态当时真实」或「生成者没撒谎」。
    // 这是 W-144 / D-028 明确的强承诺方向，不在信封能力内。
    expect(validateEnsoReplay(replay)).toBe('verified');
  });

  it('enso→shared 单向：replay.ts 只引 shared/canonicalize 纯模块；shared 无 import enso', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const ensoRoot = resolve(here, '..');
    const replaySrc = readFileSync(join(ensoRoot, 'src', 'replay.ts'), 'utf8');
    expect(replaySrc).toContain("from '@mildwinter/shared/canonicalize'");
    expect(replaySrc).not.toMatch(/from ['"]@mildwinter\/(november|december|january|runtime)/);

    const sharedSrcRoot = resolve(ensoRoot, '..', 'shared', 'src');
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const p = join(dir, entry.name);
      return entry.isDirectory() ? walk(p) : [p];
    });
    for (const file of walk(sharedSrcRoot)) {
      const source = readFileSync(file, 'utf8');
      expect(source, `${file} 不得反向 import enso`).not.toMatch(/@mildwinter\/enso|from ['"].*enso(?:\/index)?(?:\.js)?['"]/);
    }
  });
});
