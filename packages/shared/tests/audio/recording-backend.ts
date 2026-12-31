/**
 * 测试桩：记录后端调用，供断言观察（工单 §八·5「空后端可观察」的观察载体）。
 *
 * 非测试文件（不以 .test.ts 结尾），由四个测试文件共用。
 */

import type { AudioBackend, AudioHandle, AudioPlayOptions } from '../../src/audio/types';

export interface PlayRecord {
  readonly clipId: string;
  readonly volume: number | undefined;
  readonly loop: boolean | undefined;
}

export class RecordingBackend implements AudioBackend {
  readonly plays: PlayRecord[] = [];
  readonly stops: AudioHandle[] = [];
  masterVolume = 1;
  /** 注入后 play 即抛（模拟资源缺失 / 后端异常）。 */
  failPlay: ((clipId: string) => Error | null) | null = null;
  private nextToken = 0;

  play(clipId: string, options: AudioPlayOptions): AudioHandle {
    const error = this.failPlay?.(clipId) ?? null;
    if (error !== null) throw error;
    this.plays.push({ clipId, volume: options.volume, loop: options.loop });
    this.nextToken += 1;
    return { clipId, token: { id: this.nextToken } };
  }

  stop(handle: AudioHandle): void {
    this.stops.push(handle);
  }

  setMasterVolume(value: number): void {
    this.masterVolume = value;
  }
}
