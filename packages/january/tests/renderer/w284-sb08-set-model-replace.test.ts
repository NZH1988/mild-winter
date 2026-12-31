/**
 * W-284 · 阶段十九 Wave B · SB-08 `setModel` 同 id 覆盖泄漏旧 GPU bundle（纯栈回归）
 *
 * 来源：`voxel-shelter` 真游实测 SB-08（`docs/发行版Q&A.md` §六 / Q11；`games/voxel-shelter/tests/stack-probes.test.ts` 之外的游戏侧「覆盖前先 deleteModel」临时规避不动）。
 * 症状：`packages/january/src/renderer/index.ts` `setModel(id, source)` 同 id 覆盖时直接替换 `resources.models`，
 *   未销毁旧 `ModelGpuBundle` 的 GPU buffers（500 次覆盖 WebGLBuffer 存活 8→1008，`deleteModel` 只清最后一代）。
 * 修法（W-284）：先成功 `createModelGpuBundle(model)` → 再 `destroyModelGpuBundle(gl, existing)` → 最后替换
 *   `resources.models`/`modelSources`/`parsedModels`；坏模型/创建失败不替换旧可用模型、不泄漏半成品、不污染旧状态。
 *
 * 本文件只用 instrumented/mock WebGL context（不新增依赖、不读外部模型、不新增外部素材），全部 GLB 在内存纯代码合成。
 */

import { describe, expect, it, vi } from 'vitest';
import { WebGL3DRenderer } from '../../src/renderer/index.js';
import type { MinimalCanvas, MinimalWebGLRenderingContext, RenderFrame } from '../../src/types.js';

// ── 内存合成 GLB（单/多节点 quad；可选 COLOR_0 顶点色以覆盖 colorBuffer 清理） ──────────────────────────────

function buildQuadGLB(nodeCount: number, options: { color0?: boolean } = {}): ArrayBuffer {
  const positions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const colors = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1]);

  const views: Array<Record<string, number>> = [];
  const segments: Uint8Array[] = [];
  let binLength = 0;
  const pushView = (bytes: Uint8Array): number => {
    const aligned = (binLength + 3) & ~3;
    const index = views.length;
    views.push({ buffer: 0, byteOffset: aligned, byteLength: bytes.byteLength });
    segments.push(new Uint8Array(aligned - binLength), bytes);
    binLength = aligned + bytes.byteLength;
    return index;
  };
  const posView = pushView(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength));
  const normView = pushView(new Uint8Array(normals.buffer, normals.byteOffset, normals.byteLength));
  const idxView = pushView(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
  const colorView = options.color0 === true ? pushView(new Uint8Array(colors.buffer, colors.byteOffset, colors.byteLength)) : -1;

  const accessors: Array<Record<string, unknown>> = [
    { bufferView: posView, componentType: 5126, count: 4, type: 'VEC3', min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
    { bufferView: normView, componentType: 5126, count: 4, type: 'VEC3' },
    { bufferView: idxView, componentType: 5123, count: 6, type: 'SCALAR' },
  ];
  let colorAccessor: number | undefined;
  if (options.color0 === true) {
    colorAccessor = accessors.length;
    accessors.push({ bufferView: colorView, componentType: 5126, count: 4, type: 'VEC4' });
  }
  const attributes: Record<string, number> = { POSITION: 0, NORMAL: 1, ...(colorAccessor !== undefined ? { COLOR_0: colorAccessor } : {}) };

  const totalPadded = (binLength + 3) & ~3;
  const bin = new Uint8Array(totalPadded);
  let cursor = 0;
  for (const segment of segments) {
    bin.set(segment, cursor);
    cursor += segment.byteLength;
  }
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: totalPadded }],
    bufferViews: views,
    accessors,
    meshes: Array.from({ length: nodeCount }, () => ({ primitives: [{ attributes, indices: 2, mode: 4 }] })),
    nodes: Array.from({ length: nodeCount }, (_, i) => ({ name: `quad-${i}`, mesh: i })),
    scenes: [{ nodes: Array.from({ length: nodeCount }, (_, i) => i) }],
    scene: 0,
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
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
  const binHeader = 20 + jsonPadded.byteLength;
  header.setUint32(binHeader, bin.byteLength, true);
  header.setUint32(binHeader + 4, 0x004e4942, true);
  new Uint8Array(glb, binHeader + 8, bin.byteLength).set(bin);
  return glb;
}

// ── instrumented WebGL mock：记 createBuffer/deleteBuffer 存活数、绑定对象与 draw 调用 ──────────────────────

function createTrackedGL() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const state = { lost: false, failCreateCounter: 0 };
  const ARRAY_BUFFER = 0x8892;
  const ELEMENT_ARRAY_BUFFER = 0x8893;
  let serial = 0;
  const liveBuffers = new Set<number>();
  const createdIds: number[] = [];
  const deletedIds: number[] = [];
  const doubleDeletedIds: number[] = [];
  let boundArrayBuffer: number | null = null;
  let boundElementBuffer: number | null = null;
  const draws: Array<{ arrayBuffer: number | null; elementBuffer: number | null; count: number }> = [];

  const api = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER, ELEMENT_ARRAY_BUFFER, STATIC_DRAW: 0x88e4, FLOAT: 0x1406,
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
    getAttribLocation: vi.fn((_program: unknown, name: string) => name === 'aPosition' ? 0 : name === 'aNormal' ? 1 : name === 'aTexCoord' ? 2 : 3),
    getUniformLocation: vi.fn((_program: unknown, name: string) => ({ name })), deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => {
      if (state.failCreateCounter > 0) {
        state.failCreateCounter -= 1;
        if (state.failCreateCounter === 0) return null;
      }
      const id = ++serial;
      liveBuffers.add(id);
      createdIds.push(id);
      return { id };
    }),
    deleteBuffer: vi.fn((buffer: { id: number } | null | undefined) => {
      if (buffer === null || buffer === undefined) return;
      if (!liveBuffers.delete(buffer.id)) {
        doubleDeletedIds.push(buffer.id);
        return;
      }
      deletedIds.push(buffer.id);
    }),
    bindBuffer: vi.fn((target: number, buffer: { id: number } | null | undefined) => {
      const id = buffer === null || buffer === undefined ? null : buffer.id;
      if (target === ARRAY_BUFFER) boundArrayBuffer = id;
      else if (target === ELEMENT_ARRAY_BUFFER) boundElementBuffer = id;
    }),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(), disableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), vertexAttrib4f: vi.fn(),
    useProgram: vi.fn(), viewport: vi.fn(), clearColor: vi.fn(), clearDepth: vi.fn(), clear: vi.fn(),
    enable: vi.fn(), depthFunc: vi.fn(), depthMask: vi.fn(), cullFace: vi.fn(), frontFace: vi.fn(),
    blendFuncSeparate: vi.fn(), activeTexture: vi.fn(), pixelStorei: vi.fn(), texParameteri: vi.fn(),
    texImage2D: vi.fn(), bindTexture: vi.fn(), createTexture: vi.fn(() => ({ id: ++serial })), deleteTexture: vi.fn(),
    uniformMatrix4fv: vi.fn(), uniformMatrix3fv: vi.fn(), uniform4fv: vi.fn(), uniform3f: vi.fn(),
    uniform2fv: vi.fn(), uniform1i: vi.fn(), uniform1f: vi.fn(),
    drawElements: vi.fn((_mode: number, count: number) => {
      draws.push({ arrayBuffer: boundArrayBuffer, elementBuffer: boundElementBuffer, count });
    }),
    getError: vi.fn(() => 0),
    isContextLost: vi.fn(() => state.lost),
  };
  const gl = api as unknown as MinimalWebGLRenderingContext;
  const canvasApi = {
    width: 96, height: 96, clientWidth: 96, clientHeight: 96,
    getContext: vi.fn(() => gl),
    addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      let handlers = listeners.get(type);
      if (handlers === undefined) {
        handlers = new Set();
        listeners.set(type, handlers);
      }
      handlers.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener);
    }),
  };
  const canvas = canvasApi as unknown as MinimalCanvas;

  const dispatch = (type: string): void => {
    const event = { preventDefault: vi.fn() };
    for (const listener of listeners.get(type) ?? []) listener(event);
  };

  return {
    canvas,
    gl,
    api,
    state,
    /** 当前活着的 GL buffer id 集合（构造函数 primitives 8 个 + 各模型代）。 */
    liveIds: (): Set<number> => new Set(liveBuffers),
    createdIds: (): number[] => createdIds.slice(),
    deletedIds: (): number[] => deletedIds.slice(),
    doubleDeleted: (): number[] => doubleDeletedIds.slice(),
    isLive: (id: number): boolean => liveBuffers.has(id),
    /** 在某次调用期间成功创建的 buffer id 列表（用于按「代」追踪）。 */
    trackCreates: (run: () => void): number[] => {
      const start = createdIds.length;
      run();
      return createdIds.slice(start);
    },
    /** 让接下来第 n 次 createBuffer 调用返回 null（n=1 → 下一次即失败）。 */
    failCreateBufferOnCall: (n: number): void => {
      state.failCreateCounter = n;
    },
    clearDraws: (): void => {
      draws.length = 0;
    },
    draws: (): Array<{ arrayBuffer: number | null; elementBuffer: number | null; count: number }> => draws.slice(),
    /** 模拟 context 丢失：全部 GL 对象被上下文作废（不再有 deleteBuffer 调用可发）。 */
    lose: (): void => {
      state.lost = true;
      liveBuffers.clear();
      dispatch('webglcontextlost');
    },
    restore: (): void => {
      state.lost = false;
      dispatch('webglcontextrestored');
    },
  };
}

function makeFrame(modelId: string): RenderFrame {
  return {
    frame: 1,
    time: 0,
    status: 'playing',
    camera: { position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 5, fov: 1, near: 0.1, far: 50 },
    entities: [{
      id: 1,
      type: 'player',
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      scale: { x: 1, y: 1, z: 1 },
      color: [1, 1, 1, 1],
      emissive: [0, 0, 0, 0],
      model: 'box',
      modelId,
      visible: true,
      animation: 'idle',
      frame: 0,
    }],
    colliders: [],
    ambientColor: [0.3, 0.3, 0.3, 1],
    fogColor: [0.05, 0.05, 0.1, 0],
    fogNear: 20,
    fogFar: 60,
    events: [],
  };
}

/** 构造 WebGL3DRenderer 后 primitives 固定 4 个模型 × (vertex + index) = 8 个 buffer。 */
const PRIMITIVE_BUFFERS = 8;

describe('W-284 · SB-08 · setModel 同 id 覆盖：旧代 GPU buffers 显式销毁', () => {
  it('同 id 覆盖 500 次：活 buffer 数不随覆盖增长、每次覆盖显式删旧代 2 个；deleteModel 回到基线、dispose 归零', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
      const glb = buildQuadGLB(1);
      const firstGen = mock.trackCreates(() => renderer.setModel('hero', glb));
      expect(firstGen).toHaveLength(2);
      const afterFirst = mock.liveIds().size;
      expect(afterFirst).toBe(PRIMITIVE_BUFFERS + 2);

      const OVERWRITES = 500;
      for (let i = 0; i < OVERWRITES; i++) renderer.setModel('hero', glb);
      // 修前（旧实现）：500 次覆盖后 8 + 2×(1+500) = 1010 个活 buffer（工单实测 8→1008，同口径）；修后保持首代水平
      expect(mock.liveIds().size).toBe(afterFirst);
      expect(mock.createdIds()).toHaveLength(PRIMITIVE_BUFFERS + 2 * (1 + OVERWRITES));
      expect(mock.deletedIds()).toHaveLength(2 * OVERWRITES);
      expect(mock.doubleDeleted()).toEqual([]);
      expect(firstGen.every(id => !mock.isLive(id))).toBe(true);

      renderer.deleteModel('hero');
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
      expect(renderer.hasModel('hero')).toBe(false);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
    expect(mock.doubleDeleted()).toEqual([]);
  });

  it('COLOR_0 模型（vertex+index+color 三 buffer/网格）同 id 覆盖：三代 buffer 全清、无 colorBuffer 漏删', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glb = buildQuadGLB(1, { color0: true });
      const firstGen = mock.trackCreates(() => renderer.setModel('colored', glb));
      expect(firstGen).toHaveLength(3);
      for (let i = 0; i < 10; i++) renderer.setModel('colored', glb);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 3);
      expect(mock.deletedIds()).toHaveLength(3 * 10);
      expect(mock.doubleDeleted()).toEqual([]);
      renderer.deleteModel('colored');
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });
});

describe('W-284 · SB-08 · 覆盖后新模型可用、旧模型不再被引用', () => {
  it('覆盖后渲染绑定新代 buffer（1 网格→2 网格），旧代全删；deleteModel 后回退内置 box、不二次销毁', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glb1 = buildQuadGLB(1);
      const glb2 = buildQuadGLB(2);
      const gen1 = mock.trackCreates(() => renderer.setModel('hero', glb1));
      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      const firstDraws = mock.draws();
      expect(firstDraws).toHaveLength(1);
      expect(firstDraws[0]!.arrayBuffer).toBe(gen1[0]);
      expect(firstDraws[0]!.elementBuffer).toBe(gen1[1]);

      const gen2 = mock.trackCreates(() => renderer.setModel('hero', glb2));
      expect(gen2).toHaveLength(4);
      expect(gen1.every(id => !mock.isLive(id))).toBe(true);
      expect(renderer.hasModel('hero')).toBe(true);

      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      const secondDraws = mock.draws();
      expect(secondDraws).toHaveLength(2);
      expect(secondDraws.map(d => d.arrayBuffer)).toEqual([gen2[0], gen2[2]]);
      expect(secondDraws.map(d => d.elementBuffer)).toEqual([gen2[1], gen2[3]]);
      // 旧代 buffer 不再出现在任何 draw 绑定里
      for (const draw of secondDraws) {
        expect(gen1).not.toContain(draw.arrayBuffer);
        expect(gen1).not.toContain(draw.elementBuffer);
      }

      renderer.deleteModel('hero');
      expect(gen2.every(id => !mock.isLive(id))).toBe(true);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      const fallbackDraws = mock.draws();
      expect(fallbackDraws).toHaveLength(1);
      expect(gen2).not.toContain(fallbackDraws[0]!.arrayBuffer);
      expect(gen1).not.toContain(fallbackDraws[0]!.arrayBuffer);
      expect(mock.doubleDeleted()).toEqual([]);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });
});

describe('W-284 · SB-08 · 失败原子性（坏模型/创建失败不替换旧可用模型、不泄漏、不污染）', () => {
  it('解析失败（坏 GLB）：抛 Invalid GLB、零新分配、旧模型与旧 bundle 原样可绘制', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glbOld = buildQuadGLB(1);
      const glbNew = buildQuadGLB(2);
      const gen1 = mock.trackCreates(() => renderer.setModel('hero', glbOld));
      const liveBefore = mock.liveIds().size;
      const createdBefore = mock.createdIds().length;

      expect(() => renderer.setModel('hero', new ArrayBuffer(8))).toThrow(/Invalid GLB/);
      expect(() => renderer.setModel('hero', glbNew.slice(0, 12))).toThrow(/Invalid GLB/);
      expect(mock.liveIds().size).toBe(liveBefore);
      expect(mock.createdIds().length).toBe(createdBefore);
      expect(gen1.every(id => mock.isLive(id))).toBe(true);
      expect(renderer.hasModel('hero')).toBe(true);

      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      const draws = mock.draws();
      expect(draws).toHaveLength(1);
      expect(draws[0]!.arrayBuffer).toBe(gen1[0]);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });

  it('创建阶段失败（新 bundle 第 1 个 createBuffer 返回 null）：半成品清零、旧 bundle 不销毁仍可绘制、旧状态不被污染', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glbOld = buildQuadGLB(1);
      const glbNew = buildQuadGLB(2);
      const gen1 = mock.trackCreates(() => renderer.setModel('hero', glbOld));
      const liveBefore = mock.liveIds().size;

      mock.failCreateBufferOnCall(1);
      expect(() => renderer.setModel('hero', glbNew)).toThrow(/could not create a primitive vertex buffer/);
      // 无新分配泄漏、旧代 buffer 未被销毁（若先销毁旧再建新，则这里会少 gen1 的 2 个）
      expect(mock.liveIds().size).toBe(liveBefore);
      expect(gen1.every(id => mock.isLive(id))).toBe(true);
      expect(mock.doubleDeleted()).toEqual([]);

      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      const draws = mock.draws();
      expect(draws).toHaveLength(1);
      expect(draws[0]!.arrayBuffer).toBe(gen1[0]);

      // 旧 sources/parsed 未被新模型污染：context 恢复后按旧模型 glbOld（1 网格）重建而不是 glbNew（2 网格）
      mock.lose();
      mock.restore();
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 2);
      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      expect(mock.draws()).toHaveLength(1);
      for (const id of mock.draws().map(d => d.arrayBuffer)) expect(mock.isLive(id!)).toBe(true);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });

  it('创建阶段失败（第 2 个 createBuffer 失败：已建的第一个 buffer 须由半成品清理路径删除、旧模型不受影响）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glbOld = buildQuadGLB(1);
      const glbNew = buildQuadGLB(2);
      const gen1 = mock.trackCreates(() => renderer.setModel('hero', glbOld));
      const liveBefore = mock.liveIds().size;

      mock.failCreateBufferOnCall(2);
      expect(() => renderer.setModel('hero', glbNew)).toThrow(/could not create a primitive index buffer/);
      expect(mock.liveIds().size).toBe(liveBefore);
      expect(gen1.every(id => mock.isLive(id))).toBe(true);
      const createdAfter = mock.createdIds().length;
      // 失败调用里成功的 1 次建 buffer 已回滚（该 id 不在 live 中且被删除记录一次）
      const leaked = mock.createdIds()[createdAfter - 1]!;
      expect(mock.isLive(leaked)).toBe(false);
      expect(mock.doubleDeleted()).toEqual([]);

      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      expect(mock.draws()).toHaveLength(1);
      expect(mock.draws()[0]!.arrayBuffer).toBe(gen1[0]);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });

  it('新 id 创建失败：不留 sources/parsed 残留（hasModel false）、无泄漏、渲染回退内置 box、恢复后仍不存在', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glb = buildQuadGLB(1);
      mock.failCreateBufferOnCall(1);
      expect(() => renderer.setModel('fresh', glb)).toThrow(/could not create a primitive vertex buffer/);
      expect(renderer.hasModel('fresh')).toBe(false);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
      mock.clearDraws();
      renderer.render(makeFrame('fresh'));
      const fallbackDraws = mock.draws();
      expect(fallbackDraws).toHaveLength(1);
      expect(mock.isLive(fallbackDraws[0]!.arrayBuffer!)).toBe(true);

      mock.lose();
      mock.restore();
      expect(renderer.hasModel('fresh')).toBe(false);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
      mock.clearDraws();
      renderer.render(makeFrame('fresh'));
      expect(mock.draws()).toHaveLength(1);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
  });
});

describe('W-284 · SB-08 · 多 id 隔离与 delete/dispose 清理', () => {
  it('覆盖 id A 不误删 B 的 GPU 资源；deleteModel(A) 只清 A；重复 delete/missing id 无副作用；dispose 全清', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glb1 = buildQuadGLB(1);
      const glb2 = buildQuadGLB(2);
      const genA1 = mock.trackCreates(() => renderer.setModel('A', glb1));
      const genB1 = mock.trackCreates(() => renderer.setModel('B', glb2));
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 2 + 4);

      const genA2 = mock.trackCreates(() => renderer.setModel('A', glb2));
      expect(genA2).toHaveLength(4);
      expect(genA1.every(id => !mock.isLive(id))).toBe(true);
      expect(genB1.every(id => mock.isLive(id))).toBe(true);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 4 + 4);

      mock.clearDraws();
      renderer.render(makeFrame('A'));
      expect(mock.draws().map(d => d.arrayBuffer)).toEqual([genA2[0], genA2[2]]);
      mock.clearDraws();
      renderer.render(makeFrame('B'));
      expect(mock.draws().map(d => d.arrayBuffer)).toEqual([genB1[0], genB1[2]]);

      renderer.deleteModel('A');
      expect(genA2.every(id => !mock.isLive(id))).toBe(true);
      expect(genB1.every(id => mock.isLive(id))).toBe(true);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 4);
      mock.clearDraws();
      renderer.render(makeFrame('A'));
      expect(mock.draws()).toHaveLength(1);
      mock.clearDraws();
      renderer.render(makeFrame('B'));
      expect(mock.draws().map(d => d.arrayBuffer)).toEqual([genB1[0], genB1[2]]);

      // 重复 deleteModel / 不存在的 id：不抛错、不二次销毁、不影响他人
      const deletesBefore = mock.deletedIds().length;
      renderer.deleteModel('A');
      renderer.deleteModel('missing');
      expect(mock.deletedIds().length).toBe(deletesBefore);
      expect(mock.doubleDeleted()).toEqual([]);
      expect(genB1.every(id => mock.isLive(id))).toBe(true);

      renderer.deleteModel('B');
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
    expect(mock.doubleDeleted()).toEqual([]);
  });
});

describe('W-284 · SB-08 · contextLost 既有分支回归', () => {
  it('丢失时 setModel 只更新 sources/parsed 不建 GPU bundle（渲染仍抛 context lost）；restore 后按最新模型重建', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const glb1 = buildQuadGLB(1);
      const glb2 = buildQuadGLB(2);
      renderer.setModel('hero', glb1);
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 2);

      mock.lose();
      expect(renderer.isContextLost()).toBe(true);
      expect(mock.liveIds().size).toBe(0);

      const createdBefore = mock.createdIds().length;
      renderer.setModel('hero', glb2); // contextLost：不建 GPU bundle
      expect(mock.createdIds().length).toBe(createdBefore);
      expect(renderer.hasModel('hero')).toBe(true);
      expect(() => renderer.render(makeFrame('hero'))).toThrow(/context is lost/);

      mock.restore();
      expect(renderer.isContextLost()).toBe(false);
      // primitives 8 + 恢复时按最新 sources（glb2：2 网格 × 2 buffer）重建 4
      expect(mock.liveIds().size).toBe(PRIMITIVE_BUFFERS + 4);
      mock.clearDraws();
      renderer.render(makeFrame('hero'));
      expect(mock.draws()).toHaveLength(2);
    } finally {
      renderer.dispose();
    }
    expect(mock.liveIds().size).toBe(0);
    expect(mock.doubleDeleted()).toEqual([]);
  });
});
