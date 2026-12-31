/**
 * W-249 B5 · 共享 HTTP ENSO 桥适配器测试
 *
 * 覆盖：无页面明确报错（含 waitMs=0，修 W-242 B-3）、排队顺序与 pull 上限、
 * 乱序 ack 精确解耦、超时/迟到 ack、页面更换清队列、旧实例/旧 pushSeq 丢弃、
 * 配置先校验待确认、失败可重试不落账、模式切换原子清旧队列、reset 原子清旧待消费、
 * dispose 明确结束等待、并发等待不串结果。
 */
import { describe, expect, it } from 'vitest';
import {
  createEnsoHttpBridge,
  type BridgeConfig,
  type BridgeDeliveryResult,
} from '../../src/host/enso-http-bridge.js';

const A = { kind: 'wait', params: {} };

function setup() {
  let now = 1_000_000;
  const bridge = createEnsoHttpBridge({
    now: () => now,
    connectionTimeoutMs: 100,
    defaultWaitMs: 20,
    maxWaitMs: 50,
    maxCommandsPerPull: 2,
  });
  const connect = (id = 'p1') => {
    bridge.hello({ pageInstanceId: id, nowMs: now });
    bridge.push({ pageInstanceId: id, pushSeq: 1, snapshot: { frame: 0 }, nowMs: now });
  };
  return { bridge, connect, advance: (ms: number) => { now += ms; }, now: () => now };
}

const settle = (p: Promise<BridgeDeliveryResult>) => p;

describe('W-249 B5 · createEnsoHttpBridge', () => {
  it('无页面：waitMs=0 与 waitMs>0 都明确 browser-not-connected，不入队、不假 live', async () => {
    const { bridge } = setup();
    for (const waitMs of [0, 20]) {
      const r = await bridge.enqueueAct([A], { waitMs });
      expect(r).toMatchObject({ ok: false, live: false, queued: false, error: 'browser-not-connected' });
    }
    expect(bridge.status().queuedCommands).toBe(0);
  });

  it('连接后 enqueue（waitMs=0）→ pull 按 cmdId 升序、有上限；同 since 不重复', () => {
    const { bridge, connect } = setup();
    connect();
    const results: BridgeDeliveryResult[] = [];
    for (let i = 0; i < 3; i++) {
      void bridge.enqueueAct([A], { waitMs: 0 }).then((r) => results.push(r));
    }
    expect(results.length).toBe(0); // 异步微任务尚未执行
    const pull = bridge.pull(0);
    expect(pull.items.map((c) => c.cmdId)).toEqual([1, 2]);
    expect(pull.items.map((c) => c.batchId)).toEqual([1, 2]);
    const pull2 = bridge.pull(pull.items.at(-1)!.cmdId);
    expect(pull2.items.map((c) => c.cmdId)).toEqual([3]);
    expect(bridge.pull(3).items).toEqual([]);
  });

  it('乱序 ack 精确解耦：batch2 先回不影响 batch1；重复 ack 去重', async () => {
    const { bridge, connect } = setup();
    connect();
    const p1 = bridge.enqueueAct([{ kind: 'a' }], { waitMs: 40 });
    const p2 = bridge.enqueueAct([{ kind: 'b' }], { waitMs: 40 });
    const [r1, r2] = await Promise.all([
      (async () => {
        await Promise.resolve();
        bridge.push({
          pageInstanceId: 'p1', pushSeq: 2,
          acks: [{ batchId: 2, type: 'act', outcomes: [{ index: 0, kind: 'b', applied: true }] }],
        });
        return p2;
      })(),
      (async () => {
        await Promise.resolve();
        bridge.push({
          pageInstanceId: 'p1', pushSeq: 3,
          acks: [{ batchId: 1, type: 'act', outcomes: [{ index: 0, kind: 'a', applied: true }] }],
        });
        return p1;
      })(),
    ]);
    expect(r1).toMatchObject({ ok: true, queued: false, batchId: 2 });
    expect(r1.results).toEqual([{ index: 0, kind: 'b', applied: true }]);
    expect(r2).toMatchObject({ ok: true, batchId: 1 });
    expect(r2.results).toEqual([{ index: 0, kind: 'a', applied: true }]);
    // 重复 ack：不二次 resolve，只计 duplicate
    const dup = bridge.push({
      pageInstanceId: 'p1', pushSeq: 4,
      acks: [{ batchId: 1, type: 'act', outcomes: [] }],
    });
    expect(dup.duplicateAcks).toBe(1);
    expect(bridge.status().pendingWaits).toBe(0);
  });

  it('超时明确返回 ack-timeout；迟到 ack 记为 lateAck 不二次成功', async () => {
    const { bridge, connect } = setup();
    connect();
    const r = await bridge.enqueueAct([A], { waitMs: 10 });
    expect(r).toMatchObject({ ok: false, error: 'ack-timeout', queued: true });
    const late = bridge.push({ pageInstanceId: 'p1', pushSeq: 2, acks: [{ batchId: 1, type: 'act', outcomes: [] }] });
    expect(late.resolved).toBe(0);
    expect(bridge.status().lateAcks).toBe(1);
  });

  it('页面更换：旧等待明确 page-replaced、队列清空、epoch 递增、已提交配置保留', async () => {
    const { bridge, connect, advance } = setup();
    connect('p1');
    const waiting = bridge.enqueueAct([A], { waitMs: 1000 });
    const submitted = bridge.submitConfig({ speedMultiplier: 2 });
    expect(submitted.ok).toBe(true);
    const hello = bridge.hello({ pageInstanceId: 'p2', nowMs: 1_000_010 });
    expect(hello.epoch).toBe(2);
    expect(hello.clearedCommands).toBe(1);
    expect(hello.pendingConfig).toBe(false);
    expect(hello.config.speedMultiplier).toBe(1); // 已提交配置保留（页面自报倍速未给）
    const r = await waiting;
    expect(r).toMatchObject({ ok: false, error: 'page-replaced' });
    expect(bridge.connected()).toBe(true); // 新页面 hello 刚发生（新鲜期），但旧 push 不再计数
    advance(150);
    expect(bridge.connected()).toBe(false);
  });

  it('旧实例 push / 旧 pushSeq 一律丢弃，快照不被旧页面覆盖', () => {
    const { bridge, connect } = setup();
    connect('p1');
    const hello = bridge.hello({ pageInstanceId: 'p2' });
    expect(hello.epoch).toBe(2);
    const stale = bridge.push({ pageInstanceId: 'p1', pushSeq: 99, snapshot: { frame: 999 } });
    expect(stale).toMatchObject({ ok: false, error: 'stale-instance' });
    const ok = bridge.push({ pageInstanceId: 'p2', pushSeq: 1, snapshot: { frame: 1 } });
    expect(ok.ok).toBe(true);
    const older = bridge.push({ pageInstanceId: 'p2', pushSeq: 0, snapshot: { frame: 0 } });
    expect(older).toMatchObject({ ok: false, error: 'stale-push' });
  });

  it('配置：非法先拒且不落账；合法待确认；失败可重试；确认后才提交', () => {
    const { bridge, connect } = setup();
    connect();
    const seq0 = bridge.status().config.configSeq;
    for (const bad of [
      { controlMode: 'bogus' },
      { speedMultiplier: 0 },
      { speedMultiplier: 99 },
      { speedMultiplier: Number.NaN },
      { paused: 'yes' },
      { policyId: '' },
      { unknownKey: 1 },
    ]) {
      expect(bridge.submitConfig(bad as never).ok).toBe(false);
    }
    expect(bridge.status().config.configSeq).toBe(seq0);
    expect(bridge.status().pendingConfig).toBeNull();

    const submitted = bridge.submitConfig({ controlMode: 'external', speedMultiplier: 4, paused: true });
    expect(submitted.ok).toBe(true);
    expect(submitted.configSeq).toBe(seq0 + 1);
    const status = bridge.status();
    expect(status.config.speedMultiplier).toBe(1); // 未确认，不落账
    expect(status.pendingConfig?.speedMultiplier).toBe(4);
    // 失败确认：保留待确认、可重试
    expect(bridge.ackConfig({ pageInstanceId: 'p1', configSeq: submitted.configSeq!, applied: false }))
      .toMatchObject({ ok: true, committed: false, pending: true });
    // 重新提交：seq 递增
    const retry = bridge.submitConfig({ speedMultiplier: 6 });
    expect(retry.configSeq).toBe(submitted.configSeq! + 1);
    // 旧 seq 确认：stale-config
    expect(bridge.ackConfig({ pageInstanceId: 'p1', configSeq: submitted.configSeq!, applied: true }))
      .toMatchObject({ ok: false, error: 'stale-config' });
    // 正确确认：提交
    const committed = bridge.ackConfig({ pageInstanceId: 'p1', configSeq: retry.configSeq!, applied: true });
    expect(committed).toMatchObject({ ok: true, committed: true, pending: false });
    expect(bridge.status().config.speedMultiplier).toBe(6);
    expect(bridge.status().pendingConfig).toBeNull();
  });

  it('模式切换确认后原子清掉旧待消费命令（superseded），防旧动作在新模式下执行', async () => {
    const { bridge, connect } = setup();
    connect();
    const waiting = bridge.enqueueAct([A], { waitMs: 1000 });
    const submitted = bridge.submitConfig({ controlMode: 'manual' });
    const ack = bridge.ackConfig({ pageInstanceId: 'p1', configSeq: submitted.configSeq!, applied: true });
    expect(ack.committed).toBe(true);
    const result = await waiting;
    expect(result).toMatchObject({ ok: false, error: 'superseded' });
    expect(bridge.status().queuedCommands).toBe(0);
  });

  it('reset 成功回执：原子清掉其余待消费命令与旧快照', async () => {
    const { bridge, connect } = setup();
    connect();
    const pendingAct = bridge.enqueueAct([A], { waitMs: 1000 });
    const reset = bridge.enqueueReset(42, { waitMs: 1000 });
    bridge.push({
      pageInstanceId: 'p1', pushSeq: 2,
      acks: [{ batchId: 2, type: 'reset', snapshot: { frame: 0 } }],
    });
    expect(await reset).toMatchObject({ ok: true, type: 'reset' });
    expect(await pendingAct).toMatchObject({ ok: false, error: 'superseded' });
    expect(bridge.status().queuedCommands).toBe(0);
  });

  it('dispose：所有等待明确 disposed，后续下发直接拒绝', async () => {
    const { bridge, connect } = setup();
    connect();
    const waiting = bridge.enqueueAct([A], { waitMs: 1000 });
    bridge.dispose();
    expect(await waiting).toMatchObject({ ok: false, error: 'disposed' });
    expect(await bridge.enqueueAct([A], { waitMs: 0 })).toMatchObject({ ok: false, error: 'disposed' });
    expect(bridge.connected()).toBe(false);
  });

  it('并发等待不串结果：只回一个，另一个超时，各自错误/成功独立', async () => {
    const { bridge, connect } = setup();
    connect();
    const a = bridge.enqueueAct([{ kind: 'a' }], { waitMs: 40 });
    const b = bridge.enqueueAct([{ kind: 'b' }], { waitMs: 10 });
    bridge.push({ pageInstanceId: 'p1', pushSeq: 2, acks: [{ batchId: 1, type: 'act', outcomes: [{ index: 0, kind: 'a' }] }] });
    expect(await a).toMatchObject({ ok: true, batchId: 1 });
    expect(await b).toMatchObject({ ok: false, error: 'ack-timeout', batchId: 2 });
  });

  it('waitMs 非法值回退默认且被上限截断；actions 空/非数组拒绝', async () => {
    const { bridge, connect } = setup();
    connect();
    expect(await bridge.enqueueAct([], { waitMs: 0 })).toMatchObject({ ok: false, error: 'invalid-actions' });
    expect(await bridge.enqueueAct('nope' as never, { waitMs: 0 })).toMatchObject({ ok: false, error: 'invalid-actions' });
    const r = await bridge.enqueueAct([A], { waitMs: Number.NaN });
    expect(r.queued).toBe(true); // 回退默认 20ms 后等待（未回 ack 会超时）
    const seedBad = await bridge.enqueueReset(-1, { waitMs: 0 });
    expect(seedBad).toMatchObject({ ok: false, error: 'invalid-seed' });
  });

  it('连接新鲜度：超过 connectionTimeoutMs 即视为无页面', async () => {
    const { bridge, connect, advance } = setup();
    connect();
    expect(bridge.connected()).toBe(true);
    advance(150);
    expect(bridge.connected()).toBe(false);
    expect(await bridge.enqueueAct([A], { waitMs: 0 })).toMatchObject({ ok: false, error: 'browser-not-connected' });
  });

  it('同实例 hello 不清队列（页面短暂重连不丢已排队命令）', () => {
    const { bridge, connect } = setup();
    connect('p1');
    void bridge.enqueueAct([A], { waitMs: 0 });
    const hello = bridge.hello({ pageInstanceId: 'p1' });
    expect(hello.clearedCommands).toBe(0);
    expect(bridge.pull(0).items.length).toBe(1);
  });

  it('页面 hello 自报倍速只在无待确认配置时作为已提交配置修正', () => {
    const { bridge } = setup();
    bridge.hello({ pageInstanceId: 'p1', speedMultiplier: 2 });
    const config: BridgeConfig = bridge.status().config;
    expect(config.speedMultiplier).toBe(2);
    bridge.hello({ pageInstanceId: 'p2', speedMultiplier: 4 });
    expect(bridge.status().config.speedMultiplier).toBe(4);
  });
});

describe('W-249 B5 · 最小集成（fake transport：页面循环 pull→消费→push）', () => {
  it('三条动作经页面帧边界逐批消费，全部拿到回执、队列清空、快照推进', async () => {
    let now = 2_000_000;
    const bridge = createEnsoHttpBridge({ now: () => now, defaultWaitMs: 50 });
    bridge.hello({ pageInstanceId: 'page-A', nowMs: now });
    bridge.push({ pageInstanceId: 'page-A', pushSeq: 1, snapshot: { frame: 0 }, nowMs: now });

    const waits = [
      bridge.enqueueAct([{ kind: 'accept-order' }], { waitMs: 50 }),
      bridge.enqueueAct([{ kind: 'set-route' }], { waitMs: 50 }),
      bridge.enqueueAct([{ kind: 'drive' }], { waitMs: 50 }),
    ];
    // 假页面：按 pull 顺序在"帧边界"逐条消费，逐条 push ack（模拟真实页面循环）
    let cursor = 0;
    let pushSeq = 1;
    for (let frame = 1; frame <= 3; frame++) {
      const pulled = bridge.pull(cursor);
      const cmd = pulled.items[0];
      expect(cmd).toBeDefined();
      cursor = cmd!.cmdId;
      now += 10;
      pushSeq += 1;
      bridge.push({
        pageInstanceId: 'page-A',
        pushSeq,
        nowMs: now,
        snapshot: { frame },
        acks: [{ batchId: cmd!.batchId, type: 'act', outcomes: [{ index: 0, kind: cmd!.actions![0]!.kind, applied: true }] }],
      });
    }
    const results = await Promise.all(waits);
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(results.map((r) => (r.results as Array<{ kind: string }>)[0]!.kind))
      .toEqual(['accept-order', 'set-route', 'drive']);
    expect(bridge.status().queuedCommands).toBe(0);
    expect(bridge.status().pendingWaits).toBe(0);
    expect(bridge.status().lastPushSeq).toBe(4);
  });
});
