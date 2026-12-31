/** December 确定性表现事件：只生成数据，不持有墙钟、渲染计数或粒子运行态。 */

import { createPRNG } from './prng.js';
import { PHYSICS_DT, type FrameEvent, type Vec3 } from './types.js';

export interface LevelUpParticleOptions {
  radius?: number;
  duration?: number;
  levels?: number;
}

export interface GoldParticleOptions {
  count?: number;
  duration?: number;
  seed?: number;
}

export interface GoldSparkle {
  angle: number;
  speed: number;
  delay: number;
  size: number;
}

export interface LevelUpParticleData extends Record<string, unknown> {
  kind: 'levelup';
  effect: 'gold-ring';
  position: Vec3;
  radius: number;
  duration: number;
  levels: number;
  color: string;
}

export interface GoldParticleData extends Record<string, unknown> {
  kind: 'gold';
  effect: 'sparkle';
  position: Vec3;
  duration: number;
  seed: number;
  color: string;
  particles: GoldSparkle[];
}

function finitePosition(position: Vec3): boolean {
  return !!position && [position.x, position.y, position.z].every(Number.isFinite);
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} 必须为正整数`);
  return value;
}

export function simulationFrame(time: number, fixedDt = PHYSICS_DT): number {
  if (!Number.isFinite(time) || time < 0 || !Number.isFinite(fixedDt) || fixedDt <= 0) throw new Error('粒子帧参数无效');
  return Math.round(time / fixedDt);
}

export function createLevelUpParticleEvent(frame: number, position: Vec3, options: LevelUpParticleOptions = {}): FrameEvent {
  if (!Number.isSafeInteger(frame) || frame < 0 || !finitePosition(position)) throw new Error('升级粒子事件参数无效');
  const radius = options.radius ?? 44;
  const duration = positiveInteger(options.duration ?? 36, '升级粒子时长');
  const levels = positiveInteger(options.levels ?? 1, '升级数量');
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('升级粒子半径无效');
  const data: LevelUpParticleData = {
    kind: 'levelup', effect: 'gold-ring', position: { ...position }, radius, duration, levels, color: '#facc15',
  };
  return { frame, type: 'particle', data };
}

export function createGoldParticleEvent(frame: number, position: Vec3, options: GoldParticleOptions = {}): FrameEvent {
  if (!Number.isSafeInteger(frame) || frame < 0 || !finitePosition(position)) throw new Error('金币粒子事件参数无效');
  const count = positiveInteger(options.count ?? 8, '金币粒子数量');
  if (count > 64) throw new Error('金币粒子数量不能超过 64');
  const duration = positiveInteger(options.duration ?? 24, '金币粒子时长');
  const seed = options.seed ?? 1;
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('金币粒子种子无效');
  const rng = createPRNG(seed);
  const particles: GoldSparkle[] = Array.from({ length: count }, () => ({
    angle: rng.next() * Math.PI * 2,
    speed: 24 + rng.next() * 36,
    delay: Math.floor(rng.next() * 6),
    size: 1 + Math.floor(rng.next() * 2),
  }));
  const data: GoldParticleData = {
    kind: 'gold', effect: 'sparkle', position: { ...position }, duration, seed, color: '#facc15', particles,
  };
  return { frame, type: 'particle', data };
}
