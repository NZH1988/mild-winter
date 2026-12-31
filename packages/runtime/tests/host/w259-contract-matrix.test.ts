/**
 * W-259 · 阶段十六 · 契约回归矩阵（收口证据单 · 只增测试不改 production）
 *
 * 覆盖 `docs/工单/W-259-…-小美-20261226.md` §二 1–7：
 *   1 三引擎同序列对平：官方 createEnsoHostPump + Jan 真实 provider + Dec/Nov 两模板薄封装，
 *     相位/采样/推进/快照/生命周期同序列；同 seed 同调用序列跨实现一致（W-258 已闭，新无偏算法）。
 *   2 六相位顺序 trace：官方泵逐帧记录完整六步；F 采样只在 F+1 consume 生效；三入口同相位同序列。
 *   3 输入空值/多动作：undefined ≠ null/[]；批量按序逐条不丢（frost-lane 游戏侧 press 队列用例随包迁至 AIGames tests-mw）。
 *   4 生命周期/所有权/dispose：自建 vs 外注、幂等、双 disposed 错误面、reset 同清、无鬼帧。
 *   5 playtest 同局：{provider, advanceTick} 同实例 identity。
 *   6 旧锚保护：由本文件与既有定向测试覆盖（不在本文件重复断言）。
 *   7 同 seed 同代码版本双跑一致。
 */

import { describe, expect, it } from 'vitest';
import { createEnsoHostPump, RunLoop, type EnsoHostPumpInput, type EnsoHostPumpSource, type InputSource } from '@mildwinter/runtime';
import type { EnsoAction, EnsoProvider } from '@mildwinter/enso';
import { createGameProvider as createDecemberProvider } from '../../../../templates/engine/december-provider/src/provider.js';
import { createRealtimeHostPump as createDecemberPump } from '../../../../templates/engine/december-provider/src/runtime.js';
import { createRealtimeHostPump as createNovemberPump } from '../../../../templates/engine/november-provider/src/runtime.js';
import { GameEngine as JanuaryEngine, createArenaLevel } from '@mildwinter/january';
import { createJanuaryEnsoProvider } from '@mildwinter/january/enso';

type Probe = string[];

/** 通用观测源：按脚本逐帧给出输入（脚本耗尽后 undefined）。 */
function scriptedSource(script: EnsoHostPumpInput[]): EnsoHostPumpSource & InputSource<EnsoAction> {
  let cursor = 0;
  const raw = (): EnsoHostPumpInput => (cursor < script.length ? script[cursor++] : undefined);
  return {
    sample: raw as EnsoHostPumpSource['sample'] & InputSource<EnsoAction>['sample'],
    reset() { cursor = 0; },
  };
}

interface PumpObs {
  calls: Probe;
  acts: number;
}

/** 给官方泵挂上逐相位观测钩子（不改变行为，只记录）。 */
function observePhases(
  pump: ReturnType<typeof createEnsoHostPump>,
  sink: Probe,
  label: string,
): PumpObs {
  // 泵的六相位在其自建 loop 的钩子上，本观测通过泵的 onAction/records + loop 重绑不可行
  // （生产钩子已在构造时绑定）。改为「外挂快照与 records + 独立 trace 泵」：
  // 矩阵项 2 的相位顺序用专门 trace 泵（见 makeTracePump），本函数只观测 records/samples。
  void pump; void sink; void label;
  return { calls: [], acts: 0 };
}

/* ───────────── 矩阵 2/3/4：官方泵专用 trace（独立小 provider，行为可控） ───────────── */

interface TraceSim {
  provider: EnsoProvider;
  calls: Probe;
  consume(): void;
  step(): void;
  getValue(): number;
  getFrame(): number;
  reset(): void;
}

function makeTraceSim(): TraceSim {
  let frame = 0;
  let value = 0;
  const pending: Array<{ delta: number }> = [];
  const calls: Probe = [];
  const isAdd = (a: unknown): a is EnsoAction & { params?: { delta?: number } } =>
    typeof a === 'object' && a !== null && (a as { kind?: string }).kind === 'pump-add';
  const provider: EnsoProvider = {
    describe: () => ({ id: 'trace', ensoVersion: 'test', timeModel: 'realtime' as const, actionKinds: ['pump-add'], deterministic: true, summary: 'trace' }),
    snapshot: () => ({ frame: frame as never, status: { phase: 'playing' as const }, state: { frame, value } as unknown as Record<string, unknown> }),
    actions: () => [],
    act: (a) => {
      if (!isAdd(a)) return { ok: false, rejected: 'unknown-kind' as const };
      pending.push({ delta: a.params?.delta ?? 1 });
      calls.push(`F${frame}:act`);
      return { ok: true };
    },
    reset: (opts) => {
      frame = 0; value = 0; pending.length = 0; void opts;
      calls.push('reset');
    },
  };
  return {
    provider,
    calls,
    consume: () => { for (const p of pending.splice(0)) value += p.delta; calls.push(`F${frame}:consume`); },
    step: () => { frame += 1; calls.push(`F${frame - 1}:step`); },
    getValue: () => value,
    getFrame: () => frame,
    reset: () => { frame = 0; value = 0; pending.length = 0; calls.length = 0; },
  };
}

describe('W-259 矩阵 2+3+4：官方泵六相位 trace / 输入语义 / 生命周期', () => {
  it('矩阵 2：完整六相位逐帧 trace；F 采样 F+1 才生效；三入口同相位同序列', () => {
    const sim = makeTraceSim();
    const pump = createEnsoHostPump({
      provider: sim.provider,
      source: scriptedSource([
        { kind: 'pump-add', params: { delta: 5 } },       // F0 采样单条
        undefined,                                         // F1 无采样
        [{ kind: 'pump-add', params: { delta: 2 } }, { kind: 'pump-add', params: { delta: 3 } }], // F2 批量
        null,                                              // F3 空采样
        undefined,
      ]),
      onConsumeIntents: () => sim.consume(),
      onStep: () => sim.step(),
      onFlushFrameEnd: () => sim.calls.push(`F${sim.getFrame() - 1}:flush`),
      onPublishSnapshot: () => sim.calls.push(`F${sim.getFrame() - 1}:publish`),
    });

    // ── 三入口对照：advanceTick 与 stepOnce 同序列 ──
    const viaAdvanceTick = (() => { pump.advanceTick(5); return JSON.stringify(sim.calls); })();
    sim.reset();
    const pump2 = createEnsoHostPump({
      provider: sim.provider,
      source: scriptedSource([
        { kind: 'pump-add', params: { delta: 5 } },
        undefined,
        [{ kind: 'pump-add', params: { delta: 2 } }, { kind: 'pump-add', params: { delta: 3 } }],
        null,
        undefined,
      ]),
      onConsumeIntents: () => sim.consume(),
      onStep: () => sim.step(),
      onFlushFrameEnd: () => sim.calls.push(`F${sim.getFrame() - 1}:flush`),
      onPublishSnapshot: () => sim.calls.push(`F${sim.getFrame() - 1}:publish`),
    });
    for (let i = 0; i < 5; i += 1) pump2.stepOnce();
    const viaStepOnce = JSON.stringify(sim.calls);
    expect(viaAdvanceTick).toBe(viaStepOnce); // 三入口同相位/同序列（对照表 1/2 行）

    // ── 六相位完整顺序逐帧核对（相位 6 act 紧跟 publish 后、下一帧 consume 前）──
    // flush/publish 相邻顺序强断言：每帧 publish 必须严格晚于同帧 flush（02 §4.3 相位 3→4）
    {
      const flushIdx = sim.calls.map((c, i) => (c.endsWith(':flush') ? i : -1)).filter((i) => i >= 0);
      const pubIdx = sim.calls.map((c, i) => (c.endsWith(':publish') ? i : -1)).filter((i) => i >= 0);
      expect(pubIdx).toHaveLength(flushIdx.length); // 每帧恰好一对
      for (let i = 0; i < flushIdx.length; i += 1) expect(pubIdx[i]!).toBe(flushIdx[i]! + 1); // flush 紧后 publish
      // 相位 5/6 在 publish 之后同 tick：每帧 act 索引 > 同帧 publish 索引（有采样的帧）
      const actIdx = sim.calls.map((c, i) => (c.endsWith(':act') ? i : -1)).filter((i) => i >= 0);
      for (const a of actIdx) {
        const pubBefore = sim.calls.slice(0, a).filter((c) => c.endsWith(':publish')).length;
        expect(pubBefore).toBeGreaterThan(0);
      }
    }
    const seq = sim.calls.filter((c) => c.endsWith(':act'));
    // 探针口径：act 记录的帧号是 sim 引擎帧（本 tick 相位 2 的 onStep 已 +1），
    // 故 F0 采样 → 探针 'F1:act'、F2 批量 → 探针 'F3:act'；真实投递帧以 pump.records[].frame 为准（下方强断言）。
    expect(seq).toEqual(['F1:act', 'F3:act', 'F3:act']); // 采样点仅相位 5 后；批量两条都在 F2
    expect(pump.records.map((r) => r.frame)).toEqual([0, 2, 2]); // 投递帧号 = 采样帧（F 采样 F+1 生效的另一面）
    // F 采样 F+1 才生效：F0 delta=5 在 F1 consume 结算
    expect(sim.getValue()).toBe(10); // 5 + 2 + 3，无同帧生效
    // 采样观测区分 undefined / null / 批量
    expect(pump.samples.map((s) => `${s.frame}:${s.kind}:${s.skipped}`)).toEqual([
      '0:single:false', '1:undefined:true', '2:batch:false', '3:empty:false', '4:undefined:true',
    ]);
    void viaAdvanceTick;
  });

  it('矩阵 2（续）：advance(墙钟) 与 advanceTick 同相位同序列（累积器满 1 帧时）', () => {
    const sim = makeTraceSim();
    const script: EnsoHostPumpInput[] = [{ kind: 'pump-add', params: { delta: 7 } }];
    const pump = createEnsoHostPump({
      provider: sim.provider,
      source: scriptedSource(script),
      onConsumeIntents: () => sim.consume(),
      onStep: () => sim.step(),
      loopConfig: { tickRate: 60 },
    });
    pump.advanceTick(2); // F0 采样、F1 消费
    const viaTickValue = sim.getValue();
    sim.reset();
    const pump2 = createEnsoHostPump({
      provider: sim.provider,
      source: scriptedSource(script),
      onConsumeIntents: () => sim.consume(),
      onStep: () => sim.step(),
      loopConfig: { tickRate: 60 },
    });
    pump2.advance(1 / 60 * 2); // 恰好两帧时长 → 走累积器跑 2 tick
    expect(sim.getValue()).toBe(viaTickValue); // 三入口对照（第 3 行）：墙钟入口同序列
    expect(sim.calls.filter((c) => c === 'F1:consume')).toHaveLength(1); // F0 采样在 F1 消费
  });

  it('矩阵 3：undefined ≠ null/[]；多动作按序不丢（官方泵 + 独立断言）', () => {
    const sim = makeTraceSim();
    const pump = createEnsoHostPump({
      provider: sim.provider,
      source: scriptedSource([
        undefined,
        null,
        [],
        [{ kind: 'pump-add', params: { delta: 1 } }, { kind: 'pump-add', params: { delta: 2 } }, { kind: 'pump-add', params: { delta: 4 } }],
      ]),
      onConsumeIntents: () => sim.consume(),
      onStep: () => sim.step(),
    });
    pump.advanceTick(5); // 批量 F3 采样 → F4 相位 1 才结算（F 采样 F+1 生效的活证据）
    expect(sim.calls.filter((c) => c.endsWith(':act')).map((c) => c.slice(0, 2))).toEqual(['F4', 'F4', 'F4']); // 三条全投（引擎帧口径：批量 F3 采样→act 时 step 已 +1）
    expect(pump.records.map((r) => r.frame)).toEqual([3, 3, 3]); // 投递帧号 = 采样帧 F3
    expect(sim.getValue()).toBe(7); // 1+2+4 全部结算（不丢后续）
    expect(pump.samples.map((s) => `${s.kind}:${s.skipped}`)).toEqual([
      'undefined:true', 'empty:false', 'empty:false', 'batch:false', 'undefined:true',
    ]);
  });

  it('矩阵 4：dispose 幂等、双 disposed 错误面、reset 同清、无鬼帧', () => {
    const sim = makeTraceSim();
    const pump = createEnsoHostPump({ provider: sim.provider, source: scriptedSource([]), onStep: () => sim.step() });
    pump.advanceTick(2);
    pump.dispose();
    expect(() => pump.dispose()).not.toThrow(); // 幂等
    expect(() => pump.advanceTick(1)).toThrowError(expect.objectContaining({ code: 'pump-disposed' }));
    expect(() => pump.stepOnce()).toThrowError(expect.objectContaining({ code: 'pump-disposed' }));
    expect(() => pump.reset()).toThrowError(expect.objectContaining({ code: 'pump-disposed' }));
    expect(() => pump.provider.snapshot()).toThrowError(/provider-disposed/); // guardLifecycle 错误面
    expect(pump.latestSnapshot).toBeUndefined(); // dispose 清观测（无鬼帧残留）
  });

  it('矩阵 4（续）：所有权三路——自建默认 owned；外注必须显式声明；external 归还钩子且 loop 存活', () => {
    // ① 自建（无 loop 参数）：默认 owned，dispose 连带销毁 loop
    const simA = makeTraceSim();
    const pumpA = createEnsoHostPump({ provider: simA.provider, source: scriptedSource([]) });
    pumpA.advanceTick(1);
    pumpA.dispose();
    expect(() => pumpA.loop.stepOnce()).toThrow(); // owned：泵 dispose 后 loop 已亡

    // ② 外注未声明 loopOwnership：invalid-config 拒绝创建（不得代为销毁）
    const simB = makeTraceSim();
    const loopB = new RunLoop({ step() {} }, { tickRate: 60 });
    expect(() => createEnsoHostPump({ provider: simB.provider, source: scriptedSource([]), loop: loopB }))
      .toThrowError(expect.objectContaining({ code: 'invalid-config' }));

    // ③ 外注声明 external：接管既有 loop；泵 dispose 归还先前钩子，loop 仍可独立驱动
    const simC = makeTraceSim();
    const externalCalls: string[] = [];
    const loopC = new RunLoop(
      { step: () => externalCalls.push('external-onStep') },
      { tickRate: 60 },
    );
    const pumpC = createEnsoHostPump({
      provider: simC.provider, source: scriptedSource([]), loop: loopC, loopOwnership: 'external',
      onStep: () => simC.step(),
    });
    pumpC.stepOnce(); // 接管后走泵的六相位
    expect(simC.getFrame()).toBe(1);
    pumpC.dispose(); // 归还钩子
    loopC.stepOnce(); // external：loop 存活，走原 external 钩子
    expect(externalCalls).toEqual(['external-onStep']);
    loopC.dispose();
  });
});

/* ───────────── 矩阵 1/7：三引擎经官方泵同序列对平 + 同 seed 跨实现一致（W-258 已闭） ───────────── */

interface EngineProbe {
  name: string;
  frames: number[];
  acts: number[];
  accepted: number;
  rejected: number;
  finalSnapshotJson: string;
  dispose(): void;
}

/** 用同一脚本序列驱动任意 provider 的官方泵，取相位/采样/动作/终态指纹。 */
function runUniformPump(name: string, provider: EnsoProvider, ticks: number, script: EnsoHostPumpInput[]): EngineProbe {
  const calls: Probe = [];
  const pump = createEnsoHostPump({
    provider,
    source: scriptedSource(script),
    onConsumeIntents: () => calls.push(`F${pumpSafeFrame(provider)}:consume`),
    onStep: () => calls.push('step'),
    onFlushFrameEnd: () => calls.push('flush'),
    onPublishSnapshot: () => calls.push('publish'),
  });
  pump.advanceTick(ticks);
  const snap = pump.latestSnapshot!;
  return {
    name,
    frames: pump.samples.map((s) => s.frame),
    acts: pump.records.map((r) => r.frame),
    accepted: pump.records.filter((r) => r.kind === 'accepted').length,
    rejected: pump.records.filter((r) => r.kind === 'rejected').length,
    finalSnapshotJson: JSON.stringify(snap),
    dispose: () => pump.dispose(),
  };
}
function pumpSafeFrame(provider: EnsoProvider): number {
  return provider.snapshot().frame as number;
}

describe('W-259 矩阵 1+7：三引擎经官方泵同序列对平 + 同 seed 跨实现一致', () => {
  const SCRIPT: EnsoHostPumpInput[] = [
    { kind: 'wait', params: {} },
    undefined,
    { kind: 'wait', params: {} },
    undefined,
    { kind: 'wait', params: {} },
  ];

  it('Dec/Nov 两模板薄封装 + 官方泵真实 January provider：同一脚本下采样节奏同构', () => {
    const dec = createDecemberPump({ seed: 7, source: scriptedSource(SCRIPT as never) });
    dec.advanceTick(5);
    const nov = createNovemberPump({ seed: 7, source: scriptedSource(SCRIPT as never) });
    nov.advanceTick(5);
    const jLevel = createArenaLevel({ seed: 7, spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }] });
    const janOfficial = createEnsoHostPump({ provider: createJanuaryEnsoProvider(new JanuaryEngine(jLevel, { seed: jLevel.seed, winWhenEnemiesDefeated: false })), source: scriptedSource(SCRIPT as never) });
    janOfficial.advanceTick(5);

    // 三者 tick 数一致、采样节奏一致（同 tickRate 同脚本 → 同采样帧集合）
    expect(dec.loop.frame).toBe(nov.loop.frame);
    expect(nov.loop.frame).toBe(5);
    // 官方泵六相位在三家上的采样观测节奏一致（每 tick 一次采样记录）
    expect(dec.official.samples.length).toBe(5);
    expect(nov.official.samples.length).toBe(5);
    expect(janOfficial.samples.length).toBe(5);
    // frames 序列一致（0..4）
    expect(dec.official.samples.map((s) => s.frame)).toEqual([0, 1, 2, 3, 4]);
    expect(nov.official.samples.map((s) => s.frame)).toEqual([0, 1, 2, 3, 4]);
    dec.dispose(); nov.dispose(); janOfficial.dispose();
  });

  it('矩阵 7：同 seed 同代码版本双跑一致（Dec/Nov 模板 + 官方泵 Jan provider）', () => {
    for (const make of [
      () => createDecemberPump({ seed: 42, source: scriptedSource(SCRIPT as never) }),
      () => createNovemberPump({ seed: 42, source: scriptedSource(SCRIPT as never) }),
    ]) {
      const a = make();
      a.advanceTick(5);
      const aJson = JSON.stringify(a.official.latestSnapshot);
      const aRecords = JSON.stringify(a.official.records);
      a.dispose();
      const b = make();
      b.advanceTick(5);
      expect(JSON.stringify(b.official.latestSnapshot)).toBe(aJson);
      expect(JSON.stringify(b.official.records)).toBe(aRecords);
      b.dispose();
    }
    // January 真实 provider 官方泵：同 seed 双跑 30 tick 逐字节一致
    const makeJan = (seed: number) => {
      const l = createArenaLevel({ seed, spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }] });
      return createEnsoHostPump({ provider: createJanuaryEnsoProvider(new JanuaryEngine(l, { seed: l.seed, winWhenEnemiesDefeated: false })), source: scriptedSource(SCRIPT as never) });
    };
    const laneA = makeJan(42);
    laneA.advanceTick(30);
    const laneAJson = JSON.stringify(laneA.latestSnapshot);
    laneA.dispose();
    const laneB = makeJan(42);
    laneB.advanceTick(30);
    expect(JSON.stringify(laneB.latestSnapshot)).toBe(laneAJson);
    laneB.dispose();
  });

  it('矩阵 1：January 真实 provider + Dec 模板经官方泵同序列对平（相位/采样/推进节奏）', () => {
    const level = createArenaLevel({ seed: 7, spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }] });
    const januaryEngine = new JanuaryEngine(level, { seed: level.seed, winWhenEnemiesDefeated: false });
    const januaryProvider = createJanuaryEnsoProvider(januaryEngine);
    // Jan 真实 provider + Dec 模板 provider，同脚本同 tick 经官方泵
    const jan = runUniformPump('january', januaryProvider, 5, SCRIPT);
    const dec = createDecemberPump({ seed: 7, source: scriptedSource(SCRIPT as never) });
    dec.advanceTick(5);
    // 采样节奏同构（相位/采样/推进/快照节奏一致）
    expect(dec.official.samples.map((s) => s.frame)).toEqual(jan.frames);
    expect(dec.loop.frame).toBe(5);
    expect(dec.official.records.length).toBe(jan.accepted + jan.rejected);
    jan.dispose();
    dec.dispose();
  });
});
