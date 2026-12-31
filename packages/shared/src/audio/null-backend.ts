/**
 * null-backend —— 静默后端（无浏览器 / 无音频设备时的显式降级）。
 *
 * 03 §4.2：「无浏览器或音频设备不可用时，可以降级为静默后端，
 * 但请求与 flush 仍可被测试观察」——观察由测试桩承担；
 * 本类只保证「不制造未捕获异常」，不承担记录职责。
 */

import type { AudioBackend, AudioHandle, AudioPlayOptions } from './types';

export class NullAudioBackend implements AudioBackend {
  play(clipId: string, _options: AudioPlayOptions): AudioHandle {
    return { clipId, token: null };
  }

  stop(_handle: AudioHandle): void {
    // 静默：无资源可停
  }

  setMasterVolume(_value: number): void {
    // 静默：无设备可调
  }
}
