/**
 * December Provider 模板 · 渲染与 HUD 挂载入口（W-160）
 *
 * 挂的是**真实 December 渲染器**（`render(ctx, state)`，`@mildwinter/december` 公开导出面），
 * 不是 mock、不是手绘替图。表现层只读 state（分界 A：L3 不持有真值、不回写 state）。
 * HUD 是占位最小基线（左下/左上一条状态条 + 一行文本），读 state 不写 state。
 */

import {
  render,
  type GameEngine,
  type GameState,
  type MinimalCanvas,
  type MinimalCanvasRenderingContext2D,
  type RenderContext,
} from '@mildwinter/december';

/** 宿主画布 + 2D 上下文（浏览器 canvas / 出图用软件画布都满足此形状）。 */
export interface RenderHost {
  readonly canvas: MinimalCanvas;
  readonly ctx: MinimalCanvasRenderingContext2D;
}

export interface RenderMountOptions {
  readonly debug?: boolean;
}

/** 组装真实 December 渲染器需要的 RenderContext（空图集；占位场景走程序化绘制）。 */
export function createRenderContext(host: RenderHost, options: RenderMountOptions = {}): RenderContext {
  return {
    canvas: host.canvas,
    ctx: host.ctx,
    sprites: new Map(),
    ...(options.debug === true ? { debug: true } : {}),
  };
}

/** 占位 HUD：只读 state，不回写。 */
export function drawHud(ctx: MinimalCanvasRenderingContext2D, canvas: MinimalCanvas, state: GameState): void {
  const margin = Math.round(Math.min(canvas.width, canvas.height) * 0.03);
  const player = state.entities.find(entity => entity.id === state.playerId);
  const hp = player?.combat?.hp ?? 0;
  const maxHp = player?.combat?.maxHp ?? 0;
  const ratio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#111827';
  ctx.fillRect(margin, margin, 120, 14);
  ctx.fillStyle = '#22c55e';
  ctx.fillRect(margin, margin, 120 * ratio, 14);
  ctx.fillStyle = '#e5e7eb';
  ctx.font = '12px monospace';
  ctx.fillText(`${state.status} | t=${state.time.toFixed(2)}s | hp ${hp}/${maxHp}`, margin, margin + 30);
  ctx.restore();
}

/** 画一帧：真实 December 渲染器 + 占位 HUD。 */
export function drawFrame(context: RenderContext, engine: GameEngine): void {
  render(context, engine.state);
  drawHud(context.ctx, context.canvas, engine.state);
}
