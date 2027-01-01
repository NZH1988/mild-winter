/**
 * 弹跳球 · 纯模拟（W-002）
 *
 * 约束（工单 §八 边界）：无渲染、无 DOM、无音效、无第三方物理库。
 * 确定性：全部运算为固定顺序 IEEE754 浮点运算 + 自带 LCG 随机源，
 *         同 seed 输入序列必产逐位相同的状态序列（验收 #3/#4 依赖此承诺）。
 */

import {
  BALL_RADIUS,
  DT,
  FIELD,
  GRAVITY,
  PADDLE_BOUNCE,
  PADDLE_MAX_X,
  PADDLE_MIN_X,
  PADDLE_SPEED,
  PADDLE_WIDTH,
  PADDLE_Y,
  WALL_BOUNCE,
} from './level.js';

export type BallIntent = 'move-left' | 'move-right' | 'hold';

export interface BallState {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface BallWorldState {
  readonly frame: number;
  readonly phase: 'playing' | 'lost';
  readonly ball: BallState;
  readonly paddle: { readonly x: number };
  readonly score: number;
}

/** 存档形态：全部模拟状态，含随机源状态与在途意图（漏存即确定性破坏）。 */
export interface BallSave {
  frame: number;
  phase: 'playing' | 'lost';
  ball: { x: number; y: number; vx: number; vy: number };
  paddle: { x: number };
  score: number;
  rngState: number;
  intent: BallIntent | null;
}

const LCG_A = 1664525;
const LCG_C = 1013904223;
const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

/**
 * 弹跳球世界。固定步进：调用方必须以恒定 `DT` 驱动 `step()`。
 * （与 W-001 RunLoop 的固定步约定一致；本类不吃真实时间。）
 */
export class BallWorld {
  private frame = 0;
  private phase: 'playing' | 'lost' = 'playing';
  private ball = { x: 0, y: 0, vx: 0, vy: 0 };
  private paddleX = FIELD.width / 2;
  private score = 0;
  private rngState = 1;
  private intent: BallIntent | null = null;

  constructor(seed = 1) {
    this.reset(seed);
  }

  /** 重开。seed 进 LCG，决定发球方向与初速——同 seed 必同轨迹。 */
  reset(seed = 1): void {
    this.rngState = (seed >>> 0) || 1;
    this.frame = 0;
    this.phase = 'playing';
    this.score = 0;
    this.intent = null;
    this.paddleX = FIELD.width / 2;

    this.ball = {
      x: FIELD.width / 2,
      y: FIELD.height / 3,
      vx: (this.nextRandom() * 2 - 1) * PADDLE_SPEED * 0.75,
      vy: 200,
    };
  }

  /** 投递意图（受理≠生效：实际移动在下一帧 `step()` 消费）。 */
  submitIntent(intent: BallIntent): void {
    if (this.phase === 'playing') this.intent = intent;
  }

  /** 固定步推进一帧。返回最新状态。 */
  step(): BallWorldState {
    if (this.phase === 'playing') {
      this.consumeIntent();
      const prevY = this.ball.y;
      this.integrate();
      this.resolveCollisions(prevY);
      if (this.ball.y > FIELD.height) {
        this.phase = 'lost';
      }
    }
    // 逻辑时钟不因终局冻结：lost 后状态停，但帧号继续走（回放/统计口径）
    this.frame += 1;
    return this.state();
  }

  state(): BallWorldState {
    return {
      frame: this.frame,
      phase: this.phase,
      ball: { ...this.ball },
      paddle: { x: this.paddleX },
      score: this.score,
    };
  }

  save(): BallSave {
    return {
      frame: this.frame,
      phase: this.phase,
      ball: { ...this.ball },
      paddle: { x: this.paddleX },
      score: this.score,
      rngState: this.rngState,
      intent: this.intent,
    };
  }

  restore(save: BallSave): void {
    this.frame = save.frame;
    this.phase = save.phase;
    this.ball = { ...save.ball };
    this.paddleX = save.paddle.x;
    this.score = save.score;
    this.rngState = save.rngState;
    this.intent = save.intent;
  }

  // ---- 内部（顺序即确定性的一部分，勿随意重排） ----

  private consumeIntent(): void {
    const intent = this.intent;
    this.intent = null;
    if (intent === 'move-left') {
      this.paddleX = clamp(this.paddleX - PADDLE_SPEED * DT, PADDLE_MIN_X, PADDLE_MAX_X);
    } else if (intent === 'move-right') {
      this.paddleX = clamp(this.paddleX + PADDLE_SPEED * DT, PADDLE_MIN_X, PADDLE_MAX_X);
    }
  }

  private integrate(): void {
    this.ball.vy += GRAVITY * DT;
    this.ball.x += this.ball.vx * DT;
    this.ball.y += this.ball.vy * DT;
  }

  /**
   * 碰撞判定（W-002-P1 修复：扫掠判定防穿透）。
   *
   * 旧实现用「球底部在顶面之上且底部触及顶面」的瞬时窗口（宽 2·BALL_RADIUS=8px），
   * 高速时每帧 Δy≈16px 会整段跨过窗口（P1 根因）。现改为**跨面扫掠**：
   * 步进前球底未过顶面、步进后球底已过顶面 → 本帧击中挡板（窗口自适应任意步长）。
   */
  private resolveCollisions(prevY: number): void {
    // 左右墙（完全弹性，工单未给系数）
    if (this.ball.x < BALL_RADIUS) {
      this.ball.x = BALL_RADIUS;
      this.ball.vx = Math.abs(this.ball.vx) * WALL_BOUNCE;
    } else if (this.ball.x > FIELD.width - BALL_RADIUS) {
      this.ball.x = FIELD.width - BALL_RADIUS;
      this.ball.vx = -Math.abs(this.ball.vx) * WALL_BOUNCE;
    }

    // 挡板（工单 §四：球底部触及挡板顶面且 x 在挡板范围内 → vy = -|vy| * 0.98）
    // W-002-P1 修复：跨面扫掠判定——步进前球底未过顶面、步进后已过顶面即击中（窗口自适应任意步长，防穿透）
    // 边界取 <=（小美 2026-12-09 穷举 58075 步长×相位裁定）：球底恰好压在顶面（prevBottom == PADDLE_Y）也算击中，严格 < 会漏 13 例
    const prevBottom = prevY + BALL_RADIUS;
    const bottom = this.ball.y + BALL_RADIUS;
    const within =
      this.ball.x >= this.paddleX - PADDLE_WIDTH / 2 &&
      this.ball.x <= this.paddleX + PADDLE_WIDTH / 2;
    if (this.ball.vy > 0 && prevBottom <= PADDLE_Y && bottom >= PADDLE_Y && within) {
      this.ball.y = PADDLE_Y - BALL_RADIUS;
      this.ball.vy = -Math.abs(this.ball.vy) * PADDLE_BOUNCE;
      this.score += 1;
    }
  }

  private nextRandom(): number {
    this.rngState = (Math.imul(this.rngState, LCG_A) + LCG_C) >>> 0;
    return this.rngState / 4294967296;
  }
}

/** 每帧固定的模拟步长（供 provider/测试对齐）。 */
export const STEP_DT = DT;
