/**
 * 光照契约测试 · November 一侧（W-203 · 阶段十 S10-1）
 *
 * 只测契约：类型受理 / 校验 / 量化 / 光通道入口协议 / 两引擎字节一致与同结果。
 * **不含任何着色实现**——每像素通道由 W-205 在 `render()` 里实现，并重过同一张黄金向量表；
 * 「向量可满足」由夹具自测（scripts/tests/lighting-contract-kit.test.mjs）里的测试替身证明。
 * 假画布与指令记录器写在本文件里，不引用其它测试文件的夹具。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  beginLightPass,
  Canvas2DRenderer,
  checkLitSurface,
  directionFrom,
  prepareLighting,
  type LightRig,
  type LitSurface,
  type RenderContext,
} from '../../src/renderer';
import type { CameraState, LevelConfig, MinimalCanvas, MinimalCanvasRenderingContext2D } from '../../src/types';
import {
  PREPARE_VECTORS,
  runDirectionFromVectors,
  runPrepareVectors,
  runShadeVectors,
  sameBytes,
} from '../../../../scripts/lib/lighting-contract-kit.mjs';

const contractSource = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function capture(fn: () => unknown): unknown {
  try {
    return { value: fn() };
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return { error: { name: error.name, message: error.message } };
    throw error;
  }
}

/** 最小关卡 + 记录绘制指令的假画布，挂真实 `Canvas2DRenderer`。 */
function recordingRenderer(): { renderer: Canvas2DRenderer; level: LevelConfig; context: (extra?: Partial<RenderContext>) => RenderContext; operations: () => string[] } {
  let operations: string[] = [];
  let fillStyle: string | object = '';
  const canvas = { width: 768, height: 480 };
  const ctx = {
    canvas,
    get fillStyle() { return fillStyle; },
    set fillStyle(value: string | object) { fillStyle = value; },
    strokeStyle: '',
    lineWidth: 1,
    imageSmoothingEnabled: false,
    globalAlpha: 1,
    save() { operations.push('save'); },
    restore() { operations.push('restore'); },
    translate(x: number, y: number) { operations.push(`translate:${x},${y}`); },
    scale(x: number, y: number) { operations.push(`scale:${x}`); },
    setTransform(...args: number[]) { operations.push(`setTransform:${args.join(',')}`); },
    clearRect(...args: number[]) { operations.push(`clear:${args.join(',')}`); },
    fillRect(...args: number[]) { operations.push(`rect:${String(fillStyle)}:${args.join(',')}`); },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}, strokeRect() {}, fillText() {}, drawImage() {},
  };
  const host = { ...canvas, getContext: () => ctx } as unknown as MinimalCanvas;
  const camera: CameraState = {
    pos: { x: 0, y: 0 }, target: { x: 0, y: 0 }, zoom: 1, lerp: 1,
    shake: { intensity: 0, duration: 0, timer: 0 },
    bounds: { min: { x: 0, y: 0 }, max: { x: 768, y: 480 } },
    deadzone: { min: { x: 0, y: 0 }, max: { x: 768, y: 480 } },
  };
  const level: LevelConfig = {
    id: 'lighting-contract', name: 'lighting-contract', width: 768, height: 480,
    gravity: { x: 0, y: 0 }, spawnPoints: [], staticColliders: [], platforms: [], triggers: [], parallaxLayers: [],
    music: '', cameraBounds: camera.bounds, cameraLerp: 1,
  };
  const context = (extra: Partial<RenderContext> = {}): RenderContext => {
    operations = [];
    return {
      canvas: host,
      ctx: ctx as unknown as MinimalCanvasRenderingContext2D,
      camera,
      frame: 0,
      shakeOffset: { x: 0, y: 0 },
      timeScale: 1,
      debug: false,
      ...extra,
    };
  };
  return { renderer: new Canvas2DRenderer(host), level, context, operations: () => operations };
}

const STRONG_LIGHT: LightRig = { ambient: [0.3, 0.3, 0.4], directional: { direction: directionFrom(1, -1), color: [1, 0.9, 0.7], intensity: 1.5 } };
const SURFACE_768x480 = (): LitSurface => ({ data: new Uint8ClampedArray(768 * 480 * 4), flush() {} });

describe('光照契约 · November 实现', () => {
  it('prepareLighting / directionFrom 过全部黄金向量', () => {
    expect(runPrepareVectors(prepareLighting)).toMatchObject({ total: 61, passed: 61, failed: [] });
    expect(runDirectionFromVectors(directionFrom)).toMatchObject({ total: 10, passed: 10, failed: [] });
  });

  it('向量能造红：错误实现必被抓住（这里故意不放正确实现——每像素通道归 W-205）', () => {
    expect(runPrepareVectors(() => null).passed).toBe(0);
    const broken = runShadeVectors(() => [0, 0, 0, 0]);
    expect(broken.passed).toBe(0);
    expect(broken.failed.map((item) => item.kind)).toContain('wrong-value');
  });
});

describe('光照契约 · 光通道入口协议（beginLightPass / checkLitSurface）', () => {
  it('无光返回 null；有光返回量化后的灯与校验过的受光表面', () => {
    expect(beginLightPass({}, 768, 480)).toBeNull();
    expect(beginLightPass({ lighting: null }, 768, 480)).toBeNull();
    const pass = beginLightPass({ lighting: STRONG_LIGHT, litSurface: SURFACE_768x480 }, 768, 480);
    expect(pass?.prepared).toEqual(prepareLighting(STRONG_LIGHT));
    expect(pass?.surface.data.length).toBe(768 * 480 * 4);
  });

  it('失败关闭：要了光却没有受光表面 → TypeError；表面尺寸不符 → RangeError', () => {
    expect(() => beginLightPass({ lighting: STRONG_LIGHT }, 768, 480)).toThrow(TypeError);
    expect(() => beginLightPass({ lighting: STRONG_LIGHT, litSurface: () => ({ data: new Uint8ClampedArray(16), flush() {} }) }, 768, 480)).toThrow(RangeError);
    expect(() => checkLitSurface({ data: new Uint8ClampedArray(12), flush() {} }, 2, 2)).toThrow('LitSurface：像素长度必须是 16（width × height × 4），收到 12');
  });
});

describe('光照契约 · RenderContext 受理（W-205 已接光，改写原「未接光」用例）', () => {
  it('无光路径（不传 / null）不取受光表面且绘制指令与基线相同；有光路径绘制指令不变、光通道在 restore 之后取表面一次并 flush 一次', () => {
    const scene = recordingRenderer();
    scene.renderer.render(scene.context(), new Map(), scene.level);
    const without = scene.operations();
    expect(without.length).toBeGreaterThan(5);

    let fetches = 0;
    let flushes = 0;
    const surface = (): LitSurface => {
      fetches += 1;
      return { data: new Uint8ClampedArray(768 * 480 * 4), flush() { flushes += 1; } };
    };

    scene.renderer.render(scene.context({ litSurface: surface }), new Map(), scene.level);
    expect(scene.operations()).toEqual(without);
    expect(fetches).toBe(0);

    scene.renderer.render(scene.context({ lighting: null, litSurface: surface }), new Map(), scene.level);
    expect(scene.operations()).toEqual(without);
    expect(fetches).toBe(0);

    scene.renderer.render(scene.context({ lighting: { ambient: [0.5, 0.5, 0.5] }, litSurface: surface }), new Map(), scene.level);
    expect(scene.operations()).toEqual(without);
    expect(fetches).toBe(1);
    expect(flushes).toBe(1);
  });

  it('类型层：拼错字段、类型不对、缺 direction 在编译期就被拒（tsc --noEmit 即门禁 2）', () => {
    const fine: LightRig = { ambient: [0.5, 0.5, 0.5], directional: { direction: [0, -1, 0], intensity: 0.5 } };
    // @ts-expect-error intensity 不在 LightRig 顶层（在 directional 里）
    const misplaced: LightRig = { intensity: 1 };
    // @ts-expect-error 颜色分量必须是数字
    const wrongColor: LightRig = { ambient: [0.5, 'x', 0.5] };
    // @ts-expect-error exactOptionalPropertyTypes：可省，但不能显式写 undefined
    const explicitUndefined: LightRig = { ambient: undefined };
    // @ts-expect-error 方向光不能没有 direction
    const missingDirection: LightRig = { directional: { intensity: 1 } };
    expect([fine, misplaced, wrongColor, explicitUndefined, missingDirection].length).toBe(5);
  });
});

describe('光照契约 · 两引擎同一份', () => {
  it('November 与 December 的契约壳字节一致，且都重导出 shared 唯一实现', () => {
    const november = contractSource('../../src/renderer/lighting-contract.ts');
    const december = contractSource('../../../december/src/renderer/lighting-contract.ts');
    expect(november).toBe(december);
    expect(sameBytes(new TextEncoder().encode(december), new TextEncoder().encode(november)).equal).toBe(true);
    expect(november).toContain("export * from '@mildwinter/shared/renderer'");
  });

  it('同一 rig 两引擎受理结果逐项相同', async () => {
    const december = await import('@mildwinter/december');
    for (const vector of PREPARE_VECTORS) {
      expect(capture(() => december.prepareLighting(vector.rig))).toEqual(capture(() => prepareLighting(vector.rig)));
    }
    expect(runPrepareVectors(december.prepareLighting)).toMatchObject({ total: 61, passed: 61, failed: [] });
  });
});
