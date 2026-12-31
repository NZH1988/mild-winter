/**
 * December Provider 模板 · 渲染挂载最小验证（W-160）
 *
 * 用记录型 2D 上下文跑真实 `render(ctx, state)`，证明：
 *   - 挂的是真实 December 渲染器（有实际绘制调用，非空画面）；
 *   - 表现层只读 state（渲染前后引擎快照与校验和不变）；
 *   - 同一状态重复绘制得到相同操作序列。
 */

import { describe, expect, it } from 'vitest';
import type { MinimalCanvas, MinimalCanvasRenderingContext2D } from '@mildwinter/december';
import { createPlaceholderEngine } from '../../src/placeholder-scene.js';
import { createRenderContext, drawFrame } from '../../src/render-mount.js';

function recordingHost() {
  const operations: string[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    globalAlpha: 1,
    clearRect() { operations.push('clear'); },
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() { operations.push(`fill:${String(this.fillStyle)}`); },
    stroke() { operations.push('stroke'); },
    strokeRect() { operations.push('strokeRect'); },
    fillText(text: string) { operations.push(`text:${text}`); },
    drawImage() { operations.push('drawImage'); },
    fillRect() { operations.push(`rect:${String(this.fillStyle)}`); },
    translate() {}, scale() {},
  };
  const canvas = { width: 768, height: 480 } as unknown as MinimalCanvas;
  const host = { canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D };
  return { host, operations };
}

describe('December Provider 模板 · 渲染/HUD 挂载', () => {
  it('真实渲染器 + 占位 HUD 画出非空占位画面', () => {
    const engine = createPlaceholderEngine(1);
    const { host, operations } = recordingHost();
    drawFrame(createRenderContext(host), engine);
    expect(operations).toContain('rect:#38bdf8');      // 玩家占位体（程序化绘制）
    expect(operations).toContain('fill:#334155');      // 等距地板（程序化绘制）
    expect(operations).toContain('rect:#111827');      // HUD 底槽
    expect(operations.some(operation => operation.startsWith('text:'))).toBe(true);
  });

  it('渲染只读 state：快照与校验和不变', () => {
    const engine = createPlaceholderEngine(1);
    const snapshot = engine.createSnapshot();
    const checksum = engine.computeChecksum();
    const { host } = recordingHost();
    const context = createRenderContext(host);
    drawFrame(context, engine);
    drawFrame(context, engine);
    expect(engine.createSnapshot()).toEqual(snapshot);
    expect(engine.computeChecksum()).toBe(checksum);
  });

  it('同一状态重复绘制得到相同操作序列', () => {
    const engine = createPlaceholderEngine(1);
    const first = recordingHost();
    const second = recordingHost();
    drawFrame(createRenderContext(first.host), engine);
    drawFrame(createRenderContext(second.host), engine);
    expect(first.operations).toEqual(second.operations);
    expect(first.operations.length).toBeGreaterThan(0);
  });
});
