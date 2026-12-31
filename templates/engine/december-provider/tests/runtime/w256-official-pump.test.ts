/**
 * W-256 · 模板宿主泵收敛到官方 `createEnsoHostPump`（防假收敛 / 参数映射等价 / 旧观测面）
 *
 * 目的（对照工单 §三）：
 *   1. **真薄封装**：模板 `createRealtimeHostPump` 调用的入口就是官方工厂（`vi.mock` 计数 + 参数核对），
 *      返回的 `official`/`loop`/`provider`/`hostPump.provider` 同一来源——模板不再私藏另一套泵或私有记录。
 *   2. **旧 options → 官方 config 等价**：同 seed、同 `stepSeconds`、同 `source`、同 `samplingPolicy` 下，
 *      旧入口与「手写官方工厂」逐帧快照逐字节一致；`onConsumeIntents` 仍落在相位 1（早于 step）。
 *   3. **旧观测面 `records`**：由官方 `records` 投影派生（`sourceId` 采样记 `'ai'`、宿主直投记 `'host'`），
 *      不另存第二份；`official` 让官方新增能力（`samples`/`reset`/`dispose` 等）可直接触达。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EnsoLifecycleError, type EnsoAction } from '@mildwinter/enso';
import { EnsoHostPumpError, RunLoopError, ScriptedInputSource } from '@mildwinter/runtime';
import type { EnsoHostPump } from '@mildwinter/runtime';

// 只拦官方工厂做计数（其余导出原样透传），证明模板确实经官方入口而非私有实现。
vi.mock('@mildwinter/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mildwinter/runtime')>();
  return { ...actual, createEnsoHostPump: vi.fn(actual.createEnsoHostPump) };
});

import { createEnsoHostPump } from '@mildwinter/runtime';
import { createRealtimeHostPump } from '../../src/runtime.js';
import { createPlaceholderEngine } from '../../src/placeholder-scene.js';
import { createGameProvider } from '../../src/provider.js';

const factory = vi.mocked(createEnsoHostPump);

describe('December Provider 模板 · W-256 宿主泵收敛官方 createEnsoHostPump', () => {
  beforeEach(() => {
    factory.mockClear();
  });

  it('薄封装：入口调用官方 createEnsoHostPump，参数映射到位且返回同一句柄（无私有泵/私有记录）', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    expect(factory).toHaveBeenCalledTimes(1);
    const config = factory.mock.calls[0]![0];
    expect(config.label).toBe('december-provider-template');
    expect(config.inputSourceId).toBe('ai');
    expect(config.loopConfig).toEqual({ tickRate: 60 });
    // 不自建/不注入 loop：由官方句柄自建并拥有（loopOwnership 由官方缺省 'owned'）
    expect(config.loop).toBeUndefined();
    expect(config.loopOwnership).toBeUndefined();
    // 相位 2 的推进钩子是模板给引擎的固定步推进；未传旧回调时不挂 onConsumeIntents
    expect(typeof config.onStep).toBe('function');
    expect(config.onConsumeIntents).toBeUndefined();
    expect(config.onFlushFrameEnd).toBeUndefined();
    expect(config.onPublishSnapshot).toBeUndefined();
    // 交进去的是未包生命周期的原始 provider；官方 guardLifecycle 后交回受管代理
    expect(config.provider).not.toBe(pump.provider);

    const official = factory.mock.results[0]!.value as EnsoHostPump;
    expect(pump.official).toBe(official);
    expect(pump.loop).toBe(official.loop);
    expect(pump.provider).toBe(official.provider);
    expect(pump.hostPump.provider).toBe(pump.provider);
    expect(pump.hostPump.advanceTick).toBe(pump.advanceTick);
    pump.advanceTick(2);
    expect(pump.provider.snapshot().frame).toBe(2);
  });

  it('映射等价：旧 options（seed/stepSeconds/source/samplingPolicy）与手写官方工厂逐帧快照一致', () => {
    const stepSeconds = 1 / 60;
    const seed = 42;
    const legacy = createRealtimeHostPump({ seed, stepSeconds, samplingPolicy: { sampleEveryNthTick: 2 } });
    legacy.advanceTick(7);

    // 手写同一配置的官方工厂（与模板映射表逐一对应）
    const engine = createPlaceholderEngine(seed, stepSeconds);
    const scripted = new ScriptedInputSource<EnsoAction>([], { kind: 'wait' });
    const official = createEnsoHostPump({
      provider: createGameProvider(engine, { stepSeconds, seed }),
      label: 'december-provider-template',
      source: {
        sample: (frame, snapshot) => (snapshot.status.phase === 'playing' ? scripted.sample(frame, snapshot) : undefined),
      },
      samplingPolicy: { sampleEveryNthTick: 2 },
      inputSourceId: 'ai',
      loopConfig: { tickRate: 1 / stepSeconds },
      onStep: (dt: number) => {
        engine.update(dt);
      },
    });
    official.advanceTick(7);

    expect(JSON.stringify(legacy.provider.snapshot())).toBe(JSON.stringify(official.provider.snapshot()));
    expect(legacy.records.map((record) => record.frame)).toEqual([0, 2, 4, 6]);
    expect(legacy.records.map((record) => record.frame)).toEqual(official.records.map((record) => record.frame));
    expect(legacy.records[0]).toEqual({ frame: 0, sourceId: 'ai', action: { kind: 'wait' }, kind: 'accepted' });
  });

  it('samplingPolicy 映射：每 3 帧采样一次；官方 samples 区分 undefined 与采样，records 只落在采样帧且记 ai', () => {
    const pump = createRealtimeHostPump({ seed: 7, samplingPolicy: { sampleEveryNthTick: 3 } });
    pump.advanceTick(7);
    expect(pump.official.samplingPolicy).toEqual({ sampleEveryNthTick: 3 });
    expect(pump.records.map((record) => record.frame)).toEqual([0, 3, 6]);
    expect(pump.records.every((record) => record.sourceId === 'ai' && record.kind === 'accepted')).toBe(true);
    expect(pump.official.samples.map((sample) => sample.kind)).toEqual([
      'single', 'undefined', 'undefined', 'single', 'undefined', 'undefined', 'single',
    ]);
  });

  it('onConsumeIntents 映射到官方相位 1（早于 step）：旧回调不接收官方帧号参数', () => {
    const consumeFrames: number[] = [];
    const argCounts: number[] = [];
    const pump = createRealtimeHostPump({
      seed: 7,
      onConsumeIntents: (...args: unknown[]) => {
        argCounts.push(args.length);
        consumeFrames.push(pump.provider.snapshot().frame);
      },
    });
    pump.advanceTick(2);
    expect(consumeFrames).toEqual([0, 1]);
    expect(argCounts).toEqual([0, 0]);
    // 工厂确实收到了模板包装后的 onConsumeIntents
    expect(typeof factory.mock.calls[0]![0].onConsumeIntents).toBe('function');
  });

  it('records 是官方 records 的投影视图（不另存）：宿主直投记 host、拒绝带 reason；官方 reset 后同步清空', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    pump.advanceTick(1);
    const rejected = pump.submitAction({ kind: 'no-such-action' } as unknown as EnsoAction);
    expect(rejected.ok).toBe(false);
    const records = pump.records;
    expect(records).toHaveLength(pump.official.records.length);
    expect(records.at(-1)).toMatchObject({ sourceId: 'host', kind: 'rejected' });
    if (rejected.ok) throw new Error('unreachable');
    expect(records.at(-1)!.reason).toBe(rejected.rejected ?? 'unknown');
    expect(records[0]).toEqual({ frame: 0, sourceId: 'ai', action: { kind: 'wait' }, kind: 'accepted' });

    // 官方新增能力（旧 API 够不着）经 official 直接可用：reset 清泵观测、帧回 0
    pump.official.reset();
    expect(pump.official.records).toEqual([]);
    expect(pump.records).toEqual([]);
    expect(pump.provider.snapshot().frame).toBe(0);
    pump.advanceTick(1);
    expect(pump.records.map((record) => record.frame)).toEqual([0]);
    pump.dispose();
    expect(pump.official.disposed).toBe(true);
  });

  it('dispose 后旧错误面保留：provider/submitAction 抛 EnsoLifecycleError、advanceTick 抛 RunLoopError；官方句柄自身抛 EnsoHostPumpError', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    const oldProvider = pump.provider;
    pump.dispose();
    expect(pump.official.disposed).toBe(true);
    expect(() => oldProvider.describe()).toThrow(EnsoLifecycleError);
    expect(() => pump.submitAction({ kind: 'wait' })).toThrow(EnsoLifecycleError);
    expect(() => pump.advanceTick(1)).toThrow(RunLoopError);
    expect(() => pump.official.advanceTick(1)).toThrow(EnsoHostPumpError);
  });
});
