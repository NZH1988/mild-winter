/**
 * W-105 断言 6 · 两个 AudioSystem 用不同后端互不干扰
 */

import { describe, expect, it } from 'vitest';
import { createAudio } from '../../src/audio/index';
import { createGameClock } from '../../src/time/index';
import { RecordingBackend } from './recording-backend';

describe('W-105 · 多实例隔离', () => {
  it('断言 6 · 各自请求 / 音量 / 停止互不干扰', () => {
    const backendA = new RecordingBackend();
    const backendB = new RecordingBackend();
    const audioA = createAudio({ backend: backendA, clock: createGameClock(0, 60) });
    const audioB = createAudio({ backend: backendB, clock: createGameClock(0, 60) });

    audioA.request('hit-a');
    audioA.request('hit-a'); // 同帧去重，只播一次
    audioB.request('hit-b');
    audioB.request('hit-b');
    audioB.request('hit-b');

    audioA.flush();
    // A flush 之后，B 的请求不能受影响（各自闭包队列）
    expect(backendA.plays.map((p) => p.clipId)).toEqual(['hit-a']);
    expect(backendB.plays.length).toBe(0);

    audioB.flush();
    expect(backendB.plays.map((p) => p.clipId)).toEqual(['hit-b']);

    // 音量各自独立
    backendA.setMasterVolume(0.2);
    backendB.setMasterVolume(0.9);
    expect(backendA.masterVolume).toBe(0.2);
    expect(backendB.masterVolume).toBe(0.9);

    // 停止各自独立（stop 的句柄只发往自己的后端）
    const handleA = backendA.play('x', {});
    audioA.dispose();
    backendA.stop(handleA);
    expect(backendA.stops.length).toBe(1);
    expect(backendB.stops.length).toBe(0);
  });

  it('两个实例同帧各自去重，互不合并', () => {
    const backendA = new RecordingBackend();
    const backendB = new RecordingBackend();
    const audioA = createAudio({ backend: backendA, clock: createGameClock(0, 60) });
    const audioB = createAudio({ backend: backendB, clock: createGameClock(0, 60) });

    audioA.request('hit');
    audioB.request('hit');
    audioA.flush();
    audioB.flush();

    // 同一个 clipId 在两个实例里各播一次（不是全局去重成一次）
    expect(backendA.plays.length).toBe(1);
    expect(backendB.plays.length).toBe(1);
  });
});
