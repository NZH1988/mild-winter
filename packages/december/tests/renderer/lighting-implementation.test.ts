/**
 * W-204 · December 光通道实现测试（阶段十 S10-2a）
 *
 * 覆盖：
 * 1. 每像素通道逐条过 22 条黄金向量（`runShadeVectors`）；
 * 2. 整帧循环（`applyLightPass`）与每像素通道逐像素同式、单趟 flush 一次、手算小画布逐字节对平；
 * 3. 造红：把规范公式改坏一条规则的变异实现必须被向量或定向断言抓住（W-203 O-7）；
 * 4. render() 接入：世界层画完后经光通道改写像素、无光路径不取表面不碰像素、失败关闭原样透出；
 * 5. 改尺寸 / 0×0 画布：重建工厂后正确、0×0 不传 lighting；
 * 6. 真值不变（E3 ②）：带光渲染与不渲染跑同一串输入，快照文本 / 校验和 / phase / 帧号逐键相同。
 *
 * 场景与假上下文都写在本文件里，不引用其它测试文件的夹具。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, createInitialState } from '../../src/engine/core';
import {
  beginLightPass,
  directionFrom,
  prepareLighting,
  render,
  type LightRig,
  type LitSurface,
  type PreparedLighting,
  type RenderContext,
} from '../../src/renderer';
import { applyLightPass, shadePixel } from '../../src/renderer/light-pass';
import { vec3, type GameState, type IsoLevelConfig, type MinimalCanvas, type MinimalCanvasRenderingContext2D } from '../../src/types';
import { createSoftwareCanvas } from '../../../../scripts/lib/software-canvas.mjs';
import { diffFrames, runShadeVectors, sameBytes, type ShadePixel } from '../../../../scripts/lib/lighting-contract-kit.mjs';

const EVENING: LightRig = {
  ambient: [0.6, 0.6, 0.7],
  directional: { direction: directionFrom(1, -1), color: [1, 0.95, 0.8], intensity: 0.8 },
};

function makeLevel(width = 4, height = 4): IsoLevelConfig {
  return {
    id: 1,
    name: 'lighting-implementation',
    width,
    height,
    tileSize: 64,
    tiles: Array.from({ length: width * height }, (_, index) => ({ type: index === width + 1 ? 'wall' : 'floor', height: index === width + 1 ? 1 : 0 })),
    spawnPoints: [{ id: 'p', type: 'player', pos: vec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

function sceneState(): GameState {
  return createInitialState(makeLevel());
}

function softwareContext(width: number, height: number): {
  canvas: MinimalCanvas;
  ctx: MinimalCanvasRenderingContext2D;
  pixels: Uint8ClampedArray;
  context: (extra?: Partial<RenderContext>) => RenderContext;
} {
  const { canvas, ctx, pixels } = createSoftwareCanvas(width, height);
  const base = { canvas: canvas as MinimalCanvas, ctx: ctx as MinimalCanvasRenderingContext2D, sprites: new Map() };
  return { canvas: base.canvas, ctx: base.ctx, pixels, context: (extra = {}) => ({ ...base, ...extra }) };
}

/** 每像素一次的受光表面工厂：直接给软件画布缓冲（E3 认定路径）。 */
function softwareSurface(pixels: Uint8ClampedArray): () => LitSurface {
  return () => ({ data: pixels, flush() {} });
}

const shade: ShadePixel = shadePixel;

describe('W-204 · 每像素通道过黄金向量', () => {
  it('22 条每像素向量逐条通过（含封顶、截断、奇数宽画布、透明像素不动）', () => {
    const verdict = runShadeVectors(shade);
    expect(verdict).toMatchObject({ total: 22, passed: 22, failed: [] });
  });

  it('黄金向量的定向性质：u 封顶 65536 真的起作用（不是被 q 封顶掩盖）', () => {
    // 斜向光角落：s/W 超过 65536，但 ambient + scale = 100 < 256——只有 u 封顶才会得到 q = 100。
    const prepared: PreparedLighting = { ambient: [0, 0, 0], directional: { dirX: 46341, dirY: 46341, scale: [100, 100, 100] } };
    expect(shadePixel(prepared, 768, 480, 767, 479, [255, 255, 255, 255])).toEqual([99, 99, 99, 255]);
    // 不封顶时 u = floor(s / W) = 75062 → q = 114 → 113；两者不同，说明封顶被这条断言钉住。
    expect(shadePixel(prepared, 768, 480, 767, 479, [255, 255, 255, 255])).not.toEqual([113, 113, 113, 255]);
  });
});

describe('W-204 · 整帧循环与每像素通道同式', () => {
  it('伪随机缓冲（含 A=0 / 半透明）上，applyLightPass 与 shadePixel 逐像素逐字节一致', () => {
    const width = 13;
    const height = 7;
    let seed = 20261221;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let offset = 0; offset < pixels.length; offset += 4) {
      pixels[offset] = next() & 255;
      pixels[offset + 1] = next() & 255;
      pixels[offset + 2] = next() & 255;
      pixels[offset + 3] = offset % 12 === 0 ? 0 : next() & 255;
    }
    const rigs: LightRig[] = [
      {},
      { ambient: [0.5, 0.25, 0.75] },
      EVENING,
      { directional: { direction: directionFrom(1, 0), color: [0.4, 1, 0.6], intensity: 1.7 } },
      { ambient: [0, 0, 0], directional: { direction: directionFrom(-2, 3), intensity: 2 } },
      { ambient: [0.8, 0.8, 0.8], directional: { direction: directionFrom(1, -1), intensity: 0 } },
    ];
    for (const rig of rigs) {
      const prepared = prepareLighting(rig);
      expect(prepared).not.toBeNull();
      if (prepared === null) continue;
      const actual = Uint8ClampedArray.from(pixels);
      let flushes = 0;
      applyLightPass({ prepared, surface: { data: actual, flush() { flushes += 1; } } }, width, height);
      expect(flushes).toBe(1);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4;
          const input = [pixels[offset] ?? 0, pixels[offset + 1] ?? 0, pixels[offset + 2] ?? 0, pixels[offset + 3] ?? 0];
          const expected = shadePixel(prepared, width, height, x, y, input);
          expect([actual[offset], actual[offset + 1], actual[offset + 2], actual[offset + 3]], `rig=${JSON.stringify(rig)} (${x},${y})`).toEqual(expected);
        }
      }
    }
  });

  it('4×2 小画布手算逐字节对平：x=3 处 u=32768 封到 256，透明像素不动，A 不变', () => {
    const width = 4;
    const height = 2;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let offset = 0; offset < pixels.length; offset += 4) {
      pixels[offset] = 100;
      pixels[offset + 1] = 150;
      pixels[offset + 2] = 200;
      pixels[offset + 3] = 255;
    }
    // (1,1) 设为全透明：光通道必须四个字节都不动。
    pixels[(1 * width + 1) * 4] = 9;
    pixels[(1 * width + 1) * 4 + 1] = 9;
    pixels[(1 * width + 1) * 4 + 2] = 9;
    pixels[(1 * width + 1) * 4 + 3] = 0;

    const prepared = prepareLighting({ ambient: [0.5, 0.5, 0.5], directional: { direction: [1, 0, 0] } });
    expect(prepared).toEqual({ ambient: [128, 128, 128], directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] } });
    if (prepared === null) return;
    applyLightPass({ prepared, surface: { data: pixels, flush() {} } }, width, height);

    // x=0,1,2：s = 65536 × (2x − 4) ≤ 0 → u = 0 → q = 128；x=3：s = 131072 → u = floor(131072 ÷ 4) = 32768 → q = 128 + 128 = 256。
    const expectedRow = (y: number): number[] => {
      const row: number[] = [];
      for (let x = 0; x < width; x += 1) {
        if (y === 1 && x === 1) { row.push(9, 9, 9, 0); continue; }
        if (x === 3) row.push(100, 150, 200, 255);
        else row.push(50, 75, 100, 255);
      }
      return row;
    };
    expect([...pixels]).toEqual([...expectedRow(0), ...expectedRow(1)]);
  });

  it('只有环境光（无方向光）与 intensity: 0 都等价于逐通道乘 ambient；方向光只压暗不提亮', () => {
    const width = 5;
    const height = 3;
    const source = new Uint8ClampedArray(width * height * 4).fill(200);
    const ambientOnly = Uint8ClampedArray.from(source);
    const prepared = prepareLighting({ ambient: [0.5, 0.5, 0.5], directional: { direction: [1, 0, 0], intensity: 0 } });
    if (prepared === null) return;
    applyLightPass({ prepared, surface: { data: ambientOnly, flush() {} } }, width, height);
    expect([...ambientOnly].every((value, index) => (index % 4 === 3 ? value === 200 : value === 100))).toBe(true);

    const lit = Uint8ClampedArray.from(source);
    // 注意：ambient 缺省 [1,1,1]（256）时 q 的和被封顶在 256——只给方向光不给 ambient 画面不变；
    // 这里把 ambient 降到 0.5 才看得到方向光贡献。
    const strong = prepareLighting({ ambient: [0.5, 0.5, 0.5], directional: { direction: directionFrom(1, -1), intensity: 2 } });
    if (strong === null) return;
    applyLightPass({ prepared: strong, surface: { data: lit, flush() {} } }, width, height);
    for (let offset = 0; offset < source.length; offset += 1) expect(lit[offset]).toBeLessThanOrEqual(source[offset] ?? 0);
    expect(sameBytes(lit, source).equal).toBe(false);
  });
});

describe('W-204 · 造红：改坏一条规则必被抓住（W-203 O-7）', () => {
  type Rgba = readonly [number, number, number, number];
  const clean = (p: PreparedLighting, w: number, h: number, x: number, y: number, rgba: readonly number[]): Rgba => {
    const out = shadePixel(p, w, h, x, y, rgba);
    return [out[0], out[1], out[2], out[3]];
  };
  const gradient = (p: PreparedLighting, w: number, h: number, x: number, y: number): number => {
    if (p.directional === null) return 0;
    const s = p.directional.dirX * (2 * x - w) + p.directional.dirY * (2 * y - h);
    if (s <= 0) return 0;
    return Math.min(65536, Math.floor(s / w));
  };
  const q = (ambient: number, scale: number, u: number): number => Math.min(256, ambient + ((scale * u) >> 16));

  /** 每条变异只改一条规则，其余与规范一致。 */
  const mutants: ReadonlyArray<{
    readonly name: string;
    readonly rule: string;
    readonly shade: ShadePixel;
    readonly targeted?: { readonly args: readonly [PreparedLighting, number, number, number, number, readonly number[]]; readonly expect: Rgba };
  }> = [
    {
      name: 'alpha-zero-not-skipped',
      rule: 'A = 0 的像素四个字节都不动',
      shade: (p, w, h, x, y, rgba) => {
        const out = clean(p, w, h, x, y, rgba);
        return (rgba[3] ?? 0) === 0 ? [(out[0] ?? 0) + 1, out[1] ?? 0, out[2] ?? 0, 0] : out;
      },
    },
    {
      name: 'alpha-shaded-too',
      rule: 'A 不变（只缩放 RGB）',
      shade: (p, w, h, x, y, rgba) => {
        const out = clean(p, w, h, x, y, rgba);
        return [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0, (out[3] ?? 0) >> 1];
      },
    },
    {
      name: 'round-instead-of-floor',
      rule: 'out = floor(in × q ÷ 256)',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        const u = gradient(p, w, h, x, y);
        const d = p.directional;
        const s = d === null ? null : d.scale;
        const qr = q(p.ambient[0], s === null ? 0 : s[0], u);
        const qg = q(p.ambient[1], s === null ? 0 : s[1], u);
        const qb = q(p.ambient[2], s === null ? 0 : s[2], u);
        return [Math.round(((rgba[0] ?? 0) * qr) / 256), Math.round(((rgba[1] ?? 0) * qg) / 256), Math.round(((rgba[2] ?? 0) * qb) / 256), a];
      },
    },
    {
      name: 'gradient-normalized-by-height',
      rule: 'u = min(65536, floor(s ÷ W))（按画布宽度）',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        let u = 0;
        if (p.directional !== null) {
          const s = p.directional.dirX * (2 * x - w) + p.directional.dirY * (2 * y - h);
          if (s > 0) u = Math.min(65536, Math.floor(s / h));
        }
        const d = p.directional;
        const s = d === null ? null : d.scale;
        return [
          ((rgba[0] ?? 0) * q(p.ambient[0], s === null ? 0 : s[0], u)) >> 8,
          ((rgba[1] ?? 0) * q(p.ambient[1], s === null ? 0 : s[1], u)) >> 8,
          ((rgba[2] ?? 0) * q(p.ambient[2], s === null ? 0 : s[2], u)) >> 8,
          a,
        ];
      },
    },
    {
      name: 'gradient-negative-side-not-clamped',
      rule: 's ≤ 0 → u = 0（背光侧只剩环境光）',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        let u = 0;
        if (p.directional !== null) {
          const s = p.directional.dirX * (2 * x - w) + p.directional.dirY * (2 * y - h);
          u = Math.min(65536, Math.floor(s / w));
        }
        const d = p.directional;
        const s = d === null ? null : d.scale;
        return [
          ((rgba[0] ?? 0) * q(p.ambient[0], s === null ? 0 : s[0], u)) >> 8,
          ((rgba[1] ?? 0) * q(p.ambient[1], s === null ? 0 : s[1], u)) >> 8,
          ((rgba[2] ?? 0) * q(p.ambient[2], s === null ? 0 : s[2], u)) >> 8,
          a,
        ];
      },
    },
    {
      name: 'q-not-clamped-at-256',
      rule: 'q = min(256, ambient + floor(scale × u ÷ 65536))（封顶的是和）',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        const u = gradient(p, w, h, x, y);
        const d = p.directional;
        const s = d === null ? null : d.scale;
        const raw = (ambient: number, scale: number): number => ambient + ((scale * u) >> 16);
        return [
          ((rgba[0] ?? 0) * raw(p.ambient[0], s === null ? 0 : s[0])) >> 8,
          ((rgba[1] ?? 0) * raw(p.ambient[1], s === null ? 0 : s[1])) >> 8,
          ((rgba[2] ?? 0) * raw(p.ambient[2], s === null ? 0 : s[2])) >> 8,
          a,
        ];
      },
    },
    {
      name: 'scale-not-shifted-by-16',
      rule: 'floor(scale × u ÷ 65536)',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        const u = gradient(p, w, h, x, y);
        const d = p.directional;
        const s = d === null ? null : d.scale;
        const raw = (ambient: number, scale: number): number => Math.min(256, ambient + scale * u);
        return [
          ((rgba[0] ?? 0) * raw(p.ambient[0], s === null ? 0 : s[0])) >> 8,
          ((rgba[1] ?? 0) * raw(p.ambient[1], s === null ? 0 : s[1])) >> 8,
          ((rgba[2] ?? 0) * raw(p.ambient[2], s === null ? 0 : s[2])) >> 8,
          a,
        ];
      },
    },
    {
      name: 'ambient-ignored',
      rule: 'q 以 ambient 为底',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        const u = gradient(p, w, h, x, y);
        const d = p.directional;
        const s = d === null ? null : d.scale;
        return [
          ((rgba[0] ?? 0) * (s === null ? 0 : (s[0] * u) >> 16)) >> 8,
          ((rgba[1] ?? 0) * (s === null ? 0 : (s[1] * u) >> 16)) >> 8,
          ((rgba[2] ?? 0) * (s === null ? 0 : (s[2] * u) >> 16)) >> 8,
          a,
        ];
      },
    },
    {
      name: 'directional-ignored',
      rule: '方向光贡献 floor(scale × u ÷ 65536)',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        return [((rgba[0] ?? 0) * p.ambient[0]) >> 8, ((rgba[1] ?? 0) * p.ambient[1]) >> 8, ((rgba[2] ?? 0) * p.ambient[2]) >> 8, a];
      },
    },
    {
      name: 'gradient-not-capped-at-65536',
      rule: 'u = min(65536, floor(s ÷ W))',
      shade: (p, w, h, x, y, rgba) => {
        const a = rgba[3] ?? 0;
        if (a === 0) return [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, a];
        let u = 0;
        if (p.directional !== null) {
          const s = p.directional.dirX * (2 * x - w) + p.directional.dirY * (2 * y - h);
          if (s > 0) u = Math.floor(s / w);
        }
        const d = p.directional;
        const s = d === null ? null : d.scale;
        return [
          ((rgba[0] ?? 0) * q(p.ambient[0], s === null ? 0 : s[0], u)) >> 8,
          ((rgba[1] ?? 0) * q(p.ambient[1], s === null ? 0 : s[1], u)) >> 8,
          ((rgba[2] ?? 0) * q(p.ambient[2], s === null ? 0 : s[2], u)) >> 8,
          a,
        ];
      },
      // 22 条向量里斜向角落那条的 ambient + scale ≥ 256，被 q 封顶掩盖；这条定向断言把它钉住。
      targeted: {
        args: [{ ambient: [0, 0, 0], directional: { dirX: 46341, dirY: 46341, scale: [100, 100, 100] } }, 768, 480, 767, 479, [255, 255, 255, 255]],
        expect: [99, 99, 99, 255],
      },
    },
  ];

  for (const mutant of mutants) {
    it(`变异「${mutant.name}」破坏「${mutant.rule}」→ 被抓住`, () => {
      if (mutant.targeted) {
        const { args, expect: expected } = mutant.targeted;
        expect(shadePixel(...args)).toEqual(expected);
        expect([...mutant.shade(...args)]).not.toEqual([...expected]);
        return;
      }
      const verdict = runShadeVectors(mutant.shade);
      expect(verdict.passed, `${mutant.name} 应至少挂一条向量`).toBeLessThan(22);
    });
  }

  it('造红：光通道恒等（等于无光）时，帧级「changed > 0」断言必红', () => {
    const { pixels, context } = softwareContext(24, 16);
    const state = sceneState();
    render(context(), state);
    const unlit = Uint8ClampedArray.from(pixels);
    render(context({ lighting: EVENING, litSurface: softwareSurface(pixels) }), state);
    const lit = Uint8ClampedArray.from(pixels);
    // 恒等实现 = 与无光逐字节相同 → changed = 0，下面这条 > 0 的断言会红。
    expect(diffFrames(unlit, unlit, 24, 16).changed).toBe(0);
    expect(diffFrames(unlit, lit, 24, 16).changed).toBeGreaterThan(0);
  });
});

describe('W-204 · render() 接入光通道', () => {
  it('世界层画完、HUD/调试之前接光：带光时像素被改写、A 不变、只压暗不提亮；无光（缺省 / null）逐字节相同', () => {
    const width = 24;
    const height = 16;
    const { pixels, context } = softwareContext(width, height);
    const state = sceneState();
    render(context(), state);
    const unlit = Uint8ClampedArray.from(pixels);
    render(context({ lighting: null }), state);
    expect(sameBytes(unlit, pixels).equal).toBe(true);

    const strong: LightRig = { ambient: [0.4, 0.4, 0.5], directional: { direction: directionFrom(1, -1), color: [1, 0.9, 0.7], intensity: 1.5 } };
    render(context({ lighting: strong, litSurface: softwareSurface(pixels) }), state);
    expect(sameBytes(unlit, pixels).equal).toBe(false);
    for (let offset = 0; offset < pixels.length; offset += 4) {
      expect(pixels[offset + 3]).toBe(unlit[offset + 3] ?? 0);
      expect(pixels[offset] ?? 0).toBeLessThanOrEqual(unlit[offset] ?? 0);
      expect(pixels[offset + 1] ?? 0).toBeLessThanOrEqual(unlit[offset + 1] ?? 0);
      expect(pixels[offset + 2] ?? 0).toBeLessThanOrEqual(unlit[offset + 2] ?? 0);
    }
    // 与逐像素通道对平：同一帧的无光像素经 shadePixel 应得到带光像素。
    const prepared = prepareLighting(strong);
    if (prepared === null) return;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const expected = shadePixel(prepared, width, height, x, y, [unlit[offset] ?? 0, unlit[offset + 1] ?? 0, unlit[offset + 2] ?? 0, unlit[offset + 3] ?? 0]);
        expect([pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3]]).toEqual(expected);
      }
    }
  });

  it('无光路径不取受光表面、不 flush、不碰像素；中性灯 {} 走有光路径（取一次、flush 一次）但字节不变', () => {
    const { pixels, context } = softwareContext(16, 12);
    const state = sceneState();
    let fetches = 0;
    let flushes = 0;
    const factory = (): LitSurface => {
      fetches += 1;
      return { data: pixels, flush() { flushes += 1; } };
    };
    render(context({ lighting: null, litSurface: factory }), state);
    expect(fetches).toBe(0);
    expect(flushes).toBe(0);
    const unlit = Uint8ClampedArray.from(pixels);

    render(context({ lighting: {}, litSurface: factory }), state);
    expect(fetches).toBe(1);
    expect(flushes).toBe(1);
    expect(sameBytes(unlit, pixels).equal).toBe(true);

    render(context({ lighting: EVENING, litSurface: factory }), state);
    expect(fetches).toBe(2);
    expect(flushes).toBe(2);
  });

  it('失败关闭：要了光却没有 litSurface → TypeError；坏灯 → RangeError；都不改写像素、不 flush', () => {
    const { pixels, context } = softwareContext(16, 12);
    const state = sceneState();
    let flushes = 0;
    const factory = (): LitSurface => ({ data: pixels, flush() { flushes += 1; } });
    expect(() => render(context({ lighting: EVENING }), state)).toThrow(TypeError);
    expect(() => render(context({ lighting: EVENING }), state)).toThrow('要求了 lighting，但 RenderContext 没有 litSurface');
    const bad: LightRig = { directional: { direction: [0.7, -0.7, 0] } };
    expect(() => render(context({ lighting: bad, litSurface: factory }), state)).toThrow(RangeError);
    expect(flushes).toBe(0);
  });

  it('记录型上下文：带光 / 无光的绘制指令逐项相同（光通道只改像素，不改绘制序列）', () => {
    const operations: string[] = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      font: '',
      globalAlpha: 1,
      clearRect() { operations.push('clear'); },
      save() { operations.push('save'); },
      restore() { operations.push('restore'); },
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
      fill() { operations.push('fill'); },
      stroke() { operations.push('stroke'); },
      strokeRect() {}, fillText() { operations.push('text'); }, drawImage() {},
      fillRect() { operations.push('rect'); },
      translate() { operations.push('translate'); },
      scale() {},
    };
    const canvas = { width: 64, height: 48 } as MinimalCanvas;
    const state = sceneState();
    const context = (extra: Partial<RenderContext> = {}): RenderContext => ({
      canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D, sprites: new Map(), ...extra,
    });
    operations.length = 0;
    render(context(), state);
    const without = [...operations];
    operations.length = 0;
    render(context({ lighting: EVENING, litSurface: () => ({ data: new Uint8ClampedArray(64 * 48 * 4), flush() {} }) }), state);
    expect(operations).toEqual(without);
    expect(operations.filter((operation) => operation === 'text')).toHaveLength(0);
    expect(without.length).toBeGreaterThan(5);
  });
});

describe('W-204 · 改尺寸与 0×0 画布', () => {
  it('0×0 画布：不传 lighting 正常返回；传了 lighting 走 checkLitSurface → RangeError（隐藏画布不要传 lighting）', () => {
    const { context } = softwareContext(0, 0);
    const state = sceneState();
    expect(() => render(context(), state)).not.toThrow();
    expect(() => render(context({ lighting: EVENING, litSurface: () => ({ data: new Uint8ClampedArray(0), flush() {} }) }), state)).toThrow(RangeError);
    expect(() => render(context({ lighting: EVENING, litSurface: () => ({ data: new Uint8ClampedArray(0), flush() {} }) }), state)).toThrow('画布宽高必须是正整数');
  });

  it('改尺寸：旧尺寸工厂长度对不上 → RangeError；按新尺寸重建工厂后按新宽高正确着色', () => {
    const state = sceneState();
    const small = softwareContext(8, 6);
    render(small.context(), state);
    const oldPixels = Uint8ClampedArray.from(small.pixels);
    const oldFactory = softwareSurface(oldPixels);

    const next = softwareContext(6, 8);
    render(next.context(), state);
    const unlit = Uint8ClampedArray.from(next.pixels);
    // 旧工厂仍是 8×6 的 192 字节，新画布 6×8 也是 192 字节——checkLitSurface 只比长度，抓不到错位（文档 §4.6 已写明盲区）；
    // 但 8×6 → 9×7 长度不同时当场 RangeError：
    const bigger = softwareContext(9, 7);
    render(bigger.context(), state);
    expect(() => render(bigger.context({ lighting: EVENING, litSurface: oldFactory }), state)).toThrow(RangeError);

    // 按新尺寸重建工厂：结果等于对无光帧逐像素调用 shadePixel（按新宽高 6×8 归一化）。
    const rebuilt = softwareSurface(next.pixels);
    render(next.context({ lighting: EVENING, litSurface: rebuilt }), state);
    const prepared = prepareLighting(EVENING);
    if (prepared === null) return;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 6; x += 1) {
        const offset = (y * 6 + x) * 4;
        const expected = shadePixel(prepared, 6, 8, x, y, [unlit[offset] ?? 0, unlit[offset + 1] ?? 0, unlit[offset + 2] ?? 0, unlit[offset + 3] ?? 0]);
        expect([next.pixels[offset], next.pixels[offset + 1], next.pixels[offset + 2], next.pixels[offset + 3]]).toEqual(expected);
      }
    }
  });
});

describe('W-204 · 真值不变（E3 ②）', () => {
  it('同 seed 同一串输入：每帧带光渲染 vs 不渲染，快照文本 / 校验和 / phase / 帧号逐键相同', () => {
    const level = makeLevel(6, 6);
    const withLight = new GameEngine(level, 7);
    const without = new GameEngine(level, 7);
    const { pixels, context } = softwareContext(64, 48);
    for (let frame = 0; frame < 30; frame += 1) {
      withLight.update(1 / 60);
      without.update(1 / 60);
      render(context({ lighting: EVENING, litSurface: softwareSurface(pixels) }), withLight.state);
    }
    const snapshotA = JSON.stringify(withLight.createSnapshot());
    const snapshotB = JSON.stringify(without.createSnapshot());
    expect(snapshotA).toBe(snapshotB);
    expect(withLight.computeChecksum()).toBe(without.computeChecksum());
    expect(withLight.state.status).toBe(without.state.status);
    expect(withLight.state.time).toBe(without.state.time);
  });
});
