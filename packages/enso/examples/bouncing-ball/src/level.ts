/**
 * 弹跳球 · 场景常量（W-002 · `docs/工单/W-002-弹跳球Provider.md` §四）
 *
 * 全部常量照工单写死，"精确到常量，避免差不多"。
 * headless：本文件不含任何渲染、DOM、颜色概念。
 */

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;

export const GRAVITY = 1500; // px/s²
export const BALL_RADIUS = 8;
export const PADDLE_WIDTH = 96;
export const PADDLE_SPEED = 420; // px/s
export const FIELD = { width: 640, height: 480 };
export const PADDLE_Y = FIELD.height - 24; // 456 —— 挡板顶面 y（工单口径：球底部触及挡板顶面反弹）

/** 挡板 x 活动范围（球心对齐挡板中心，clamp 用）。 */
export const PADDLE_MIN_X = PADDLE_WIDTH / 2;
export const PADDLE_MAX_X = FIELD.width - PADDLE_WIDTH / 2;

/** 挡板反弹能量保留系数（工单 §四：vy = -|vy| * 0.98）。 */
export const PADDLE_BOUNCE = 0.98;

/** 左右墙为完全弹性（工单未给系数；无墙反弹球飞出场地后游戏不成立）。 */
export const WALL_BOUNCE = 1;
