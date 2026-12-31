/**
 * November Provider 模板 · 渲染/HUD 挂载最小验证（W-188）
 *
 * 用记录型 2D 上下文跑真实 November 渲染器，证明：
 *   - 挂的是真实 November 渲染器（有实际绘制调用，非空画面）；
 *   - 表现层只读 state（渲染前后引擎快照与校验和不变）；
 *   - 同一状态重复绘制得到相同操作序列。
 */

import { describe, expect, it } from 'vitest';
import type { MinimalCanvas, MinimalCanvasRenderingContext2D } from '@mildwinter/november';
import { createPlaceholderEngine } from '../../src/placeholder-scene.js';
import { createRenderContext, drawFrame } from '../../src/render-mount.js';

function recordingHost() {
  const operations: string[] = [];
  const ctx = {
    canvas: null as unknown as MinimalCanvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    clearRect() { operations.push('clear'); },
    fill() { operations.push(`fill:${String(this.fillStyle)}`); },
    stroke() { operations.push('stroke'); },
    strokeRect() { operations.push('strokeRect'); },
    fillRect() { operations.push(`rect:${String(this.fillStyle)}`); },
    drawImage() { operations.push('drawImage'); },
    translate() {},
    scale() {},
    setTransform() {},
  };
  const canvas = {
    width: 800,
    height: 480,
    getContext: () => ctx,
  } as unknown as MinimalCanvas;
  ctx.canvas = canvas;
  const host = { canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D };
  return { host, operations };
}

describe('November Provider 模板 · 渲染/HUD 挂载', () => {
  it('真实 November 渲染器 + 占位 HUD 画出非空占位画面', () => {
    const engine = createPlaceholderEngine(1);
    const { host, operations } = recordingHost();
    drawFrame(createRenderContext(host), engine);
    expect(operations).toContain('rect:#1a1a2e');      // 渲染器清屏底色
    expect(operations).toContain('strokeRect');          // 玩家占位碰撞盒（无精灵时真实渲染器兜底）
    expect(operations).toContain('rect:#111827');        // HUD 底槽
    expect(operations).toContain('rect:#22c55e');        // HUD 血量条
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
