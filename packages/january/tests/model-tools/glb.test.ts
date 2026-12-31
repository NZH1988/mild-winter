import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildGLB, readGLBJson } from '../../src/model-tools/glb.js';
import type { MeshPrimitive, RigPartSpec } from '../../src/model-tools/glb.js';
import { boxMesh } from '../../src/model-tools/mesh.js';
import { parseGLB } from '../../src/renderer/model.js';

const sha = (bytes: ArrayBuffer): string => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');

/** 与鹈鹕旧实现对照过字节一致的四节点样例（黄金输入，改动会使向后兼容黄金值失效）。 */
function compatParts(): RigPartSpec[] {
  return [
    { name: 'root' },
    {
      name: 'a',
      parent: 'root',
      mesh: boxMesh(1, 2, 3),
      color: [0.8, 0.5, 0.2, 1],
      emissive: [0.1, 0.2, 0.3],
    },
    {
      name: 'b',
      parent: 'a',
      mesh: boxMesh(0.5, 0.5, 0.5),
      local: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]),
    },
    { name: 'c', parent: 'root', mesh: boxMesh(2, 1, 1), color: [1, 0, 0, 1] },
  ];
}

/** 造一个顶点数可控的独立顶点网格（每 4 顶点 2 三角形）。 */
function bigMesh(vertexCount: number): { pos: number[]; norm: number[]; idx: number[] } {
  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < vertexCount; i++) {
    pos.push((i % 256) * 0.01, Math.floor(i / 256) * 0.01, 0);
    norm.push(0, 0, 1);
  }
  for (let i = 0; i + 3 < vertexCount; i += 4) idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  return { pos, norm, idx };
}

describe('W-250 B8 · GLB 打包 · 向后兼容（旧式输入字节不变）', () => {
  it('单 mesh 无顶点色：与 W-250 前鹈鹕实现逐字节一致（黄金 sha256）', () => {
    const result = buildGLB(compatParts());
    expect(result.bytes.byteLength).toBe(4100);
    expect(sha(result.bytes)).toBe('8f08e5a7b969c5df68b3426b968743c2b477258455b0a3dabc7b81ce91a7a6bd');
    expect(result.order).toEqual(['root', 'a', 'b', 'c']);
  });

  it('黄金 GLB 能被 parseGLB 解析，节点/材质/变换正确', () => {
    const { bytes, order } = buildGLB(compatParts());
    const model = parseGLB(bytes);
    expect(model.roots.length).toBe(1);
    expect(model.nodes.map((n) => n.name)).toEqual([...order]);
    const a = model.nodes.find((n) => n.name === 'a')!;
    expect(a.mesh).toBeDefined();
    expect(a.mesh!.color.slice(0, 3)).toEqual([0.8, 0.5, 0.2]);
    expect(a.submeshes).toBeUndefined();
    const b = model.nodes.find((n) => n.name === 'b')!;
    expect(b.local[12]).toBeCloseTo(4, 6);
    expect(b.local[13]).toBeCloseTo(5, 6);
  });

  it('节点任意顺序输入 → DFS 前序重排，与 parseGLB nodes 顺序一致', () => {
    const shuffled: RigPartSpec[] = [
      { name: 'c', parent: 'root', mesh: boxMesh(1, 1, 1) },
      { name: 'b', parent: 'a', mesh: boxMesh(1, 1, 1) },
      { name: 'a', parent: 'root', mesh: boxMesh(1, 1, 1) },
      { name: 'root' },
    ];
    const { bytes, order } = buildGLB(shuffled);
    expect(order).toEqual(['root', 'c', 'a', 'b']);
    const model = parseGLB(bytes);
    expect(model.nodes.map((n) => n.name)).toEqual([...order]);
  });
});

describe('W-250 B8 · GLB 打包 · W-247 能力兼容（顶点色 / 多 primitive / 大网格）', () => {
  it('COLOR_0 顶点色：写入 VEC4 float32，parseGLB 正确读出', () => {
    const mesh = boxMesh(1, 1, 1);
    const vertexCount = mesh.pos.length / 3;
    const vertexColors: number[] = [];
    for (let i = 0; i < vertexCount; i++) vertexColors.push((i % 4) / 3, 0.5, 0.25, 1);
    const { bytes } = buildGLB([{ name: 'root', mesh, vertexColors }]);
    const json = readGLBJson(bytes);
    const accessors = json.accessors as Array<Record<string, unknown>>;
    const colorAccessor = accessors.find((a) => a.type === 'VEC4');
    expect(colorAccessor).toBeDefined();
    expect(colorAccessor!.componentType).toBe(5126);
    expect(colorAccessor!.count).toBe(vertexCount);
    const model = parseGLB(bytes);
    const colors = model.nodes[0]!.mesh!.colors;
    expect(colors).toBeDefined();
    expect(colors!.length).toBe(vertexCount * 4);
    expect(colors![0]).toBeCloseTo(0, 6);
    expect(colors![4]).toBeCloseTo(1 / 3, 5);
  });

  it('RGB 三元组顶点色：alpha 补 1', () => {
    const mesh = boxMesh(1, 1, 1);
    const vertexCount = mesh.pos.length / 3;
    const vertexColors: number[] = [];
    for (let i = 0; i < vertexCount; i++) vertexColors.push(0.2, 0.4, 0.6);
    const { bytes } = buildGLB([{ name: 'root', mesh, vertexColors }]);
    const colors = parseGLB(bytes).nodes[0]!.mesh!.colors!;
    expect(colors.length).toBe(vertexCount * 4);
    expect(colors[3]).toBeCloseTo(1, 6);
    expect(colors[1]).toBeCloseTo(0.4, 6);
  });

  it('多 primitive：一个节点多个子网格，材质色分别保留', () => {
    const primitives: MeshPrimitive[] = [
      { mesh: boxMesh(1, 1, 1), color: [1, 0, 0, 1] },
      { mesh: boxMesh(2, 2, 2, [5, 0, 0]), color: [0, 1, 0, 1] },
      { mesh: boxMesh(0.5, 3, 0.5, [0, 0, 5]), color: [0, 0, 1, 1] },
    ];
    const { bytes } = buildGLB([{ name: 'root', primitives }]);
    const json = readGLBJson(bytes);
    expect((json.meshes as Array<{ primitives: unknown[] }>)[0]!.primitives.length).toBe(3);
    const node = parseGLB(bytes).nodes[0]!;
    expect(node.submeshes).toBeDefined();
    expect(node.submeshes!.length).toBe(3);
    expect(node.submeshes![0]!.color.slice(0, 3)).toEqual([1, 0, 0]);
    expect(node.submeshes![1]!.color.slice(0, 3)).toEqual([0, 1, 0]);
    expect(node.submeshes![2]!.color.slice(0, 3)).toEqual([0, 0, 1]);
  });

  it('大网格：顶点数 > 65535 自动写 uint32 索引（5125），parseGLB 自动拆分', () => {
    const mesh = bigMesh(65536);
    const { bytes } = buildGLB([{ name: 'root', mesh }]);
    const json = readGLBJson(bytes);
    const indexAccessor = (json.accessors as Array<Record<string, unknown>>).find((a) => a.type === 'SCALAR')!;
    expect(indexAccessor.componentType).toBe(5125);
    const node = parseGLB(bytes).nodes[0]!;
    expect(node.submeshes).toBeDefined();
    expect(node.submeshes!.length).toBeGreaterThanOrEqual(2);
    const totalTris = node.submeshes!.reduce((sum, m) => sum + m.indices.length / 3, 0);
    expect(totalTris).toBe(mesh.idx.length / 3);
  });

  it('顶点数恰好 65535：仍写 uint16 索引（5123），不误伤旧路径', () => {
    const mesh = bigMesh(65532);
    const { bytes } = buildGLB([{ name: 'root', mesh }]);
    const json = readGLBJson(bytes);
    const indexAccessor = (json.accessors as Array<Record<string, unknown>>).find((a) => a.type === 'SCALAR')!;
    expect(indexAccessor.componentType).toBe(5123);
  });

  it('三能力同时：顶点色 + 多 primitive + 大网格', () => {
    const big = bigMesh(65536);
    const vertexColors = new Array((big.pos.length / 3) * 4).fill(0).map((_, i) => (i % 4 === 3 ? 1 : 0.5));
    const { bytes } = buildGLB([{
      name: 'root',
      primitives: [
        { mesh: big, vertexColors, color: [0.9, 0.9, 0.9, 1] },
        { mesh: boxMesh(1, 1, 1), color: [1, 0, 0, 1] },
      ],
    }]);
    const node = parseGLB(bytes).nodes[0]!;
    expect(node.submeshes!.length).toBeGreaterThanOrEqual(2);
    const withColors = node.submeshes!.filter((m) => m.colors !== undefined);
    expect(withColors.length).toBeGreaterThanOrEqual(1);
  });
});

describe('W-250 B8 · GLB 打包 · 造红（非法输入必须失败关闭）', () => {
  it('空 parts / 重名 / mesh 与 primitives 同时给 → 抛错', () => {
    expect(() => buildGLB([])).toThrow(RangeError);
    expect(() => buildGLB([{ name: 'root' }, { name: 'root' }])).toThrow(TypeError);
    expect(() => buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1), primitives: [{ mesh: boxMesh(1, 1, 1) }] }])).toThrow(TypeError);
    expect(() => buildGLB([{ name: 'root', primitives: [] }])).toThrow(RangeError);
  });

  it('缺失父 / 互指不连根 / 自指节点 → 抛错', () => {
    expect(() => buildGLB([{ name: 'root' }, { name: 'x', parent: 'nope', mesh: boxMesh(1, 1, 1) }])).toThrow(TypeError);
    // 单 parent 树模型下「互相指向但都不连根」等价于不可达：抛 RangeError 而非静默
    expect(() => buildGLB([
      { name: 'root' },
      { name: 'p', parent: 'q', mesh: boxMesh(1, 1, 1) },
      { name: 'q', parent: 'p', mesh: boxMesh(1, 1, 1) },
    ])).toThrow(/Unreachable nodes/);
    // 缺省 parent 会挂到根（forward-compat），真正不可达要显式自指或互指
    expect(() => buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1) }, { name: 'self', parent: 'self' }])).toThrow(/Unreachable nodes/);
  });

  it('空网格 / 退化网格 → 抛错', () => {
    expect(() => buildGLB([{ name: 'root', mesh: { pos: [], norm: [], idx: [] } }])).toThrow(RangeError);
    expect(() => buildGLB([{ name: 'root', mesh: { pos: [0, 0, 0, 1, 0, 0, 0, 1, 0], norm: new Array(9).fill(0), idx: [0, 1, 9] } }])).toThrow(RangeError);
  });

  it('顶点色配比/值域非法 → RangeError', () => {
    const mesh = boxMesh(1, 1, 1);
    expect(() => buildGLB([{ name: 'root', mesh, vertexColors: [1, 1, 1] }])).toThrow(RangeError);
    expect(() => buildGLB([{ name: 'root', mesh, vertexColors: new Array((mesh.pos.length / 3) * 4).fill(1.5) }])).toThrow(RangeError);
  });

  it('材质分量数错 → RangeError', () => {
    expect(() => buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1), color: [1, 1] as unknown as [number, number, number, number] }])).toThrow(RangeError);
    expect(() => buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1), emissive: [1, 1] as unknown as [number, number, number] }])).toThrow(RangeError);
  });

  it('readGLBJson：坏容器被拒（魔术字/版本/长度）', () => {
    expect(() => readGLBJson(new ArrayBuffer(4))).toThrow(RangeError);
    const badMagic = new ArrayBuffer(24);
    expect(() => readGLBJson(badMagic)).toThrow(RangeError);
    const good = buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1) }]).bytes;
    const wrongVersion = good.slice(0);
    new DataView(wrongVersion).setUint32(4, 3, true);
    expect(() => readGLBJson(wrongVersion)).toThrow(RangeError);
  });

  it('parseGLB 拒绝被截断的 GLB（对接 W-247 既有校验）', () => {
    const good = buildGLB([{ name: 'root', mesh: boxMesh(1, 1, 1) }]).bytes;
    const truncated = good.slice(0, good.byteLength - 8);
    expect(() => parseGLB(truncated)).toThrow();
  });
});
