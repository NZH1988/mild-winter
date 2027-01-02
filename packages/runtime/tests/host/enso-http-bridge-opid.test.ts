/**
 * W-314 · HTTP 桥业务 opId 幂等前置闸与真实状态回执查询测试
 *
 * 覆盖：三连重发只入队一次、ack-timeout 后 pending/timedOut 与晚到 ack 单向落定、
 * waitMs=0 无 waiter 仍按 batchId 更新、冲突载荷/类型拒绝、墓碑重发与容量上限、
 * 前置拒绝不占键、clearCommands/dispose 拒绝、终态不翻转、浅拷贝与静态边界断言。
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createEnsoHttpBridge,
  type BridgeAck,
  type BridgeDeliveryResult,
  type EnsoHttpBridgeOptions,
  type OpQueryResult,
} from '../../src/host/enso-http-bridge.js';

const A = { kind: 'wait', params: { nested: { b: 2, a: 1 } } };
const A_REORDERED = { params: { nested: { a: 1, b: 2 } }, kind: 'wait' };
const B = { kind: 'move', params: { dx: 1, dy: 2 } };

function setup(extra: Partial<EnsoHttpBridgeOptions> = {}) {
  let now = 1_000_000;
  const bridge = createEnsoHttpBridge({
    now: () => now,
    connectionTimeoutMs: 100,
    defaultWaitMs: 20,
    maxWaitMs: 50,
    maxCommandsPerPull: 50,
    ...extra,
  });
  let pushSeq = 1;
  const connect = (id = 'p1') => {
    pushSeq = 1;
    bridge.hello({ pageInstanceId: id, nowMs: now });
    bridge.push({ pageInstanceId: id, pushSeq, snapshot: { frame: 0 }, nowMs: now });
  };
  const ack = (acks: readonly BridgeAck[], id = 'p1') => {
    pushSeq += 1;
    return bridge.push({ pageInstanceId: id, pushSeq, acks, nowMs: now });
  };
  return { bridge, connect, ack, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe('W-314 · HTTP 桥业务 opId 幂等与真实状态查询', () => {
  it('同 opId 在 pending 与 ack-timeout 后重发 3 次只保留一个 batchId，队列只多 1 条', async () => {
    const { bridge, connect, ack } = setup();
    connect();

    const first = bridge.enqueueAct([A], { waitMs: 10, opId: 'sess:1' });
    expect(bridge.status().queuedCommands).toBe(1);
    expect(bridge.status().pendingWaits).toBe(1);

    const dupPending = await bridge.enqueueAct([A_REORDERED], { waitMs: 0, opId: 'sess:1' });
    expect(dupPending).toMatchObject({
      ok: true,
      live: true,
      queued: true,
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'sess:1',
      duplicate: true,
    });
    expect(bridge.status().queuedCommands).toBe(1);
    expect(bridge.status().pendingWaits).toBe(1);

    const timedOut = await first;
    expect(timedOut).toMatchObject({
      ok: false,
      live: true,
      queued: true,
      error: 'ack-timeout',
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'sess:1',
    });
    expect('duplicate' in timedOut).toBe(false);
    expect(bridge.status().pendingWaits).toBe(0);
    expect(bridge.queryOp('sess:1')).toMatchObject({
      status: 'pending',
      opId: 'sess:1',
      cmdId: 1,
      batchId: 1,
      timedOut: true,
    });

    const dupAfterTimeout = await bridge.enqueueAct([A], { waitMs: 20, opId: 'sess:1' });
    expect(dupAfterTimeout).toMatchObject({
      ok: true,
      live: true,
      queued: true,
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'sess:1',
      duplicate: true,
    });
    expect(bridge.status().queuedCommands).toBe(1);
    expect(bridge.status().pendingWaits).toBe(0);
    expect(bridge.pull(0).items.map((c) => c.batchId)).toEqual([1]);

    const late = ack([{ batchId: 1, type: 'act', outcomes: [{ index: 0, kind: 'wait', applied: true }] }]);
    expect(late).toMatchObject({ ok: true, resolved: 0, duplicateAcks: 0, ignoredAcks: 0 });
    expect(bridge.status().lateAcks).toBe(1);
    expect(bridge.status().queuedCommands).toBe(0);
    const applied = bridge.queryOp('sess:1');
    expect(applied).toMatchObject({ status: 'applied', opId: 'sess:1', cmdId: 1, batchId: 1 });
    expect(applied.timedOut).toBeUndefined();
    expect(applied.result).toMatchObject({
      ok: true,
      live: true,
      queued: false,
      type: 'act',
      cmdId: 1,
      batchId: 1,
      opId: 'sess:1',
    });

    const dupTerminal = await bridge.enqueueAct([A], { waitMs: 0, opId: 'sess:1' });
    expect(dupTerminal).toMatchObject({
      ok: true,
      live: true,
      queued: false,
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'sess:1',
      duplicate: true,
    });
    expect(bridge.status().queuedCommands).toBe(0);

    const dupAck = ack([{ batchId: 1, type: 'act', error: '迟到失败不得翻转终态' }]);
    expect(dupAck.duplicateAcks).toBe(1);
    expect(bridge.queryOp('sess:1').status).toBe('applied');

    const next = await bridge.enqueueAct([A], { waitMs: 0, opId: 'sess:2' });
    expect(next).toMatchObject({ ok: true, queued: true, cmdId: 2, batchId: 2, opId: 'sess:2' });
    expect('duplicate' in next).toBe(false);
  });

  it('waitMs=0 无 waiter 时晚到 ack 仍按 batchId 落 applied；真实失败 ack 落 rejected 且不翻转', async () => {
    const { bridge, connect, ack } = setup();
    connect();

    const zero = await bridge.enqueueAct([A], { waitMs: 0, opId: 'w:1' });
    expect(zero).toMatchObject({
      ok: true,
      live: true,
      queued: true,
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'w:1',
    });
    expect('duplicate' in zero).toBe(false);
    expect(bridge.status().pendingWaits).toBe(0);
    expect(bridge.queryOp('w:1')).toEqual({ status: 'pending', opId: 'w:1', cmdId: 1, batchId: 1 });
    expect('timedOut' in bridge.queryOp('w:1')).toBe(false);

    ack([{ batchId: 1, type: 'act', outcomes: [{ index: 0, kind: 'wait', applied: true }] }]);
    expect(bridge.queryOp('w:1')).toMatchObject({
      status: 'applied',
      opId: 'w:1',
      cmdId: 1,
      batchId: 1,
      result: { ok: true, batchId: 1, opId: 'w:1' },
    });
    const dupApplied = await bridge.enqueueAct([A], { waitMs: 0, opId: 'w:1' });
    expect(dupApplied).toMatchObject({
      ok: true,
      queued: false,
      batchId: 1,
      opId: 'w:1',
      duplicate: true,
    });

    const failed = await bridge.enqueueAct([B], { waitMs: 0, opId: 'w:2' });
    expect(failed).toMatchObject({ ok: true, queued: true, cmdId: 2, batchId: 2, opId: 'w:2' });
    ack([{ batchId: 2, type: 'act', error: '页面拒绝执行' }]);
    const rejected = bridge.queryOp('w:2');
    expect(rejected).toMatchObject({ status: 'rejected', opId: 'w:2', cmdId: 2, batchId: 2 });
    expect(rejected.result).toMatchObject({
      ok: false,
      error: 'page-error',
      message: '页面拒绝执行',
      batchId: 2,
      opId: 'w:2',
    });
    const dupRejected = await bridge.enqueueAct([B], { waitMs: 0, opId: 'w:2' });
    expect(dupRejected).toMatchObject({
      ok: false,
      queued: false,
      error: 'page-error',
      batchId: 2,
      opId: 'w:2',
      duplicate: true,
    });
    const lateDup = ack([{ batchId: 2, type: 'act', outcomes: [{ applied: true }] }]);
    expect(lateDup.duplicateAcks).toBe(1);
    expect(bridge.queryOp('w:2').status).toBe('rejected');
  });

  it('ack-timeout 只标 pending+timedOut，不误标 rejected；晚到失败 ack 才落 rejected', async () => {
    const { bridge, connect, ack } = setup();
    connect();
    const p = bridge.enqueueAct([A], { waitMs: 8, opId: 't:rej' });
    const r = await p;
    expect(r).toMatchObject({ ok: false, error: 'ack-timeout', opId: 't:rej', batchId: 1 });
    expect(bridge.queryOp('t:rej')).toMatchObject({
      status: 'pending',
      opId: 't:rej',
      cmdId: 1,
      batchId: 1,
      timedOut: true,
    });

    ack([{ batchId: 1, type: 'act', error: '引擎拒收' }]);
    const q = bridge.queryOp('t:rej');
    expect(q).toMatchObject({ status: 'rejected', opId: 't:rej', cmdId: 1, batchId: 1 });
    expect(q.timedOut).toBeUndefined();
    expect(q.result).toMatchObject({
      ok: false,
      error: 'page-error',
      message: '引擎拒收',
      batchId: 1,
      opId: 't:rej',
    });
  });

  it('同 opId 异载荷或 act/reset 冲突拒绝 op-id-conflict，原命令不受影响且异载荷不入队', async () => {
    const { bridge, connect, ack } = setup();
    connect();

    const original = bridge.enqueueAct([A], { waitMs: 50, opId: 'c:1' });
    expect(bridge.status().queuedCommands).toBe(1);

    const conflictAct = await bridge.enqueueAct([B], { waitMs: 0, opId: 'c:1' });
    expect(conflictAct).toMatchObject({
      ok: false,
      live: true,
      queued: false,
      error: 'op-id-conflict',
      type: 'act',
      opId: 'c:1',
    });
    expect(bridge.status().queuedCommands).toBe(1);
    expect(bridge.status().pendingWaits).toBe(1);

    const conflictReset = await bridge.enqueueReset(7, { waitMs: 0, opId: 'c:1' });
    expect(conflictReset).toMatchObject({
      ok: false,
      live: true,
      queued: false,
      error: 'op-id-conflict',
      type: 'reset',
      opId: 'c:1',
    });
    expect(bridge.pull(0).items.map((c) => c.batchId)).toEqual([1]);

    const dupPending = await bridge.enqueueAct([A_REORDERED], { waitMs: 0, opId: 'c:1' });
    expect(dupPending).toMatchObject({ ok: true, queued: true, batchId: 1, opId: 'c:1', duplicate: true });

    const resetNew = await bridge.enqueueReset(7, { waitMs: 0, opId: 'c:2' });
    expect(resetNew).toMatchObject({ ok: true, queued: true, cmdId: 2, batchId: 2, type: 'reset', opId: 'c:2' });

    ack([{ batchId: 1, type: 'act', outcomes: [{ index: 0, kind: 'wait', applied: true }] }]);
    const origResult = await original;
    expect(origResult).toMatchObject({ ok: true, batchId: 1, opId: 'c:1' });
    expect('duplicate' in origResult).toBe(false);
    expect(bridge.queryOp('c:1')).toMatchObject({ status: 'applied', opId: 'c:1', batchId: 1 });
    expect(bridge.queryOp('c:2')).toMatchObject({ status: 'pending', opId: 'c:2', batchId: 2 });
  });

  it('reset 同 opId 同 seed 去重、异 seed 冲突', async () => {
    const { bridge, connect, ack } = setup();
    connect();
    const pending = bridge.enqueueReset(7, { waitMs: 50, opId: 'rs:seed' });
    const dup = await bridge.enqueueReset(7, { waitMs: 0, opId: 'rs:seed' });
    expect(dup).toMatchObject({ ok: true, queued: true, batchId: 1, type: 'reset', opId: 'rs:seed', duplicate: true });
    const conflict = await bridge.enqueueReset(8, { waitMs: 0, opId: 'rs:seed' });
    expect(conflict).toMatchObject({
      ok: false,
      queued: false,
      error: 'op-id-conflict',
      type: 'reset',
      opId: 'rs:seed',
    });
    expect(bridge.status().queuedCommands).toBe(1);
    ack([{ batchId: 1, type: 'reset', outcomes: [{ applied: true }] }]);
    await expect(pending).resolves.toMatchObject({ ok: true, type: 'reset', batchId: 1, opId: 'rs:seed' });
  });

  it('活动表满且全 pending：新键 op-id-capacity 不入队不登记；出现终态后 FIFO 淘汰入墓碑', async () => {
    const { bridge, connect, ack } = setup({ maxTrackedOps: 2 });
    connect();

    const p1 = await bridge.enqueueAct([A], { waitMs: 0, opId: 'p:1' });
    const p2 = await bridge.enqueueAct([A], { waitMs: 0, opId: 'p:2' });
    expect(p1).toMatchObject({ ok: true, queued: true, batchId: 1, opId: 'p:1' });
    expect(p2).toMatchObject({ ok: true, queued: true, batchId: 2, opId: 'p:2' });

    const full = await bridge.enqueueAct([A], { waitMs: 0, opId: 'p:3' });
    expect(full).toMatchObject({
      ok: false,
      live: true,
      queued: false,
      error: 'op-id-capacity',
      type: 'act',
      opId: 'p:3',
    });
    expect(bridge.status().queuedCommands).toBe(2);
    expect(bridge.queryOp('p:3')).toEqual({ status: 'not-found', opId: 'p:3' });
    expect(bridge.pull(0).items.map((c) => c.batchId)).toEqual([1, 2]);

    ack([{ batchId: 1, type: 'act', outcomes: [] }]);
    expect(bridge.queryOp('p:1').status).toBe('applied');

    const p3 = await bridge.enqueueAct([A], { waitMs: 0, opId: 'p:3' });
    expect(p3).toMatchObject({ ok: true, queued: true, cmdId: 3, batchId: 3, opId: 'p:3' });
    expect(bridge.queryOp('p:1')).toEqual({ status: 'unknown-expired', opId: 'p:1' });
    expect(bridge.queryOp('p:2').status).toBe('pending');
    expect(bridge.queryOp('p:3').status).toBe('pending');
    expect(bridge.status().queuedCommands).toBe(2);

    const expired = await bridge.enqueueAct([A], { waitMs: 0, opId: 'p:1' });
    expect(expired).toMatchObject({
      ok: false,
      live: true,
      queued: false,
      error: 'op-id-expired',
      type: 'act',
      opId: 'p:1',
    });
    expect(bridge.status().queuedCommands).toBe(2);
    expect(bridge.queryOp('p:1')).toEqual({ status: 'unknown-expired', opId: 'p:1' });
  });

  it('FIFO 淘汰按插入序，重复命中终态不刷新插入顺序', async () => {
    const { bridge, connect, ack } = setup({ maxTrackedOps: 2 });
    connect();
    const applied = async (opId: string) => {
      const r = await bridge.enqueueAct([A], { waitMs: 0, opId });
      expect(r).toMatchObject({ ok: true, queued: true, opId });
      ack([{ batchId: r.batchId as number, type: 'act', outcomes: [] }]);
    };
    await applied('f:1');
    await applied('f:2');
    const dup = await bridge.enqueueAct([A], { waitMs: 0, opId: 'f:1' });
    expect(dup).toMatchObject({ ok: true, queued: false, opId: 'f:1', duplicate: true });

    await applied('f:3');
    expect(bridge.queryOp('f:1')).toEqual({ status: 'unknown-expired', opId: 'f:1' });
    expect(bridge.queryOp('f:2')).toMatchObject({ status: 'applied', opId: 'f:2' });
    expect(bridge.queryOp('f:3')).toMatchObject({ status: 'applied', opId: 'f:3' });
  });

  it('墓碑表同受 maxTrackedOps 上限：淘汰最老墓碑键后 queryOp=not-found 且可安全重提', async () => {
    const { bridge, connect, ack } = setup({ maxTrackedOps: 2 });
    connect();
    const appliedOp = async (opId: string) => {
      const r = await bridge.enqueueAct([A], { waitMs: 0, opId });
      expect(r).toMatchObject({ ok: true, queued: true, opId });
      if (r.batchId === undefined) throw new Error('缺少 batchId');
      ack([{ batchId: r.batchId, type: 'act', outcomes: [] }]);
      return r;
    };

    await appliedOp('t:1');
    await appliedOp('t:2');
    await appliedOp('t:3'); // 淘汰 t:1 入墓碑
    await appliedOp('t:4'); // 淘汰 t:2 入墓碑
    await appliedOp('t:5'); // 淘汰 t:3 入墓碑，墓碑超限淘汰最老 t:1

    expect(bridge.queryOp('t:1')).toEqual({ status: 'not-found', opId: 't:1' });
    expect(bridge.queryOp('t:2')).toEqual({ status: 'unknown-expired', opId: 't:2' });
    expect(bridge.queryOp('t:3')).toEqual({ status: 'unknown-expired', opId: 't:3' });

    const again = await bridge.enqueueAct([A], { waitMs: 0, opId: 't:1' });
    expect(again).toMatchObject({ ok: true, queued: true, opId: 't:1' });
    expect(again.batchId).toBe(6);
    expect('duplicate' in again).toBe(false);
    expect(bridge.queryOp('t:1')).toMatchObject({ status: 'pending', opId: 't:1', batchId: 6 });
  });

  it('非法 opId 第一道校验拒 invalid-op-id 不登记不占 ID；queryOp 非法入参不抛且 not-found', async () => {
    const { bridge, connect } = setup();
    connect();
    const cases: Array<{ raw: unknown; echo: string }> = [
      { raw: '', echo: '' },
      { raw: '   ', echo: '   ' },
      { raw: 'x'.repeat(129), echo: 'x'.repeat(129) },
      { raw: 123, echo: '123' },
      { raw: null, echo: 'null' },
    ];
    for (const item of cases) {
      const r = await bridge.enqueueAct([A], { waitMs: 0, opId: item.raw as string });
      expect(r).toMatchObject({
        ok: false,
        live: true,
        queued: false,
        error: 'invalid-op-id',
        type: 'act',
        opId: item.echo,
      });
      expect('duplicate' in r).toBe(false);
    }
    expect(bridge.status().queuedCommands).toBe(0);

    const queryInvalids: unknown[] = ['', '   ', 'x'.repeat(129), 123, null, undefined];
    for (const bad of queryInvalids) {
      let q: OpQueryResult | undefined;
      expect(() => {
        q = bridge.queryOp(bad as string);
      }).not.toThrow();
      expect(q).toMatchObject({ status: 'not-found', opId: String(bad) });
    }

    const valid = await bridge.enqueueAct([A], { waitMs: 0, opId: 'y'.repeat(128) });
    expect(valid).toMatchObject({ ok: true, queued: true, cmdId: 1, batchId: 1, opId: 'y'.repeat(128) });
    expect('duplicate' in valid).toBe(false);
    expect(bridge.queryOp('y'.repeat(128)).status).toBe('pending');
  });

  it('前置拒绝（browser-not-connected/invalid-actions/invalid-seed/queue-full）不占键，恢复后同键可成功一次', async () => {
    const { bridge, connect, ack } = setup({ maxCommands: 1 });
    const noConn = await bridge.enqueueAct([A], { waitMs: 0, opId: 'pre:1' });
    expect(noConn).toMatchObject({
      ok: false,
      live: false,
      queued: false,
      error: 'browser-not-connected',
      type: 'act',
      opId: 'pre:1',
    });
    expect(bridge.queryOp('pre:1')).toEqual({ status: 'not-found', opId: 'pre:1' });

    const invalidAct = await bridge.enqueueAct([], { waitMs: 0, opId: 'pre:2' });
    expect(invalidAct).toMatchObject({
      ok: false,
      live: false,
      queued: false,
      error: 'invalid-actions',
      type: 'act',
      opId: 'pre:2',
    });
    expect(bridge.queryOp('pre:2').status).toBe('not-found');

    const invalidSeed = await bridge.enqueueReset(-1, { waitMs: 0, opId: 'pre:seed' });
    expect(invalidSeed).toMatchObject({
      ok: false,
      live: false,
      queued: false,
      error: 'invalid-seed',
      type: 'reset',
      opId: 'pre:seed',
    });
    expect(bridge.queryOp('pre:seed').status).toBe('not-found');

    connect();
    const ok1 = await bridge.enqueueAct([A], { waitMs: 0, opId: 'pre:1' });
    expect(ok1).toMatchObject({ ok: true, queued: true, cmdId: 1, batchId: 1, opId: 'pre:1' });
    expect('duplicate' in ok1).toBe(false);
    expect(bridge.status().queuedCommands).toBe(1);

    const full = await bridge.enqueueAct([B], { waitMs: 0, opId: 'pre:3' });
    expect(full).toMatchObject({
      ok: false,
      live: true,
      queued: false,
      error: 'queue-full',
      type: 'act',
      opId: 'pre:3',
    });
    expect(bridge.queryOp('pre:3').status).toBe('not-found');

    ack([{ batchId: 1, type: 'act', outcomes: [] }]);
    const ok3 = await bridge.enqueueAct([B], { waitMs: 0, opId: 'pre:3' });
    expect(ok3).toMatchObject({ ok: true, queued: true, cmdId: 2, batchId: 2, opId: 'pre:3' });
    const dup = await bridge.enqueueAct([B], { waitMs: 0, opId: 'pre:3' });
    expect(dup).toMatchObject({ ok: true, queued: true, batchId: 2, opId: 'pre:3', duplicate: true });
    expect(bridge.status().queuedCommands).toBe(1);
  });

  it('页面更换/page-replaced、模式切换/superseded、dispose/disposed 把 pending opId 落 rejected 并带真实原因', async () => {
    const s1 = setup();
    s1.connect('p1');
    const w1 = s1.bridge.enqueueAct([A], { waitMs: 1000, opId: 'cl:page' });
    const hello = s1.bridge.hello({ pageInstanceId: 'p2', nowMs: s1.now() });
    expect(hello.clearedCommands).toBe(1);
    const r1 = await w1;
    expect(r1).toMatchObject({
      ok: false,
      live: false,
      queued: true,
      error: 'page-replaced',
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'cl:page',
    });
    const q1 = s1.bridge.queryOp('cl:page');
    expect(q1).toMatchObject({ status: 'rejected', opId: 'cl:page', cmdId: 1, batchId: 1 });
    expect(q1.result).toMatchObject({
      ok: false,
      live: false,
      queued: true,
      error: 'page-replaced',
      batchId: 1,
      opId: 'cl:page',
    });
    expect(s1.bridge.status().queuedCommands).toBe(0);

    const s2 = setup();
    s2.connect('p1');
    const w2 = s2.bridge.enqueueAct([A], { waitMs: 1000, opId: 'cl:mode' });
    const sub = s2.bridge.submitConfig({ controlMode: 'manual' });
    expect(sub.ok).toBe(true);
    const ackCfg = s2.bridge.ackConfig({
      pageInstanceId: 'p1',
      configSeq: sub.configSeq as number,
      applied: true,
    });
    expect(ackCfg.committed).toBe(true);
    const r2 = await w2;
    expect(r2).toMatchObject({
      ok: false,
      live: true,
      queued: true,
      error: 'superseded',
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'cl:mode',
    });
    const q2 = s2.bridge.queryOp('cl:mode');
    expect(q2).toMatchObject({ status: 'rejected', opId: 'cl:mode', cmdId: 1, batchId: 1 });
    expect(q2.result).toMatchObject({ error: 'superseded', live: true, opId: 'cl:mode', batchId: 1 });

    const s3 = setup();
    s3.connect('p1');
    const w3 = s3.bridge.enqueueAct([A], { waitMs: 1000, opId: 'cl:dispose' });
    s3.bridge.dispose();
    const r3 = await w3;
    expect(r3).toMatchObject({
      ok: false,
      live: false,
      queued: true,
      error: 'disposed',
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'cl:dispose',
    });
    const q3 = s3.bridge.queryOp('cl:dispose');
    expect(q3).toMatchObject({ status: 'rejected', opId: 'cl:dispose', cmdId: 1, batchId: 1 });
    expect(q3.result).toMatchObject({ error: 'disposed', live: false, opId: 'cl:dispose' });

    const afterDispose = await s3.bridge.enqueueAct([A], { waitMs: 0, opId: 'cl:after' });
    expect(afterDispose).toMatchObject({
      ok: false,
      live: false,
      queued: false,
      error: 'disposed',
      type: 'act',
      opId: 'cl:after',
    });
    expect(s3.bridge.queryOp('cl:after')).toEqual({ status: 'not-found', opId: 'cl:after' });
  });

  it('reset 成功 ack 落 applied，并把其余 pending opId 按 superseded 落 rejected', async () => {
    const { bridge, connect, ack } = setup();
    connect();
    const actP = bridge.enqueueAct([A], { waitMs: 1000, opId: 'rs:act' });
    const resetP = bridge.enqueueReset(7, { waitMs: 1000, opId: 'rs:reset' });

    const res = ack([{ batchId: 2, type: 'reset', outcomes: [{ applied: true }] }]);
    expect(res).toMatchObject({ ok: true, resolved: 1, duplicateAcks: 0, ignoredAcks: 0 });
    const rr = await resetP;
    expect(rr).toMatchObject({
      ok: true,
      live: true,
      queued: false,
      type: 'reset',
      cmdId: 2,
      batchId: 2,
      opId: 'rs:reset',
      results: [{ applied: true }],
    });
    expect('duplicate' in rr).toBe(false);
    const ar = await actP;
    expect(ar).toMatchObject({
      ok: false,
      live: true,
      queued: true,
      error: 'superseded',
      cmdId: 1,
      batchId: 1,
      type: 'act',
      opId: 'rs:act',
    });
    expect(bridge.queryOp('rs:reset')).toMatchObject({ status: 'applied', opId: 'rs:reset', batchId: 2 });
    expect(bridge.queryOp('rs:act')).toMatchObject({ status: 'rejected', opId: 'rs:act', batchId: 1 });
    expect(bridge.queryOp('rs:act').result).toMatchObject({ error: 'superseded', opId: 'rs:act' });
    expect(bridge.status().queuedCommands).toBe(0);

    const dupReset = await bridge.enqueueReset(7, { waitMs: 0, opId: 'rs:reset' });
    expect(dupReset).toMatchObject({
      ok: true,
      queued: false,
      type: 'reset',
      batchId: 2,
      opId: 'rs:reset',
      duplicate: true,
    });
  });

  it('queryOp 终态 result 返回浅拷贝，外部修改不污染内部缓存', async () => {
    const { bridge, connect, ack } = setup();
    connect();
    const r = await bridge.enqueueAct([A], { waitMs: 0, opId: 'q:copy' });
    ack([{ batchId: r.batchId as number, type: 'act', outcomes: [{ applied: true }] }]);
    const q1 = bridge.queryOp('q:copy');
    expect(q1.result).toBeDefined();
    const mutable = q1.result as unknown as { ok: boolean };
    mutable.ok = false;
    const q2 = bridge.queryOp('q:copy');
    expect(q2.result?.ok).toBe(true);
    expect(q2.result).not.toBe(q1.result);
  });

  it('maxTrackedOps 非正整数抛 RangeError；不传 opId 旧路径结果无额外 opId/duplicate 键', async () => {
    const base = { now: () => 0 };
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '4' as unknown as number, null as unknown as number]) {
      expect(() => createEnsoHttpBridge({ ...base, maxTrackedOps: bad })).toThrow(RangeError);
    }
    const one = createEnsoHttpBridge({ ...base, maxTrackedOps: 1 });
    expect(one.status().queuedCommands).toBe(0);

    const { bridge, connect } = setup();
    connect();
    const zero = await bridge.enqueueAct([A], { waitMs: 0 });
    expect('opId' in zero).toBe(false);
    expect('duplicate' in zero).toBe(false);
    const timeout = await bridge.enqueueAct([A], { waitMs: 5 });
    expect(timeout).toMatchObject({ ok: false, error: 'ack-timeout' });
    expect('opId' in timeout).toBe(false);
    expect('duplicate' in timeout).toBe(false);
  });

  it('静态断言：runtime src 可执行源码无 node:／process.，package.json 依赖未增', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const runtimeRoot = path.resolve(here, '..', '..');
    const srcRoot = path.join(runtimeRoot, 'src');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full.endsWith('.ts')) files.push(full);
      }
    };
    walk(srcRoot);
    expect(files.length).toBeGreaterThan(0);
    const stripComments = (text: string): string =>
      text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      const where = path.relative(runtimeRoot, file);
      expect(code, where).not.toMatch(/\bnode:/);
      expect(code, where).not.toMatch(/\bprocess\./);
    }
    const pkg = JSON.parse(readFileSync(path.join(runtimeRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toEqual({ '@mildwinter/enso': 'workspace:*' });
    expect(pkg.devDependencies).toBeUndefined();
  });
});
