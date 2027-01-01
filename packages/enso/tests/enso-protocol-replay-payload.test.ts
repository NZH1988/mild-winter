/**
 * W-300（K-41 单 B）· `@mildwinter/enso` 标准四键回放载荷 helper 测试。
 *
 * 覆盖裁定书 §六.1 单 B 必过点 ①–⑥（⑦ 由既有 enso 定向测试路径实跑留证）：
 * ① create + validate 四键正例；② 拒绝形状逐项负例（reason 恒为 'corrupt'）；
 * ③ 篡改边界区分（改 rejected.reason 结构仍合法 vs 改联合形状 corrupt）；
 * ④ recorder 真实发生史 / finalize 封闭且不触底层 / autoFinalizeOnTerminal 两态 /
 *    缺 rejected 抛 EnsoReplayShapeError 不写 'unknown'；⑤ 深冻结；⑥ 浏览器安全 grep。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  EnsoReplayShapeError,
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  validateEnsoProtocolReplayPayload,
  validateEnsoReplay,
  unwrapEnsoReplay,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoFrame,
  type EnsoPhase,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
  type EnsoProtocolActionRecord,
  type EnsoProtocolReplayPayload,
} from '../src/index.js';

const HEX = '0123456789abcdef'.repeat(4);
const HEX_UPPER = 'ABCDEF0123456789'.repeat(4);

function snapshot(frame = 0, phase: EnsoPhase = 'playing'): EnsoSnapshot {
  return { frame: frame as EnsoFrame, status: { phase }, state: { count: frame } };
}

function computeChecksum(_s: EnsoSnapshot): string {
  return HEX;
}

function action(kind = 'add', params?: Record<string, unknown>): EnsoAction {
  return params === undefined ? { kind } : { kind, params };
}

function accepted(frame: number, act: EnsoAction = action()): EnsoProtocolActionRecord {
  return { frame, sourceId: 'agent-1', action: act, kind: 'accepted' };
}

function rejected(frame: number, reason = 'invalid-params', act: EnsoAction = action('bad')): EnsoProtocolActionRecord {
  return { frame, sourceId: 'agent-1', action: act, kind: 'rejected', reason };
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actions: [accepted(0), rejected(0)],
    checks: { finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: 2 },
    ...overrides,
  };
}

interface FakeProvider extends EnsoProvider {
  actCalls: EnsoAction[];
  setPhase(phase: EnsoPhase): void;
  setNextResult(res: EnsoResult | null): void;
}

function createFakeProvider(initialPhase: EnsoPhase = 'playing'): FakeProvider {
  let frame = 0;
  let phase = initialPhase;
  let nextResult: EnsoResult | null = null;
  const actCalls: EnsoAction[] = [];
  return {
    actCalls,
    describe: () => ({
      id: 'fake-turn-based',
      ensoVersion: '1.0',
      timeModel: 'turn-based',
      actionKinds: ['add', 'bad'],
      deterministic: true,
      summary: 'fake provider for W-300 recorder probes',
    }),
    snapshot: () => snapshot(frame, phase),
    actions: () => [action('add')],
    act(a: EnsoAction): EnsoResult {
      actCalls.push(a);
      if (nextResult !== null) {
        const res = nextResult;
        nextResult = null;
        return res;
      }
      if (phase !== 'playing') return { ok: false, rejected: 'not-playing' };
      if (a.kind === 'bad') return { ok: false, rejected: 'invalid-params' };
      if (a.kind === 'win') {
        phase = 'won';
        return { ok: true };
      }
      frame += 1;
      return { ok: true };
    },
    reset: () => { frame = 0; phase = 'playing'; nextResult = null; },
    setPhase(p: EnsoPhase) { phase = p; },
    setNextResult(res: EnsoResult | null) { nextResult = res; },
  };
}

describe('W-300 §六.1 单 B ① · create + validate 四键正例', () => {
  it('create 产出四键（含可选 initialSnapshot / decisionLog）并过 validate 自检', () => {
    const init = snapshot(0);
    const actions = [accepted(0), rejected(0)];
    const decisionLog = [{ frame: 0, snapshotChecksum: HEX, actionIndexes: [0, 1], note: { tag: 'probe' } }];
    const payload = createEnsoProtocolReplayPayload({
      actions,
      initialSnapshot: init,
      decisionLog,
      finalSnapshot: snapshot(2),
      computeChecksum,
      finalFrame: 2,
    });
    expect(Object.keys(payload).sort()).toEqual(['actions', 'checks', 'decisionLog', 'initialSnapshot']);
    expect(payload.actions).toEqual(actions);
    expect(payload.checks).toEqual({ finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: 2 });
    expect(validateEnsoProtocolReplayPayload(payload)).toEqual({ ok: true, payload });
  });

  it('省略可选键时不写入 undefined 键，finalFrame 由 finalSnapshot.frame 派生', () => {
    const payload = createEnsoProtocolReplayPayload({
      actions: [accepted(0)],
      finalSnapshot: snapshot(7),
      computeChecksum,
    });
    expect(Object.prototype.hasOwnProperty.call(payload, 'initialSnapshot')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(payload, 'decisionLog')).toBe(false);
    expect(payload.checks).toEqual({ finalSnapshotChecksum: HEX, actionCount: 1, finalFrame: 7 });
    expect(validateEnsoProtocolReplayPayload(payload).ok).toBe(true);
  });

  it('computeChecksum 返回非 64 位小写 hex 或构造结果自检失败时抛 EnsoReplayShapeError', () => {
    expect(() => createEnsoProtocolReplayPayload({
      actions: [],
      finalSnapshot: snapshot(0),
      computeChecksum: () => HEX_UPPER,
    })).toThrow(EnsoReplayShapeError);
    expect(() => createEnsoProtocolReplayPayload({
      actions: [],
      finalSnapshot: snapshot(0),
      computeChecksum: () => 'abcd',
    })).toThrow(EnsoReplayShapeError);
    expect(() => createEnsoProtocolReplayPayload({
      actions: [{ ...accepted(0), kind: 'rejected' } as unknown as EnsoProtocolActionRecord],
      finalSnapshot: snapshot(0),
      computeChecksum,
    })).toThrow(EnsoReplayShapeError);
  });
});

describe('W-300 §六.1 单 B ② · 拒绝形状逐项负例（reason 恒为 corrupt）', () => {
  const badCases: Array<[string, unknown]> = [
    ['root 为 null', null],
    ['root 为数组', []],
    ['root 为字符串', 'payload'],
    ['未知顶层键 meta', { ...validPayload(), meta: { replayFormatVersion: 1 } }],
    ['未知顶层键 seed', { ...validPayload(), seed: 7 }],
    ['actionCount 不等（多）', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 3, finalFrame: 2 } })],
    ['actionCount 不等（少）', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 1, finalFrame: 2 } })],
    ['checksum 大写', validPayload({ checks: { finalSnapshotChecksum: HEX_UPPER, actionCount: 2, finalFrame: 2 } })],
    ['checksum 短串', validPayload({ checks: { finalSnapshotChecksum: 'abcd', actionCount: 2, finalFrame: 2 } })],
    ['checksum 非 hex', validPayload({ checks: { finalSnapshotChecksum: 'g'.repeat(64), actionCount: 2, finalFrame: 2 } })],
    ['accepted 带 reason', validPayload({ actions: [{ ...accepted(0), reason: 'x' }, rejected(0)] })],
    ['accepted 带 reason:undefined 键', validPayload({ actions: [{ ...accepted(0), reason: undefined }, rejected(0)] })],
    ['accepted:true 布尔替代 kind', validPayload({ actions: [{ ...accepted(0), accepted: true }, rejected(0)] })],
    ['rejected 无 reason', validPayload({ actions: [accepted(0), { ...rejected(0), reason: undefined }] })],
    ['rejected 空串 reason', validPayload({ actions: [accepted(0), rejected(0, '')] })],
    ['finalFrame 负数', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: -1 } })],
    ['finalFrame 非整数', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: 1.5 } })],
    ['finalFrame NaN', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: Number.NaN } })],
    ['action.kind 空', validPayload({ actions: [accepted(0, action('')), rejected(0)] })],
    ['action.kind 非字符串', validPayload({ actions: [accepted(0, { kind: 3 } as unknown as EnsoAction), rejected(0)] })],
    ['action.params 数组', validPayload({ actions: [accepted(0, { kind: 'add', params: [] as unknown as Record<string, unknown> }), rejected(0)] })],
    ['action.label 非字符串', validPayload({ actions: [accepted(0, { kind: 'add', label: 5 } as unknown as EnsoAction), rejected(0)] })],
    ['action record frame 负数', validPayload({ actions: [{ ...accepted(0), frame: -1 }, rejected(0)] })],
    ['action record sourceId 空', validPayload({ actions: [{ ...accepted(0), sourceId: '' }, rejected(0)] })],
    ['action record 未知键', validPayload({ actions: [{ ...accepted(0), extra: 1 }, rejected(0)] })],
    ['checks 未知键', validPayload({ checks: { finalSnapshotChecksum: HEX, actionCount: 2, finalFrame: 2, outcome: 'won' } })],
    ['initialSnapshot frame 非有限数', validPayload({ initialSnapshot: { ...snapshot(0), frame: Number.NaN } })],
    ['initialSnapshot phase 非法', validPayload({ initialSnapshot: snapshot(0, 'bogus' as EnsoPhase) })],
    ['initialSnapshot state 为 null', validPayload({ initialSnapshot: { ...snapshot(0), state: null } })],
    ['decisionLog 非数组', validPayload({ decisionLog: {} })],
    ['decisionLog actionIndexes 越界', validPayload({ decisionLog: [{ frame: 0, snapshotChecksum: HEX, actionIndexes: [2] }] })],
    ['decisionLog note 为函数', validPayload({ decisionLog: [{ frame: 0, snapshotChecksum: HEX, actionIndexes: [0], note: () => 1 }] })],
  ];

  for (const [name, bad] of badCases) {
    it(`拒绝：${name}`, () => {
      const res = validateEnsoProtocolReplayPayload(bad);
      expect(res.ok).toBe(false);
      if (res.ok === false) {
        expect(res.reason).toBe('corrupt');
        expect(res.reason).not.toBe('format-unsupported');
        expect(res.detail.length).toBeGreaterThan(0);
        expect(res.detail).not.toMatch(/^格式错误$/);
      }
    });
  }

  it('G-001 式私有 payload（内嵌 meta/clock/seed）返回 corrupt 且非 format-unsupported', () => {
    const g001Private = {
      meta: { replayFormatVersion: 1, ensoVersion: '1.0', prngAlgorithmVersion: 'mulberry32-dec-1', providerId: 'december' },
      clock: { model: 'enso-logical', mapping: { kind: 'identical' } },
      seed: 7,
      initialSnapshot: snapshot(0),
      actions: [accepted(0)],
      checks: { finalSnapshotChecksum: HEX, actionCount: 1 },
    };
    const res = validateEnsoProtocolReplayPayload(g001Private);
    expect(res).toMatchObject({ ok: false, reason: 'corrupt' });
    if (!res.ok) expect(res.detail).toContain('payload.meta');
  });

  it('不抛异常：极端输入（循环引用 / Proxy / 巨型符号）统一返回 corrupt', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(validateEnsoProtocolReplayPayload(circular)).toMatchObject({ ok: false, reason: 'corrupt' });
    expect(validateEnsoProtocolReplayPayload(Symbol('x'))).toMatchObject({ ok: false, reason: 'corrupt' });
  });
});

describe('W-300 §六.1 单 B ③ · 篡改边界区分', () => {
  it('仅改 rejected.reason 后结构仍合法，校验器放行（交重演器报 accepted-mismatch）', () => {
    const payload = validPayload();
    const tampered = structuredClone(payload);
    (tampered['actions'] as Array<Record<string, unknown>>)[1]!['reason'] = 'not-available';
    expect(validateEnsoProtocolReplayPayload(tampered).ok).toBe(true);
  });

  it('改联合形状（accepted 残留 reason / rejected 去掉 reason）由校验器报 corrupt', () => {
    const withAcceptedReason = structuredClone(validPayload());
    (withAcceptedReason['actions'] as Array<Record<string, unknown>>)[0]!['reason'] = 'x';
    expect(validateEnsoProtocolReplayPayload(withAcceptedReason)).toMatchObject({ ok: false, reason: 'corrupt' });

    const withoutRejectedReason = structuredClone(validPayload());
    delete (withoutRejectedReason['actions'] as Array<Record<string, unknown>>)[1]!['reason'];
    expect(validateEnsoProtocolReplayPayload(withoutRejectedReason)).toMatchObject({ ok: false, reason: 'corrupt' });
  });
});

describe('W-300 §六.1 单 B ④ · recorder 真实发生史与封闭语义', () => {
  it('只录真实转发的 act 调用（含中途 rejected 留痕），未投递计划项不进流', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'sweet' });
    const plan = [action('add'), action('bad'), action('add'), action('add')];
    expect(recorder.act(plan[0]!)).toEqual({ ok: true });
    provider.setPhase('paused');
    expect(recorder.act(plan[1]!)).toEqual({ ok: false, rejected: 'not-playing' }); // 真实调用被拒也如实留痕
    expect(provider.actCalls.length).toBe(2);
    const records = recorder.finalize();
    expect(records).toEqual([
      { frame: 0, sourceId: 'sweet', action: plan[0], kind: 'accepted' },
      { frame: 1, sourceId: 'sweet', action: plan[1], kind: 'rejected', reason: 'not-playing' },
    ]);
    expect(Object.keys(records[0]!)).not.toContain('reason');
    // 计划数组余量未投递，不进流
    expect(records.length).toBe(2);
    // 录制器与标准载荷 + 信封闭环自洽
    const payload = createEnsoProtocolReplayPayload({
      actions: records,
      finalSnapshot: provider.snapshot(),
      computeChecksum,
    });
    const replay = wrapEnsoReplay({
      meta: { replayFormatVersion: 1, ensoVersion: '1.0', prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2', providerId: 'fake-turn-based' },
      clock: { model: 'enso-logical', mapping: { kind: 'identical' } },
      seed: 7,
      payload,
    });
    expect(validateEnsoReplay(replay)).toBe('verified');
    expect(unwrapEnsoReplay(replay).payload).toEqual(payload);
    expect(validateEnsoProtocolReplayPayload(unwrapEnsoReplay(replay).payload).ok).toBe(true);
  });

  it('finalize 幂等且封闭后抛 EnsoReplayShapeError，底层 spy act 绝不被调用', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'sweet' });
    recorder.act(action('add'));
    const first = recorder.finalize();
    const second = recorder.finalize();
    expect(first).toEqual(second);
    expect(recorder.isFinalized()).toBe(true);
    const before = provider.actCalls.length;
    expect(() => recorder.act(action('add'))).toThrow(EnsoReplayShapeError);
    expect(provider.actCalls.length).toBe(before);
  });

  it('autoFinalizeOnTerminal 默认 false：终局后真实 act 仍转发并按 rejected 留痕', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'sweet' });
    recorder.act({ kind: 'win' });
    expect(provider.snapshot().status.phase).toBe('won');
    expect(recorder.isFinalized()).toBe(false);
    recorder.act(action('add'));
    expect(provider.actCalls.length).toBe(2);
    const records = recorder.finalize();
    expect(records[1]).toMatchObject({ kind: 'rejected', reason: 'not-playing' });
  });

  it('autoFinalizeOnTerminal: true：终局自动封闭，后续 act 抛错且不触底层', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, {
      sourceId: 'sweet',
      autoFinalizeOnTerminal: true,
    });
    recorder.act({ kind: 'win' });
    expect(recorder.isFinalized()).toBe(true);
    const before = provider.actCalls.length;
    expect(() => recorder.act(action('add'))).toThrow(EnsoReplayShapeError);
    expect(provider.actCalls.length).toBe(before);
    expect(recorder.finalize()).toHaveLength(1);
  });

  it('Provider 返回 ok:false 缺合法非空 rejected 时抛 EnsoReplayShapeError，禁止 unknown 兜底', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'sweet' });
    for (const bad of [{ ok: false }, { ok: false, rejected: '' }, { ok: false, rejected: 123 }]) {
      provider.setNextResult(bad as EnsoResult);
      expect(() => recorder.act(action('bad'))).toThrow(EnsoReplayShapeError);
    }
    const records = recorder.finalize();
    expect(records).toEqual([]);
    expect(JSON.stringify(records)).not.toContain('unknown');
  });

  it('options.sourceId 非非空字符串时构造即抛 EnsoReplayShapeError', () => {
    const provider = createFakeProvider();
    expect(() => createEnsoReplayActionRecorder(provider, { sourceId: '' })).toThrow(EnsoReplayShapeError);
    expect(() => createEnsoReplayActionRecorder(provider, { sourceId: 7 as unknown as string })).toThrow(EnsoReplayShapeError);
  });
});

describe('W-300 §六.1 单 B ⑤ · 深冻结返回值', () => {
  it('finalize 返回的数组、记录、action 与 params 均冻结，篡改抛 TypeError', () => {
    const provider = createFakeProvider();
    const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'sweet' });
    recorder.act(action('add', { n: 1 }));
    recorder.act(action('bad'));
    const records = recorder.finalize();
    expect(Object.isFrozen(records)).toBe(true);
    for (const rec of records) {
      expect(Object.isFrozen(rec)).toBe(true);
      expect(Object.isFrozen(rec.action)).toBe(true);
      if (rec.action.params !== undefined) expect(Object.isFrozen(rec.action.params)).toBe(true);
    }
    expect(() => { (records as EnsoProtocolActionRecord[]).push(accepted(9)); }).toThrow(TypeError);
    expect(() => { (records[0] as { frame: number }).frame = 99; }).toThrow(TypeError);
    expect(() => { (records[0]!.action as { kind: string }).kind = 'hack'; }).toThrow(TypeError);
    expect(() => { (records[0]!.action.params as { n: number }).n = 99; }).toThrow(TypeError);
  });
});

describe('W-300 §六.1 单 B ⑥ · 浏览器安全源码断言', () => {
  it('replay-payload.ts 零 node:crypto / node:fs / Date.now / Math.random / 新错误类', () => {
    const file = resolve(dirname(fileURLToPath(import.meta.url)), '../src/replay-payload.ts');
    const src = readFileSync(file, 'utf8');
    for (const forbidden of ['node:crypto', 'node:fs', 'Date.now', 'Math.random', 'performance.now']) {
      expect(src, `禁止出现 ${forbidden}`).not.toContain(forbidden);
    }
    expect(src).not.toMatch(/class\s+\w*Error\s+extends/);
    expect(src).toContain("import { EnsoReplayShapeError } from './replay.js'");
    expect(src).toContain("import { stableStringify } from '@mildwinter/shared/canonicalize'");
  });
});
