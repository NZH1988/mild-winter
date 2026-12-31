/**
 * webaudio-backend —— Web Audio 后端（浏览器场景，构造注入 AudioContext）。
 *
 * 边界（工单 §六）：不做资源管理——`clipId → AudioBuffer` 的解析由调用方注入
 * `resolveBuffer`；解析不到时按「音频资源缺失」记一次开发期 warning 并返回静默句柄，不抛错。
 *
 * 之所以不直接 `new AudioContext()`：03 §3.2 D-009 要求构造注入、不碰全局；
 * 同时让本类在 Node 测试环境可被结构桩替代（不需要真实 Web Audio）。
 */

import type { AudioBackend, AudioHandle, AudioPlayOptions } from './types';

/** 最小 Web Audio 形状（只声明本类实际用到的成员，避免依赖 DOM lib）。 */
export interface WebAudioSourceLike {
  buffer: unknown;
  connect(destination: unknown): unknown;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface WebAudioGainLike {
  readonly gain: { value: number };
  connect(destination: unknown): unknown;
}

export interface WebAudioContextLike {
  readonly destination: unknown;
  createBufferSource(): WebAudioSourceLike;
  createGain(): WebAudioGainLike;
}

export interface WebAudioBackendOptions {
  readonly context: WebAudioContextLike;
  /** clipId → AudioBuffer；未提供或解析不到按资源缺失处理。 */
  readonly resolveBuffer?: (clipId: string) => unknown;
  /** 警告出口，默认 console.warn（测试可注入以观察）。 */
  readonly warn?: (message: string) => void;
}

export class WebAudioBackend implements AudioBackend {
  private readonly context: WebAudioContextLike;
  private readonly resolveBuffer: ((clipId: string) => unknown) | undefined;
  private readonly warn: (message: string) => void;
  private readonly warnedClips = new Set<string>();
  private readonly masterGain: WebAudioGainLike;

  constructor(options: WebAudioBackendOptions) {
    if (
      options.context === null ||
      typeof options.context !== 'object' ||
      typeof options.context.createBufferSource !== 'function' ||
      typeof options.context.createGain !== 'function'
    ) {
      throw new RangeError(
        'WebAudioBackend: context 必须实现 createBufferSource / createGain / destination',
      );
    }
    this.context = options.context;
    this.resolveBuffer = options.resolveBuffer;
    this.warn = options.warn ?? ((message: string) => console.warn(message));
    this.masterGain = this.context.createGain();
    this.masterGain.connect(this.context.destination);
  }

  play(clipId: string, options: AudioPlayOptions): AudioHandle {
    const buffer = this.resolveBuffer?.(clipId) ?? null;
    if (buffer === null) {
      // 资源缺失：一次开发期 warning，不抛错不阻塞（工单 §七）
      if (!this.warnedClips.has(clipId)) {
        this.warnedClips.add(clipId);
        this.warn(`[audio] 音频资源缺失：clip=${clipId}（本次及后续同 clip 不再重复警告）`);
      }
      return { clipId, token: null };
    }

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    if (options.loop === true) {
      // 最小形状未声明 loop，按可选扩展读取
      (source as WebAudioSourceLike & { loop?: boolean }).loop = true;
    }
    source.connect(this.masterGain);
    source.start();
    return { clipId, token: source };
  }

  stop(handle: AudioHandle): void {
    const token = handle.token as WebAudioSourceLike | null;
    if (token !== null && typeof token === 'object' && typeof token.stop === 'function') {
      token.stop();
    }
  }

  setMasterVolume(value: number): void {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(`WebAudioBackend.setMasterVolume: 需要 [0,1] 有限数，收到 ${String(value)}`);
    }
    this.masterGain.gain.value = value;
  }
}
