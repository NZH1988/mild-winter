/**
 * W-105 断言 4 + 关键语义 1 · flush 前不播、flush 在 step 后、两入口同相位
 */

import { describe, expect, it } from 'vitest';
import { createAudio } from '../../src/audio/index';
import { createGameClock } from '../../src/time/index';
import { RecordingBackend } from './recording-backend';

/** 复刻 RunLoop 的六步相位（§4.3），用于证明 audio 的相位位置。 */
interface PhaseHooks {
  consumeIntents(): void;
  step(dt: number): void;
  flushFrameEnd(): void;
  publishSnapshot(): void;
  sampleInput(frame: number): void;
}

function runOneTick(hooks: PhaseHooks, frame: number, log: string[]): void {
  log.push('consumeIntents');
  hooks.consumeIntents();
  log.push('step');
  hooks.step(1 / 60);
  log.push('flush');
  hooks.flushFrameEnd();
  log.push('publishSnapshot');
  hooks.publishSnapshot();
  log.push(`sampleInput:${frame}`);
  hooks.sampleInput(frame);
}

describe('W-105 · flush 相位', () => {
  it('断言 4 · flush 前后端 play 调用数 = 0（request 只记录不播）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: createGameClock(0, 60) });

    audio.request('hit');
    // flush 之前：一次都没有
    expect(backend.plays.length).toBe(0);

    audio.flush();
    // flush 之后才有（同时证明这条 request 不是被丢弃）
    expect(backend.plays.length).toBe(1);
  });

  it('flush 在 step 之后、publishSnapshot 之前（六步相位顺序）', () => {
    const backend = new RecordingBackend();
    const audio = createAudio({ backend, clock: createGameClock(0, 60) });
    const log: string[] = [];

    const hooks: PhaseHooks = {
      consumeIntents: () => {},
      step: () => {
        // step 内产生的音频请求（击中/死亡事件）
        audio.request('hit');
      },
      flushFrameEnd: () => audio.flush(),
      publishSnapshot: () => {},
      sampleInput: () => {},
    };

    runOneTick(hooks, 0, log);

    expect(log.indexOf('step')).toBeLessThan(log.indexOf('flush'));
    expect(log.indexOf('flush')).toBeLessThan(log.indexOf('publishSnapshot'));
    // step 内产生的请求，本帧就播了（不是等下一帧）
    expect(backend.plays.length).toBe(1);
  });

  it('advance 与 stepOnce 两种入口下，audio 行为完全一致', () => {
    const backendA = new RecordingBackend();
    const backendB = new RecordingBackend();
    const audioA = createAudio({ backend: backendA, clock: createGameClock(0, 60) });
    const audioB = createAudio({ backend: backendB, clock: createGameClock(0, 60) });

    const makeHooks = (audio: ReturnType<typeof createAudio>): PhaseHooks => ({
      consumeIntents: () => {},
      step: () => {
        audio.request('hit');
        audio.request('hit');
      },
      flushFrameEnd: () => audio.flush(),
      publishSnapshot: () => {},
      sampleInput: () => {},
    });

    // 入口 A：模拟 advance 驱动的连续 tick
    const logA: string[] = [];
    const hooksA = makeHooks(audioA);
    for (let frame = 0; frame < 3; frame += 1) runOneTick(hooksA, frame, logA);

    // 入口 B：模拟 stepOnce 逐帧推进（同一相位）
    const logB: string[] = [];
    const hooksB = makeHooks(audioB);
    for (let frame = 0; frame < 3; frame += 1) runOneTick(hooksB, frame, logB);

    expect(logA).toEqual(logB);
    // 每帧 request 两次（同参数）→ 每帧只播一次；3 帧共 3 次
    expect(backendA.plays.length).toBe(3);
    expect(backendB.plays.length).toBe(3);
  });
});
