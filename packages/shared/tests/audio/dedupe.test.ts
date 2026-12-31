/**
 * W-105 断言 1/2/3 · 帧内去重、跨帧不去重、参数参与去重
 */

import { describe, expect, it } from 'vitest';
import { createAudio } from '../../src/audio/index';
import { createGameClock } from '../../src/time/index';
import { RecordingBackend } from './recording-backend';

const clock = () => createGameClock(0, 60);

describe('W-105 · 去重', () => {
  it('断言 1 · 同帧 request ×100 → 后端 play 1 次（前置：确实收到 play）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: clock() });

    for (let i = 0; i < 100; i += 1) audio.request('hit');
    audio.flush();

    // 非空跑前置：先确认后端真的被调用过，排除「后端根本没接到调用」的假绿
    expect(backend.plays.length).toBeGreaterThan(0);
    expect(backend.plays.length).toBe(1);
    expect(backend.plays[0]?.clipId).toBe('hit');
  });

  it('断言 2 · 下一帧再 request → 累计 2 次（跨帧不去重）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: clock() });

    audio.request('hit');
    audio.flush();
    expect(backend.plays.length).toBe(1);

    // 下一帧（flush 已推进帧序号）同参数再来一次
    audio.request('hit');
    audio.flush();
    expect(backend.plays.length).toBe(2);
  });

  it('断言 3 · 同帧不同 volume → 2 次（参数参与去重，不是只按 clipId）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: clock() });

    audio.request('hit', { volume: 0.5 });
    audio.request('hit', { volume: 0.8 });
    audio.flush();

    expect(backend.plays.length).toBe(2);
    expect(backend.plays.map((p) => p.volume)).toEqual([0.5, 0.8]);
  });

  it('同帧同 clip 但 loop 不同 → 2 次（loop 也是参数）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: clock() });

    audio.request('bgm', { loop: true });
    audio.request('bgm', { loop: false });
    audio.flush();

    expect(backend.plays.length).toBe(2);
  });

  it('flush 后清空：本帧请求不残留到下一帧', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: clock() });

    audio.request('hit');
    audio.flush();
    audio.flush(); // 没有新请求的第二次 flush
    expect(backend.plays.length).toBe(1);
  });
});
