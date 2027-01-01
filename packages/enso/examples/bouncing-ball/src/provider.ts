/**
 * 弹跳球 · EnsoProvider 实现（W-002）
 *
 * 协议映射照工单 §五：
 *   - timeModel: 'realtime'（实时制：每帧可选动作）
 *   - act() 只投意图不改状态（协议口径 1：受理≠生效）
 *   - snapshot() 只含模拟事实，零渲染数据（协议不变量 2）
 */

import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../../../src/types.js';
import {
  BALL_RADIUS,
  FIELD,
  GRAVITY,
  PADDLE_SPEED,
  PADDLE_WIDTH,
} from './level.js';
import { BallWorld, type BallIntent } from './world.js';

const ACTION_KINDS = ['move-left', 'move-right', 'hold'] as const;

const isIntent = (kind: string): kind is BallIntent =>
  (ACTION_KINDS as readonly string[]).includes(kind);

export class BouncingBallProvider implements EnsoProvider {
  private world: BallWorld;

  constructor(seed = 1) {
    this.world = new BallWorld(seed);
  }

  describe(): EnsoDescriptor {
    return {
      id: 'bouncing-ball',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: [...ACTION_KINDS],
      deterministic: true,
      summary:
        `弹跳球。重力 ${GRAVITY}px/s²，挡板 ${PADDLE_WIDTH}px 宽、${PADDLE_SPEED}px/s，` +
        `球半径 ${BALL_RADIUS}px，场地 ${FIELD.width}x${FIELD.height}。` +
        `球底部触及挡板顶面且球心 x 在挡板范围内则反弹（vy = -|vy| * 0.98）并得分；球心 y > ${FIELD.height} 即 lost。`,
    };
  }

  snapshot(): EnsoSnapshot {
    const s = this.world.state();
    return {
      frame: s.frame as EnsoFrame,
      status: { phase: s.phase },
      state: {
        ball: { x: s.ball.x, y: s.ball.y, vx: s.ball.vx, vy: s.ball.vy },
        paddle: { x: s.paddle.x },
        score: s.score,
      },
    };
  }

  actions(): readonly EnsoAction[] {
    return ACTION_KINDS.map((kind) => ({ kind, label: kind }));
  }

  /** 受理≠生效（协议口径 1）：只投意图，实际移动在下一帧 step() 消费。 */
  act(action: EnsoAction): EnsoResult {
    if (this.world.state().phase !== 'playing') {
      return { ok: false, rejected: 'not-playing' };
    }
    if (!isIntent(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    this.world.submitIntent(action.kind);
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    this.world.reset(options?.seed ?? 1);
  }

  // ---- 非协议面：模拟驱动与存档（供 RunLoop / 测试 / 回放使用） ----

  /** 固定步推进一帧（与 W-001 RunLoop 的 onTick 对接）。 */
  stepFrame(): void {
    this.world.step();
  }

  save(): ReturnType<BallWorld['save']> {
    return this.world.save();
  }

  restore(save: ReturnType<BallWorld['save']>): void {
    this.world.restore(save);
  }
}
