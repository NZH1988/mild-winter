import { describe, expect, it } from 'vitest';
import {
  MAX_MESH_VERTICES,
  boxMesh,
  ellipsoid,
  emptyMesh,
  gridSurface,
  meshFromParts,
  meshIssues,
  pipeBetween,
  polishMesh,
  torus,
  transformMesh,
  tubeAlong,
} from '../../src/model-tools/mesh.js';

function allNormalsUnit(m: { pos: number[]; norm: number[] }): boolean {
  for (let i = 0; i < m.norm.length; i += 3) {
    const l = Math.hypot(m.norm[i]!, m.norm[i + 1]!, m.norm[i + 2]!);
    if (Math.abs(l - 1) > 1e-5) return false;
  }
  return true;
}

describe('W-250 B8 · 公共建模工具 · 网格原语', () => {
  it('boxMesh：6 面 24 顶点 12 三角形，结构自洽、法线单位长', () => {
    const m = boxMesh(2, 4, 6);
    expect(m.pos.length / 3).toBe(24);
    expect(m.idx.length / 3).toBe(12);
    expect(meshIssues(m)).toEqual([]);
    expect(allNormalsUnit(m)).toBe(true);
  });

  it('boxMesh：平移中心生效，顶点包围盒与尺寸一致', () => {
    const m = boxMesh(2, 2, 2, [10, -5, 3]);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < m.pos.length; i += 3) {
      if (m.pos[i]! < minX) minX = m.pos[i]!;
      if (m.pos[i]! > maxX) maxX = m.pos[i]!;
    }
    expect(minX).toBeCloseTo(9, 10);
    expect(maxX).toBeCloseTo(11, 10);
  });

  it('ellipsoid / torus / 管：结构自洽且法线归一', () => {
    for (const m of [
      ellipsoid(1, 2, 3, 12, 8),
      torus(2, 0.4, 'y', Math.PI * 2, 16, 8),
      pipeBetween([0, 0, 0], [0, 5, 0], 0.3, 8),
      tubeAlong([[0, 0, 0], [1, 1, 0], [2, 0, 2]], { radius: () => 0.2, radialSegs: 8, samples: 8 }),
    ]) {
      expect(meshIssues(m)).toEqual([]);
      expect(allNormalsUnit(m)).toBe(true);
    }
  });

  it('gridSurface：默认朝外，flip 翻转绕序后仍然结构自洽', () => {
    const fn = (u: number, v: number) => [u, v, Math.sin(u * Math.PI) * 0.2] as [number, number, number];
    const a = gridSurface(6, 4, fn);
    const b = gridSurface(6, 4, fn, true);
    expect(meshIssues(a)).toEqual([]);
    expect(meshIssues(b)).toEqual([]);
    expect(a.pos.length).toBe(b.pos.length);
  });

  it('polishMesh：丢弃退化三角形（三点共线）', () => {
    const m = {
      pos: [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0],
      norm: new Array(18).fill(0),
      idx: [0, 1, 2, 3, 4, 5],
    };
    const out = polishMesh(m);
    expect(out.idx.length / 3).toBe(1);
    expect(meshIssues(out)).toEqual([]);
  });

  it('transformMesh：刚体变换后法线仍归一、索引不变', () => {
    const m = boxMesh(1, 1, 1);
    const t = new Float32Array([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]);
    const out = transformMesh(m, t);
    expect(out.idx).toEqual(m.idx);
    expect(allNormalsUnit(out)).toBe(true);
    expect(meshIssues(out)).toEqual([]);
  });

  it('meshFromParts：索引按偏移重排，合并后仍合法', () => {
    const a = boxMesh(1, 1, 1);
    const b = boxMesh(2, 2, 2, [5, 0, 0]);
    const merged = meshFromParts([a, b]);
    expect(merged.pos.length).toBe(a.pos.length + b.pos.length);
    expect(meshIssues(merged)).toEqual([]);
    const base = a.pos.length / 3;
    // a 有 36 个索引（12 三角形），第二个网格从 idx[36] 起，整体偏移 a 的顶点数
    expect(merged.idx[36]).toBe(b.idx[0]! + base);
    expect(merged.idx.slice(0, 36)).toEqual(a.idx);
  });

  it('emptyMesh：空网格结构自洽（打包时由 glb 层拒绝）', () => {
    const m = emptyMesh();
    expect(meshIssues(m)).toEqual([]);
    expect(m.pos.length).toBe(0);
  });

  it('造红：非正尺寸/半径抛 RangeError', () => {
    expect(() => boxMesh(0, 1, 1)).toThrow(RangeError);
    expect(() => ellipsoid(-1, 1, 1)).toThrow(RangeError);
    expect(() => torus(0, 1)).toThrow(RangeError);
    expect(() => pipeBetween([0, 0, 0], [1, 0, 0], 0)).toThrow(RangeError);
    expect(() => tubeAlong([[0, 0, 0]], { radius: () => 0.1 })).toThrow(RangeError);
  });

  it('meshIssues：能抓出越界索引 / 非有限值 / 长度不配比', () => {
    expect(meshIssues({ pos: [0, 0, 0], norm: [0, 1, 0], idx: [0, 1, 2] }).length).toBeGreaterThan(0);
    expect(meshIssues({ pos: [0, 0, 0, 1, 0, 0, 0, 1, 0], norm: new Array(9).fill(0), idx: [0, 1, 5] }).length).toBeGreaterThan(0);
    expect(meshIssues({ pos: [0, 0, 0, 1, 0, 0, Number.NaN, 1, 0], norm: new Array(9).fill(0), idx: [0, 1, 2] }).length).toBeGreaterThan(0);
    expect(meshIssues({ pos: [0, 0], norm: [0, 1, 0], idx: [] }).length).toBeGreaterThan(0);
  });

  it('顶点上限常量是 uint32 预算（不再沿用 65535 硬限）', () => {
    expect(MAX_MESH_VERTICES).toBe(0xffffffff);
    expect(MAX_MESH_VERTICES).toBeGreaterThan(65535);
  });
});
