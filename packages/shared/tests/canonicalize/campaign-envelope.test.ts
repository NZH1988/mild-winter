/**
 * W-267 · shared Campaign 信封工厂（HB-06）单元测试
 *
 * 覆盖：默认 codec 往返、注入覆盖、非法 codec 有公共码不静默回退、版本/形态错误消息保持、
 * codec 抛错保留原对象/消息/时机并补公共码、W-264 外层完整性篡改拒绝、
 * campaign 不复用 replay opt-out（双信任域分层）。
 */
import { describe, expect, it } from 'vitest';
import {
  attachReplayIntegrityOptOut,
  createCampaignEnvelope,
  type CampaignValueCodec,
} from '../../src/canonicalize/index.js';

const MESSAGES = {
  versionMismatchMessage: 'X 快照版本不匹配',
  invalidSnapshotMessage: 'X 存档快照无效',
} as const;

function makeEnvelope() {
  return createCampaignEnvelope<{ version: string; data: { a: number } }>({
    label: 'X',
    engineVersion: '1.0.0',
    ...MESSAGES,
  });
}

const SNAP = { version: '1.0.0', data: { a: 1 } };

describe('W-267 · createCampaignEnvelope', () => {
  it('默认 codec 往返等价；编码值含外层完整性键，解码后剥离', () => {
    const envelope = makeEnvelope();
    const encoded = envelope.encodeSnapshot(SNAP) as Record<string, unknown>;
    expect(typeof encoded['integrityChecksum']).toBe('number');
    expect(encoded['integrity']).toBeTypeOf('object');
    const decoded = envelope.decodeSnapshot(encoded);
    expect(decoded).toEqual(SNAP);
    expect('integrityChecksum' in (decoded as object)).toBe(false);
    expect('integrity' in (decoded as object)).toBe(false);
  });

  it('注入 codec 覆盖默认：调用方优先，编解码各走一次且往返等价', () => {
    const envelope = makeEnvelope();
    const calls = { encode: 0, decode: 0 };
    const codec: CampaignValueCodec = {
      encode: (value) => { calls.encode += 1; return JSON.parse(JSON.stringify(value)); },
      decode: (value) => { calls.decode += 1; return JSON.parse(JSON.stringify(value)); },
    };
    const encoded = envelope.encodeSnapshot(SNAP, codec);
    expect(calls.encode).toBe(1);
    expect(envelope.decodeSnapshot(encoded, codec)).toEqual(SNAP);
    expect(calls.decode).toBe(1);
  });

  it('非法 codec：公共码 format-unsupported，不静默回退默认', () => {
    const envelope = makeEnvelope();
    for (const bad of [null, {}, { encode: () => 1 }, { decode: () => 1 }, 'codec']) {
      let error: unknown;
      try { envelope.encodeSnapshot(SNAP, bad as unknown as CampaignValueCodec); } catch (e) { error = e; }
      expect(error, String(bad)).toBeInstanceOf(Error);
      expect((error as { code?: string }).code).toBe('format-unsupported');
      expect((error as Error).message).toContain('codec 非法');
    }
  });

  it('版本/形态错误消息保持引擎原文（编码侧先拦、解码侧先拦）', () => {
    const envelope = makeEnvelope();
    expect(() => envelope.encodeSnapshot({ version: '0.9.0', data: { a: 1 } }))
      .toThrowError(MESSAGES.versionMismatchMessage);
    expect(() => envelope.decodeSnapshot(null)).toThrowError(MESSAGES.invalidSnapshotMessage);
    expect(() => envelope.decodeSnapshot({ ...SNAP, version: '0.9.0' }))
      .toThrowError(MESSAGES.invalidSnapshotMessage);
  });

  it('编码失败：保留 codec 原错误对象/消息/name，补 persistence-serialize-failed', () => {
    const envelope = makeEnvelope();
    const sentinel = new TypeError('自定义编码失败文案');
    const codec: CampaignValueCodec = { encode: () => { throw sentinel; }, decode: (v) => v };
    let caught: unknown;
    try { envelope.encodeSnapshot(SNAP, codec); } catch (e) { caught = e; }
    expect(caught).toBe(sentinel);
    expect((caught as Error).message).toBe('自定义编码失败文案');
    expect((caught as Error).name).toBe('TypeError');
    expect((caught as { code?: string }).code).toBe('persistence-serialize-failed');
    expect((caught as { canonicalCode?: string }).canonicalCode).toBe('persistence-serialize-failed');
  });

  it('解码失败：保留 codec 原错误对象/消息，补 corrupt', () => {
    const envelope = makeEnvelope();
    const encoded = envelope.encodeSnapshot(SNAP);
    const sentinel = new Error('自定义解码失败文案');
    const codec: CampaignValueCodec = { encode: (v) => v, decode: () => { throw sentinel; } };
    let caught: unknown;
    try { envelope.decodeSnapshot(encoded, codec); } catch (e) { caught = e; }
    expect(caught).toBe(sentinel);
    expect((caught as Error).message).toBe('自定义解码失败文案');
    expect((caught as { code?: string }).code).toBe('corrupt');
  });

  it('W-264 外层完整性：篡改字段 → snapshot-checksum-mismatch；缺完整性键 → snapshot-invalid', () => {
    const envelope = makeEnvelope();
    const encoded = envelope.encodeSnapshot(SNAP) as Record<string, unknown>;
    const tampered = { ...encoded, data: { a: 999 } };
    let error: unknown;
    try { envelope.decodeSnapshot(tampered); } catch (e) { error = e; }
    expect((error as { code?: string }).code).toBe('snapshot-checksum-mismatch');

    const { integrity: _i, integrityChecksum: _c, ...legacy } = encoded;
    let missing: unknown;
    try { envelope.decodeSnapshot(legacy); } catch (e) { missing = e; }
    expect((missing as { code?: string }).code).toBe('snapshot-invalid');
  });

  it('双信任域：campaign 不复用 replay opt-out 信封（opt-out 被拒）', () => {
    const envelope = makeEnvelope();
    const optOut = attachReplayIntegrityOptOut({ ...SNAP }, '不想要完整性');
    let error: unknown;
    try { envelope.decodeSnapshot(optOut); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    // opt-out 没有 integrityChecksum → campaign 强制 verified 拒收（snapshot-invalid）
    expect((error as { code?: string }).code).toBe('snapshot-invalid');
  });
});
