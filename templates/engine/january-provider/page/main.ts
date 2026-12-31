/**
 * 最小渲染样架 · 页面入口（W-287 · January 3D）
 *
 * 用 January 的真实 WebGL 渲染器把一个空/占位场景画到浏览器 canvas 上，证明「接线能跑」：
 * **不算样机、不充当 R-1/R-2、不预置玩法**。
 * 启动方式：仓库根 `node scripts/render-sample.mjs --serve --game <name>`（见 README 与 docs/quickstart-game.md）。
 *
 * 本包 tsconfig 不带 DOM lib，页面自己声明用到的那几个 DOM 形状（与 de/nov 模板同法）。
 */

import type { MinimalCanvas } from '@mildwinter/january';
import { createRenderContext, drawFrame } from '../src/render-mount.js';
import { createGameRuntime } from '../src/runtime.js';

interface CanvasElementLike {
  width: number;
  height: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  getContext(contextId: string): unknown;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

declare const document: { getElementById(id: string): CanvasElementLike | null };
declare function requestAnimationFrame(callback: (timeMs: number) => void): number;

const canvas = document.getElementById('stage');
if (!canvas) throw new Error('找不到 #stage 画布');

const runtime = createGameRuntime({ seed: 1 });
const context = createRenderContext({ canvas: canvas as unknown as MinimalCanvas });
drawFrame(context, runtime.engine);

let lastTimeMs = 0;
const tick = (timeMs: number): void => {
  if (lastTimeMs > 0) runtime.loop.advance(Math.min(0.1, (timeMs - lastTimeMs) / 1000));
  lastTimeMs = timeMs;
  drawFrame(context, runtime.engine);
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
