/**
 * January Provider 模板 · 最小渲染挂载（W-287 · SB-04）
 *
 * 用 January 公开渲染面把一个引擎状态画到 WebGL 画布上：
 *   - `createRenderContext({ canvas })`：`new WebGL3DRenderer(canvas)`（内部 `canvas.getContext('webgl')`；
 *     拿不到 WebGL1 会抛错——这是真接线，不是占位假画）；
 *   - `drawFrame(context, engine)`：`createEngineRenderFrame(engine)` 生成 `RenderFrame` → `renderer.render(frame)`。
 *
 * 注意：`scripts/render-sample.mjs`（无 `--out` 的默认路径）用的是 **2D 软件画布**（供 December/November 的
 * 2D 渲染器出 PNG），January 走 WebGL，不能走那条出图路径；January 的页面用
 * `node scripts/render-sample.mjs --serve --game <name>` 在浏览器里看（真 WebGL）。
 * 本文件只教接线，不教玩法。
 */

import { WebGL3DRenderer, createEngineRenderFrame, type GameEngine, type MinimalCanvas } from '@mildwinter/january';

export interface RenderContextOptions {
  readonly canvas: MinimalCanvas;
}

export interface RenderContext {
  readonly canvas: MinimalCanvas;
  readonly renderer: WebGL3DRenderer;
  /** 释放渲染器持有的 GPU 资源（幂等）。 */
  dispose(): void;
}

/** 在给定画布上建一条 January 渲染上下文（WebGL1）。 */
export function createRenderContext(options: RenderContextOptions): RenderContext {
  const renderer = new WebGL3DRenderer(options.canvas);
  return {
    canvas: options.canvas,
    renderer,
    dispose(): void {
      renderer.dispose();
    },
  };
}

/** 把引擎当前状态画一帧到上下文。 */
export function drawFrame(context: RenderContext, engine: GameEngine): void {
  context.renderer.render(createEngineRenderFrame(engine));
}
