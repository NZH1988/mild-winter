/**
 * W-255 · 官方宿主泵与 Provider 绑定面测试（阶段十六 · S 级）
 *
 * 依据：`docs/02-运行时规范.md §4.7` 与 `docs/工单/W-255-阶段十六-官方宿主泵与Provider绑定面-小美-20261226.md`
 *
 * 覆盖：
 *   1. 顺序探针：单 tick 六相位完整顺序；tick F 采样动作 F+1 消费才生效（同 tick 不生效）；
 *      advance / stepOnce / advanceTick 三入口同相位、同序列；advanceTick 不碰累积器。
 *   2. 输入语义：undefined 跳过 vs null/[] 空采样；同帧多条动作按序逐条 act、后续不丢；
 *      act 受理/拒绝结果可观测；采样只在相位 5 且读取相位 4 发布的同一快照。
 *   3. 所有权/dispose：自建 loop 拥有并释放；外部注入必须显式声明，external 不代销毁且归还钩子；
 *      dispose 幂等；销毁后泵受管方法抛 pump-disposed、provider 五方法抛 provider-disposed；
 *      无鬼帧、双消费、重复 act。
 *   4. reset：provider、tick/累积器、待消费意图、输入游标与泵观测状态同时回到初始；
 *      reset 后同 seed 同输入与全新局同序列。
 *   5. 结构兼容：句柄结构兼容 playtest.createWithPump 形状（本地结构类型编译期校验，不 import playtest），
 *      同局 provider / advanceTick 引用 identity 一致。
 */
import { describe, expect, it } from 'vitest';
import {
  EnsoLifecycleError,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import {
  EnsoHostPumpError,
  QueueInputSource,
  RunLoop,
  ScriptedInputSource,
  createEnsoHostPump,
  type EnsoHostPump,
  type EnsoHostPumpInput,
  type EnsoHostPumpSource,
  type HostPumpActionRecord,
} from '../../src/index.js';

/* ─────────────────────────── 测试夹具 ─────────────────────────── */

interface FakeState {
  readonly counter: number;
  readonly applied: readonly string[];
  readonly lastApplied: string | null;
  readonly seed: number;
}

interface FakeProvider extends EnsoProvider {
  /** 相位/调用顺序探针日志。 */
  readonly log: string[];
  /** 已受理但尚未被消费的意图（由 consumePending 应用）。 */
  readonly pending: EnsoAction[];
  readonly counts: {
    snapshot: number;
    act: number;
    reset: number;
    consume: number;
  };
  readonly resetOptions: Array<{ readonly seed?: number } | undefined>;
  /** 相位 2 的宿主 step 钩子调用它：推进 provider 自己的逻辑帧。 */
  step(_dt: number): void;
  /** 相位 1 的宿主 consumeIntents 钩子调用它：把待消费意图按序落账。 */
  consumePending(): void;
}

function createFakeProvider(id = 'fake-host-pump'): FakeProvider {
  let frame = 0;
  let counter = 0;
  let applied: string[] = [];
  let lastApplied: string | null = null;
  let seed = 0;
  let pending: EnsoAction[] = [];
  const log: string[] = [];
  const counts = { snapshot: 0, act: 0, reset: 0, consume: 0 };
  const resetOptions: Array<{ readonly seed?: number } | undefined> = [];

  const provider: FakeProvider = {
    log,
    get pending(): EnsoAction[] {
      return pending;
    },
    counts,
    resetOptions,
    describe(): EnsoDescriptor {
      return {
        id,
        ensoVersion: '1.0',
        timeModel: 'realtime',
        actionKinds: ['inc', 'dec', 'bad'],
        deterministic: true,
        summary: 'W-255 fake provider（六相位探针用）',
      };
    },
    snapshot(): EnsoSnapshot {
      counts.snapshot += 1;
      log.push('4:snapshot');
      const state: FakeState = { counter, applied: [...applied], lastApplied, seed };
      return {
        frame: frame as EnsoFrame,
        status: { phase: 'playing' },
        state: { ...state },
      };
    },
    actions(): readonly EnsoAction[] {
      return [{ kind: 'inc' }, { kind: 'dec' }, { kind: 'bad' }];
    },
    act(action: EnsoAction): EnsoResult {
      counts.act += 1;
      log.push(`6:act:${action.kind}`);
      if (action.kind === 'bad') {
        return { ok: false, rejected: 'unknown-kind' };
      }
      pending.push(action);
      return { ok: true };
    },
    reset(options?: { readonly seed?: number }): void {
      counts.reset += 1;
      resetOptions.push(options);
      log.length = 0;
      frame = 0;
      counter = 0;
      applied = [];
      lastApplied = null;
      pending = [];
      seed = options?.seed ?? 0;
    },
    step(_dt: number): void {
      log.push('2:provider.step');
      frame += 1;
    },
    consumePending(): void {
      counts.consume += 1;
      const batch = pending;
      pending = [];
      for (const action of batch) {
        log.push(`1:consume-apply:${action.kind}`);
        if (action.kind === 'inc') counter += 1;
        else if (action.kind === 'dec') counter -= 1;
        applied.push(action.kind);
        lastApplied = action.kind;
      }
    },
  };
  return provider;
}

interface Probe {
  readonly pump: EnsoHostPump;
  readonly fake: FakeProvider;
  readonly log: string[];
  readonly publishedCounters: number[];
  readonly publishedSnapshots: EnsoSnapshot[];
  readonly sampledSnapshots: EnsoSnapshot[];
  readonly sampleFrames: number[];
}

/**
 * 探针泵：把六相位每一步都记进同一条 log，顺序一目了然：
 *   1:consume@F → 2:step@F → 2:provider.step → 3:flush@F → 4:snapshot → 4:publish@F
 *   → 5:sample@F → 6:act:<kind>
 */
function createProbe(
  sample: (frame: number, snapshot: EnsoSnapshot) => EnsoHostPumpInput,
  options: { readonly samplingPolicy?: { readonly sampleEveryNthTick: number } } = {},
): Probe {
  const fake = createFakeProvider();
  const log = fake.log;
  const publishedCounters: number[] = [];
  const publishedSnapshots: EnsoSnapshot[] = [];
  const sampledSnapshots: EnsoSnapshot[] = [];
  const sampleFrames: number[] = [];
  const source: EnsoHostPumpSource = {
    sample(frame: number, snapshot: EnsoSnapshot): EnsoHostPumpInput {
      log.push(`5:sample@${frame}`);
      sampleFrames.push(frame);
      sampledSnapshots.push(snapshot);
      return sample(frame, snapshot);
    },
  };
  const pump = createEnsoHostPump({
    provider: fake,
    source,
    ...(options.samplingPolicy !== undefined ? { samplingPolicy: options.samplingPolicy } : {}),
    onConsumeIntents(frame: number): void {
      log.push(`1:consume@${frame}`);
      fake.consumePending();
    },
    onStep(dt: number, frame: number): void {
      log.push(`2:step@${frame}`);
      fake.step(dt);
    },
    onFlushFrameEnd(frame: number): void {
      log.push(`3:flush@${frame}`);
    },
    onPublishSnapshot(snapshot: EnsoSnapshot, frame: number): void {
      log.push(`4:publish@${frame}`);
      publishedSnapshots.push(snapshot);
      publishedCounters.push(snapshot.state['counter'] as number);
    },
  });
  return { pump, fake, log, publishedCounters, publishedSnapshots, sampledSnapshots, sampleFrames };
}

function counterOf(snapshot: EnsoSnapshot | undefined): number | undefined {
  return snapshot?.state['counter'] as number | undefined;
}

/* ─────────────────────── 1. 六相位与顺序探针 ─────────────────────── */

describe('W-255 官方宿主泵 · 六相位与顺序探针', () => {
  it('单 tick 严格六相位顺序；tick F 采样动作到 F+1 第 1 步才消费，同 tick 不生效', () => {
    const probe = createProbe((frame) => (frame === 0 ? { kind: 'inc' } : null));
    probe.pump.advanceTick(2);

    expect(probe.log).toEqual([
      // tick 0：完整六相位（相位 4 先取快照并发布，相位 5 采样，相位 6 act 只入队）
      '1:consume@0',
      '2:step@0',
      '2:provider.step',
      '3:flush@0',
      '4:snapshot',
      '4:publish@0',
      '5:sample@0',
      '6:act:inc',
      // tick 1：第 1 步才消费上一帧入队的 inc，随后快照 1 才看得到效果
      '1:consume@1',
      '1:consume-apply:inc',
      '2:step@1',
      '2:provider.step',
      '3:flush@1',
      '4:snapshot',
      '4:publish@1',
      '5:sample@1',
    ]);

    // 同 tick 不生效：快照 0 发布时 counter 仍是 0；快照 1 才变成 1
    expect(probe.publishedCounters).toEqual([0, 1]);
    expect(counterOf(probe.publishedSnapshots[0])).toBe(0);
    expect(counterOf(probe.publishedSnapshots[1])).toBe(1);
    expect(probe.fake.counts.act).toBe(1);
    expect(probe.pump.records).toHaveLength(1);
    expect(probe.pump.records[0]).toMatchObject({
      frame: 0,
      index: 0,
      sourceId: 'input',
      kind: 'accepted',
      action: { kind: 'inc' },
      result: { ok: true },
    });
    expect(probe.pump.samples).toEqual([
      { frame: 0, kind: 'single', actionCount: 1, skipped: false },
      { frame: 1, kind: 'empty', actionCount: 0, skipped: false },
    ]);

    // 采样读到的就是相位 4 发布的那一份快照（同一对象引用），且每 tick 只取一次快照
    expect(probe.sampledSnapshots).toHaveLength(2);
    expect(probe.sampledSnapshots[0]).toBe(probe.publishedSnapshots[0]);
    expect(probe.sampledSnapshots[1]).toBe(probe.publishedSnapshots[1]);
    expect(probe.fake.counts.snapshot).toBe(2);
  });

  it('advance / stepOnce / advanceTick 三入口走同一六相位、产生同序列', () => {
    const script = (frame: number): EnsoHostPumpInput => {
      if (frame === 0) return { kind: 'inc' };
      if (frame === 1) return [{ kind: 'inc' }, { kind: 'dec' }];
      return null;
    };

    const viaAdvance = createProbe(script);
    viaAdvance.pump.advance(3 / 60);

    const viaStepOnce = createProbe(script);
    for (let i = 0; i < 3; i += 1) viaStepOnce.pump.stepOnce();

    const viaAdvanceTick = createProbe(script);
    viaAdvanceTick.pump.advanceTick(3);

    for (const probe of [viaAdvance, viaStepOnce, viaAdvanceTick]) {
      expect(probe.pump.loop.frame).toBe(3);
      // advance(3/60) 逐帧减 dt 会留下 1e-18 量级浮点残差（RunLoop 既有算法），按近似归零断言
      expect(probe.pump.loop.accumulator).toBeCloseTo(0, 12);
    }
    expect(viaStepOnce.log).toEqual(viaAdvance.log);
    expect(viaAdvanceTick.log).toEqual(viaAdvance.log);
    expect(viaStepOnce.publishedCounters).toEqual(viaAdvance.publishedCounters);
    expect(viaAdvanceTick.publishedCounters).toEqual(viaAdvance.publishedCounters);
    expect(viaStepOnce.pump.records).toEqual(viaAdvance.pump.records);
    expect(viaAdvanceTick.pump.records).toEqual(viaAdvance.pump.records);
    expect(viaStepOnce.pump.samples).toEqual(viaAdvance.pump.samples);
    expect(viaAdvanceTick.pump.samples).toEqual(viaAdvance.pump.samples);
    // 非空跑前置：三入口都真的采样并投递过动作（frame1 的 inc+dec 相互抵消，counter 停在 1）
    expect(viaAdvance.pump.records.length).toBe(3);
    expect(viaAdvance.publishedCounters).toEqual([0, 1, 1]);
  });

  it('advanceTick / stepOnce 不碰墙钟累积器，advance 走累积器', () => {
    const probe = createProbe(() => null);
    // 1/120 秒不足一帧：advance 只累积、不推进
    const first = probe.pump.advance(1 / 120);
    expect(first.ticks).toBe(0);
    expect(probe.pump.loop.frame).toBe(0);
    const accBefore = probe.pump.loop.accumulator;
    expect(accBefore).toBeCloseTo(1 / 120, 12);

    // advanceTick 与 stepOnce 只走精确固定步，累积器原封不动
    probe.pump.advanceTick(2);
    expect(probe.pump.loop.frame).toBe(2);
    expect(probe.pump.loop.accumulator).toBe(accBefore);
    probe.pump.stepOnce();
    expect(probe.pump.loop.frame).toBe(3);
    expect(probe.pump.loop.accumulator).toBe(accBefore);

    // 再 advance 1/60：累积器 1/120+2/120=3/120，恰好推进 1 帧并留下 1/120
    const second = probe.pump.advance(1 / 60);
    expect(second.ticks).toBe(1);
    expect(probe.pump.loop.frame).toBe(4);
    expect(probe.pump.loop.accumulator).toBeCloseTo(1 / 120, 12);

    // 非法 count 显式失败
    expect(() => probe.pump.advanceTick(-1)).toThrow(RangeError);
    expect(() => probe.pump.advanceTick(1.5)).toThrow(RangeError);
    const frameBeforeZero = probe.pump.loop.frame;
    probe.pump.advanceTick(0);
    expect(probe.pump.loop.frame).toBe(frameBeforeZero);
  });

  it('采样节奏由 AiDriver 管：sampleEveryNthTick=2 只在偶数帧采样，奇数帧 undefined 跳过', () => {
    const probe = createProbe(() => ({ kind: 'inc' }), {
      samplingPolicy: { sampleEveryNthTick: 2 },
    });
    probe.pump.advanceTick(4);
    expect(probe.sampleFrames).toEqual([0, 2]);
    expect(probe.fake.counts.act).toBe(2);
    expect(probe.pump.records.map((record) => record.frame)).toEqual([0, 2]);
    expect(probe.pump.samples).toEqual([
      { frame: 0, kind: 'single', actionCount: 1, skipped: false },
      { frame: 1, kind: 'undefined', actionCount: 0, skipped: true },
      { frame: 2, kind: 'single', actionCount: 1, skipped: false },
      { frame: 3, kind: 'undefined', actionCount: 0, skipped: true },
    ]);
    expect(probe.pump.samplingPolicy).toEqual({ sampleEveryNthTick: 2 });
  });
});

/* ─────────────────────────── 2. 输入语义 ─────────────────────────── */

describe('W-255 官方宿主泵 · 输入语义', () => {
  it('undefined 与 null/[] 有区别：undefined 跳过，null/[] 为采样空动作，均不调用 act', () => {
    const inputs: EnsoHostPumpInput[] = [
      undefined,
      null,
      [],
      { kind: 'inc' },
    ];
    const probe = createProbe((frame) => inputs[frame]);
    probe.pump.advanceTick(4);

    // 只有 frame=3 的单条动作触发了 act
    expect(probe.fake.counts.act).toBe(1);
    expect(probe.pump.records).toHaveLength(1);
    expect(probe.pump.records[0]).toMatchObject({ frame: 3, action: { kind: 'inc' } });
    expect(probe.pump.samples).toEqual([
      { frame: 0, kind: 'undefined', actionCount: 0, skipped: true },
      { frame: 1, kind: 'empty', actionCount: 0, skipped: false },
      { frame: 2, kind: 'empty', actionCount: 0, skipped: false },
      { frame: 3, kind: 'single', actionCount: 1, skipped: false },
    ]);
  });

  it('同帧多条 readonly EnsoAction[] 按确定顺序逐条 provider.act，全部入队、后续不丢', () => {
    const batch: readonly EnsoAction[] = [
      { kind: 'inc' },
      { kind: 'dec' },
      { kind: 'bad' },
      { kind: 'inc' },
    ];
    const probe = createProbe((frame) => (frame === 0 ? batch : null));
    const seen: HostPumpActionRecord[] = [];
    const probeWithHook = (() => {
      const fake = createFakeProvider();
      const log = fake.log;
      const pump = createEnsoHostPump({
        provider: fake,
        source: { sample: (frame) => (frame === 0 ? batch : null) },
        onConsumeIntents: (frame) => {
          log.push(`1:consume@${frame}`);
          fake.consumePending();
        },
        onStep: (dt, frame) => {
          log.push(`2:step@${frame}`);
          fake.step(dt);
        },
        onFlushFrameEnd: (frame) => log.push(`3:flush@${frame}`),
        onPublishSnapshot: (_snapshot, frame) => log.push(`4:publish@${frame}`),
        onAction: (record) => seen.push(record),
      });
      return { pump, fake, log };
    })();

    probeWithHook.pump.advanceTick(2);

    // 4 条动作逐条 act（不是只取 [0]）
    expect(probeWithHook.fake.counts.act).toBe(4);
    expect(probeWithHook.log.filter((entry) => entry.startsWith('6:act:'))).toEqual([
      '6:act:inc',
      '6:act:dec',
      '6:act:bad',
      '6:act:inc',
    ]);
    const records = probeWithHook.pump.records;
    expect(records).toHaveLength(4);
    expect(records.map((record) => record.index)).toEqual([0, 1, 2, 3]);
    expect(records.map((record) => record.frame)).toEqual([0, 0, 0, 0]);
    expect(records.map((record) => record.kind)).toEqual([
      'accepted',
      'accepted',
      'rejected',
      'accepted',
    ]);
    expect(records[2]).toMatchObject({
      action: { kind: 'bad' },
      kind: 'rejected',
      reason: 'unknown-kind',
      result: { ok: false, rejected: 'unknown-kind' },
    });
    // onAction 可观测：4 条按序回调
    expect(seen).toEqual(records);
    expect(probeWithHook.pump.samples[0]).toEqual({
      frame: 0,
      kind: 'batch',
      actionCount: 4,
      skipped: false,
    });

    // 后续动作全部入队：F+1 第 1 步按原序逐条消费（inc, dec, inc → counter=1）
    const after = probeWithHook.pump.provider.snapshot();
    expect(after.state['counter']).toBe(1);
    expect(after.state['applied']).toEqual(['inc', 'dec', 'inc']);
    expect(after.state['lastApplied']).toBe('inc');
    expect(probeWithHook.fake.pending).toHaveLength(0);

    // 另一只探针确认批次后帧序正常
    probe.pump.advanceTick(2);
    expect(probe.fake.counts.act).toBe(4);
  });

  it('缺省无 source：每帧无新采样，不调用 act', () => {
    const fake = createFakeProvider();
    const pump = createEnsoHostPump({ provider: fake });
    pump.advanceTick(2);
    expect(fake.counts.act).toBe(0);
    expect(pump.records).toHaveLength(0);
    expect(pump.samples).toEqual([
      { frame: 0, kind: 'undefined', actionCount: 0, skipped: true },
      { frame: 1, kind: 'undefined', actionCount: 0, skipped: true },
    ]);
  });

  it('AI 与真人共用同一 InputSource 管线：ScriptedInputSource 与 QueueInputSource 都走相位 5 采样 → provider.act', () => {
    // AI：ScriptedInputSource<EnsoAction>（旧模板同款输入源类型可直接作官方泵 source）
    const aiFake = createFakeProvider();
    const aiPump = createEnsoHostPump({
      provider: aiFake,
      source: new ScriptedInputSource<EnsoAction>([], { kind: 'inc' }),
      onConsumeIntents: () => aiFake.consumePending(),
      onStep: (dt) => aiFake.step(dt),
    });
    aiPump.advanceTick(2);
    expect(
      aiPump.records.map((record) => ({
        frame: record.frame,
        sourceId: record.sourceId,
        kind: record.action.kind,
      })),
    ).toEqual([
      { frame: 0, sourceId: 'input', kind: 'inc' },
      { frame: 1, sourceId: 'input', kind: 'inc' },
    ]);
    expect(aiPump.provider.snapshot().state['counter']).toBe(1); // 帧 0 的 inc 到帧 1 才消费

    // 真人：QueueInputSource（事件到达入队，只在帧边界采样；一次采样取队首一个）
    const humanFake = createFakeProvider();
    const queue = new QueueInputSource<EnsoHostPumpInput>(null);
    queue.push({ kind: 'inc' });
    const humanPump = createEnsoHostPump({
      provider: humanFake,
      source: queue,
      onConsumeIntents: () => humanFake.consumePending(),
      onStep: (dt) => humanFake.step(dt),
    });
    humanPump.advanceTick(1);
    expect(humanPump.records).toHaveLength(1);
    expect(humanPump.records[0]).toMatchObject({
      frame: 0,
      sourceId: 'input',
      action: { kind: 'inc' },
    });
    humanPump.advanceTick(1);
    expect(humanPump.provider.snapshot().state['counter']).toBe(1);
    expect(humanPump.samples.map((sample) => sample.kind)).toEqual(['single', 'empty']);
  });

  it('submitAction 只入队不推进时钟，受理/拒绝均可观测', () => {
    const fake = createFakeProvider();
    const pump = createEnsoHostPump({
      provider: fake,
      onConsumeIntents: () => fake.consumePending(),
      onStep: (dt) => fake.step(dt),
    });
    const before = pump.provider.snapshot();
    const accepted = pump.submitAction({ kind: 'inc' });
    expect(accepted).toEqual({ ok: true });
    // 受理≠生效：世界状态与帧号没变，意图只在待消费队列
    const afterAct = pump.provider.snapshot();
    expect(afterAct.state['counter']).toBe(before.state['counter']);
    expect(afterAct.frame).toBe(before.frame);
    expect(fake.pending).toHaveLength(1);
    expect(pump.records[0]).toMatchObject({
      frame: 0,
      index: 0,
      sourceId: 'host',
      kind: 'accepted',
      action: { kind: 'inc' },
    });

    const rejected = pump.submitAction({ kind: 'bad' });
    expect(rejected).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(pump.records[1]).toMatchObject({
      sourceId: 'host',
      kind: 'rejected',
      reason: 'unknown-kind',
    });

    // 下一 tick 第 1 步才消费
    pump.advanceTick(1);
    expect(pump.provider.snapshot().state['counter']).toBe(1);
    expect(pump.records).toHaveLength(2);
  });

  it('非法采样输入显式抛 invalid-input（不会只投一半批次）', () => {
    const fake = createFakeProvider();
    const pump = createEnsoHostPump({
      provider: fake,
      source: {
        sample: () => [{ kind: 'inc' }, 'not-an-action'] as unknown as EnsoHostPumpInput,
      },
    });
    let caught: unknown;
    try {
      pump.advanceTick(1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnsoHostPumpError);
    expect((caught as EnsoHostPumpError).code).toBe('invalid-input');
    expect(fake.counts.act).toBe(0);
  });
});

/* ─────────────────────── 3. 所有权与 dispose ─────────────────────── */

describe('W-255 官方宿主泵 · 所有权与 dispose', () => {
  it('自建 loop 默认归泵所有：dispose 一并释放；dispose 幂等', () => {
    const fake = createFakeProvider();
    const pump = createEnsoHostPump({ provider: fake });
    const loop = pump.loop;
    expect(loop).toBeInstanceOf(RunLoop);
    expect(loop.isDisposed).toBe(false);
    expect(pump.disposed).toBe(false);

    pump.dispose();
    expect(pump.disposed).toBe(true);
    expect(loop.isDisposed).toBe(true);
    expect(() => pump.dispose()).not.toThrow();
    expect(() => pump.dispose()).not.toThrow();
    expect(loop.isDisposed).toBe(true);
  });

  it('外部注入 loop：未声明所有权拒绝创建；external 不代销毁并归还先前钩子；owned 才由泵释放', () => {
    // 未声明 loopOwnership → 拒绝创建（未声明不得代销毁）
    const provider1 = createFakeProvider();
    const undeclared = new RunLoop({ step: () => undefined });
    let err: unknown;
    try {
      createEnsoHostPump({ provider: provider1, loop: undeclared });
    } catch (error) {
      err = error;
    }
    expect(err).toBeInstanceOf(EnsoHostPumpError);
    expect((err as EnsoHostPumpError).code).toBe('invalid-config');
    expect(undeclared.isDisposed).toBe(false);

    // 外部注入但已推进过（非全新）→ 拒绝半途接管
    const used = new RunLoop({ step: () => undefined });
    used.stepOnce();
    let freshErr: unknown;
    try {
      createEnsoHostPump({ provider: createFakeProvider(), loop: used, loopOwnership: 'external' });
    } catch (error) {
      freshErr = error;
    }
    expect(freshErr).toBeInstanceOf(EnsoHostPumpError);
    expect((freshErr as EnsoHostPumpError).code).toBe('external-loop-not-fresh');

    // 未注入 loop 却声明 external / 同时传 loopConfig → 拒绝
    expect(() =>
      createEnsoHostPump({ provider: createFakeProvider(), loopOwnership: 'external' }),
    ).toThrow(EnsoHostPumpError);
    expect(() =>
      createEnsoHostPump({
        provider: createFakeProvider(),
        loop: new RunLoop({ step: () => undefined }),
        loopOwnership: 'owned',
        loopConfig: { tickRate: 60 },
      }),
    ).toThrow(EnsoHostPumpError);

    // external：泵接管六相位，dispose 后不销毁外部 loop，且归还先前钩子
    const externalSteps: number[] = [];
    const externalLoop = new RunLoop({
      step: (dt: number) => externalSteps.push(dt),
    });
    const externalFake = createFakeProvider();
    const externalPump = createEnsoHostPump({
      provider: externalFake,
      loop: externalLoop,
      loopOwnership: 'external',
      source: { sample: () => ({ kind: 'inc' }) },
      onStep: (dt) => externalFake.step(dt),
    });
    expect(externalPump.loop).toBe(externalLoop);
    externalPump.advanceTick(2);
    expect(externalLoop.frame).toBe(2);
    expect(externalSteps).toEqual([]); // 泵接管期间走泵的 onStep，不走原钩子
    expect(externalFake.counts.act).toBe(2);

    externalPump.dispose();
    expect(externalPump.disposed).toBe(true);
    expect(externalLoop.isDisposed).toBe(false); // 不代销毁

    // 归还先前钩子：外部 loop 仍可被调用方使用，且不再触碰已销毁的泵/provider
    const snapshotCallsBefore = externalFake.counts.snapshot;
    const actCallsBefore = externalFake.counts.act;
    externalLoop.stepOnce();
    expect(externalSteps).toHaveLength(1);
    expect(externalSteps[0]).toBeCloseTo(1 / 60, 12);
    expect(externalFake.counts.snapshot).toBe(snapshotCallsBefore);
    expect(externalFake.counts.act).toBe(actCallsBefore);

    // owned：外部 loop 显式交给泵，dispose 时由泵释放
    const ownedLoop = new RunLoop({ step: () => undefined });
    const ownedPump = createEnsoHostPump({
      provider: createFakeProvider(),
      loop: ownedLoop,
      loopOwnership: 'owned',
    });
    expect(ownedLoop.isDisposed).toBe(false);
    ownedPump.dispose();
    expect(ownedLoop.isDisposed).toBe(true);
  });

  it('销毁后：泵受管方法抛 pump-disposed，provider 五方法抛 provider-disposed，无鬼帧/双消费/重复 act', () => {
    const probe = createProbe(() => ({ kind: 'inc' }));
    probe.pump.advanceTick(1);
    expect(probe.fake.counts.act).toBe(1);
    expect(probe.fake.counts.snapshot).toBe(1);
    expect(probe.pump.records).toHaveLength(1);

    probe.pump.dispose();

    const expectPumpDisposed = (fn: () => unknown): void => {
      let caught: unknown;
      try {
        fn();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EnsoHostPumpError);
      expect((caught as EnsoHostPumpError).code).toBe('pump-disposed');
    };
    expectPumpDisposed(() => probe.pump.advance(1 / 60));
    expectPumpDisposed(() => probe.pump.stepOnce());
    expectPumpDisposed(() => probe.pump.advanceTick(1));
    expectPumpDisposed(() => probe.pump.advanceTick(0));
    expectPumpDisposed(() => probe.pump.reset());
    expectPumpDisposed(() => probe.pump.reset({ seed: 3 }));
    expectPumpDisposed(() => probe.pump.submitAction({ kind: 'inc' }));

    // 销毁后没有任何新的帧推进/快照/act
    expect(probe.log).toHaveLength(8); // tick0 完整六相位日志不再增长
    expect(probe.fake.counts.act).toBe(1);
    expect(probe.fake.counts.snapshot).toBe(1);
    expect(probe.fake.counts.reset).toBe(0);

    // provider 五方法全部按 guardLifecycle 契约抛 provider-disposed，且不触达原 provider
    const expectProviderDisposed = (fn: () => unknown): void => {
      let caught: unknown;
      try {
        fn();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EnsoLifecycleError);
      expect((caught as EnsoLifecycleError).name).toBe('EnsoLifecycleError');
      expect((caught as EnsoLifecycleError).code).toBe('provider-disposed');
    };
    expectProviderDisposed(() => probe.pump.provider.describe());
    expectProviderDisposed(() => probe.pump.provider.snapshot());
    expectProviderDisposed(() => probe.pump.provider.actions());
    expectProviderDisposed(() => probe.pump.provider.act({ kind: 'inc' }));
    expectProviderDisposed(() => probe.pump.provider.reset());
    expect(probe.fake.counts.act).toBe(1);
    expect(probe.fake.counts.snapshot).toBe(1);
    expect(probe.fake.counts.reset).toBe(0);
  });

  it('tick 中途 dispose（相位 3 钩子内）：后续相位不触碰已释放 provider，无鬼帧', () => {
    const fake = createFakeProvider();
    let pump: EnsoHostPump | undefined;
    pump = createEnsoHostPump({
      provider: fake,
      source: { sample: () => ({ kind: 'inc' }) },
      onConsumeIntents: () => fake.consumePending(),
      onStep: (dt) => fake.step(dt),
      onFlushFrameEnd: () => {
        pump?.dispose();
      },
    });
    expect(() => pump?.advanceTick(1)).not.toThrow();
    expect(pump?.disposed).toBe(true);
    // 相位 4/5/6 都因 disposed 收手：没有新快照、没有 act、没有记录
    expect(fake.counts.snapshot).toBe(0);
    expect(fake.counts.act).toBe(0);
    expect(pump?.records).toHaveLength(0);
    expect(pump?.latestSnapshot).toBeUndefined();
  });
});

/* ─────────────────────────── 4. reset ─────────────────────────── */

class CursorSource implements EnsoHostPumpSource {
  private index = 0;
  resetCalls = 0;
  readonly script: readonly EnsoHostPumpInput[] = [
    { kind: 'inc' },
    { kind: 'dec' },
    null,
    { kind: 'inc' },
  ];

  sample(_frame: number, _snapshot: EnsoSnapshot): EnsoHostPumpInput {
    const value = this.script[this.index % this.script.length];
    this.index += 1;
    return value;
  }

  reset(): void {
    this.resetCalls += 1;
    this.index = 0;
  }
}

function createResetProbe() {
  const fake = createFakeProvider();
  const source = new CursorSource();
  const publishedCounters: number[] = [];
  const log = fake.log;
  const pump = createEnsoHostPump({
    provider: fake,
    source,
    onConsumeIntents: (frame) => {
      log.push(`1:consume@${frame}`);
      fake.consumePending();
    },
    onStep: (dt, frame) => {
      log.push(`2:step@${frame}`);
      fake.step(dt);
    },
    onFlushFrameEnd: (frame) => log.push(`3:flush@${frame}`),
    onPublishSnapshot: (snapshot, frame) => {
      log.push(`4:publish@${frame}`);
      publishedCounters.push(snapshot.state['counter'] as number);
    },
  });
  return { pump, fake, source, publishedCounters, log };
}

function runResetSequence(probe: ReturnType<typeof createResetProbe>, ticks: number) {
  // 测试侧观察数组不归泵管：reset 后重新起算，只比较 reset 之后的序列。
  probe.publishedCounters.length = 0;
  probe.pump.advanceTick(ticks);
  return {
    log: [...probe.log],
    publishedCounters: [...probe.publishedCounters],
    records: probe.pump.records.map((record) => ({
      frame: record.frame,
      index: record.index,
      sourceId: record.sourceId,
      kind: record.kind,
      action: record.action,
    })),
    samples: probe.pump.samples.map((sample) => ({ ...sample })),
    frame: probe.pump.loop.frame,
  };
}

describe('W-255 官方宿主泵 · reset', () => {
  it('reset 同时重置 provider、tick/累积器/待消费意图/输入游标与泵状态', () => {
    const probe = createResetProbe();
    probe.pump.advanceTick(2);
    // 人为留下非零累积器、待消费意图与输入游标
    probe.pump.advance(1 / 120);
    probe.pump.loop.enqueueIntent({
      sourceId: 'test-source',
      acceptedAtFrame: 0,
      action: { kind: 'inc' },
    });
    probe.pump.loop.setInputCursor('test-source', { pos: 9 });
    expect(probe.pump.loop.frame).toBe(2);
    expect(probe.pump.loop.accumulator).toBeGreaterThan(0);
    expect(probe.pump.loop.pendingIntents).toHaveLength(1);
    expect(probe.pump.loop.inputCursors).toEqual({ 'test-source': { pos: 9 } });
    expect(probe.pump.records.length).toBeGreaterThan(0);
    expect(probe.pump.samples.length).toBeGreaterThan(0);
    expect(probe.pump.latestSnapshot).toBeDefined();

    probe.pump.reset({ seed: 42 });

    // provider 重置并收到 seed
    expect(probe.fake.counts.reset).toBe(1);
    expect(probe.fake.resetOptions).toEqual([{ seed: 42 }]);
    expect(probe.fake.pending).toHaveLength(0);
    const fresh = probe.pump.provider.snapshot();
    expect(fresh.state['counter']).toBe(0);
    expect(fresh.state['applied']).toEqual([]);
    expect(fresh.state['seed']).toBe(42);
    expect(fresh.frame).toBe(0);

    // RunLoop tick / 累积器 / 待消费意图 / 输入游标同时归零
    expect(probe.pump.loop.frame).toBe(0);
    expect(probe.pump.loop.accumulator).toBe(0);
    expect(probe.pump.loop.pendingIntents).toHaveLength(0);
    expect(probe.pump.loop.consumedIntentCount).toBe(0);
    expect(probe.pump.loop.inputCursors).toEqual({});

    // 泵观测状态与输入源游标重置
    expect(probe.pump.latestSnapshot).toBeUndefined();
    expect(probe.pump.records).toHaveLength(0);
    expect(probe.pump.samples).toHaveLength(0);
    expect(probe.source.resetCalls).toBe(1);
  });

  it('reset 兼容 QueueInputSource.clear() 清理旧局待取输入', () => {
    const fake = createFakeProvider();
    const queue = new QueueInputSource<EnsoHostPumpInput>(null);
    queue.push({ kind: 'inc' });
    queue.push({ kind: 'inc' });
    const pump = createEnsoHostPump({
      provider: fake,
      source: queue,
      onConsumeIntents: () => fake.consumePending(),
      onStep: (dt) => fake.step(dt),
    });
    expect(queue.pending).toBe(2);
    pump.reset();
    expect(queue.pending).toBe(0);
  });

  it('reset 后同 seed 同输入与全新局同序列', () => {
    // 旧局：先跑 2 帧再 reset
    const reused = createResetProbe();
    reused.pump.advanceTick(2);
    expect(reused.pump.records.length).toBeGreaterThan(0); // 非空跑前置：旧局确实跑过
    reused.pump.reset({ seed: 7 });
    const afterReset = runResetSequence(reused, 4);

    // 全新局：创建后同 seed reset 一次，再跑 4 帧
    const fresh = createResetProbe();
    fresh.pump.reset({ seed: 7 });
    const freshRun = runResetSequence(fresh, 4);

    expect(afterReset).toEqual(freshRun);
    expect(afterReset.frame).toBe(4);
    // 脚本 4 帧：inc → dec → null → inc；采样动作 F+1 才消费
    expect(afterReset.publishedCounters).toEqual([0, 1, 0, 0]);
    expect(afterReset.records.map((record) => record.action.kind)).toEqual(['inc', 'dec', 'inc']);
  });
});

/* ─────────────────────────── 5. 结构兼容 ─────────────────────────── */

/** 与 `packages/playtest` 的 `PlaytestHostPump` 同形的本地结构类型（不 import playtest）。 */
interface PlaytestHostPumpShape {
  readonly provider: EnsoProvider;
  advanceTick(count: number): void;
}

describe('W-255 官方宿主泵 · 结构兼容', () => {
  it('句柄结构兼容 playtest.createWithPump 形状，且 provider / advanceTick 同属一局', () => {
    const fake = createFakeProvider();
    const pump = createEnsoHostPump({
      provider: fake,
      onConsumeIntents: () => fake.consumePending(),
      onStep: (dt) => fake.step(dt),
    });

    // 编译期：句柄本身即满足 { provider, advanceTick } 形状
    const asHostPump: PlaytestHostPumpShape = pump;
    expect(asHostPump.provider).toBe(pump.provider);
    expect(typeof asHostPump.advanceTick).toBe('function');

    // 解构后的 advanceTick 不依赖 this，同样可用
    const { provider, advanceTick } = pump;
    expect(provider).toBe(pump.provider);
    advanceTick(2);
    expect(pump.provider.snapshot().frame).toBe(2);
    expect(pump.loop.frame).toBe(2);
    expect(asHostPump.provider).toBe(pump.provider);

    // 两只泵是两局，provider 引用不同
    const other = createEnsoHostPump({ provider: createFakeProvider() });
    expect(other.provider).not.toBe(pump.provider);
    expect(other.loop).not.toBe(pump.loop);
  });
});
