/**
 * 弹跳球 · AI 输入源（W-002 §六）
 *
 * 要求（工单）：
 *   - 只读 `snapshot`，不读 world 内部（证明协议信息足够）
 *   - 不使用 Math.random
 *   - 采样节奏可配（sampleEveryNthTick，属策略）
 *
 * 策略：解抛物线求球落到挡板顶面时刻 t，按匀速算落点 x（含左右墙镜像折返），
 *      挡板追落点。挡板速度 420px/s 足以覆盖落点误差。
 */

import type { EnsoAction, EnsoSnapshot } from '../../../src/types.js';
import { FIELD, PADDLE_Y, BALL_RADIUS, GRAVITY } from './level.js';

/**
 * 与 `runtime/src/input-source.ts` 的 `InputSource<T>` 结构同形
 * （sample(frame, snapshot) => T）。本地声明避免跨包运行时依赖。
 */
export interface BallInputSource<T> {
  sample(frame: number, snapshot: EnsoSnapshot): T;
}

export interface BallAiOptions {
  /** 每 N 个逻辑帧采样一次（策略，可记录）。默认 1。 */
  readonly sampleEveryNthTick?: number;
}

interface SnapshotFacts {
  ball: { x: number; y: number; vx: number; vy: number };
  paddle: { x: number };
}

const readFacts = (snapshot: EnsoSnapshot): SnapshotFacts | null => {
  const state = snapshot.state as Partial<SnapshotFacts>;
  if (!state.ball || !state.paddle) return null;
  return { ball: { ...state.ball }, paddle: { ...state.paddle } };
};

/** 球落到挡板顶面（y = PADDLE_Y - BALL_RADIUS）的时刻；落不了返回 null。 */
export function predictLandingTime(
  y: number,
  vy: number,
  targetY = PADDLE_Y - BALL_RADIUS,
): number | null {
  // y + vy*t + 0.5*G*t² = targetY
  const a = 0.5 * GRAVITY;
  const b = vy;
  const c = y - targetY;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const t = (-b + Math.sqrt(disc)) / (2 * a);
  return t > 0 ? t : null;
}

/** 匀速 x 位移后按左右墙镜像折返到 [0, width]。 */
export function foldX(x: number, vx: number, t: number, width = FIELD.width): number {
  const span = 2 * width;
  let p = (x + vx * t) % span;
  if (p < 0) p += span;
  return p > width ? span - p : p;
}

/** 弹跳球 AI：预测落点 → 追落点。 */
export function createBallAi(options?: BallAiOptions): BallInputSource<EnsoAction | null> {
  const every = options?.sampleEveryNthTick ?? 1;
  if (!Number.isInteger(every) || every <= 0) {
    throw new Error(`sampleEveryNthTick 必须为正整数，收到 ${String(every)}`);
  }

  return {
    sample(frame: number, snapshot: EnsoSnapshot): EnsoAction | null {
      if (snapshot.status.phase !== 'playing') return null;
      if (frame % every !== 0) return null;

      const facts = readFacts(snapshot);
      if (facts === null) return null;

      const t = predictLandingTime(facts.ball.y, facts.ball.vy);
      if (t === null) return { kind: 'hold', label: '无可落点，原地待命' };

      const landingX = foldX(facts.ball.x, facts.ball.vx, t);
      const delta = landingX - facts.paddle.x;
      if (delta > 4) return { kind: 'move-right', label: `追落点 +${delta.toFixed(1)}px` };
      if (delta < -4) return { kind: 'move-left', label: `追落点 ${delta.toFixed(1)}px` };
      return { kind: 'hold', label: '已对准' };
    },
  };
}
