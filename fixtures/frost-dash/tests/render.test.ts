import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { createSoftwareCanvas, encodePng } from '../../../scripts/lib/software-canvas.mjs';
import { createGameRuntime } from '../src/runtime.js';
import { createRenderContext, drawFrame } from '../src/render.js';

const WIDTH = 768;
const HEIGHT = 480;

function renderOnce(seed: number, frame: number): { png: Buffer; opaque: number; colors: number } {
  const runtime = createGameRuntime({ seed });
  runtime.provider.reset({ seed });
  for (let i = 0; i < frame; i += 1) runtime.provider.act({ kind: 'wait' });
  const { canvas, ctx, pixels } = createSoftwareCanvas(WIDTH, HEIGHT);
  const context = createRenderContext({ canvas, ctx });
  const before = JSON.stringify(runtime.provider.snapshot());
  drawFrame(context, runtime.provider.engineState, runtime.provider.game.view(), runtime.provider.game.phase);
  expect(JSON.stringify(runtime.provider.snapshot())).toBe(before);
  let opaque = 0;
  const colors = new Set<string>();
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const r = pixels[offset] ?? 0;
    const g = pixels[offset + 1] ?? 0;
    const b = pixels[offset + 2] ?? 0;
    const a = pixels[offset + 3] ?? 0;
    if (a > 0) {
      opaque += 1;
      colors.add(`${r},${g},${b},${a}`);
    }
  }
  return { png: encodePng(pixels, WIDTH, HEIGHT), opaque, colors: colors.size };
}

describe('FrostDashRender · 真实 December 渲染器', () => {
  it('真实渲染产出非空画面（不是 mock、不是占位色块）', () => {
    const result = renderOnce(5, 3);
    expect(result.opaque).toBeGreaterThan(0);
    expect(result.colors).toBeGreaterThan(3);
    expect(result.png.length).toBeGreaterThan(1000);
  });

  it('同 seed + 同 frame 两次渲染逐字节一致', () => {
    const a = renderOnce(5, 3);
    const b = renderOnce(5, 3);
    const hash = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex');
    expect(hash(a.png)).toBe(hash(b.png));
  });
});
