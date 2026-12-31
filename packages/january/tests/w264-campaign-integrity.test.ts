/**
 * W-264 · 阶段十七 HB-02 · January campaign 外层完整性与本体校验分层。
 * 证明：
 *  - encode/decode 往返保持快照形状，decode 剥离外层完整性键；
 *  - 篡改（camera / 外层 checksum）被 shared 外层拒（snapshot-checksum-mismatch）；
 *  - 篡改后重算外层 checksum 仍被引擎本体 validateSnapshot/restoreSnapshot 拒（time / rpg.version）；
 *  - 直接 restoreSnapshot 坏档（不走 encode/decode）也拒；缺外层完整性也拒。
 */

import { describe, expect, it } from 'vitest';
import { attachCampaignIntegrity } from '@mildwinter/shared/canonicalize';
import { saveValueCodec } from '@mildwinter/shared/persistence';
import { createArenaLevel, GameEngine } from '../src/engine/core.js';
import { vec3 } from '../src/types.js';
import { decodeCampaignSnapshot, encodeCampaignSnapshot } from '../src/persistence.js';

function setup(): GameEngine {
  const level = createArenaLevel({
    spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
    triggers: [],
  });
  return new GameEngine(level, { seed: level.seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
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

describe('W-264 · January campaign 外层完整性（shared）', () => {
  it('正常往返：外层两字段随编码附上，decode 剥离后与引擎快照深相等且可 restore', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt * 2);
    const snapshot = engine.getSnapshot();
    const encoded = encodeCampaignSnapshot(snapshot, saveValueCodec) as Record<string, unknown>;
    expect(Number.isInteger(encoded.integrityChecksum)).toBe(true);
    expect(encoded.integrity).toMatchObject({ formatVersion: 1, algorithm: 'shared-canonicalize-fnv1a', optedOut: false });
    expect('integrity' in snapshot).toBe(false);

    const decoded = decodeCampaignSnapshot(encoded, saveValueCodec);
    expect(decoded).toEqual(snapshot);
    expect('integrity' in (decoded as object)).toBe(false);
    expect('integrityChecksum' in (decoded as object)).toBe(false);

    const target = setup();
    expect(() => target.restoreSnapshot(decoded)).not.toThrow();
    expect(target.state.time).toBe(snapshot.state.time);
  });

  it('篡改 camera 字段（不改外层 checksum）→ 解码前被 shared 外层拒 snapshot-checksum-mismatch', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const encoded = encodeCampaignSnapshot(engine.getSnapshot(), saveValueCodec) as any;
    encoded.state.camera.position.x += 1;
    const error = codeOf(() => decodeCampaignSnapshot(encoded, saveValueCodec));
    expect(error.code).toBe('snapshot-checksum-mismatch');
    expect(error.canonicalCode).toBe('snapshot-checksum-mismatch');
    expect(error.message).toContain('外层完整性');
  });

  it('篡改外层 integrityChecksum → 同样 snapshot-checksum-mismatch', () => {
    const engine = setup();
    const encoded = encodeCampaignSnapshot(engine.getSnapshot(), saveValueCodec) as any;
    encoded.integrityChecksum += 1;
    expect(codeOf(() => decodeCampaignSnapshot(encoded, saveValueCodec)).code).toBe('snapshot-checksum-mismatch');
  });

  it('缺外层完整性（直接喂裸快照）→ snapshot-invalid，不接受 legacy 绕过', () => {
    const engine = setup();
    const snapshot = engine.getSnapshot();
    const error = codeOf(() => decodeCampaignSnapshot(snapshot, saveValueCodec));
    expect(error.code).toBe('snapshot-invalid');
    expect(error.canonicalCode).toBe('snapshot-invalid');
  });

  it('篡改 state.time=123 并重算外层 checksum：decode 过外层，restoreSnapshot 仍被本体拒', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const tampered = structuredClone(engine.getSnapshot());
    tampered.state.time = 123;
    const decoded = decodeCampaignSnapshot(seal(tampered), saveValueCodec);
    const error = codeOf(() => setup().restoreSnapshot(decoded));
    expect(error.code).toBe('snapshot-invalid');
    expect(error.message).toContain('Snapshot time is invalid');
  });

  it("篡改 snapshot.rpg.version='999.0.0' 并重算外层 checksum：decode 过外层，restoreSnapshot 仍被本体拒", () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const tampered = structuredClone(engine.getSnapshot());
    (tampered.rpg as { version: string }).version = '999.0.0';
    const decoded = decodeCampaignSnapshot(seal(tampered), saveValueCodec);
    const error = codeOf(() => setup().restoreSnapshot(decoded));
    expect(error.code).toBe('snapshot-invalid');
    expect(error.message).toContain('Snapshot RPG version is invalid');
  });

  it('直接 restoreSnapshot 坏档（不走 encode/decode）也被本体拒', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const badTime = structuredClone(engine.getSnapshot());
    badTime.state.time = 123;
    expect(codeOf(() => setup().restoreSnapshot(badTime)).code).toBe('snapshot-invalid');
    const badRpg = structuredClone(engine.getSnapshot());
    (badRpg.rpg as { version: string }).version = '999.0.0';
    expect(codeOf(() => setup().restoreSnapshot(badRpg)).code).toBe('snapshot-invalid');
  });

  it('既有错误消息兼容：错 version / null 仍报「January 存档快照无效」', () => {
    const engine = setup();
    const encoded = encodeCampaignSnapshot(engine.getSnapshot(), saveValueCodec) as Record<string, unknown>;
    const { version: _version, ...withoutVersion } = encoded;
    expect(codeOf(() => decodeCampaignSnapshot(withoutVersion, saveValueCodec))).toMatchObject({
      code: 'snapshot-invalid',
      message: expect.stringContaining('January 存档快照无效'),
    });
    expect(codeOf(() => decodeCampaignSnapshot({ ...encoded, version: '0.4.0' }, saveValueCodec)).message).toContain('January 存档快照无效');
    expect(codeOf(() => decodeCampaignSnapshot(null, saveValueCodec)).message).toContain('January 存档快照无效');
  });
});