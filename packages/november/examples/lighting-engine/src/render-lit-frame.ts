/**
 * 示例 · November 引擎接光一帧（W-205 · 阶段十 S10-2b）
 *
 * 运行：npx vitest run packages/november/examples/lighting-engine
 * 走的是公开面：`Canvas2DRenderer` + `RenderContext.lighting/litSurface`（与 `GameEngine.render(canvas, options)` 同形）。
 * 无光 / null 与中性灯 {} 逐字节不变；warmSunrise 让画面出现朝光侧梯度；失败关闭见测试。
 */
import {
  Canvas2DRenderer,
  directionFrom,
  type CameraState,
  type LevelConfig,
  type LightRig,
  type LitSurface,
  type MinimalCanvas,
  type MinimalCanvasRenderingContext2D,
  type RenderContext,
} from '@mildwinter/november';
import { createSoftwareCanvas } from '../../../../../scripts/lib/software-canvas.mjs';

export const SAMPLE_WIDTH = 64;
export const SAMPLE_HEIGHT = 36;

/** 从右上斜射的暖光：环境光压到约一半，方向光照亮右上侧（屏幕 x 向右、y 向下）。 */
export const warmSunrise: LightRig = {
  ambient: [0.55, 0.55, 0.65],
  directional: { direction: directionFrom(0.7, -0.7), color: [1, 0.95, 0.8], intensity: 1 },
};

export interface SampleScene {
  readonly pixels: Uint8ClampedArray;
  readonly host: MinimalCanvas;
  readonly renderer: Canvas2DRenderer;
  readonly level: LevelConfig;
  /** 每帧渲染一次：不传 lighting 或传 null 走无光路径（不取受光表面）。 */
  renderFrame(lighting?: LightRig | null): void;
}

export function createSampleScene(width = SAMPLE_WIDTH, height = SAMPLE_HEIGHT): SampleScene {
  const software = createSoftwareCanvas(width, height);
  const ctx = { ...software.ctx, setTransform: () => {}, lineWidth: 1, imageSmoothingEnabled: false };
  const host = { width, height, getContext: () => ctx } as unknown as MinimalCanvas;
  const renderer = new Canvas2DRenderer(host);
  const camera: CameraState = {
    pos: { x: 0, y: 0 }, target: { x: 0, y: 0 }, zoom: 1, lerp: 1,
    shake: { intensity: 0, duration: 0, timer: 0 },
    bounds: { min: { x: 0, y: 0 }, max: { x: width, y: height } },
    deadzone: { min: { x: 0, y: 0 }, max: { x: width, y: height } },
  };
  const level: LevelConfig = {
    id: 'lighting-engine-example', name: 'lighting-engine-example', width, height,
    gravity: { x: 0, y: 0 }, spawnPoints: [], staticColliders: [], platforms: [], triggers: [], parallaxLayers: [],
    music: '', cameraBounds: camera.bounds, cameraLerp: 1,
  };
  const surface: LitSurface = { data: software.pixels, flush() {} };
  const context = (lighting?: LightRig | null): RenderContext => ({
    canvas: host,
    ctx: ctx as unknown as MinimalCanvasRenderingContext2D,
    camera,
    frame: 0,
    shakeOffset: { x: 0, y: 0 },
    timeScale: 1,
    debug: false,
    ...(lighting !== undefined ? { lighting } : {}),
  });

  return {
    pixels: software.pixels,
    host,
    renderer,
    level,
    renderFrame(lighting?: LightRig | null): void {
      const frameContext = context(lighting);
      // 光要有像素可写：有光时才注入受光表面；无光路径一个字节都不碰。
      if (lighting !== null && lighting !== undefined) frameContext.litSurface = () => surface;
      renderer.render(frameContext, new Map(), level);
    },
  };
}

/** 统计两帧不同字节数（示例断言用）。 */
export function countDifferentBytes(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) changed += 1;
  return changed;
}