/**
 * November Provider 模板 · 渲染与 HUD 挂载入口（W-188）
 *
 * 挂的是**真实 November 渲染器**（`Canvas2DRenderer` + `engine.render(canvas)`，
 * `@mildwinter/november` 公开导出面），不是 mock、不是手绘替图。
 * 表现层只读 state（分界 A：L3 不持有真值、不回写 state）。
 *
 * HUD 是占位最小基线：一条血量条 + 一条状态底槽，只用公开 `fillRect`；
 * November 的公开 `MinimalCanvasRenderingContext2D` 不含 `fillText/font`，所以这里不画文本。
 */

import {
  Canvas2DRenderer,
  type GameEngine,
  type MinimalCanvas,
  type MinimalCanvasRenderingContext2D,
} from '@mildwinter/november';

/** 宿主画布 + 2D 上下文（浏览器 canvas / 出图用软件画布都满足此形状）。 */
export interface RenderHost {
  readonly canvas: MinimalCanvas;
  readonly ctx: MinimalCanvasRenderingContext2D;
}

const rendererByEngine = new WeakMap<GameEngine, Canvas2DRenderer>();

/** 组装渲染挂载所需的宿主（真实渲染器由 drawFrame 按需挂到引擎上）。
 *
 * 浏览器 canvas 自带 `getContext`；`scripts/lib/software-canvas.mjs` 的软件画布只有
 * `width/height` + 独立 `ctx`，这里补一层 `getContext` 适配，让 `engine.render(canvas)`
 * 在出图路径也能走同一条公开 API（不改软件画布文件）。
 */
export function createRenderContext(host: RenderHost): RenderHost {
  const canvas = typeof host.canvas.getContext === 'function'
    ? host.canvas
    : { width: host.canvas.width, height: host.canvas.height, getContext: () => host.ctx };
  return { canvas, ctx: host.ctx };
}

/** 占位 HUD：只读 state，不回写。 */
export function drawHud(ctx: MinimalCanvasRenderingContext2D, canvas: MinimalCanvas, engine: GameEngine): void {
  const margin = Math.round(Math.min(canvas.width, canvas.height) * 0.03);
  const player = engine.state.entities.get('player');
  const hp = player?.combat?.hp ?? 0;
  const maxHp = player?.combat?.maxHp ?? 0;
  const ratio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#111827';
  ctx.fillRect(margin, margin, 120, 14);
  ctx.fillStyle = '#22c55e';
  ctx.fillRect(margin, margin, 120 * ratio, 14);
  ctx.restore();
}

/** 画一帧：真实 November 渲染器 + 占位 HUD。 */
export function drawFrame(context: RenderHost, engine: GameEngine): void {
  let renderer = rendererByEngine.get(engine);
  if (!renderer) {
    renderer = new Canvas2DRenderer(context.canvas);
    engine.setRenderer(renderer);
    rendererByEngine.set(engine, renderer);
  }
  engine.render(context.canvas);
  drawHud(context.ctx, context.canvas, engine);
}
