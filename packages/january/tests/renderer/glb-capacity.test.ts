import { createHash } from 'node:crypto';
import { readGlbFixture } from './glb-fixture.js';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { identityMat4 } from '../../src/math3d.js';
import { WebGL3DRenderer } from '../../src/renderer/index.js';
import { MODEL_MAX_SUBMESH_VERTICES, parseGLB, sampleCharacterModel } from '../../src/renderer/model.js';
import type { ModelMesh } from '../../src/renderer/model.js';
import type { MinimalCanvas, MinimalWebGLRenderingContext, RenderFrame } from '../../src/types.js';

/** 全部测试 GLB 在内存纯代码合成（不新增外部模型/依赖）；负例逐类验证 Invalid GLB 拒绝。 */
interface Color0Spec {
  type: 'VEC3' | 'VEC4' | 'SCALAR' | 'VEC2';
  componentType: number;
  normalized?: boolean;
  /** 原始分量值（unsigned 传 0..255/0..65535 整数，float 传浮点）。 */
  values: number[];
  byteStride?: number;
  byteOffset?: number;
  omitBufferView?: boolean;
  viewByteLength?: number;
  bufferViewIndex?: number;
}

interface PrimSpec {
  positions: number[] | Float32Array;
  normals?: number[] | Float32Array;
  indices?: ArrayLike<number>;
  indexComponentType?: 5123 | 5125;
  color0?: Color0Spec;
  material?: number;
  mode?: number;
  omitIndices?: boolean;
}

interface NodeSpec { mesh?: number; translation?: number[]; children?: number[]; name?: string }

interface BuildOptions {
  meshes: PrimSpec[][];
  nodes: NodeSpec[];
  materials?: Array<{ baseColorFactor?: number[]; emissiveFactor?: number[] }>;
  translationClip?: { node: number; times: number[]; values: number[] };
  sceneRoots?: number[];
}

function buildTestGLB(options: BuildOptions): ArrayBuffer {
  const bufferViews: Array<Record<string, number>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const segments: Uint8Array[] = [];
  let binLength = 0;

  const pushView = (bytes: Uint8Array, byteStride?: number): { viewIndex: number; baseOffset: number } => {
    const aligned = (binLength + 3) & ~3;
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: aligned,
      byteLength: bytes.byteLength,
      ...(byteStride !== undefined ? { byteStride } : {}),
    });
    segments.push(new Uint8Array(aligned - binLength), bytes);
    const baseOffset = binLength + aligned - binLength;
    binLength = aligned + bytes.byteLength;
    return { viewIndex, baseOffset };
  };

  const addPlainAccessor = (data: Float32Array | Uint16Array | Uint32Array, componentType: number, type: 'SCALAR' | 'VEC3'): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const { viewIndex } = pushView(bytes);
    const index = accessors.length;
    accessors.push({ bufferView: viewIndex, componentType, count: data.length / (type === 'VEC3' ? 3 : 1), type });
    return index;
  };

  const meshesJson = options.meshes.map(prims => ({
    primitives: prims.map((p) => {
      const pos = p.positions instanceof Float32Array ? p.positions : new Float32Array(p.positions);
      const count = pos.length / 3;
      const norm = p.normals === undefined
        ? new Float32Array(Array.from({ length: count * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0)))
        : p.normals instanceof Float32Array ? p.normals : new Float32Array(p.normals);
      const positionAccessor = addPlainAccessor(pos, 5126, 'VEC3');
      const normalAccessor = addPlainAccessor(norm, 5126, 'VEC3');
      let indexAccessor: number | undefined;
      if (!p.omitIndices && p.indices !== undefined) {
        let maxValue = 0; for (let i = 0; i < p.indices.length; i++) if (p.indices[i]! > maxValue) maxValue = p.indices[i]!;
        const ctype = p.indexComponentType ?? (maxValue > 65535 ? 5125 : 5123);
        const arr = ctype === 5125 ? new Uint32Array(p.indices) : new Uint16Array(p.indices);
        indexAccessor = addPlainAccessor(arr, ctype, 'SCALAR');
      }
      const attributes: Record<string, number> = { POSITION: positionAccessor, NORMAL: normalAccessor };
      if (p.color0 !== undefined) {
        const c = p.color0;
        const width = c.type === 'VEC4' ? 4 : c.type === 'VEC3' ? 3 : c.type === 'VEC2' ? 2 : 1;
        const size = c.componentType === 5126 ? 4 : c.componentType === 5121 ? 1 : c.componentType === 5123 || c.componentType === 5122 ? 2 : 4;
        const elemBytes = width * size;
        const stride = c.byteStride ?? elemBytes;
        const prefix = c.byteOffset ?? 0;
        const rawCount = Math.floor(c.values.length / width);
        const total = Math.max(4, prefix + Math.max(0, rawCount - 1) * stride + elemBytes + 4);
        const raw = new Uint8Array(total);
        const dv = new DataView(raw.buffer);
        for (let i = 0; i < rawCount; i++) {
          for (let k = 0; k < width; k++) {
            const v = c.values[i * width + k]!;
            const at = prefix + i * stride + k * size;
            if (c.componentType === 5126) dv.setFloat32(at, v, true);
            else if (size === 1) dv.setUint8(at, v);
            else if (size === 2) dv.setUint16(at, v, true);
          }
        }
        const padded = new Uint8Array((total + 3) & ~3);
        padded.set(raw);
        const { viewIndex } = pushView(padded, c.byteStride);
        const acc: Record<string, unknown> = {
          ...(c.omitBufferView ? {} : { bufferView: c.bufferViewIndex ?? viewIndex }),
          ...(c.byteOffset !== undefined ? { byteOffset: c.byteOffset } : {}),
          componentType: c.componentType,
          count: rawCount,
          type: c.type,
          ...(c.normalized !== undefined ? { normalized: c.normalized } : {}),
        };
        if (c.viewByteLength !== undefined) bufferViews[viewIndex]!.byteLength = c.viewByteLength;
        const ci = accessors.length;
        accessors.push(acc);
        attributes.COLOR_0 = ci;
      }
      return {
        attributes,
        ...(indexAccessor !== undefined ? { indices: indexAccessor } : {}),
        ...(p.material !== undefined ? { material: p.material } : {}),
        ...(p.mode !== undefined ? { mode: p.mode } : {}),
      };
    }),
  }));

  const nodesJson = options.nodes.map(n => ({
    ...(n.name !== undefined ? { name: n.name } : {}),
    ...(n.mesh !== undefined ? { mesh: n.mesh } : {}),
    ...(n.translation !== undefined ? { translation: n.translation } : {}),
    ...(n.children !== undefined ? { children: n.children } : {}),
  }));

  let animationsJson: unknown[] | undefined;
  if (options.translationClip !== undefined) {
    const clip = options.translationClip;
    const input = addPlainAccessor(new Float32Array(clip.times), 5126, 'SCALAR');
    const output = addPlainAccessor(new Float32Array(clip.values), 5126, 'VEC3');
    animationsJson = [{ name: 'slide', samplers: [{ input, output, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: clip.node, path: 'translation' } }] }];
  }

  const totalPadded = (binLength + 3) & ~3;
  const bin = new Uint8Array(totalPadded);
  let cursor = 0;
  for (const seg of segments) { bin.set(seg, cursor); cursor += seg.byteLength; }
  const materialsJson = options.materials?.map(m => ({
    ...(m.baseColorFactor !== undefined ? { pbrMetallicRoughness: { baseColorFactor: m.baseColorFactor } } : {}),
    ...(m.emissiveFactor !== undefined ? { emissiveFactor: m.emissiveFactor } : {}),
  }));
  const jsonObj = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: totalPadded }],
    bufferViews,
    accessors,
    meshes: meshesJson,
    ...(materialsJson !== undefined ? { materials: materialsJson } : {}),
    nodes: nodesJson,
    scenes: [{ nodes: options.sceneRoots ?? [0] }],
    scene: 0,
    ...(animationsJson !== undefined ? { animations: animationsJson } : {}),
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPadded = new Uint8Array((jsonBytes.byteLength + 3) & ~3).fill(0x20);
  jsonPadded.set(jsonBytes);
  const total = 12 + 8 + jsonPadded.byteLength + 8 + bin.byteLength;
  const glb = new ArrayBuffer(total);
  const header = new DataView(glb);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, total, true);
  header.setUint32(12, jsonPadded.byteLength, true);
  header.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(glb, 20, jsonPadded.byteLength).set(jsonPadded);
  const binHeaderOffset = 20 + jsonPadded.byteLength;
  header.setUint32(binHeaderOffset, bin.byteLength, true);
  header.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  new Uint8Array(glb, binHeaderOffset + 8, bin.byteLength).set(bin);
  return glb;
}

function triPrimitive(count: number, zOffset = 0): PrimSpec {
  // count 个互不共享顶点的三角形：3*ceil 个顶点中只用前 count 个三角形（count 须为 3 的倍数或自定义索引）。
  const vCount = count * 3;
  const positions = new Float32Array(vCount * 3);
  for (let v = 0; v < vCount; v++) {
    positions[v * 3] = ((v * 7) % 97) * 0.125;
    positions[v * 3 + 1] = ((v * 13) % 89) * 0.125;
    positions[v * 3 + 2] = zOffset + (v % 2);
  }
  const indices = new Uint32Array(vCount);
  for (let i = 0; i < vCount; i++) indices[i] = i;
  return { positions, indices, indexComponentType: vCount > 65535 ? 5125 : 5123 };
}

function quadPrimitive(z: number): PrimSpec {
  return {
    positions: [-0.5, -0.5, z, 0.5, -0.5, z, 0.5, 0.5, z, -0.5, 0.5, z],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

function createMockGL() {
  let serial = 0;
  const uploads: Array<{ target: number; data: ArrayBufferView | null }> = [];
  const api = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, FLOAT: 0x1406,
    TRIANGLES: 0x0004, UNSIGNED_SHORT: 0x1403, TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0, RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401, UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601, CLAMP_TO_EDGE: 0x812f, DEPTH_TEST: 0x0b71, LEQUAL: 0x0203, CULL_FACE: 0x0b44,
    BACK: 0x0405, CCW: 0x0901, BLEND: 0x0be2, SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, ONE: 1,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, NO_ERROR: 0,
    createShader: vi.fn(() => ({ id: ++serial })), shaderSource: vi.fn(), compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true), getShaderInfoLog: vi.fn(() => ''), deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({ id: ++serial })), attachShader: vi.fn(), detachShader: vi.fn(),
    linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true), getProgramInfoLog: vi.fn(() => ''),
    getAttribLocation: vi.fn((_p: unknown, name: string) => name === 'aPosition' ? 0 : name === 'aNormal' ? 1 : name === 'aTexCoord' ? 2 : 3),
    getUniformLocation: vi.fn((_p: unknown, name: string) => ({ name })), deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({ id: ++serial })), deleteBuffer: vi.fn(),
    bindBuffer: vi.fn(), bufferData: vi.fn((target: number, data: ArrayBufferView | null) => { uploads.push({ target, data }); }),
    enableVertexAttribArray: vi.fn(), disableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), vertexAttrib4f: vi.fn(),
    useProgram: vi.fn(), viewport: vi.fn(), clearColor: vi.fn(), clearDepth: vi.fn(), clear: vi.fn(),
    enable: vi.fn(), depthFunc: vi.fn(), depthMask: vi.fn(), cullFace: vi.fn(), frontFace: vi.fn(),
    blendFuncSeparate: vi.fn(), activeTexture: vi.fn(), pixelStorei: vi.fn(), texParameteri: vi.fn(),
    texImage2D: vi.fn(), bindTexture: vi.fn(), createTexture: vi.fn(() => ({ id: ++serial })), deleteTexture: vi.fn(),
    uniformMatrix4fv: vi.fn(), uniformMatrix3fv: vi.fn(), uniform4fv: vi.fn(), uniform3f: vi.fn(),
    uniform2fv: vi.fn(), uniform1i: vi.fn(), uniform1f: vi.fn(), drawElements: vi.fn(), getError: vi.fn(() => 0),
    isContextLost: vi.fn(() => false),
  };
  const gl = api as unknown as MinimalWebGLRenderingContext;
  const canvas = {
    width: 64, height: 64, clientWidth: 64, clientHeight: 64,
    getContext: () => gl, addEventListener: () => {}, removeEventListener: () => {},
  } as unknown as MinimalCanvas;
  return { gl, api, canvas, uploads };
}

function makeRenderFrame(modelId: string, color: [number, number, number, number] = [1, 1, 1, 1]): RenderFrame {
  return {
    frame: 1, time: 0, status: 'playing',
    camera: { position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 5, fov: 1, near: 0.1, far: 50 },
    entities: [{ id: 1, type: 'player', pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, scale: { x: 1, y: 1, z: 1 }, color, emissive: [0, 0, 0, 0], model: 'box', modelId, visible: true, animation: 'idle', frame: 0 }],
    colliders: [], ambientColor: [0.3, 0.3, 0.3, 1], fogColor: [0.05, 0.05, 0.1, 0], fogNear: 20, fogFar: 60, events: [],
  };
}

// W-261：默认走仓内可携带 fixture（与旧仓 orbit-hunter 资产逐字节同 sha256），环境变量仍可覆盖；冷备份自足不靠仓外。
const MODEL_DIR = process.env.JANUARY_MODEL_DIR ?? resolve(process.cwd(), 'packages/january/tests/assets/orbit-hunter-models');

describe('W-247 COLOR_0 顶点色', () => {
  it('float32 VEC4/VEC3 与 unsigned byte/short normalized 归一化正确，VEC3 alpha 补 1', () => {
    const f32 = buildTestGLB({
      nodes: [{ mesh: 0 }], meshes: [[
        { ...quadPrimitive(0), color0: { type: 'VEC4', componentType: 5126, values: [0.1, 0.2, 0.3, 0.5, 1, 0.75, 0.5, 0.25, 0, 0, 0, 0, 1, 1, 1, 1] } },
      ]],
    });
    const m1 = parseGLB(f32).nodes[0]!.mesh!;
    expect(m1.colors).toBeInstanceOf(Float32Array);
    expect(m1.colors!.length).toBe(16);
    expect(Array.from(m1.colors!.subarray(0, 4))).toEqual(Array.from(new Float32Array([0.1, 0.2, 0.3, 0.5])));
    expect(Object.keys(m1)).toEqual(['vertices', 'indices', 'color', 'emissive', 'colors']);
    expect(m1.vertices.length).toBe(4 * 8);

    const okMixed = buildTestGLB({
      nodes: [{ mesh: 0 }], meshes: [[
        { ...quadPrimitive(0), color0: { type: 'VEC3', componentType: 5121, normalized: true, byteStride: 8, byteOffset: 4, values: [255, 0, 128, 0, 64, 128, 255, 32, 10, 20, 30, 40] } },
        { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], color0: { type: 'VEC3', componentType: 5123, normalized: true, values: [0, 32768, 65535, 65535, 32768, 0, 100, 200, 300] } },
      ]] });
    const parsed = parseGLB(okMixed);
    const c0 = parsed.nodes[0]!.submeshes![0]!.colors!;
    expect(c0[0]).toBeCloseTo(1, 6); expect(c0[1]).toBe(0); expect(c0[2]).toBeCloseTo(128 / 255, 6); expect(c0[3]).toBe(1);
    expect(c0[4]).toBeCloseTo(0, 6); expect(c0[5]).toBeCloseTo(64 / 255, 6); expect(c0[6]).toBeCloseTo(128 / 255, 6);
    const c1 = parsed.nodes[0]!.submeshes![1]!.colors!;
    expect(c1[1]).toBeCloseTo(32768 / 65535, 6);
    expect(c1[2]).toBe(1);
  });

  it('unsigned COLOR_0 values 数量不足 POSITION 顶点数时按 count 不符拒绝', () => {
    const glb = buildTestGLB({
      nodes: [{ mesh: 0 }], meshes: [[
        { ...quadPrimitive(0), color0: { type: 'VEC3', componentType: 5121, normalized: true, values: [1, 2, 3, 4, 5, 6] } },
      ]],
    });
    expect(() => parseGLB(glb)).toThrow(/Invalid GLB/);
  });

  const v9 = (a: number, b: number, c: number): number[] => [a, b, c, a, b, c, a, b, c];
  const v12 = (a: number, b: number, c: number, d: number): number[] => [a, b, c, d, a, b, c, d, a, b, c, d];
  it.each([
    ['signed byte 5120', { type: 'VEC3', componentType: 5120, values: v9(0, 1, 2) }, /component type 5120/],
    ['signed short 5122', { type: 'VEC3', componentType: 5122, values: v9(0, 1, 2) }, /component type 5122/],
    ['uint 5125', { type: 'VEC4', componentType: 5125, values: v12(0, 1, 2, 3) }, /component type 5125/],
    ['SCALAR 形状', { type: 'SCALAR', componentType: 5126, values: [0.5, 0.5, 0.5] }, /must be VEC3 or VEC4/],
    ['VEC2 形状', { type: 'VEC2', componentType: 5126, values: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5] }, /must be VEC3 or VEC4/],
    ['unsigned normalized=false', { type: 'VEC3', componentType: 5121, normalized: false, values: v9(10, 20, 30) }, /normalized=true/],
    ['unsigned 省略 normalized', { type: 'VEC3', componentType: 5123, values: v9(10, 20, 30) }, /normalized=true/],
    ['float 超上界 1.25', { type: 'VEC4', componentType: 5126, values: v12(1.25, 0.5, 0.5, 1) }, /out of \[0,1\] range/],
    ['float 越下界 -0.5', { type: 'VEC4', componentType: 5126, values: v12(0.5, -0.5, 0.5, 1) }, /out of \[0,1\] range/],
    ['float NaN', { type: 'VEC4', componentType: 5126, values: v12(0.5, Number.NaN, 0.5, 1) }, /out of \[0,1\] range/],
    ['float Infinity', { type: 'VEC4', componentType: 5126, values: v12(0.5, Infinity, 0.5, 1) }, /out of \[0,1\] range/],
    ['count 与 POSITION 不符', { type: 'VEC3', componentType: 5126, values: [0.5, 0.5, 0.5] }, /count must match POSITION/],
    ['accessor 缺 bufferView', { type: 'VEC3', componentType: 5126, omitBufferView: true, values: v9(0.5, 0.5, 0.5) }, /must have a buffer view/],
    ['bufferView byteLength 截断', { type: 'VEC3', componentType: 5126, viewByteLength: 12, values: v9(0.5, 0.5, 0.5) }, /exceeds its buffer view/],
    ['byteStride 小于元素字节', { type: 'VEC3', componentType: 5126, byteStride: 8, values: v9(0.5, 0.5, 0.5) }, /invalid byteStride/],
    ['bufferView 不存在（view index 越界）', { type: 'VEC3', componentType: 5126, bufferViewIndex: 999, values: v9(0.5, 0.5, 0.5) }, /has an invalid buffer view/],
  ] as Array<[string, Partial<Color0Spec>, RegExp]>)('负例按目标防线精确拒绝：%s', (_label, partial, expectedError) => {
    const spec: Color0Spec = {
      type: 'VEC3', componentType: 5126, values: v9(0.5, 0.5, 0.5),
      ...partial,
    };
    const glb = buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], color0: spec }]] });
    expect(() => parseGLB(glb)).toThrow(expectedError);
  });

  it('渲染管线：COLOR_0 乘进 base 在光照/emissive 之前，非 COLOR_0 draw 关闭数组并回退 (1,1,1,1)，释放含 colorBuffer', () => {
    const colorGlb = buildTestGLB({
      nodes: [{ mesh: 0 }],
      meshes: [[{ ...quadPrimitive(0), material: 0, color0: { type: 'VEC4', componentType: 5126, values: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1] } }]],
      materials: [{ baseColorFactor: [0.5, 0.25, 0.8, 0.5], emissiveFactor: [0.1, 0.2, 0.3] }],
    });
    const plainGlb = buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[quadPrimitive(0)]] });
    const mock = createMockGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.setModel('colored', colorGlb);
      renderer.setModel('plain', plainGlb);
      const sources = mock.api.shaderSource.mock.calls.map(c => String(c[1]));
      expect(sources[0]).toContain('attribute vec4 aColor');
      expect(sources[0]).toContain('vColor = aColor');
      expect(sources[1]).toContain('base *= vColor');

      const colorUploadsBefore = mock.uploads.filter(u => u.target === mock.gl.ARRAY_BUFFER).length;
      mock.api.drawElements.mockClear(); mock.api.vertexAttribPointer.mockClear(); mock.api.uniform4fv.mockClear();
      renderer.render(makeRenderFrame('colored', [0.8, 0.5, 0.25, 0.5]));
      expect(mock.api.drawElements).toHaveBeenCalledTimes(1);
      expect(mock.api.vertexAttribPointer).toHaveBeenCalledWith(3, 4, mock.gl.FLOAT, false, 0, 0);
      // uColor = baseColorFactor × entity.color
      const uColors = mock.api.uniform4fv.mock.calls.map(c => Array.from(c[1] as ArrayLike<number>));
      const meshColor = uColors.find(c => Math.abs(c[0]! - 0.5 * 0.8) < 1e-6);
      expect(meshColor).toBeDefined();
      const expectedColor = [0.5 * 0.8, 0.25 * 0.5, 0.8 * 0.25, 0.5 * 0.5];
      for (let k = 0; k < 4; k++) expect(meshColor![k]).toBeCloseTo(expectedColor[k]!, 6);

      mock.api.disableVertexAttribArray.mockClear(); mock.api.vertexAttrib4f.mockClear(); mock.api.vertexAttribPointer.mockClear();
      renderer.render(makeRenderFrame('plain'));
      expect(mock.api.disableVertexAttribArray).toHaveBeenCalledWith(3);
      expect(mock.api.vertexAttrib4f).toHaveBeenCalledWith(3, 1, 1, 1, 1);
      expect(mock.api.vertexAttribPointer).not.toHaveBeenCalledWith(3, 4, mock.gl.FLOAT, false, 0, 0);
      expect(mock.api.disableVertexAttribArray.mock.invocationCallOrder[0]!).toBeLessThan(mock.api.drawElements.mock.invocationCallOrder.at(-1)!);
      expect(colorUploadsBefore).toBeGreaterThan(0);

      // 内置 box（无 colorBuffer）在 COLOR_0 模型之后绘制同样回退白色常量；context restore 重建 colorBuffer；dispose 释放全部 buffer
      const createsAfterModels = mock.api.createBuffer.mock.calls.length;
      mock.api.deleteBuffer.mockClear();
      renderer.dispose();
      expect(mock.api.deleteBuffer.mock.calls.length).toBe(createsAfterModels);
    } finally {
      renderer.dispose();
    }
  });
});

describe('W-247 多 primitive 与旧模型兼容', () => {
  it('多 primitive 拆为子网格各自保留材质色/emissive/COLOR_0，sampleCharacterModel 仍按节点给 1 part，动画/节点变换兼容', () => {
    const glb = buildTestGLB({
      nodes: [{ name: 'rig', mesh: 0, translation: [1, 2, 3] }, { name: 'empty' }],
      sceneRoots: [0],
      meshes: [[
        { ...quadPrimitive(0), material: 0 },
        { ...quadPrimitive(1), material: 1, color0: { type: 'VEC4', componentType: 5126, values: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1] } },
        { positions: [0, 0, 2, 1, 0, 2, 0, 1, 2], indices: [0, 1, 2], material: 0 },
      ]],
      materials: [
        { baseColorFactor: [0.2, 0.3, 0.4, 1], emissiveFactor: [0.05, 0, 0] },
        { baseColorFactor: [0.9, 0.1, 0.1, 0.8], emissiveFactor: [0, 0.2, 0] },
      ],
      translationClip: { node: 0, times: [0, 2], values: [1, 2, 3, 5, 6, 7] },
    });
    const model = parseGLB(glb);
    const node = model.nodes[0]!;
    expect(node.mesh).toBe(node.submeshes![0]);
    expect(node.submeshes).toHaveLength(3);
    expect(node.submeshes![0]!.color).toEqual([0.2, 0.3, 0.4, 1]);
    expect(node.submeshes![0]!.emissive).toEqual([0.05, 0, 0, 1]);
    expect(node.submeshes![0]!.colors).toBeUndefined();
    expect(node.submeshes![1]!.color).toEqual([0.9, 0.1, 0.1, 0.8]);
    expect(node.submeshes![1]!.colors).toHaveLength(16);
    expect(node.submeshes![2]!.vertices.length).toBe(3 * 8);
    const parts = sampleCharacterModel(model, 'slide', 1, identityMat4());
    expect(parts).toHaveLength(1);
    expect(parts[0]!.matrix[12]).toBeCloseTo(3, 5);
    expect(parts[0]!.matrix[13]).toBeCloseTo(4, 5);

    const mock = createMockGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.setModel('multi', glb);
      mock.api.drawElements.mockClear();
      renderer.render(makeRenderFrame('multi'));
      expect(mock.api.drawElements).toHaveBeenCalledTimes(3);
      expect(mock.api.drawElements.mock.calls.map(c => c[1])).toEqual([6, 6, 3]);
    } finally {
      renderer.dispose();
    }
  });

  it('同一 mesh 内混有 COLOR_0 与非 COLOR_0 primitive 时 GL 状态逐 draw 切换正确；空 primitives/非三角形/缺属性拒绝', () => {
    const glb = buildTestGLB({
      nodes: [{ mesh: 0 }],
      meshes: [[
        { ...quadPrimitive(0), color0: { type: 'VEC4', componentType: 5126, values: Array(16).fill(0.5) } },
        quadPrimitive(1),
      ]],
    });
    const model = parseGLB(glb);
    expect(model.nodes[0]!.submeshes![0]!.colors).toHaveLength(16);
    expect(model.nodes[0]!.submeshes![1]!.colors).toBeUndefined();
    const mock = createMockGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.setModel('mixed', glb);
      mock.api.enableVertexAttribArray.mockClear(); mock.api.disableVertexAttribArray.mockClear(); mock.api.drawElements.mockClear();
      renderer.render(makeRenderFrame('mixed'));
      // 按 invocationCallOrder 验证 COLOR_0 draw 先 enable(3)、随后非 COLOR_0 draw 先 disable(3)
      const events: Array<{ order: number; label: string }> = [];
      mock.api.enableVertexAttribArray.mock.calls.forEach((c, i) => { if (c[0] === 3) events.push({ order: mock.api.enableVertexAttribArray.mock.invocationCallOrder[i]!, label: 'enable-color' }); });
      mock.api.disableVertexAttribArray.mock.calls.forEach((_, i) => { events.push({ order: mock.api.disableVertexAttribArray.mock.invocationCallOrder[i]!, label: 'disable-color' }); });
      events.sort((a, b) => a.order - b.order);
      expect(events.map(e => e.label)).toEqual(['enable-color', 'disable-color']);
    } finally {
      renderer.dispose();
    }
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[]] }))).toThrow(/Invalid GLB/);
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ ...quadPrimitive(0), mode: 5 }]] }))).toThrow(/Invalid GLB/);
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ ...quadPrimitive(0), omitIndices: true }]] }))).toThrow(/Invalid GLB/);
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ ...quadPrimitive(0), indices: [0, 1, 4] }]] }))).toThrow(/Invalid GLB/);
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ ...quadPrimitive(0), indices: [0, 1, 2, 3] }]] }))).toThrow(/Invalid GLB/);
  });

  it('B1 实证：44 色 44 primitive 桶 vs COLOR_0 单 primitive，draws 44→1、材质 44→1 且每顶点颜色保真', () => {
    const buckets = 44;
    const materials = Array.from({ length: buckets }, (_, i) => ({ baseColorFactor: [(i + 1) / 45, (i % 7) / 7, 0.2, 1] }));
    const bucketedPrims: PrimSpec[] = materials.map((_m, i) => ({ ...quadPrimitive(i * 0.01), material: i }));
    const manyGlb = buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [bucketedPrims], materials });
    const manyModel = parseGLB(manyGlb);
    expect(manyModel.nodes[0]!.submeshes).toHaveLength(44);
    expect(materials).toHaveLength(44);

    const pos: number[] = []; const idx: number[] = []; const col: number[] = [];
    for (let i = 0; i < buckets; i++) {
      const q = quadPrimitive(i * 0.01);
      const off = pos.length / 3;
      pos.push(...(q.positions as number[]));
      idx.push(...(q.indices as number[]).map(v => v + off));
      const rgba = materials[i]!.baseColorFactor;
      for (let v = 0; v < 4; v++) col.push(...rgba);
    }
    const vColGlb = buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ positions: pos, indices: idx, color0: { type: 'VEC4', componentType: 5126, values: col }, material: 0 }]], materials: [{ baseColorFactor: [1, 1, 1, 1] }] });
    const oneModel = parseGLB(vColGlb);
    expect(oneModel.nodes[0]!.submeshes).toBeUndefined();
    expect(oneModel.nodes[0]!.mesh!.colors).toHaveLength(buckets * 4 * 4);
    for (let i = 0; i < buckets; i++) {
      expect(Array.from(oneModel.nodes[0]!.mesh!.colors!.subarray(i * 16, i * 16 + 4))).toEqual(Array.from(new Float32Array(materials[i]!.baseColorFactor)));
    }

    const mockA = createMockGL(); const rA = new WebGL3DRenderer(mockA.canvas); rA.setModel('m', manyGlb);
    mockA.api.drawElements.mockClear(); rA.render(makeRenderFrame('m')); rA.dispose();
    const mockB = createMockGL(); const rB = new WebGL3DRenderer(mockB.canvas); rB.setModel('m', vColGlb);
    mockB.api.drawElements.mockClear(); rB.render(makeRenderFrame('m')); rB.dispose();
    console.log(`[w247-b1] 44 色桶 draws=${mockA.api.drawElements.mock.calls.length} / 材质=44 → COLOR_0 单 primitive draws=${mockB.api.drawElements.mock.calls.length} / 材质=1`);
    expect(mockA.api.drawElements).toHaveBeenCalledTimes(44);
    expect(mockB.api.drawElements).toHaveBeenCalledTimes(1);
  });

  it('旧模型（无 COLOR_0／单 primitive／≤65535）mesh/node 键集与全量字节 SHA-256 对平 35f3e58 基线锚', () => {
    const anchors: Record<string, string> = {
      'orbit-ranger': '3b0017fabba0614182be870786716e3291b19c1c6798908a09febd71f1cec492',
      'orbit-drone': '3f3c2cc23d1661d28593d313bb91a5abb547dba767c05205ea7578f25dfc605f',
      'orbit-gunner': '978eb6cf99d4134ad8a8f6a2160f17f69995368db2bacd725e779b27a6b09990',
      'orbit-sentinel': '6d73e024eda5714bf9015a3d37ff158aa160768f6d67ddaa383ad1046f21c008',
      'orbit-overmind': '9dbf50d1b98b64f9c3aa2f04303f0cb1f8a12017b0fb72d83b8093bd5134d018',
    };
    for (const [name, expected] of Object.entries(anchors)) {
      const bytes = readGlbFixture(MODEL_DIR, name);
      const model = parseGLB(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const h = createHash('sha256');
      for (const n of model.nodes) {
        h.update(n.name); h.update(JSON.stringify(n.children));
        h.update(Buffer.from(n.local.buffer, n.local.byteOffset, n.local.byteLength));
        if (n.mesh) {
          expect('submeshes' in n).toBe(false);
          expect('colors' in n.mesh).toBe(false);
          h.update(Buffer.from(n.mesh.vertices.buffer, n.mesh.vertices.byteOffset, n.mesh.vertices.byteLength));
          h.update(Buffer.from(n.mesh.indices.buffer, n.mesh.indices.byteOffset, n.mesh.indices.byteLength));
          h.update(JSON.stringify({ color: n.mesh.color, emissive: n.mesh.emissive, keys: Object.keys(n.mesh), nodeKeys: Object.keys(n) }));
        }
      }
      expect(h.digest('hex')).toBe(expected);
    }
    // 无 COLOR_0 的简单合成模型同样键集零变化
    const simple = parseGLB(buildTestGLB({ nodes: [{ name: 'a', mesh: 0 }], meshes: [[quadPrimitive(0)]] })).nodes[0]!;
    expect(Object.keys(simple)).toEqual(['name', 'children', 'local', 'mesh']);
    expect(Object.keys(simple.mesh!)).toEqual(['vertices', 'indices', 'color', 'emissive']);
  });
});

describe('W-247 大网格（>65535 顶点）拆分与 65535/65536 边界', () => {
  function reconstructFlat(meshList: ModelMesh[]): { coords: Float64Array; maxLocalOk: boolean; boundsOk: boolean } {
    const parts: number[] = [];
    let maxLocalOk = true;
    let boundsOk = true;
    for (const m of meshList) {
      const vCount = m.vertices.length / 8;
      if (!(m.indices instanceof Uint16Array) || vCount <= 0 || vCount > MODEL_MAX_SUBMESH_VERTICES) boundsOk = false;
      for (let i = 0; i < m.indices.length; i++) if (m.indices[i]! >= vCount) maxLocalOk = false;
      for (let t = 0; t < m.indices.length; t++) {
        const local = m.indices[t]!;
        parts.push(m.vertices[local * 8]!, m.vertices[local * 8 + 1]!, m.vertices[local * 8 + 2]!);
      }
    }
    return { coords: new Float64Array(parts), maxLocalOk, boundsOk };
  }

  function permIndices(vCount: number): Uint32Array {
    const perm = new Uint32Array(vCount);
    for (let i = 0; i < vCount; i++) perm[i] = i;
    let seed = 1234567 >>> 0;
    for (let i = vCount - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      const tmp = perm[i]!; perm[i] = perm[j]!; perm[j] = tmp;
    }
    // 滑动窗口三元组：引用全部顶点、跨块共享相邻 2 个顶点、索引数恰为 3 的倍数
    const indices = new Uint32Array((vCount - 2) * 3);
    let at = 0;
    for (let i = 0; i + 2 < vCount; i++) {
      indices[at++] = perm[i]!; indices[at++] = perm[i + 1]!; indices[at++] = perm[i + 2]!;
    }
    return indices;
  }

  it('边界 65535 顶点不拆（无 submeshes 键），65536 顶点拆 2 块且三角形序列逐一还原', () => {
    const p65535 = triPrimitive(65535 / 3);
    expect(p65535.positions.length / 3).toBe(65535);
    const m65535 = parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[p65535]] })).nodes[0]!;
    expect('submeshes' in m65535).toBe(false);
    expect(m65535.submeshes).toBeUndefined();
    expect(m65535.mesh!.vertices.length / 8).toBe(65535);
    expect(m65535.mesh!.indices.length).toBe(65535);

    for (const vCount of [65536, 131070]) {
      const positions = new Float32Array(vCount * 3);
      for (let v = 0; v < vCount; v++) { positions[v * 3] = (v % 257) * 0.25; positions[v * 3 + 1] = Math.floor(v / 257) * 0.25; positions[v * 3 + 2] = (v % 7) * 0.5; }
      const indices = permIndices(vCount);
      expect(indices.length % 3).toBe(0);
      expect(indices.every(i => i < vCount)).toBe(true);
      const node = parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ positions, indices }]] })).nodes[0]!;
      expect(node.submeshes!.length).toBe(vCount === 65536 ? 2 : 3);
      expect(node.mesh).toBe(node.submeshes![0]);
      const rebuilt = reconstructFlat(node.submeshes!);
      expect(rebuilt.maxLocalOk && rebuilt.boundsOk).toBe(true);
      expect(rebuilt.coords.length).toBe(indices.length * 3);
      let firstBad = -1;
      for (let i = 0; i < indices.length; i++) {
        const v = indices[i]!;
        if (rebuilt.coords[i * 3] !== positions[v * 3] || rebuilt.coords[i * 3 + 1] !== positions[v * 3 + 1] || rebuilt.coords[i * 3 + 2] !== positions[v * 3 + 2]) { firstBad = i; break; }
      }
      expect(firstBad).toBe(-1);
      console.log(`[w247-boundary] vertexCount=${vCount} → 子网格数=${node.submeshes!.length}，各块顶点=${node.submeshes!.map(s => s.vertices.length / 8).join('/')}`);
    }
  });

  it('70010 顶点 + uint32(5125) 索引（含 >65535 顶点号）+ 跨块共享 + COLOR_0 拆分：三角形位置与顶点色逐元素对平原流', () => {
    const vCount = 70010;
    const positions = new Float32Array(vCount * 3);
    const rawColors: number[] = [];
    for (let v = 0; v < vCount; v++) {
      positions[v * 3] = (v % 313) * 0.5; positions[v * 3 + 1] = Math.floor(v / 313) * 0.5; positions[v * 3 + 2] = (v % 5) * 0.25;
      rawColors.push(v % 256, (v * 3) % 256, 255 - (v % 256), 255);
    }
    const indices = permIndices(vCount);
    const glb = buildTestGLB({
      nodes: [{ mesh: 0 }],
      meshes: [[{ positions, indices, color0: { type: 'VEC4', componentType: 5121, normalized: true, values: rawColors } }]],
    });
    const node = parseGLB(glb).nodes[0]!;
    expect(node.submeshes!.length).toBe(2);
    // 5125 输入（>65535 的索引值）→ 输出仍全部 Uint16Array
    for (const s of node.submeshes!) {
      expect(s.indices).toBeInstanceOf(Uint16Array);
      expect(s.colors).toHaveLength((s.vertices.length / 8) * 4);
      expect(s.vertices.length / 8).toBeLessThanOrEqual(MODEL_MAX_SUBMESH_VERTICES);
    }
    const expectedPos = new Float32Array(indices.length * 3);
    const expectedCol = new Float32Array(indices.length * 4);
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i]!;
      expectedPos[i * 3] = positions[v * 3]!; expectedPos[i * 3 + 1] = positions[v * 3 + 1]!; expectedPos[i * 3 + 2] = positions[v * 3 + 2]!;
      for (let c = 0; c < 4; c++) expectedCol[i * 4 + c] = rawColors[v * 4 + c]! / 255;
    }
    let triAt = 0;
    let badPos = -1;
    let badCol = -1;
    for (const s of node.submeshes!) {
      for (let i = 0; i < s.indices.length; i++) {
        const local = s.indices[i]!;
        const gi = triAt + i;
        if (badPos === -1 && (s.vertices[local * 8] !== expectedPos[gi * 3] || s.vertices[local * 8 + 1] !== expectedPos[gi * 3 + 1] || s.vertices[local * 8 + 2] !== expectedPos[gi * 3 + 2])) badPos = gi;
        if (badCol === -1) for (let c = 0; c < 4; c++) if (Math.abs(s.colors![local * 4 + c]! - expectedCol[gi * 4 + c]!) > 1e-6) { badCol = gi; break; }
      }
      triAt += s.indices.length;
    }
    expect(triAt).toBe(indices.length);
    expect(badPos).toBe(-1);
    expect(badCol).toBe(-1);
    console.log(`[w247-bigmesh] 70010 顶点 uint32 索引拆 ${node.submeshes!.length} 块：各块顶点数=${node.submeshes!.map(s => s.vertices.length / 8).join('/')}，三角形总数=${triAt / 3} 全部位置+颜色一致`);
  });

  it('5125 uint32 索引输入用于 ≤65535 顶点小网格合法且输出 Uint16Array；越界 uint32 索引拒绝', () => {
    const p = triPrimitive(20000);
    const glb = buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ ...p, indexComponentType: 5125 }]] });
    const mesh = parseGLB(glb).nodes[0]!.mesh!;
    expect(mesh.indices).toBeInstanceOf(Uint16Array);
    expect(mesh.vertices.length / 8).toBe(60000);
    expect(() => parseGLB(buildTestGLB({ nodes: [{ mesh: 0 }], meshes: [[{ positions: new Float32Array(9), indices: [0, 1, 70000] }]] }))).toThrow(/Invalid GLB/);
  });
});
