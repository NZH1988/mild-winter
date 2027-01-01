/**
 * W-105 断言 5/7/8 · 空后端可观察、缺 clock 抛错、资源缺失只 warning 不抛
 * W-107 增补：断言 5 Null 部分边界注释（审计 P3-1，加注释非删代码）、
 *            断言 4/5（warn 注入，验收前置：先证确有后端错误触发）
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudio, NullAudioBackend } from '../../src/audio/index';
import { createGameClock } from '../../src/time/index';
import { RecordingBackend } from './recording-backend';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W-105 · 后端与失败语义', () => {
  it('断言 5 · 空后端时 request+flush 仍可被观察（记录到测试桩）', () => {
    // 用静默后端证明「后端不可用也不崩」
    const silent = new NullAudioBackend();
    const audioSilent = createAudio({ backend: silent, clock: createGameClock(0, 60) });
    audioSilent.request('hit');
    // 【W-107 ① 照抄工单原话（审计 P3-1，加注释非删代码）】
    // 本段只证明 NullAudioBackend 不抛异常，不承担证伪职责——
    // 「不崩」由断言 8 负责；「请求可观察」由下面的 RecordingBackend 负责。
    //（为什么：create-audio.ts 的 flush 有 try/catch 吞掉后端异常，
    //  not.toThrow() 在 catch 存在时恒真——把后端改坏这句仍然绿，
    //  所以它不承担证伪职责；删掉会失去「降级后端能工作」的证据。）
    expect(() => audioSilent.flush()).not.toThrow();

    // 观察用测试桩：空后端场景下请求仍然完整到达
    const recording = new RecordingBackend();
    const audio = createAudio({ backend: recording, clock: createGameClock(0, 60) });
    audio.request('hit');
    audio.flush();
    expect(recording.plays.length).toBe(1);
    expect(recording.plays[0]?.clipId).toBe('hit');
  });

  it('断言 7 · 缺 clock 构造 → 抛错（不静默用全局时钟）', () => {
    const backend = new RecordingBackend();
    expect(() => createAudio({ backend } as unknown as Parameters<typeof createAudio>[0])).toThrow(
      RangeError,
    );
    expect(() => createAudio({ backend } as unknown as Parameters<typeof createAudio>[0])).toThrow(
      /clock/,
    );
  });

  it('断言 7 补充 · clock 形状非法 / backend 残缺 也抛错', () => {
    expect(() =>
      createAudio({
        backend: new RecordingBackend(),
        clock: { frame: -1, dt: 1 / 60, elapsed: 0 },
      }),
    ).toThrow(RangeError);

    expect(() =>
      createAudio({
        backend: {} as unknown as RecordingBackend,
        clock: createGameClock(0, 60),
      }),
    ).toThrow(/backend/);
  });

  it('断言 8 · 音效缺失（后端抛错）→ 只 warning，flush 不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const backend = new RecordingBackend();
    // 只让 'missing' 失败：同一帧的 'hit' 必须不受连坐
    backend.failPlay = (clipId: string) =>
      clipId === 'missing' ? new Error('resource missing: clip not found') : null;

    const audio = createAudio({ backend, clock: createGameClock(0, 60) });
    audio.request('missing');
    audio.request('hit');

    expect(() => audio.flush()).not.toThrow();
    // 缺失的那个记了一次 warning
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('missing');
    // 正常的那个照常播放
    expect(backend.plays.map((p) => p.clipId)).toEqual(['hit']);
  });

  it('断言 8 补充 · 同一残缺 clip 多次请求只警告一次（开发期警告不刷屏）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const backend = new RecordingBackend();
    backend.failPlay = () => new Error('missing');

    const audio = createAudio({ backend, clock: createGameClock(0, 60) });
    audio.request('missing');
    audio.flush();
    audio.request('missing');
    audio.flush();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('W-107 断言 4 · 传自定义 warn 时 console.warn 不被调用（D-009 注入隔离）', () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const injected = vi.fn();
    const backend = new RecordingBackend();
    // 假绿防范（小美 22:28 提醒）：先证「确实触发了一次后端错误」——
    // 否则可能根本没走到 warning 分支，断言 4/5 都绿但什么都没测
    const thrown: string[] = [];
    backend.failPlay = (clipId: string) => {
      thrown.push(clipId);
      return new Error('boom: inject path');
    };

    const audio = createAudio({ backend, clock: createGameClock(0, 60), warn: injected });
    audio.request('missing');
    audio.flush();

    // 前置证据：后端确实抛了一次错（play 失败路径真实走过）
    expect(thrown).toEqual(['missing']);
    // 注入出口收到警告；console 零调用（断言 4 本体）
    expect(injected).toHaveBeenCalledTimes(1);
    expect(String(injected.mock.calls[0]?.[0])).toContain('missing');
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('W-107 断言 5 · 不传 warn 时回退 console.warn（默认行为不变）', () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const backend = new RecordingBackend();
    // 假绿防范同断言 4：先证错误路径真实触发
    const thrown: string[] = [];
    backend.failPlay = (clipId: string) => {
      thrown.push(clipId);
      return new Error('boom: fallback path');
    };

    const audio = createAudio({ backend, clock: createGameClock(0, 60) }); // 未传 warn
    audio.request('missing');
    audio.flush();

    expect(thrown).toEqual(['missing']); // 前置证据
    expect(consoleWarn).toHaveBeenCalledTimes(1);
    expect(String(consoleWarn.mock.calls[0]?.[0])).toContain('missing');
  });

  it('dispose 后 request/flush 抛错（工单 §七：实例已销毁）', () => {
    const audio = createAudio({ backend: new RecordingBackend(), clock: createGameClock(0, 60) });
    audio.dispose();
    expect(() => audio.request('hit')).toThrow(RangeError);
    expect(() => audio.flush()).toThrow(RangeError);
  });

  it('非法 clipId / volume 抛错（不静默接受）', () => {
    const audio = createAudio({ backend: new RecordingBackend(), clock: createGameClock(0, 60) });
    expect(() => audio.request('')).toThrow(RangeError);
    expect(() => audio.request('hit', { volume: 1.5 })).toThrow(RangeError);
    expect(() => audio.request('hit', { volume: -0.1 })).toThrow(RangeError);
  });
});
