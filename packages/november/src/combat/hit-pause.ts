/** 击中停顿、屏幕震动、音效触发 */

import type { FrameEvent } from '../types';

export interface HitPauseState {
  active: boolean;
  timer: number;        // 剩余帧数
  totalFrames: number;
  intensity: number;    // 震动强度
  attackerId: string;
  defenderId: string;
}

/** 触发击中停顿 */
export function triggerHitPause(
  frames: number,
  intensity = 1,
  attackerId: string,
  defenderId: string
): HitPauseState {
  return {
    active: true,
    timer: frames,
    totalFrames: frames,
    intensity: Math.max(0, Math.min(2, intensity)),
    attackerId,
    defenderId,
  };
}

/** 推进击中停顿 */
export function tickHitPause(state: HitPauseState | null): HitPauseState | null {
  if (!state || !state.active) return null;
  
  const next = { ...state };
  next.timer--;
  
  if (next.timer <= 0) {
    next.active = false;
    return null;
  }
  
  return next;
}

/** 获取当前时间缩放（用于渲染层慢动作） */
export function getTimeScale(hitPause: HitPauseState | null): number {
  if (!hitPause || !hitPause.active) return 1;
  
  // 进度归一化
  const progress = 1 - hitPause.timer / hitPause.totalFrames;
  
  // 缓入缓出曲线
  const ease = progress < 0.5
    ? 2 * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 2) / 2;
  
  // 最小时间缩放 0.05
  return 0.05 + 0.95 * (1 - ease * hitPause.intensity);
}

/** 屏幕震动状态 */
export interface ScreenShakeState {
  active: boolean;
  timer: number;
  intensity: number;    // 像素
  frequency: number;    // Hz
  offset: { x: number; y: number };
  decay: number;        // 衰减率
}

/** 触发屏幕震动 */
export function triggerScreenShake(
  intensity: number,
  durationFrames: number,
  frequency = 60
): ScreenShakeState {
  const duration = Math.max(1, durationFrames);
  return {
    active: true,
    timer: duration,
    intensity: Math.max(0, intensity),
    frequency,
    offset: { x: 0, y: 0 },
    decay: 1 / duration,
  };
}

/** 推进屏幕震动 */
export function tickScreenShake(state: ScreenShakeState | null): ScreenShakeState | null {
  if (!state || !state.active) return null;
  
  const next = { ...state };
  next.timer--;
  
  if (next.timer <= 0) {
    next.active = false;
    next.offset = { x: 0, y: 0 };
    return null;
  }
  
  // 计算当前偏移
  const progress = 1 - next.timer / (1 / next.decay); // 归一化
  const currentIntensity = next.intensity * (1 - progress);
  
  // 高频正弦震动
  const phase = (1 - next.timer / (1 / next.decay)) * next.frequency * 2 * Math.PI;
  next.offset.x = Math.sin(phase) * currentIntensity;
  next.offset.y = Math.cos(phase * 1.3) * currentIntensity * 0.5;
  
  if (next.timer <= 0) {
    next.active = false;
    next.offset = { x: 0, y: 0 };
  }
  
  return next;
}

/** 获取震动偏移（渲染层使用） */
export function getShakeOffset(shakes: ScreenShakeState[]): { x: number; y: number } {
  if (shakes.length === 0) return { x: 0, y: 0 };
  return shakes.reduce(
    (acc, s) => ({ x: acc.x + s.offset.x, y: acc.y + s.offset.y }),
    { x: 0, y: 0 }
  );
}

/** 组合触发：击中停顿 + 震动 + 音效事件 */
export function createHitEffects(
  hitpauseFrames: number,
  shakeIntensity: number,
  shakeDuration: number,
  attackerId: string,
  defenderId: string
): {
  hitPause: HitPauseState;
  screenShake: ScreenShakeState;
  events: FrameEvent[];
} {
  return {
    hitPause: triggerHitPause(hitpauseFrames, 1, attackerId, defenderId),
    screenShake: triggerScreenShake(shakeIntensity, shakeDuration),
    events: [
      { type: 'shake', data: { intensity: shakeIntensity, duration: shakeDuration }, once: true },
    ],
  };
}

/** 预设击中效果 */
export const HIT_EFFECT_PRESETS = {
  light: () => createHitEffects(4, 3, 4, '', ''),
  medium: () => createHitEffects(6, 5, 6, '', ''),
  heavy: () => createHitEffects(10, 10, 10, '', ''),
  launch: () => createHitEffects(12, 15, 15, '', ''),
  counter: () => createHitEffects(16, 20, 20, '', ''), // 反击/完美格挡
  kill: () => createHitEffects(20, 25, 30, '', ''),   // 击杀
};