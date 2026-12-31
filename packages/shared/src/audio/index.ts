/**
 * 共享层 · `audio` 模块导出面（W-105 / 03 §4.2）。
 *
 * 依赖方向：audio → time（GameClock 只读读数），单向；time 不反向依赖 audio。
 */

export type {
  AudioBackend,
  AudioHandle,
  AudioPlayOptions,
  AudioSystem,
  AudioSystemOptions,
} from './types';
export { createAudio } from './create-audio';
export { NullAudioBackend } from './null-backend';
export {
  WebAudioBackend,
  type WebAudioBackendOptions,
  type WebAudioContextLike,
  type WebAudioGainLike,
  type WebAudioSourceLike,
} from './webaudio-backend';
