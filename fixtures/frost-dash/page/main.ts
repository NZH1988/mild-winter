/**
 * Frost Dash 页面入口：浏览器 canvas + 真实 December 渲染器 + 最小 HUD。
 * 用 declare 声明最小的浏览器全局形状，避免依赖 DOM lib（根 tsconfig 只含 ES2022 + node）。
 */
import type { MinimalCanvas, MinimalCanvasRenderingContext2D } from '@mildwinter/december';
import { createGameRuntime } from '../src/runtime.js';
import { createRenderContext, drawFrame } from '../src/render.js';

declare const document: any;
declare const window: any;

const canvas = document.getElementById('game') as MinimalCanvas & { getContext(kind: string): unknown };
const ctx = canvas.getContext('2d') as MinimalCanvasRenderingContext2D;
const runtime = createGameRuntime({ seed: 1 });
const context = createRenderContext({ canvas, ctx });

function renderOnce(): void {
  const view = runtime.provider.game.view();
  drawFrame(context, runtime.provider.engineState, view, runtime.provider.game.phase);
}

const KEYMAP: Readonly<Record<string, string>> = {
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'wait',
};

window.addEventListener('keydown', (event: any): void => {
  const code = typeof event?.code === 'string' ? event.code : '';
  if (code === 'KeyR') {
    runtime.provider.reset({ seed: 1 });
    renderOnce();
    return;
  }
  const kind = KEYMAP[code];
  if (kind !== undefined) {
    runtime.provider.act({ kind, label: `key:${code}` });
    renderOnce();
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }
});

renderOnce();
