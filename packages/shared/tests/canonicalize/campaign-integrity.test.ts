/**
 * W-264 · 阶段十七 HB-02 · shared Campaign 快照/信封外层完整性单测。
 * 口径：必填、不可 opt-out；形态缺失/不合法 → snapshot-invalid；
 * 版本/算法不认识 → format-unsupported；篡改 → snapshot-checksum-mismatch。
 */

import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_INTEGRITY_ALGORITHM,
  CAMPAIGN_INTEGRITY_FORMAT_VERSION,
  attachCampaignIntegrity,
  campaignIntegrityPayload,
  computeCampaignIntegrity,
  stripCampaignIntegrity,
  verifyCampaignIntegrity,
} from '../../src/canonicalize/index.js';

function baseSnapshot(): Record<string, unknown> {
  return {
    version: '0.0.0-test',
    state: {
      frame: 3,
      time: 0.05,
      camera: { position: { x: 1, y: 2, z: 3 }, fov: 60 },
      entities: [{ id: 1, hp: 10 }],
    },
    rpg: { version: '1.0.0', state: { level: 1 } },
  };
}

function codeOf(fn: () => unknown): { code?: string; canonicalCode?: string; message?: string } {
  try {
    fn();
  } catch (error) {
    return error as { code?: string; canonicalCode?: string; message?: string };
  }
  throw new Error('预期抛错但未抛');
}

describe('W-264 · shared campaign 外层完整性', () => {
  it('attach 写出与 replay-integrity 同格式的完整性两字段，verify 返回 verified', () => {
    const attached = attachCampaignIntegrity(baseSnapshot());
    expect(Number.isInteger(attached.integrityChecksum)).toBe(true);
    expect(attached.integrity).toEqual({
      formatVersion: CAMPAIGN_INTEGRITY_FORMAT_VERSION,
      algorithm: CAMPAIGN_INTEGRITY_ALGORITHM,
      optedOut: false,
    });
    expect(CAMPAIGN_INTEGRITY_FORMAT_VERSION).toBe(1);
    expect(CAMPAIGN_INTEGRITY_ALGORITHM).toBe('shared-canonicalize-fnv1a');
    expect(verifyCampaignIntegrity(attached)).toBe('verified');
    expect(computeCampaignIntegrity(attached)).toBe(attached.integrityChecksum);
    // 外层键不进入校验载荷
    expect(Object.keys(campaignIntegrityPayload(attached)).sort()).toEqual(Object.keys(baseSnapshot()).sort());
  });

  it('strip 不改输入、去掉外层键后与原快照深相等', () => {
    const attached = attachCampaignIntegrity(baseSnapshot());
    const stripped = stripCampaignIntegrity(attached);
    expect(stripped).toEqual(baseSnapshot());
    expect('integrityChecksum' in stripped).toBe(false);
    expect('integrity' in stripped).toBe(false);
    expect('integrityChecksum' in attached).toBe(true);
  });

  it('篡改任意字段（含 camera / Nov 式 snapshot.checksum）→ snapshot-checksum-mismatch', () => {
    const withOldChecksum = { ...baseSnapshot(), checksum: 12345 };
    const attached = attachCampaignIntegrity(withOldChecksum) as Record<string, any>;
    const tamperedCamera = structuredClone(attached);
    (tamperedCamera.state.camera.position as { x: number }).x += 1;
    const tamperedChecksum = structuredClone(attached);
    tamperedChecksum.checksum = 54321;
    const tamperedOuter = structuredClone(attached);
    tamperedOuter.integrityChecksum = attached.integrityChecksum + 1;
    for (const [name, data] of Object.entries({ tamperedCamera, tamperedChecksum, tamperedOuter })) {
      const error = codeOf(() => verifyCampaignIntegrity(data));
      expect(error.code, `${name} 应带公共 code`).toBe('snapshot-checksum-mismatch');
      expect(error.canonicalCode, name).toBe('snapshot-checksum-mismatch');
      expect(error.message, name).toMatch(/外层完整性/);
    }
  });

  it('版本/算法不认识 → format-unsupported（不能假装能验证）', () => {
    const attached = attachCampaignIntegrity(baseSnapshot());
    for (const mutate of [
      (meta: Record<string, unknown>) => { meta.formatVersion = 99; },
      (meta: Record<string, unknown>) => { meta.algorithm = 'local-second-implementation'; },
    ]) {
      const bad = structuredClone(attached) as unknown as Record<string, unknown>;
      mutate(bad['integrity'] as Record<string, unknown>);
      const error = codeOf(() => verifyCampaignIntegrity(bad));
      expect(error.code).toBe('format-unsupported');
      expect(error.canonicalCode).toBe('format-unsupported');
    }
  });

  it('必填严格：两键都缺 / 只带 checksum / 只带 integrity / 形态非法 → snapshot-invalid', () => {
    const attached = attachCampaignIntegrity(baseSnapshot()) as unknown as Record<string, unknown>;
    const noMeta = structuredClone(attached);
    delete noMeta['integrity'];
    const noChecksum = structuredClone(attached);
    delete noChecksum['integrityChecksum'];
    const legacy = baseSnapshot();
    const checksumOnly = { ...baseSnapshot(), integrityChecksum: attached['integrityChecksum'] };
    const badMeta = structuredClone(attached);
    badMeta['integrity'] = 'not-an-object';
    for (const [name, data] of Object.entries({ noMeta, noChecksum, legacy, checksumOnly, badMeta })) {
      const error = codeOf(() => verifyCampaignIntegrity(data));
      expect(error.code, `${name} 应拒`).toBe('snapshot-invalid');
      expect(error.canonicalCode, name).toBe('snapshot-invalid');
    }
    for (const data of [null, 1, 'x', []]) {
      expect(codeOf(() => verifyCampaignIntegrity(data)).code).toBe('snapshot-invalid');
    }
  });

  it('opt-out 不能绕过：带理由的 optedOut=true 仍拒收', () => {
    const payload = baseSnapshot();
    const optedOut = {
      ...payload,
      integrity: {
        formatVersion: CAMPAIGN_INTEGRITY_FORMAT_VERSION,
        algorithm: CAMPAIGN_INTEGRITY_ALGORITHM,
        optedOut: true,
        optOutReason: '试图绕过完整性',
      },
    };
    const error = codeOf(() => verifyCampaignIntegrity(optedOut));
    expect(error.code).toBe('snapshot-invalid');
  });

  it('canonical 确定性：键序无关、同内容同指纹；增删字段必变', () => {
    const attached = attachCampaignIntegrity(baseSnapshot());
    const reordered = attachCampaignIntegrity({ rpg: baseSnapshot()['rpg'], state: baseSnapshot()['state'], version: baseSnapshot()['version'] });
    expect(reordered.integrityChecksum).toBe(attached.integrityChecksum);
    const extra = attachCampaignIntegrity({ ...baseSnapshot(), extraField: 1 });
    expect(extra.integrityChecksum).not.toBe(attached.integrityChecksum);
  });
});