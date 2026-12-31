/**
 * 光照契约测试 · December 一侧（W-203 · 阶段十 S10-1）
 *
 * 只测契约：类型受理 / 校验 / 量化 / 光通道入口协议 / 两引擎字节一致与同结果。
 * **不含任何着色实现**——每像素通道由 W-204 在 `render()` 里实现，并重过同一张黄金向量表；
 * 「向量可满足」由夹具自测（scripts/tests/lighting-contract-kit.test.mjs）里的测试替身证明。
 * 场景与指令记录器都写在本文件里，不引用其它测试文件的夹具。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../src/engine/core';
import {
  beginLightPass,
  checkLitSurface,
  directionFrom,
  prepareLighting,
  render,
  type DirectionalLight,
  type LightPassContext,
  type LightRig,
  type LitSurface,
  type RenderContext,
} from '../../src/renderer';
import { vec3, type GameState, type IsoLevelConfig, type MinimalCanvas, type MinimalCanvasRenderingContext2D } from '../../src/types';
import {
  directionFrom as directionFromNovember,
  prepareLighting as prepareLightingNovember,
  type DirectionalLight as NovemberDirectionalLight,
  type LightRig as NovemberLightRig,
  type RenderContext as NovemberRenderContext,
} from '@mildwinter/november';
import {
  PREPARE_VECTORS,
  runDirectionFromVectors,
  runPrepareVectors,
  runShadeVectors,
  sameBytes,
} from '../../../../scripts/lib/lighting-contract-kit.mjs';
import { DIRECTION_ULP_TOLERANCE, makeLcg, oraclePrepare, referenceDirection, ulpDistance } from '../../../../scripts/lib/lighting-oracle.mjs';

const contractSource = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

type Mutual<T, U> = [T extends U ? true : never, U extends T ? true : never] extends [true, true] ? true : never;

function capture(fn: () => unknown): unknown {
  try {
    return { value: fn() };
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return { error: { name: error.name, message: error.message } };
    throw error;
  }
}

/** 最小场景 + 记录绘制指令的假 2D 上下文。 */
function recordingScene(): { state: GameState; context: (extra?: Partial<RenderContext>) => RenderContext; operations: () => string[] } {
  const level: IsoLevelConfig = {
    id: 1,
    name: 'lighting-contract',
    width: 2,
    height: 2,
    tileSize: 64,
    tiles: [{ type: 'floor', height: 0 }, { type: 'wall', height: 1 }, { type: 'floor', height: 0 }, { type: 'empty', height: 0 }],
    spawnPoints: [{ id: 'p', type: 'player', pos: vec3(32, 32, 32) }, { id: 'e', type: 'enemy', pos: vec3(96, 96, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
  let operations: string[] = [];
  let fillStyle = '';
  const ctx = {
    get fillStyle() { return fillStyle; },
    set fillStyle(value: string) { fillStyle = value; },
    strokeStyle: '',
    font: '',
    globalAlpha: 1,
    clearRect() { operations.push('clear'); },
    save() { operations.push('save'); },
    restore() { operations.push('restore'); },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() { operations.push(`fill:${fillStyle}`); },
    stroke() { operations.push('stroke'); },
    strokeRect() { operations.push('strokeRect'); },
    fillText() { operations.push('text'); },
    drawImage() { operations.push('image'); },
    fillRect(...args: number[]) { operations.push(`rect:${fillStyle}:${args.join(',')}`); },
    translate(x: number, y: number) { operations.push(`translate:${x},${y}`); },
  };
  const canvas = { width: 640, height: 480 } as MinimalCanvas;
  const context = (extra: Partial<RenderContext> = {}): RenderContext => {
    operations = [];
    return { canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D, sprites: new Map(), ...extra };
  };
  return { state: createInitialState(level), context, operations: () => operations };
}

const STRONG_LIGHT: LightRig = { ambient: [0.3, 0.3, 0.4], directional: { direction: directionFrom(1, -1), color: [1, 0.9, 0.7], intensity: 1.5 } };
const SURFACE_640x480 = (): LitSurface => ({ data: new Uint8ClampedArray(640 * 480 * 4), flush() {} });

describe('光照契约 · December 实现', () => {
  it('prepareLighting / directionFrom 过全部黄金向量', () => {
    expect(runPrepareVectors(prepareLighting)).toMatchObject({ total: 61, passed: 61, failed: [] });
    expect(runDirectionFromVectors(directionFrom)).toMatchObject({ total: 10, passed: 10, failed: [] });
  });

  it('输出是冻结的整数形式，-0 已归一成 0', () => {
    const prepared = prepareLighting({ ambient: [-0, 0.5, 1] });
    expect(prepared).toEqual({ ambient: [0, 128, 256], directional: null });
    expect(Object.is(prepared?.ambient[0], 0)).toBe(true);
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared?.ambient)).toBe(true);
  });

  it('向量能造红：错误实现必被抓住（这里故意不放正确实现——每像素通道归 W-204）', () => {
    expect(runPrepareVectors(() => null).passed).toBe(0);
    const broken = runShadeVectors(() => [0, 0, 0, 0]);
    expect(broken.passed).toBe(0);
    expect(broken.failed.map((item) => item.kind)).toContain('wrong-value');
  });
});

describe('光照契约 · 光通道入口协议（beginLightPass / checkLitSurface）', () => {
  it('无光：lighting 缺省 / null / undefined 都返回 null，渲染器据此整段跳过', () => {
    expect(beginLightPass({}, 640, 480)).toBeNull();
    expect(beginLightPass({ lighting: null }, 640, 480)).toBeNull();
    expect(beginLightPass({ lighting: undefined } as unknown as LightPassContext, 640, 480)).toBeNull();
  });

  it('有光：返回量化后的灯与校验过的受光表面', () => {
    const pass = beginLightPass({ lighting: STRONG_LIGHT, litSurface: SURFACE_640x480 }, 640, 480);
    expect(pass?.prepared).toEqual(prepareLighting(STRONG_LIGHT));
    expect(pass?.surface.data.length).toBe(640 * 480 * 4);
  });

  it('失败关闭：要了光却没有受光表面 → TypeError；表面尺寸不符 → RangeError；坏灯的错误原样透出', () => {
    expect(() => beginLightPass({ lighting: STRONG_LIGHT }, 640, 480)).toThrow(TypeError);
    expect(() => beginLightPass({ lighting: STRONG_LIGHT }, 640, 480)).toThrow('要求了 lighting，但 RenderContext 没有 litSurface');
    expect(() => beginLightPass({ lighting: STRONG_LIGHT, litSurface: () => ({ data: new Uint8ClampedArray(16), flush() {} }) }, 640, 480)).toThrow(RangeError);
    expect(() => beginLightPass({ lighting: { directional: { direction: [2, 0, 0] } }, litSurface: SURFACE_640x480 }, 640, 480)).toThrow(RangeError);
  });

  it('checkLitSurface：只认 Uint8ClampedArray + flush()，长度必须是 width × height × 4', () => {
    const good: LitSurface = { data: new Uint8ClampedArray(12), flush() {} };
    expect(checkLitSurface(good, 1, 3)).toBe(good);
    expect(() => checkLitSurface({ data: new Uint8Array(12), flush() {} } as unknown as LitSurface, 1, 3)).toThrow(TypeError);
    expect(() => checkLitSurface({ data: new Uint8ClampedArray(12) } as unknown as LitSurface, 1, 3)).toThrow(TypeError);
    expect(() => checkLitSurface(good, 0, 3)).toThrow(RangeError);
    expect(() => checkLitSurface(good, 1.5, 3)).toThrow(RangeError);
    expect(() => checkLitSurface(good, 2, 2)).toThrow('LitSurface：像素长度必须是 16（width × height × 4），收到 12');
  });
});

describe('光照契约 · RenderContext 受理（W-203 边界）', () => {
  it('lighting / litSurface 可带可不带；W-204 起 render() 接光：绘制指令逐项相同，带光时取受光表面一次并 flush 一次，无光时不取', () => {
    const scene = recordingScene();
    render(scene.context(), scene.state);
    const without = scene.operations();
    let fetches = 0;
    let flushes = 0;
    const surface = (): LitSurface => {
      fetches += 1;
      return { data: new Uint8ClampedArray(640 * 480 * 4), flush() { flushes += 1; } };
    };
    render(scene.context({ lighting: STRONG_LIGHT, litSurface: surface }), scene.state);
    expect(scene.operations()).toEqual(without);
    expect(fetches).toBe(1);
    expect(flushes).toBe(1);
    render(scene.context({ lighting: null, litSurface: surface }), scene.state);
    expect(scene.operations()).toEqual(without);
    expect(fetches).toBe(1);
    expect(without.length).toBeGreaterThan(10);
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
    // @ts-expect-error litSurface 必须是工厂函数，不能直接给像素缓冲
    const wrongSurface: Pick<RenderContext, 'litSurface'> = { litSurface: new Uint8ClampedArray(16) };
    expect([fine, misplaced, wrongColor, explicitUndefined, missingDirection, wrongSurface].length).toBe(6);
  });
});

describe('光照契约 · 与独立 oracle 对平（December 一侧；November 靠契约文件字节一致）', () => {
  it('量化：确定性扫描 6000 组 rig，引擎实现（Number 整数运算）与 BigInt 精确预言机逐项相等', () => {
    const next = makeLcg(20261220);
    const unit = (): number => next() / 2 ** 31;
    let compared = 0;
    for (let i = 0; i < 6000; i += 1) {
      const mode = i % 4;
      let direction: readonly [number, number, number];
      if (mode === 0) {
        // 任意整数向量经 directionFrom 归一化
        const a = next() % 2001 - 1000;
        const b = next() % 2001 - 1000;
        const c = i % 8 === 0 ? next() % 2001 - 1000 : 0;
        if (a === 0 && b === 0 && c === 0) continue;
        direction = directionFrom(a, b, c);
      } else if (mode === 1) {
        // 带倾角：xy 小、z 大
        const angle = unit() * 2 * Math.PI;
        const tilt = 0.999;
        direction = [Math.cos(angle) * tilt, Math.sin(angle) * tilt, Math.sqrt(1 - tilt * tilt)];
      } else if (mode === 2) {
        // 模长在容差边缘之内（1 ± 0.0009）
        const angle = unit() * 2 * Math.PI;
        const norm = 1 + (next() % 1801) / 1_000_000 - 0.0009;
        direction = [Math.cos(angle) * norm, Math.sin(angle) * norm, 0];
      } else {
        // 已知字面量（含 -0）
        direction = i % 3 === 0 ? [-0, -1, 0] : [0.7071067811865476, -0.7071067811865475, 0];
      }
      const rig: LightRig = {
        ambient: [unit(), unit(), unit()],
        directional: {
          direction,
          ...(i % 5 === 0 ? {} : { color: [unit(), unit(), unit()] }),
          ...(i % 7 === 0 ? {} : { intensity: (next() % 20001) / 10000 }),
        },
      };
      expect(prepareLighting(rig), `第 ${i} 组`).toEqual(oraclePrepare(rig));
      compared += 1;
    }
    expect(compared).toBeGreaterThan(5000);
  });

  it('归一化：directionFrom 的输出与精确方向相差不超过 4 ulp（4000 组，含 1e300 / 5e-324 量级）', () => {
    const next = makeLcg(20261220);
    const unit = (): number => next() / 2 ** 31;
    const scales = [1e300, 1e-300, 5e-324, 1e307, 1];
    let compared = 0;
    for (let i = 0; i < 4000; i += 1) {
      const mode = i % 4;
      let args: readonly [number, number, number];
      if (mode === 0) args = [next() % 2000001 - 1000000, next() % 2000001 - 1000000, next() % 2000001 - 1000000];
      else if (mode === 1) args = [unit() * 2 - 1, unit() * 2 - 1, unit() * 2 - 1];
      else if (mode === 2) {
        const tilt = 1 - 1e-12;
        const angle = unit() * 2 * Math.PI;
        args = [Math.cos(angle) * tilt, Math.sin(angle) * tilt, Math.sqrt(1 - tilt * tilt)];
      } else {
        const scale = scales[next() % scales.length] ?? 1;
        args = [(next() % 2001 - 1000) * scale, (next() % 2001 - 1000) * scale, (next() % 2001 - 1000) * scale];
      }
      if (!args.every(Number.isFinite) || args.every((value) => value === 0)) continue;
      const mine = directionFrom(...args);
      const reference = referenceDirection(...args);
      const gap = Math.max(...mine.map((value, index) => ulpDistance(value, reference[index] ?? value)));
      expect(gap, `${args.join(', ')} → ${mine.join(', ')}`).toBeLessThanOrEqual(DIRECTION_ULP_TOLERANCE);
      compared += 1;
    }
    expect(compared).toBeGreaterThan(3500);
  });
});

describe('光照契约 · 两引擎同一份', () => {
  it('December 与 November 的契约壳字节一致，且都重导出 shared 唯一实现', () => {
    const december = contractSource('../../src/renderer/lighting-contract.ts');
    const november = contractSource('../../../november/src/renderer/lighting-contract.ts');
    expect(december).toBe(november);
    expect(sameBytes(new TextEncoder().encode(december), new TextEncoder().encode(november)).equal).toBe(true);
    // W-269 HB-07：契约正文已收归 shared；两壳必须指向同一唯一实现。
    expect(december).toContain("export * from '@mildwinter/shared/renderer'");
    const shared = contractSource('../../../shared/src/renderer/lighting-contract.ts');
    for (const declaration of [
      'export type LightColor',
      'export interface DirectionalLight',
      'export interface LightRig',
      'export interface PreparedLighting',
      'export interface LitSurface',
      'export function directionFrom',
      'export function prepareLighting',
      'export function checkLitSurface',
      'export function beginLightPass',
    ]) {
      expect(shared).toContain(declaration);
    }
  });

  it('同一 rig 交给两引擎，受理结果或抛出的错误逐项相同；November 也过全部向量', () => {
    for (const vector of PREPARE_VECTORS) {
      expect(capture(() => prepareLightingNovember(vector.rig))).toEqual(capture(() => prepareLighting(vector.rig)));
    }
    expect(runPrepareVectors(prepareLightingNovember)).toMatchObject({ total: 61, passed: 61, failed: [] });
    expect(runDirectionFromVectors(directionFromNovember)).toMatchObject({ total: 10, passed: 10, failed: [] });
  });

  it('类型互认：任一引擎的 LightRig / DirectionalLight / RenderContext.lighting 可原样交给另一引擎', () => {
    const rigBothWays: Mutual<LightRig, NovemberLightRig> = true;
    const lightBothWays: Mutual<DirectionalLight, NovemberDirectionalLight> = true;
    const contextLighting: Mutual<NonNullable<RenderContext['lighting']>, NonNullable<NovemberRenderContext['lighting']>> = true;
    expect([rigBothWays, lightBothWays, contextLighting]).toEqual([true, true, true]);
  });
});
