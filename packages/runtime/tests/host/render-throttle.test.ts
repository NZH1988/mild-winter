/**
 * W-249 B5 · 自适应渲染节流测试：短渲染向最小间隔衰减、长渲染向最大间隔增长、
 * shouldRender 按当前间隔判定、reset 回初始。
 */
import { describe, expect, it } from 'vitest';
import { createRenderThrottle } from '../../src/host/render-throttle.js';

describe('W-249 B5 · createRenderThrottle', () => {
  it('初始最小间隔；首帧必画；未到间隔不画', () => {
    const t = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
    expect(t.intervalMs()).toBe(16);
    expect(t.shouldRender(0)).toBe(true);
    t.markRendered(0, 5);
    expect(t.intervalMs()).toBe(16); // 已在下限，不再降
    expect(t.shouldRender(15)).toBe(false);
    expect(t.shouldRender(16)).toBe(true);
  });

  it('长渲染（>目标）向最大间隔增长并封顶', () => {
    const t = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
    let now = 0;
    for (let i = 0; i < 10; i++) {
      t.markRendered(now, 100);
      now += t.intervalMs();
    }
    expect(t.intervalMs()).toBe(120);
  });

  it('短渲染连续出现时向最小间隔衰减', () => {
    const t = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
    t.markRendered(0, 100);
    expect(t.intervalMs()).toBeGreaterThan(16);
    for (let i = 0; i < 20; i++) t.markRendered(i * 10, 3);
    expect(t.intervalMs()).toBe(16);
  });

  it('渲染耗时非法值按 0 处理；now 非法时不推进上次渲染时刻', () => {
    const t = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
    t.markRendered(100, Number.NaN);
    expect(t.shouldRender(115)).toBe(false);
    t.markRendered(Number.NaN, 5);
    expect(t.shouldRender(116)).toBe(true);
  });

  it('reset 回到初始间隔与未渲染状态', () => {
    const t = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
    t.markRendered(0, 100);
    expect(t.intervalMs()).toBeGreaterThan(16);
    t.reset();
    expect(t.intervalMs()).toBe(16);
    expect(t.shouldRender(1)).toBe(true);
  });
});
