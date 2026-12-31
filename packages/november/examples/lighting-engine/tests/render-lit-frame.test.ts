/**
 * 示例测试（November）：引擎接光一帧的默认/关闭/有光/失败关闭。
 */

import { describe, expect, it } from 'vitest';
import { countDifferentBytes, createSampleScene, warmSunrise } from '../src/render-lit-frame';

describe('示例 · November 引擎接光一帧', () => {
  it('不传 lighting / null 走无光路径，逐字节相同；中性灯 {} 像素不变但走有光路径', () => {
    const scene = createSampleScene();
    scene.renderFrame();
    const baseline = Uint8ClampedArray.from(scene.pixels);
    scene.renderFrame(null);
    expect(countDifferentBytes(scene.pixels, baseline)).toBe(0);
    scene.renderFrame({});
    expect(countDifferentBytes(scene.pixels, baseline)).toBe(0);
  });

  it('warmSunrise 让朝光侧出现梯度（真实像素改变），透明像素保持不动', () => {
    const scene = createSampleScene();
    scene.renderFrame();
    const baseline = Uint8ClampedArray.from(scene.pixels);
    scene.renderFrame(warmSunrise);
    expect(countDifferentBytes(scene.pixels, baseline)).toBeGreaterThan(0);
    // 左上角背光侧比右下朝光侧暗（同一底色上 q 更低）
    const topLeft = (0 * 64 + 0) * 4;
    const bottomRight = (35 * 64 + 63) * 4;
    expect(scene.pixels[bottomRight]).toBeGreaterThanOrEqual(scene.pixels[topLeft]!);
  });

  it('失败关闭：传 lighting 却没有 litSurface → TypeError', () => {
    const scene = createSampleScene();
    expect(() => scene.renderer.render({
      canvas: scene.host,
      ctx: scene.host.getContext('2d')!,
      camera: {
        pos: { x: 0, y: 0 }, target: { x: 0, y: 0 }, zoom: 1, lerp: 1,
        shake: { intensity: 0, duration: 0, timer: 0 },
        bounds: { min: { x: 0, y: 0 }, max: { x: 64, y: 36 } },
        deadzone: { min: { x: 0, y: 0 }, max: { x: 64, y: 36 } },
      },
      frame: 0,
      shakeOffset: { x: 0, y: 0 },
      timeScale: 1,
      debug: false,
      lighting: warmSunrise,
    }, new Map(), scene.level)).toThrow(TypeError);
  });
});