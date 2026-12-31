/**
 * Frost Dash · 表现层：真实 December 渲染器 + 最小 HUD。
 * 只读 engine.state（真实渲染器输入）与 view()（HUD 输入）；不回写真值。
 */
import {
  render,
  type GameState,
  type MinimalCanvas,
  type MinimalCanvasRenderingContext2D,
  type RenderContext,
  type SpriteSheet,
} from '@mildwinter/december';
import { STEP_LIMIT, TILE_SIZE, type FrostView, type Phase } from './game.js';

export interface RenderHost {
  readonly canvas: MinimalCanvas;
  readonly ctx: MinimalCanvasRenderingContext2D;
}

/** 空图集：程序化绘制由真实 December 渲染器完成（无位图、无外部素材）。 */
export function createRenderContext(host: RenderHost, debug = false): RenderContext {
  return {
    canvas: host.canvas,
    ctx: host.ctx,
    sprites: new Map<string, SpriteSheet>(),
    debug,
  };
}

/** HUD 默认基线的精简版：左上状态、左下步数条；居中区不常驻元素。只读 view。 */
export function drawHud(
  ctx: MinimalCanvasRenderingContext2D,
  canvas: MinimalCanvas,
  view: FrostView,
  phase: Phase,
): void {
  const margin = Math.max(12, Math.round(canvas.height * 0.03));
  ctx.save();
  ctx.globalAlpha = 0.72;
  ctx.fillStyle = '#0b1a2a';
  ctx.fillRect(margin, margin, 196, 64);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#dff3ff';
  ctx.font = '14px monospace';
  ctx.fillText('FROST DASH', margin + 8, margin + 20);
  ctx.fillText(`BEACONS ${view.collectedCount}/${view.totalBeacons}`, margin + 8, margin + 40);
  ctx.fillText(`STATUS ${phase.toUpperCase()}`, margin + 8, margin + 58);

  // 右上小地图（HUD 默认基线）：只读 state，显示竞技场、信标与玩家位置。
  const mapSize = Math.max(64, Math.round(canvas.height * 0.18));
  const mx = canvas.width - margin - mapSize;
  const my = margin;
  ctx.globalAlpha = 0.78;
  ctx.fillStyle = '#0b1a2a';
  ctx.fillRect(mx - 4, my - 4, mapSize + 8, mapSize + 8);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#10263a';
  ctx.fillRect(mx, my, mapSize, mapSize);
  const cell = mapSize / view.arenaTiles;
  const dot = Math.max(3, Math.round(cell * 0.5));
  ctx.fillStyle = '#5ff7e0';
  for (const beacon of view.beacons) {
    const bx = mx + (beacon.x / TILE_SIZE) * cell;
    const by = my + (beacon.y / TILE_SIZE) * cell;
    ctx.fillRect(bx, by, dot, dot);
  }
  ctx.fillStyle = '#ffffff';
  const px = mx + (view.playerX / TILE_SIZE) * cell;
  const py = my + (view.playerY / TILE_SIZE) * cell;
  ctx.fillRect(px - 2, py - 2, 5, 5);

  const barW = 168;
  const barH = 8;
  const bx = margin;
  const by = canvas.height - margin - barH;
  ctx.globalAlpha = 0.72;
  ctx.fillStyle = '#0b1a2a';
  ctx.fillRect(bx - 4, by - 20, barW + 8, 36);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#9fd8ff';
  ctx.font = '12px monospace';
  ctx.fillText(`STEPS ${view.stepsLeft}`, bx, by - 7);
  ctx.fillStyle = '#1b3a55';
  ctx.fillRect(bx, by, barW, barH);
  ctx.fillStyle = '#7fe3ff';
  ctx.fillRect(bx, by, Math.round((barW * view.stepsLeft) / STEP_LIMIT), barH);
  ctx.restore();
}

/** 画一帧：真实 December 渲染器画世界，HUD 画观测视图。 */
export function drawFrame(
  context: RenderContext,
  state: GameState,
  view: FrostView,
  phase: Phase,
): void {
  const { ctx, canvas } = context;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  render(context, state);
  drawHud(ctx, canvas, view, phase);
}
