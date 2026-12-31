/**
 * W-264 · 阶段十七 HB-02 · November campaign 外层完整性接线。
 * 守住：Nov 既有 snapshot.checksum 保留（不删、不塞进 Dec/Jan shape）、不添 state.time；
 * 外层篡改由 shared 拒；重算外层后 Nov 旧 checksum 仍由引擎本体 validateSnapshot 拒。
 */

import { describe, expect, it } from 'vitest';
import { attachCampaignIntegrity } from '@mildwinter/shared/canonicalize';
import { saveValueCodec } from '@mildwinter/shared/persistence';
import { GameEngine } from '../src/engine/core.js';
import { decodeCampaignSnapshot, encodeCampaignSnapshot } from '../src/persistence.js';
import type { LevelConfig } from '../src/types.js';

function makeLevel(): LevelConfig {
  return {
    id: 'w264',
    name: 'w264',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'g',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

function setup(): GameEngine {
  return new GameEngine({ level: makeLevel(), seed: 7 });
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

describe('W-264 · November campaign 外层完整性（shared）', () => {
  it('正常往返保留既有 snapshot.checksum，不加 state.time；decode 剥离外层键', () => {
    const engine = setup();
    const snapshot = engine.createSnapshot();
    expect(Number.isInteger(snapshot.checksum)).toBe(true);
    expect('state' in snapshot).toBe(false);
    const encoded = encodeCampaignSnapshot(snapshot, saveValueCodec) as Record<string, unknown>;
    expect(Number.isInteger(encoded.integrityChecksum)).toBe(true);
    expect(encoded.integrity).toMatchObject({ formatVersion: 1, algorithm: 'shared-canonicalize-fnv1a', optedOut: false });

    const decoded = decodeCampaignSnapshot(encoded, saveValueCodec);
    expect(decoded).toEqual(snapshot);
    expect(decoded.checksum).toBe(snapshot.checksum);
    expect('state' in decoded).toBe(false);
    expect('integrity' in decoded).toBe(false);
    expect('integrityChecksum' in decoded).toBe(false);

    const target = setup();
    expect(() => target.restoreSnapshot(decoded)).not.toThrow();
  });

  it('篡改 camera（W-260 漏洞）→ 解码前被 shared 外层拒 snapshot-checksum-mismatch', () => {
    const engine = setup();
    const encoded = encodeCampaignSnapshot(engine.createSnapshot(), saveValueCodec) as any;
    encoded.camera.x += 1;
    const error = codeOf(() => decodeCampaignSnapshot(encoded, saveValueCodec));
    expect(error.code).toBe('snapshot-checksum-mismatch');
    expect(error.canonicalCode).toBe('snapshot-checksum-mismatch');
    expect(error.message).toContain('外层完整性');
  });

  it('篡改外层 integrityChecksum / 缺外层完整性 → 均拒', () => {
    const engine = setup();
    const snapshot = engine.createSnapshot();
    const encoded = encodeCampaignSnapshot(snapshot, saveValueCodec) as any;
    encoded.integrityChecksum += 1;
    expect(codeOf(() => decodeCampaignSnapshot(encoded, saveValueCodec)).code).toBe('snapshot-checksum-mismatch');
    expect(codeOf(() => decodeCampaignSnapshot(snapshot, saveValueCodec)).code).toBe('snapshot-invalid');
  });

  it('删掉旧 Nov snapshot.checksum（即使重算外层）→ Nov 本体仍拒 snapshot-checksum-mismatch', () => {
    const engine = setup();
    const tampered = structuredClone(engine.createSnapshot());
    delete (tampered as { checksum?: number }).checksum;
    const decoded = decodeCampaignSnapshot(seal(tampered), saveValueCodec);
    const error = codeOf(() => setup().restoreSnapshot(decoded));
    expect(error.code).toBe('snapshot-checksum-mismatch');
    expect(error.message).toContain('Snapshot checksum mismatch');
  });

  it('篡改旧 snapshot.checksum 并重算外层 → decode 过外层，restoreSnapshot 仍被 Nov 本体拒', () => {
    const engine = setup();
    const tampered = structuredClone(engine.createSnapshot());
    tampered.checksum += 1;
    const decoded = decodeCampaignSnapshot(seal(tampered), saveValueCodec);
    const error = codeOf(() => setup().restoreSnapshot(decoded));
    expect(error.code).toBe('snapshot-checksum-mismatch');
  });

  it('直接 restoreSnapshot 坏 checksum（不走 encode/decode）也被拒', () => {
    const engine = setup();
    const snapshot = engine.createSnapshot();
    const bad = structuredClone(snapshot);
    bad.checksum += 1;
    expect(codeOf(() => setup().restoreSnapshot(bad)).code).toBe('snapshot-checksum-mismatch');
    const missing = structuredClone(snapshot);
    delete (missing as { checksum?: number }).checksum;
    expect(codeOf(() => setup().restoreSnapshot(missing)).code).toBe('snapshot-checksum-mismatch');
  });

  it('既有错误消息兼容：错 version / null 仍报「November 存档快照无效」', () => {
    const engine = setup();
    const encoded = encodeCampaignSnapshot(engine.createSnapshot(), saveValueCodec) as Record<string, unknown>;
    const { version: _version, ...withoutVersion } = encoded;
    expect(codeOf(() => decodeCampaignSnapshot(withoutVersion, saveValueCodec))).toMatchObject({
      code: 'snapshot-invalid',
      message: expect.stringContaining('November 存档快照无效'),
    });
    expect(codeOf(() => decodeCampaignSnapshot({ ...encoded, version: '0.7.0' }, saveValueCodec)).message).toContain('November 存档快照无效');
    expect(codeOf(() => decodeCampaignSnapshot(null, saveValueCodec)).message).toContain('November 存档快照无效');
  });
});