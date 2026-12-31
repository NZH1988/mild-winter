/**
 * W-264 · 阶段十七 HB-02 · December campaign 外层完整性接线。
 * 证明：正常往返/形状不变；camera 篡改由 shared 外层拒；
 * 篡改后重算外层仍由 Dec 既有本体校验拒（不被外层 short-circuit）。
 */

import { describe, expect, it } from 'vitest';
import { attachCampaignIntegrity } from '@mildwinter/shared/canonicalize';
import { saveValueCodec } from '@mildwinter/shared/persistence';
import { GameEngine } from '../src/engine/core.js';
import { decodeCampaignSnapshot, encodeCampaignSnapshot } from '../src/persistence.js';
import { testLevel } from './fixtures.js';

function setup(): GameEngine {
  return new GameEngine(testLevel(), 7);
}

function codeOf(fn: () => unknown): { code?: string; canonicalCode?: string; message?: string } {
  try {
    fn();
  } catch (error) {
    return error as { code?: string; canonicalCode?: string; message?: string };
  }
  throw new Error('预期抛错但未抛');
}

function seal(snapshot: unknown): unknown {
  return attachCampaignIntegrity(saveValueCodec.encode(snapshot) as object);
}

describe('W-264 · December campaign 外层完整性（shared）', () => {
  it('正常往返：外层两字段随编码附上，decode 剥离后与引擎快照深相等且可 restore', () => {
    const engine = setup();
    engine.step();
    const snapshot = engine.createSnapshot();
    const encoded = encodeCampaignSnapshot(snapshot) as Record<string, unknown>;
    expect(Number.isInteger(encoded.integrityChecksum)).toBe(true);
    expect(encoded.integrity).toMatchObject({ formatVersion: 1, algorithm: 'shared-canonicalize-fnv1a', optedOut: false });
    expect('integrity' in snapshot).toBe(false);

    const decoded = decodeCampaignSnapshot(encoded);
    expect(decoded).toEqual(snapshot);
    expect('integrity' in (decoded as object)).toBe(false);
    expect('integrityChecksum' in (decoded as object)).toBe(false);

    const target = setup();
    expect(() => target.restoreSnapshot(decoded)).not.toThrow();
    expect(target.computeChecksum()).toBe(engine.computeChecksum());
  });

  it('篡改 camera 字段（W-260 漏洞）→ 解码前被 shared 外层拒 snapshot-checksum-mismatch', () => {
    const engine = setup();
    engine.step();
    const encoded = encodeCampaignSnapshot(engine.createSnapshot()) as any;
    encoded.state.camera.x += 1;
    const error = codeOf(() => decodeCampaignSnapshot(encoded));
    expect(error.code).toBe('snapshot-checksum-mismatch');
    expect(error.canonicalCode).toBe('snapshot-checksum-mismatch');
    expect(error.message).toContain('外层完整性');
  });

  it('篡改外层 integrityChecksum / 缺外层完整性 → 均拒', () => {
    const engine = setup();
    engine.step();
    const snapshot = engine.createSnapshot();
    const encoded = encodeCampaignSnapshot(snapshot) as any;
    encoded.integrityChecksum += 1;
    expect(codeOf(() => decodeCampaignSnapshot(encoded)).code).toBe('snapshot-checksum-mismatch');
    expect(codeOf(() => decodeCampaignSnapshot(snapshot)).code).toBe('snapshot-invalid');
  });

  it('篡改 state.time=123 并重算外层 checksum：decode 过外层，restoreSnapshot 仍被 Dec 本体拒', () => {
    const engine = setup();
    engine.step();
    const tampered = structuredClone(engine.createSnapshot());
    tampered.state.time = 123;
    const decoded = decodeCampaignSnapshot(seal(tampered));
    const error = codeOf(() => setup().restoreSnapshot(decoded));
    expect(error.message).toContain('Snapshot runtime state is invalid');
  });

  it('既有错误消息兼容：错 version / null 仍报「December 存档快照无效」', () => {
    const engine = setup();
    const encoded = encodeCampaignSnapshot(engine.createSnapshot()) as Record<string, unknown>;
    const { version: _version, ...withoutVersion } = encoded;
    expect(codeOf(() => decodeCampaignSnapshot(withoutVersion))).toMatchObject({
      code: 'snapshot-invalid',
      message: expect.stringContaining('December 存档快照无效'),
    });
    expect(codeOf(() => decodeCampaignSnapshot({ ...encoded, version: '0.7.0' })).message).toContain('December 存档快照无效');
    expect(codeOf(() => decodeCampaignSnapshot(null)).message).toContain('December 存档快照无效');
  });
});