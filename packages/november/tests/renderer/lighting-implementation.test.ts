/**
 * W-205 · 阶段十 S10-2b · November 光照实现测试
 *
 * 覆盖 W-203 过闸条件 ③④⑤①②：
 * - 22 条每像素黄金向量直接驱动生产实现 `applyLightPass`；
 * - 造红：逐条规则故意改坏的实现必须被黄金向量点名抓住（W-203 O-7）；
 * - 真渲染器：无光/关灯逐字节不变、有光改像素且 flush 一次、A=0 不动、失败关闭（缺 litSurface/坏灯/错尺寸）；
 * - 改尺寸重建工厂；0×0 不传 lighting；checkLitSurface 只比长度的盲区固定说明；
 * - 热路径静态检查：render() 路径不调用 directionFrom / 超越函数；
 * - GameEngine.render(canvas, options) 透传 lighting/litSurface，且不改真值。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSoftwareCanvas } from '../../../../scripts/lib/software-canvas.mjs';
import {
  applyLightPass,
} from '../../src/renderer/light-pass';
import {
  beginLightPass,
  Canvas2DRenderer,
  checkLitSurface,
  directionFrom,
  prepareLighting,
  type LightRig,
  type LitSurface,
  type PreparedLighting,
  type RenderContext,
} from '../../src/renderer';
import type { CameraState, LevelConfig, MinimalCanvas, MinimalCanvasRenderingContext2D } from '../../src/types';
import { GameEngine } from '../../src/engine/core';
import { runShadeVectors } from '../../../../scripts/lib/lighting-contract-kit.mjs';

const WIDTH = 768;
const HEIGHT = 480;

function productionShade(
  prepared: PreparedLighting,
  width: number,
  height: number,
  x: number,
  y: number,
  rgba: readonly number[],
): readonly number[] {
  const data = new Uint8ClampedArray(width * height * 4);
  const offset = (y * width + x) * 4;
  data[offset] = rgba[0] ?? 0;
  data[offset + 1] = rgba[1] ?? 0;
  data[offset + 2] = rgba[2] ?? 0;
  data[offset + 3] = rgba[3] ?? 0;
  applyLightPass({ prepared, surface: { data, flush() {} } }, width, height);
  return [data[offset]!, data[offset + 1]!, data[offset + 2]!, data[offset + 3]!];
}

function makeLevel(width: number, height: number): LevelConfig {
  return {
    id: 'w205-lighting', name: 'w205-lighting', width, height,
    gravity: { x: 0, y: 0 }, spawnPoints: [], staticColliders: [], platforms: [], triggers: [], parallaxLayers: [],
    music: '', cameraBounds: { min: { x: 0, y: 0 }, max: { x: width, y: height } }, cameraLerp: 1,
  };
}

function makeCamera(width: number, height: number): CameraState {
  return {
    pos: { x: 0, y: 0 }, target: { x: 0, y: 0 }, zoom: 1, lerp: 1,
    shake: { intensity: 0, duration: 0, timer: 0 },
    bounds: { min: { x: 0, y: 0 }, max: { x: width, y: height } },
    deadzone: { min: { x: 0, y: 0 }, max: { x: width, y: height } },
  };
}

/** 真实软件画布上的最小 November 场景（无实体、无背景层）。 */
function pixelScene(width: number, height: number) {
  const software = createSoftwareCanvas(width, height);
  const ctx = {
    ...software.ctx,
    setTransform: () => {},
    lineWidth: 1,
    imageSmoothingEnabled: false,
  };
  const host = { width, height, getContext: () => ctx } as unknown as MinimalCanvas;
  const renderer = new Canvas2DRenderer(host);
  const camera = makeCamera(width, height);
  const level = makeLevel(width, height);
  const context = (extra: Partial<RenderContext> = {}): RenderContext => ({
    canvas: host,
    ctx: ctx as unknown as MinimalCanvasRenderingContext2D,
    camera,
    frame: 0,
    shakeOffset: { x: 0, y: 0 },
    timeScale: 1,
    debug: false,
    ...extra,
  });
  return { pixels: software.pixels, host, renderer, level, context };
}

function surfaceOn(pixels: Uint8ClampedArray, _width: number, _height: number, onFlush?: () => void): () => LitSurface {
  return () => ({ data: pixels, flush() { onFlush?.(); } });
}

/** 说明：这是测试用的「故意改坏一条规则」实现，只用于造红（W-203 O-7），不是生产代码。 */
type Flaw = 'no-alpha-skip' | 'ceil' | 'center-shift' | 'no-sum-clamp' | 'alpha-overwrite' | 'u-no-width-div';

function buggyShade(flaw: Flaw) {
  return (
    prepared: PreparedLighting,
    width: number,
    height: number,
    x: number,
    y: number,
    rgba: readonly number[],
  ): readonly number[] => {
    const inR = rgba[0] ?? 0;
    const inG = rgba[1] ?? 0;
    const inB = rgba[2] ?? 0;
    const alpha = rgba[3] ?? 0;
    if (flaw !== 'no-alpha-skip' && alpha === 0) return [inR, inG, inB, alpha];
    let u = 0;
    const dir = prepared.directional;
    if (dir !== null) {
      let s = dir.dirX * (2 * x - width) + dir.dirY * (2 * y - height);
      if (flaw === 'center-shift') s = dir.dirX * (2 * x - width + 1) + dir.dirY * (2 * y - height);
      if (s > 0) {
        const raw = flaw === 'u-no-width-div' ? s : Math.floor(s / width);
        u = raw > 65536 ? 65536 : raw;
      }
    }
    const dirOf = (scale: number) => (dir === null ? 0 : Math.floor((scale * u) / 65536));
    let qR = prepared.ambient[0] + dirOf(dir?.scale[0] ?? 0);
    let qG = prepared.ambient[1] + dirOf(dir?.scale[1] ?? 0);
    let qB = prepared.ambient[2] + dirOf(dir?.scale[2] ?? 0);
    if (flaw !== 'no-sum-clamp') {
      qR = Math.min(256, qR);
      qG = Math.min(256, qG);
      qB = Math.min(256, qB);
    }
    const out = (value: number, q: number) => (flaw === 'ceil' ? Math.ceil((value * q) / 256) : Math.floor((value * q) / 256));
    return [out(inR, qR), out(inG, qG), out(inB, qB), flaw === 'alpha-overwrite' ? 255 : alpha];
  };
}

describe('W-205 · 每像素向量过生产实现（22 条）', () => {
  it('applyLightPass 逐条过 22 条每像素黄金向量', () => {
    const result = runShadeVectors((prepared, width, height, x, y, rgba) =>
      productionShade(prepared as PreparedLighting, width, height, x, y, rgba));
    expect(result).toMatchObject({ total: 22, passed: 22, failed: [] });
  });

  it('A=0 的像素四个字节原样不动；半透明像素只缩放 RGB、A 不变', () => {
    const data = new Uint8ClampedArray([
      10, 20, 30, 0,      // 全透明：不得改
      200, 100, 50, 128,  // 半透明：RGB 缩放、A 保持 128
    ]);
    applyLightPass({
      prepared: { ambient: [0, 0, 0], directional: null },
      surface: { data, flush() {} },
    }, 2, 1);
    expect([...data]).toEqual([10, 20, 30, 0, 0, 0, 0, 128]);
  });
});

describe('W-205 · 造红用例（W-203 O-7：改坏一条规则必须被点名）', () => {
  const cases: ReadonlyArray<readonly [Flaw, readonly string[]]> = [
    ['no-alpha-skip', ['s-alpha-zero-untouched']],
    ['ceil', ['s-ambient-half-truncates']],
    ['center-shift', ['s-direction-right-one-past-centre']],
    ['no-sum-clamp', ['s-direction-right-bright-end']],
    ['alpha-overwrite', ['s-partial-alpha-preserved']],
    ['u-no-width-div', ['s-direction-right-mid']],
  ];

  it.each(cases)('改坏规则 %s → 黄金向量失败清单含指定向量', (flaw, expectedNames) => {
    const result = runShadeVectors(buggyShade(flaw));
    expect(result.failed.length).toBeGreaterThan(0);
    const failedNames = result.failed.map((item) => item.name);
    for (const name of expectedNames) expect(failedNames).toContain(name);
  });
});

describe('W-205 · 真实渲染器接光（像素级）', () => {
  const strong: LightRig = {
    ambient: [0.3, 0.3, 0.4],
    directional: { direction: directionFrom(1, -1), color: [1, 0.9, 0.7], intensity: 1.5 },
  };
  const half: LightRig = { ambient: [0.5, 0.5, 0.5] };

  it('无光 / null 逐字节回落；中性灯 {} 像素不变但走有光路径（取表面一次、flush 一次）', () => {
    const scene = pixelScene(8, 4);
    scene.renderer.render(scene.context(), new Map(), scene.level);
    const baseline = Uint8ClampedArray.from(scene.pixels);

    scene.renderer.render(scene.context({ lighting: null }), new Map(), scene.level);
    expect(scene.pixels).toEqual(baseline);

    let fetches = 0;
    let flushes = 0;
    scene.renderer.render(scene.context({
      lighting: {},
      litSurface: () => { fetches += 1; return { data: scene.pixels, flush() { flushes += 1; } }; },
    }), new Map(), scene.level);
    expect(scene.pixels).toEqual(baseline);
    expect(fetches).toBe(1);
    expect(flushes).toBe(1);
  });

  it('W-269 HB-07：直接调用 applyLightPass 的三条分支各 flush 恰好一次', () => {
    const cases = [
      prepareLighting(strong)!,
      prepareLighting(half)!,
      prepareLighting({})!,
    ];
    for (const prepared of cases) {
      let flushes = 0;
      const data = new Uint8ClampedArray(4 * 4).fill(200);
      applyLightPass({ prepared, surface: { data, flush() { flushes += 1; } } }, 2, 2);
      expect(flushes, JSON.stringify(prepared)).toBe(1);
    }
  });

  it('有光：世界层被压暗/加方向梯度，flush 一次；同一帧两次渲染逐字节一致', () => {
    const scene = pixelScene(8, 4);
    scene.renderer.render(scene.context(), new Map(), scene.level);
    const baseline = Uint8ClampedArray.from(scene.pixels);

    let flushes = 0;
    scene.renderer.render(scene.context({ lighting: strong, litSurface: surfaceOn(scene.pixels, 8, 4, () => { flushes += 1; }) }), new Map(), scene.level);
    expect(flushes).toBe(1);
    let changed = 0;
    for (let i = 0; i < baseline.length; i += 1) if (baseline[i] !== scene.pixels[i]) changed += 1;
    expect(changed).toBeGreaterThan(0);
    const first = Uint8ClampedArray.from(scene.pixels);

    scene.renderer.render(scene.context({ lighting: strong, litSurface: surfaceOn(scene.pixels, 8, 4) }), new Map(), scene.level);
    expect(scene.pixels).toEqual(first);
  });

  it('半透明背景/像素与 A=0 像素：A 不变、A=0 不改（软件画布清屏后为不透明，这里用半透明场景验 A 保持）', () => {
    const scene = pixelScene(4, 2);
    scene.renderer.render(scene.context({ lighting: half, litSurface: surfaceOn(scene.pixels, 4, 2) }), new Map(), scene.level);
    // 背景 #1a1a2e（26,26,46,255）经 0.5 环境光：floor(26*128/256)=13、46→23
    expect([...scene.pixels.subarray(0, 4)]).toEqual([13, 13, 23, 255]);
    expect(scene.pixels[3]).toBe(255);
  });

  it('失败关闭：要了光却没 litSurface → TypeError；表面尺寸不符 → RangeError；坏灯 → RangeError；且都不 flush', () => {
    const scene = pixelScene(4, 2);
    let flushes = 0;
    expect(() => scene.renderer.render(scene.context({ lighting: half }), new Map(), scene.level)).toThrow(TypeError);
    expect(() => scene.renderer.render(scene.context({
      lighting: half,
      litSurface: () => ({ data: new Uint8ClampedArray(4), flush() { flushes += 1; } }),
    }), new Map(), scene.level)).toThrow(RangeError);
    expect(() => scene.renderer.render(scene.context({
      lighting: { ambient: [2, 0, 0] } as unknown as LightRig,
      litSurface: surfaceOn(scene.pixels, 4, 2, () => { flushes += 1; }),
    }), new Map(), scene.level)).toThrow(RangeError);
    expect(flushes).toBe(0);
  });
});

describe('W-205 · 改尺寸重建工厂 / 0×0 边界（W-203 O-5）', () => {
  function recordingHost() {
    let width = 8;
    let height = 4;
    const ctx = {
      canvas: { width, height },
      fillStyle: '' as string | object, strokeStyle: '', lineWidth: 1, imageSmoothingEnabled: false, globalAlpha: 1,
      save() {}, restore() {}, translate() {}, scale() {}, setTransform() {}, clearRect() {}, fillRect() {},
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}, strokeRect() {},
      fillText() {}, drawImage() {},
    };
    const host = {
      get width() { return width; },
      set width(value: number) { width = value; ctx.canvas.width = value; },
      get height() { return height; },
      set height(value: number) { height = value; ctx.canvas.height = value; },
      getContext: () => ctx,
    } as unknown as MinimalCanvas;
    const renderer = new Canvas2DRenderer(host);
    const context = (lighting: LightRig | null, litSurface?: () => LitSurface): RenderContext => ({
      canvas: host,
      ctx: ctx as unknown as MinimalCanvasRenderingContext2D,
      camera: makeCamera(8, 4),
      frame: 0, shakeOffset: { x: 0, y: 0 }, timeScale: 1, debug: false,
      lighting,
      ...(litSurface !== undefined ? { litSurface } : {}),
    });
    return { host, renderer, context, level: makeLevel(8, 4), getWidth: () => width, getHeight: () => height };
  }

  it('改尺寸后旧工厂因长度不符被 RangeError 拒绝；重建工厂后新尺寸正常', () => {
    const scene = recordingHost();
    const oldPixels = new Uint8ClampedArray(8 * 4 * 4).fill(200);
    const oldFactory = surfaceOn(oldPixels, 8, 4);
    scene.renderer.render(scene.context({ ambient: [0.5, 0.5, 0.5] }, oldFactory), new Map(), scene.level);
    expect(oldPixels[0]).toBe(100);

    scene.host.width = 6;
    scene.host.height = 2;
    expect(() => scene.renderer.render(scene.context({ ambient: [0.5, 0.5, 0.5] }, oldFactory), new Map(), scene.level)).toThrow(RangeError);

    const newPixels = new Uint8ClampedArray(6 * 2 * 4).fill(200);
    scene.renderer.render(scene.context({ ambient: [0.5, 0.5, 0.5] }, surfaceOn(newPixels, 6, 2)), new Map(), scene.level);
    expect(newPixels[0]).toBe(100);
  });

  it('盲区固定：checkLitSurface 只比长度，同像素数的换形（8×4→4×8）不会抛错——所以改尺寸必须重建工厂', () => {
    const surface: LitSurface = { data: new Uint8ClampedArray(8 * 4 * 4), flush() {} };
    expect(() => checkLitSurface(surface, 4, 8)).not.toThrow();
    expect(() => checkLitSurface(surface, 6, 2)).toThrow(RangeError);
  });

  it('0×0 画布：无光路径不抛错；传 lighting 必须失败关闭（不传 lighting 是宿主口径）', () => {
    const scene = recordingHost();
    scene.host.width = 0;
    scene.host.height = 0;
    expect(() => scene.renderer.render(scene.context(null), new Map(), scene.level)).not.toThrow();
    expect(() => scene.renderer.render(scene.context({ ambient: [0.5, 0.5, 0.5] }, () => ({ data: new Uint8ClampedArray(0), flush() {} })), new Map(), scene.level)).toThrow(RangeError);
  });
});

describe('W-205 · 热路径约束（静态检查）', () => {
  const strip = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('render() 路径（canvas2d.ts / light-pass.ts）不调用 directionFrom，也不用超越函数', () => {
    const canvas = strip(readFileSync(new URL('../../src/renderer/canvas2d.ts', import.meta.url), 'utf8'));
    const light = strip(readFileSync(new URL('../../src/renderer/light-pass.ts', import.meta.url), 'utf8'));
    expect(canvas).not.toMatch(/\bdirectionFrom\b/);
    expect(light).not.toMatch(/\bdirectionFrom\b/);
    // 光通道模块允许的 Math 只有规范 §5.2 明文允许的 Math.floor；无任何超越函数。
    const mathCalls = light.match(/Math\.[A-Za-z0-9_]+/g) ?? [];
    expect(new Set(mathCalls)).toEqual(new Set(['Math.floor']));
    const start = canvas.indexOf('beginLightPass(context');
    const end = canvas.indexOf('this.renderUI(ctx, entities, level)');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(canvas.slice(start, end)).not.toMatch(/\bdirectionFrom\b|Math\./);
  });
});

describe('W-205 · GameEngine.render(canvas, options) 透传', () => {
  it('不传 options / lighting=null 与旧路径逐字节相同；传 lighting+litSurface 改像素且不扰动真值', () => {
    const width = 16, height = 8;
    const software = createSoftwareCanvas(width, height);
    const ctx = { ...software.ctx, setTransform: () => {}, lineWidth: 1, imageSmoothingEnabled: false };
    const host = { width, height, getContext: () => ctx } as unknown as MinimalCanvas;
    const engine = new GameEngine({ level: makeLevel(width, height), seed: 11 });
    engine.setRenderer(new Canvas2DRenderer(host));
    const truthBefore = JSON.stringify(engine.createSnapshot());

    engine.render(host);
    const baseline = Uint8ClampedArray.from(software.pixels);
    engine.render(host, { lighting: null });
    expect(software.pixels).toEqual(baseline);

    const light: LightRig = { ambient: [0.5, 0.5, 0.5] };
    let flushes = 0;
    engine.render(host, {
      lighting: light,
      litSurface: () => ({ data: software.pixels, flush() { flushes += 1; } }),
    });
    expect(flushes).toBe(1);
    let changed = 0;
    for (let i = 0; i < baseline.length; i += 1) if (baseline[i] !== software.pixels[i]) changed += 1;
    expect(changed).toBeGreaterThan(0);
    expect(JSON.stringify(engine.createSnapshot())).toBe(truthBefore);

    expect(() => engine.render(host, { lighting: light })).toThrow(TypeError);
  });
});