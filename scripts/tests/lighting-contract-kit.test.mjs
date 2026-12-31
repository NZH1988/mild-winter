/**
 * 光照契约判定夹具自测（W-203）：夹具自身的确定性、可造红，以及一张合成样例帧上的四类判定。
 *
 * 合成样例只用 `software-canvas.mjs` 与本夹具，不引用任何引擎测试源码；样例里的每像素着色是
 * **测试替身**（按 `docs/光照-第一束光.md` §五 规范公式逐行写的最小实现），不是引擎实现。
 * 末尾一组用独立 oracle（lighting-oracle.mjs）复算黄金向量表：证明冻结的期望值不是实现自己出的答案。
 */

import { describe, expect, it } from 'vitest';
import {
  DIRECTION_FROM_VECTORS,
  PREPARE_VECTORS,
  SHADE_VECTORS,
  blockMeans,
  diffFrames,
  runPrepareVectors,
  runShadeVectors,
  sameBytes,
  sameFields,
  sameFrameSemantics,
  samplingPoints,
  sha256Hex,
  stableStringify,
  structuralDiff,
} from '../lib/lighting-contract-kit.mjs';
import { verifyVectors } from '../lib/lighting-oracle.mjs';
import { createSoftwareCanvas, encodePng } from '../lib/software-canvas.mjs';

const WIDTH = 96;
const HEIGHT = 64;
const HUD = { x: 0, y: 0, width: 48, height: 8 };
/** 6×4 = 24 个区块；区块中心不足 1000，再补 4 组偏移各 24 个 → 120。 */
const SMALL_SAMPLE_COUNT = 120;

/** 测试替身：规范公式 §五 的逐行实现（Number 整数运算）。 */
function shadePixel(prepared, width, height, x, y, rgba) {
  const [r, g, b, a] = rgba;
  if (a === 0) return [r, g, b, a];
  const light = prepared.directional;
  let u = 0;
  if (light) {
    const s = light.dirX * (2 * x - width) + light.dirY * (2 * y - height);
    u = s <= 0 ? 0 : Math.min(65536, Math.floor(s / width));
  }
  const q = (c) => Math.min(256, prepared.ambient[c] + (light ? Math.floor((light.scale[c] * u) / 65536) : 0));
  return [Math.floor((r * q(0)) / 256), Math.floor((g * q(1)) / 256), Math.floor((b * q(2)) / 256), a];
}

/** 整帧过一遍替身（模拟渲染器在「世界层画完、HUD 之前」调用的光通道）。 */
function applyLight(pixels, width, height, prepared) {
  if (!prepared) return;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      pixels.set(shadePixel(prepared, width, height, x, y, pixels.subarray(offset, offset + 4)), offset);
    }
  }
}

/** 合成场景的世界层：天空 + 地面 + 玩家方块。 */
function drawWorld(seed) {
  const { canvas, ctx, pixels } = createSoftwareCanvas(WIDTH, HEIGHT);
  ctx.fillStyle = '#1a1a2e';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 48, WIDTH, 16);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(12 + (seed % 7) * 4, 32, 12, 16);
  return { canvas, ctx, pixels };
}

function drawHud(ctx) {
  ctx.fillStyle = '#111827';
  ctx.fillRect(HUD.x, HUD.y, HUD.width, HUD.height);
  ctx.fillStyle = '#22c55e';
  ctx.fillRect(HUD.x, HUD.y, HUD.width / 2, HUD.height);
}

/** 一局「模拟」：真值只由 seed 决定；渲染时带不带光都不能改变它。 */
function simulate(seed, prepared) {
  let hp = 100;
  for (let step = 0; step < 30; step += 1) hp -= (seed + step) % 3;
  const { ctx, pixels } = drawWorld(seed);
  applyLight(pixels, WIDTH, HEIGHT, prepared);
  drawHud(ctx);
  const phase = hp > 0 ? 'playing' : 'lost';
  return {
    truth: { snapshot: stableStringify({ seed, hp, step: 30, phase }), checksum: hp * 7919 + 30, phase, frame: 30 },
    png: encodePng(pixels, WIDTH, HEIGHT),
    pixels: Uint8ClampedArray.from(pixels),
  };
}

const PREPARED = { ambient: [153, 153, 179], directional: { dirX: 46341, dirY: -46341, scale: [204, 194, 163] } };

describe('夹具 · 基础判定', () => {
  it('sha256Hex 与公开测试向量一致', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('stableStringify：键序无关、数组保序（只用于证据行）', () => {
    expect(stableStringify({ b: 1, a: [2, 1] })).toBe('{"a":[2,1],"b":1}');
  });

  it('sameBytes：相同 → equal；差一个字节 → 不 equal 且两枚 sha 不同', () => {
    const a = Uint8ClampedArray.from([1, 2, 3, 4]);
    expect(sameBytes(a, Uint8ClampedArray.from(a)).equal).toBe(true);
    const verdict = sameBytes(a, Uint8ClampedArray.from([1, 2, 3, 5]));
    expect(verdict.equal).toBe(false);
    expect(verdict.shaA).not.toBe(verdict.shaB);
  });

  it('sameFields：P-004 对照——校验和相同但快照不同，必须判不等并指出是 snapshot', () => {
    const base = { snapshot: '{"hp":100}', checksum: 42, phase: 'playing' };
    expect(sameFields(base, { ...base }).equal).toBe(true);
    const diverged = sameFields(base, { ...base, snapshot: '{"hp": 100}' });
    expect(diverged.equal).toBe(false);
    expect(diverged.differing.map((item) => item.key)).toEqual(['snapshot']);
    const long = sameFields({ snapshot: 'x'.repeat(500) }, { snapshot: 'y'.repeat(500) });
    expect(long.differing[0].previewA.length).toBeLessThanOrEqual(80);
  });

  it('sameFrameSemantics（O-2）：同样例 / seed / 帧 / phase 才算同一次对照；sha 不同不算差异', () => {
    const runA = { sample: 'ember-view', seed: 7, frame: 60, phase: 'lost:fall', sha256: 'a' };
    const runB = { sample: 'ember-view', seed: 7, frame: 60, phase: 'lost:fall', sha256: 'b' };
    expect(sameFrameSemantics(runA, runB).equal).toBe(true);
    const other = sameFrameSemantics(runA, { ...runB, phase: 'playing' });
    expect(other.equal).toBe(false);
    expect(other.differing.map((item) => item.key)).toEqual(['phase']);
  });
});

describe('夹具 · 帧差 / 采样 / 替代判定', () => {
  it('diffFrames：统计变化像素，并按区域给出 HUD 是否一字节没变', () => {
    const before = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(9);
    const after = Uint8ClampedArray.from(before);
    after[0] = 1;                                  // (0,0) 在 HUD 内
    after[(40 * WIDTH + 40) * 4 + 1] = 1;          // (40,40) 在 HUD 外
    const verdict = diffFrames(before, after, WIDTH, HEIGHT, { hud: HUD });
    expect(verdict.changed).toBe(2);
    expect(verdict.regions.hud).toMatchObject({ changed: 1, total: 48 * 8 });
  });

  it('samplingPoints：确定性、与画布尺寸绑定；768×480 = 1440 个区块中心，小画布按固定偏移补点', () => {
    const table = samplingPoints(768, 480);
    expect(samplingPoints(768, 480)).toEqual(table);
    expect(table.count).toBe(1440);
    expect(table.points[0]).toEqual({ x: 8, y: 8 });
    expect(table.points[1439]).toEqual({ x: 760, y: 472 });
    expect(samplingPoints(769, 480).sha256).not.toBe(table.sha256);
    const small = samplingPoints(WIDTH, HEIGHT);
    expect(small.count).toBe(SMALL_SAMPLE_COUNT);
    expect(small.points[24]).toEqual({ x: 4, y: 4 });
  });

  it('blockMeans：均色保留 3 位小数', () => {
    const frame = new Uint8ClampedArray(2 * 2 * 4).fill(10);
    frame[0] = 14;
    expect(blockMeans(frame, 2, 2, 2).means).toEqual([[[11, 10, 10, 10]]]);
  });

  it('structuralDiff：同帧 pass；抽样阈值按预登记（≥1000 点、≥99% 点每通道差 ≤2）；样本不足不给 pass', () => {
    const big = new Uint8ClampedArray(768 * 480 * 4).fill(50);
    const identical = structuralDiff(big, big, 768, 480);
    expect(identical).toMatchObject({ pass: true, sampled: 1440, samplePassRatio: 1, opaqueEqual: true, colorSetEqual: true });
    const points = samplingPoints(768, 480).points;
    const noisy = Uint8ClampedArray.from(big);
    for (const { x, y } of points.slice(0, 20)) noisy[(y * 768 + x) * 4] = 60;      // 20/1440 = 1.39% 超差 → 不通过
    expect(structuralDiff(big, noisy, 768, 480).pass).toBe(false);
    const mild = Uint8ClampedArray.from(big);
    for (const { x, y } of points.slice(0, 5)) mild[(y * 768 + x) * 4] = 60;        // 5/1440 = 0.35% 超差 → 仍通过
    expect(structuralDiff(big, mild, 768, 480)).toMatchObject({ pass: true, samplePassRatio: 0.9965 });
    const { pixels } = drawWorld(3);
    expect(structuralDiff(pixels, pixels, WIDTH, HEIGHT).pass).toBe(false);        // 120 点 < 1000
    expect(structuralDiff(pixels, pixels, WIDTH, HEIGHT, { minSamples: 10 }).pass).toBe(true);
  });
});

describe('夹具 · 黄金向量运行器可造红', () => {
  it('runShadeVectors：正确替身 22/22；改坏任一条规则立刻红', () => {
    expect(runShadeVectors(shadePixel)).toEqual({ schema: 'lighting-contract-vectors/1', total: 22, passed: 22, failed: [] });
    const withoutFloor = (p, w, h, x, y, rgba) => { const out = shadePixel(p, w, h, x, y, rgba); if (out[3] && out[0] < 255) out[0] += 1; return out; };
    expect(runShadeVectors(withoutFloor).failed.length).toBeGreaterThan(0);
    const touchesTransparent = (p, w, h, x, y, rgba) => (rgba[3] === 0 ? [0, 0, 0, 0] : shadePixel(p, w, h, x, y, rgba));
    expect(runShadeVectors(touchesTransparent).failed.map((item) => item.name)).toEqual(['s-alpha-zero-untouched']);
    const noClamp = (p, w, h, x, y, rgba) => {
      const out = shadePixel(p, w, h, x, y, rgba);
      const light = p.directional;
      if (!light || rgba[3] === 0) return out;
      const s = light.dirX * (2 * x - w) + light.dirY * (2 * y - h);
      const u = s <= 0 ? 0 : Math.floor(s / w);
      return rgba.slice(0, 3).map((v, c) => Math.min(255, Math.floor((v * (p.ambient[c] + Math.floor((light.scale[c] * u) / 65536))) / 256))).concat(rgba[3]);
    };
    const clamped = runShadeVectors(noClamp);
    expect(clamped.failed.map((item) => item.name)).toEqual(expect.arrayContaining(['s-direction-right-bright-end', 's-direction-right-scale-saturates-at-256', 's-diagonal-corner-saturates']));
  });

  it('runPrepareVectors：按向量回放的假实现全过；改成「一律返回 null」立刻红，且错误类型分得清', () => {
    // 按对象身份回放（不能用 stableStringify 当键：NaN / Infinity / null 会被 JSON 折叠成同一个值）
    const byRig = new Map(PREPARE_VECTORS.map((vector) => [vector.rig, vector.expect]));
    const replay = (rig) => {
      const expected = byRig.get(rig);
      if (!expected) throw new Error('not a vector');
      if ('error' in expected) throw new (expected.error === 'TypeError' ? TypeError : RangeError)(expected.message);
      return expected;
    };
    expect(runPrepareVectors(replay)).toMatchObject({ total: PREPARE_VECTORS.length, passed: PREPARE_VECTORS.length, failed: [] });
    const alwaysNull = runPrepareVectors(() => null);
    expect(alwaysNull.passed).toBe(0);
    expect(new Set(alwaysNull.failed.map((item) => item.kind))).toEqual(new Set(['wrong-value', 'expected-throw']));
    const flipErrorType = (rig) => {
      try {
        return replay(rig);
      } catch (error) {
        if (error instanceof RangeError) throw new TypeError(error.message);
        if (error instanceof TypeError) throw new RangeError(error.message);
        throw error;
      }
    };
    expect(new Set(runPrepareVectors(flipErrorType).failed.map((item) => item.kind))).toEqual(new Set(['wrong-error']));
  });

  it('向量规模冻结：61 / 10 / 22（增删向量是契约变更，必须两引擎同改并重冻）', () => {
    expect(PREPARE_VECTORS.length).toBe(61);
    expect(DIRECTION_FROM_VECTORS.length).toBe(10);
    expect(SHADE_VECTORS.length).toBe(22);
  });
});

describe('黄金向量的出处 · 独立 oracle 复算', () => {
  it('每一条有效样例（22 ＋ 5 ＋ 22）的期望值 = BigInt 精确预言机的复算结果，不是实现自己给自己出的答案', () => {
    expect(verifyVectors()).toEqual({
      schema: 'lighting-contract-vectors/1',
      tables: { prepare: 22, directionFrom: 5, shade: 22 },
      verified: 49,
      passed: 49,
      failed: [],
    });
  });

  it('可造红：向量表被手改一个数（量化 / 方向 / 像素各一处），oracle 逐条报出是哪一条', () => {
    const retarget = (table, name, next) => table.map((vector) => (vector.name === name ? { ...vector, expect: next } : vector));
    const failed = (tables) => verifyVectors(tables).failed.map((item) => `${item.table}/${item.name}`);
    const quantization = retarget(PREPARE_VECTORS, 'v-evening-light', { ambient: [153, 153, 178], directional: { dirX: 46341, dirY: -46341, scale: [204, 194, 163] } });
    expect(failed({ prepare: quantization, directionFrom: DIRECTION_FROM_VECTORS, shade: SHADE_VECTORS })).toEqual(['prepare/v-evening-light']);
    const direction = retarget(DIRECTION_FROM_VECTORS, 'd-from-three-four', [0.6, 0.8000001, 0]);
    expect(failed({ prepare: PREPARE_VECTORS, directionFrom: direction, shade: SHADE_VECTORS })).toEqual(['directionFrom/d-from-three-four']);
    const pixel = retarget(SHADE_VECTORS, 's-no-direction-identity', [254, 128, 7, 255]);
    expect(failed({ prepare: PREPARE_VECTORS, directionFrom: DIRECTION_FROM_VECTORS, shade: pixel })).toEqual(['shade/s-no-direction-identity']);
  });
});

describe('合成样例 · 四类判定一次走通', () => {
  it('带光 vs 无光：世界层像素变了、HUD 一字节没变；同参双跑同字节；null 与不带字段逐字节相同', () => {
    const unlit = simulate(3, null);
    const lit = simulate(3, PREPARED);
    const diff = diffFrames(unlit.pixels, lit.pixels, WIDTH, HEIGHT, { hud: HUD });
    expect(diff.changed).toBeGreaterThan(0);
    expect(diff.regions.hud.changed).toBe(0);
    expect(sameBytes(lit.png, simulate(3, PREPARED).png).equal).toBe(true);
    expect(sameBytes(unlit.png, simulate(3, undefined).png).equal).toBe(true);
  });

  it('真值不变：同一 seed 带光 / 不带光的快照、校验和、phase、帧号逐键相同；被改动时指出是哪一键', () => {
    const a = simulate(5, PREPARED).truth;
    const b = simulate(5, null).truth;
    expect(sameFields(a, b).equal).toBe(true);
    expect(sameFields(a, { ...b, phase: 'lost' }).differing.map((item) => item.key)).toEqual(['phase']);
  });
});
