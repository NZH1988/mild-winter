/**
 * W-231 · 模板标准实时宿主泵接线测试（B-4）
 *
 * 证明「示例能跑/能验」，不是注释愿望：
 *   1. `provider.act` 只投意图：**受理后快照逐字段不变**（act 不是时钟）；
 *   2. 帧随步数前进：`advanceTick(3)` → frame 恰好 +3；
 *   3. 交给 playtest 的宿主泵与 W-225 定稿接口一致（**编译期**用真类型校验，不写假接口）；
 *   4. 采样只发生在帧边界（相位 5），消费钩子在相位 1 且早于 step。
 */
import { describe, expect, it } from 'vitest';
import type { EnsoAction } from '@mildwinter/enso';
import { ScriptedInputSource } from '@mildwinter/runtime';
// 类型专用导入：编译期即校验「模板示例交付给 playtest 的形状」与 W-225 定稿接口一致。
import type { PlaytestHostPump } from '../../../../../packages/playtest/src/index.js';
import { createRealtimeHostPump, type RealtimeHostPump } from '../../src/runtime.js';

describe('December Provider 模板 · 标准实时宿主泵接线', () => {
  it('act 只投意图：受理后世界状态逐字段不变（受理≠生效，act 不是时钟）', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    const before = pump.provider.snapshot();
    const result = pump.submitAction({ kind: 'right' });
    expect(result.ok).toBe(true);
    // W-238：`state.input` 是输入态投影——受理当刻就反映未消费的持续键；其余世界状态与帧号不变
    const world = (snapshot: typeof before): Record<string, unknown> => {
      const { input: _input, ...rest } = snapshot.state;
      return rest;
    };
    expect(world(pump.provider.snapshot())).toEqual(world(before));
    expect(pump.provider.snapshot().state['input']).toEqual({
      held: ['right'],
      move: { x: 0, y: 0 },
      look: { x: 0, y: 0 },
    });
    expect(pump.provider.snapshot().frame).toBe(before.frame);
  });

  it('宿主泵推进：advanceTick(3) 让 frame 恰好前进 3；count 非法时显式失败', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    const before = pump.provider.snapshot().frame;
    pump.advanceTick(3);
    expect(pump.provider.snapshot().frame).toBe(before + 3);
    pump.advanceTick(0);
    expect(pump.provider.snapshot().frame).toBe(before + 3);
    expect(() => pump.advanceTick(-1)).toThrow(RangeError);
    expect(() => pump.advanceTick(1.5)).toThrow(RangeError);
  });

  it('交给 playtest 的宿主泵与 W-225 定稿接口一致，且与 provider 同属一局', () => {
    const pump = createRealtimeHostPump({ seed: 7 });
    // 编译期校验：形状与 packages/playtest 的 PlaytestHostPump 一致（drift 即 tsc 红）。
    const hostPump: PlaytestHostPump = pump.hostPump;
    expect(hostPump.provider).toBe(pump.provider);
    expect(typeof hostPump.advanceTick).toBe('function');
    const before = hostPump.provider.snapshot().frame;
    hostPump.advanceTick(2);
    expect(hostPump.provider.snapshot().frame).toBe(before + 2);
  });

  it('采样只发生在帧边界：每推一帧一条 accepted 记录，帧号连续', () => {
    const pump = createRealtimeHostPump({
      seed: 7,
      source: new ScriptedInputSource<EnsoAction>([], { kind: 'wait' }),
    });
    expect(pump.records).toHaveLength(0); // 没推帧就没有采样（不在帧外偷跑）
    pump.advanceTick(3);
    expect(pump.records.map((record) => record.frame)).toEqual([0, 1, 2]);
    expect(pump.records.every((record) => record.kind === 'accepted')).toBe(true);
    expect(pump.records.every((record) => record.sourceId === 'ai')).toBe(true);
  });

  it('消费钩子在相位 1（早于 step）：看到的仍是推进前的帧号', () => {
    const consumeFrames: number[] = [];
    const pump: RealtimeHostPump = createRealtimeHostPump({
      seed: 7,
      onConsumeIntents: () => {
        consumeFrames.push(pump.provider.snapshot().frame);
      },
    });
    pump.advanceTick(2);
    expect(consumeFrames).toEqual([0, 1]); // 第 n 次消费看到的是 n 帧（step 之前）
    expect(pump.provider.snapshot().frame).toBe(2);
  });
});
