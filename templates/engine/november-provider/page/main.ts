/**
 * 最小渲染样架 · 页面入口（W-188）
 *
 * 用真实 November 渲染器把一个空/占位场景画到浏览器 canvas 上，证明「接线能跑」：
 * **不算样机、不充当 R-1/R-2、不预置玩法**。
 * 启动方式：仓库根 `node scripts/render-sample.mjs --serve --game <name>`（见 README 与 docs/quickstart-game.md §5）。
 */

import type { MinimalCanvasRenderingContext2D } from '@mildwinter/november';
import { createRenderContext, drawFrame } from '../src/render-mount.js';
import { createGameRuntime } from '../src/runtime.js';

interface CanvasElementLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): MinimalCanvasRenderingContext2D | null;
}

declare const document: { getElementById(id: string): CanvasElementLike | null };
declare function requestAnimationFrame(callback: (timeMs: number) => void): number;

const canvas = document.getElementById('stage');
if (!canvas) throw new Error('找不到 #stage 画布');
const rawContext = canvas.getContext('2d');
if (!rawContext) throw new Error('浏览器不支持 2D 画布');

const runtime = createGameRuntime({ seed: 1 });
const renderContext = createRenderContext({
  canvas,
  ctx: rawContext,
});
drawFrame(renderContext, runtime.engine);

let lastTimeMs = 0;
const tick = (timeMs: number): void => {
  if (lastTimeMs > 0) runtime.loop.advance(Math.min(0.1, (timeMs - lastTimeMs) / 1000));
  lastTimeMs = timeMs;
  drawFrame(renderContext, runtime.engine);
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
