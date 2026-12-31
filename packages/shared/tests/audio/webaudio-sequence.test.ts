/**
 * W-107 ④-b · WebAudioBackend 调用序列（mock AudioContext，五步）。
 *
 * ★★★ 非真机实测声明（工单 §三④-b 要求，测试头注释 + 自检报告双重标注）★★★
 * 本测试用 mock AudioContext 验证调用序列，不是真机实测。
 * 音质、延迟、设备兼容性无法由此验证。
 * 仍要做的原因：能抓「漏调 API」「调用顺序错」这类 bug——「没设备」不等于「测不了」。
 *
 * 覆盖验收断言（工单 §四）：
 *   6  mock AudioContext 下 ①createBufferSource ②source.connect ③source.start 按序发生
 *   7  stop(handle) 调用 source.stop()
 *   8  setMasterVolume(v) 设置 gain.value === v
 * 补充：资源缺失路径（resolveBuffer 解析不到）不得触碰 createBufferSource（静默句柄）。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令），
 * 实测由审计方（小浣熊）/代跑人执行。造红构造见《W-107-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { WebAudioBackend } from '../../src/audio/webaudio-backend';
import type {
  WebAudioContextLike,
  WebAudioGainLike,
  WebAudioSourceLike,
} from '../../src/audio/webaudio-backend';

/**
 * Mock AudioContext：只实现 WebAudioContextLike 最小形状，按序记录全部调用。
 *
 * 顺序记录口径：
 *   构造期  → ['createGain', 'gain.connect']（masterGain 接 destination）
 *   play 期 → ['createBufferSource', 'source.connect', 'source.start']
 *   stop 期 → ['source.stop']
 * 验收断言 6 要求 ①②③ 严格按序——用 indexOf 索引递增断言，不依赖绝对位置。
 */
class MockAudioContext implements WebAudioContextLike {
  readonly calls: string[] = [];
  readonly destination = { mock: 'destination' };
  /** createGain 产出的 gain 引用（供断言 8 读 gain.value） */
  readonly masterGainBox: { gain: { value: number } } = { gain: { value: 1 } };
  /** 最近一次 createBufferSource 产出的 source（供断言 token === source） */
  lastSource: WebAudioSourceLike | null = null;

  createGain(): WebAudioGainLike {
    this.calls.push('createGain');
    const box = this.masterGainBox;
    const self = this;
    return {
      gain: box.gain,
      connect(destination: unknown) {
        void destination;
        self.calls.push('gain.connect');
      },
    };
  }

  createBufferSource(): WebAudioSourceLike {
    this.calls.push('createBufferSource');
    const self = this;
    const source: WebAudioSourceLike = {
      buffer: null,
      connect(destination: unknown) {
        void destination;
        self.calls.push('source.connect');
      },
      start(): void {
        self.calls.push('source.start');
      },
      stop(): void {
        self.calls.push('source.stop');
      },
    };
    this.lastSource = source;
    return source;
  }
}

describe('W-107 · WebAudioBackend 调用序列（mock AudioContext，非真机实测）', () => {
  it('断言 6 · play() 依次 createBufferSource → source.connect → source.start（按序，验收①②③）', () => {
    const ctx = new MockAudioContext();
    const backend = new WebAudioBackend({
      context: ctx,
      resolveBuffer: () => ({ mock: 'buffer' }), // 解析到 buffer 才走真实播放路径
    });

    const handle = backend.play('sfx-hit', {});
    void handle;

    // 顺序断言：三个事件的索引严格递增（交换顺序 → 红，工单 §四断言 6 证伪方式）
    const iCreate = ctx.calls.indexOf('createBufferSource');
    const iConnect = ctx.calls.indexOf('source.connect');
    const iStart = ctx.calls.indexOf('source.start');
    expect(iCreate).toBeGreaterThanOrEqual(0);
    expect(iConnect).toBeGreaterThan(iCreate);
    expect(iStart).toBeGreaterThan(iConnect);
    // 构造期 masterGain 先就位（gain.connect 在 source 三事件之前）
    expect(ctx.calls.indexOf('gain.connect')).toBeLessThan(iCreate);
    // token 是本 mock 产出的 source（可观察回传，供 stop 用例使用）
    expect(handle.token).toBe(ctx.lastSource);
  });

  it('断言 7 · stop(handle) 调用 source.stop()', () => {
    const ctx = new MockAudioContext();
    const backend = new WebAudioBackend({ context: ctx, resolveBuffer: () => ({ mock: 'buffer' }) });

    const handle = backend.play('sfx-stop', {});
    expect(ctx.calls.includes('source.stop')).toBe(false); // 前置：stop 尚未发生
    backend.stop(handle);

    expect(ctx.calls.filter((c) => c === 'source.stop').length).toBe(1);
  });

  it('断言 8 · setMasterVolume(v) 设置 gain.value === v', () => {
    const ctx = new MockAudioContext();
    const backend = new WebAudioBackend({ context: ctx, resolveBuffer: () => ({ mock: 'buffer' }) });

    expect(ctx.masterGainBox.gain.value).toBe(1); // 前置：初始值
    backend.setMasterVolume(0.25);
    expect(ctx.masterGainBox.gain.value).toBe(0.25);
    // 越界值被后端拒绝（[0,1] 有限数），gain.value 不被污染
    expect(() => backend.setMasterVolume(1.5)).toThrow(RangeError);
    expect(ctx.masterGainBox.gain.value).toBe(0.25);
  });

  it('补充 · resolveBuffer 解析不到 → 静默句柄，不触碰 createBufferSource（路径区分）', () => {
    const ctx = new MockAudioContext();
    const backend = new WebAudioBackend({ context: ctx }); // 未提供 resolveBuffer

    const handle = backend.play('missing-clip', {});

    expect(handle.token).toBeNull();
    expect(ctx.calls.includes('createBufferSource')).toBe(false);
    expect(ctx.calls.includes('source.start')).toBe(false);
  });
});
