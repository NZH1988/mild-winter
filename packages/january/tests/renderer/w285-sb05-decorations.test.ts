/**
 * W-285 · 阶段十九 Wave B · SB-05 `decorations` 可见性／半透明分流与排序对齐（纯栈回归）
 *
 * 来源：`voxel-shelter` 真游实测 SB-05（`docs/发行版Q&A.md` §六 / Q11 A2）。
 * 修前症状：`packages/january/src/renderer/index.ts` `render` 中 decorations 分支
 *   `for (const decoration of frame.decorations) this.drawEntity(...)` 直接绘制——
 *   不查 `visible`/`color[3]<=0`、不分流、不排序；同帧 entities 已有
 *   opaque 跳过 + 透明项 `depthMask(false)` 远→近 try/finally。
 * 修法（W-285）：decorations 与 entities 同型同语义对齐（`RenderFrame.decorations?: RenderEntity[]`）：
 *   1) `visible=false` 或 alpha<=0 的 decoration 不产生任何 draw/GL 副作用；
 *   2) alpha>=1 走不透明阶段；`0<alpha<1` 走透明阶段（depthMask(false)、远→近、结束恢复 true）；
 *   3) 半透明 decorations+entities 合并统一按相机距离远→近排序（不得分两批）；
 *   4) colliders 三态语义保持（undefined 画 colliders / 提供不重绘 / [] 皆不画）；
 *   5) depthMask 异常安全（try/finally）。
 *
 * 本文件只用 instrumented/mock WebGL context（不新增依赖、不读外部模型、不新增外部素材），
 * mock 逐 draw 记录 depthMask 区间相位（opaque=true/false）与绑定 buffer id，用于断言分流与排序。
 */

import { describe, expect, it, vi } from 'vitest';
import { WebGL3DRenderer } from '../../src/renderer/index.js';
import type { MinimalCanvas, MinimalWebGLRenderingContext, RenderEntity, RenderFrame } from '../../src/types.js';

// ── instrumented WebGL mock：记录 draw 序列（绑定 primitive buffer id + 当时 depthMask 相位） ───────────────

function createTrackedGL() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const state = { lost: false, depthMaskOn: true };
  const ARRAY_BUFFER = 0x8892;
  const ELEMENT_ARRAY_BUFFER = 0x8893;
  let serial = 0;
  let boundArrayBuffer: number | null = null;
  let boundElementBuffer: number | null = null;
  const createdBufferIds: number[] = [];
  type DrawRecord = { arrayBuffer: number | null; elementBuffer: number | null; count: number; depthMask: boolean };
  const draws: DrawRecord[] = [];
  const depthMaskCalls: boolean[] = [];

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
      const id = ++serial;
      createdBufferIds.push(id);
      return { id };
    }),
    deleteBuffer: vi.fn(),
    bindBuffer: vi.fn((target: number, buffer: { id: number } | null | undefined) => {
      const id = buffer === null || buffer === undefined ? null : buffer.id;
      if (target === ARRAY_BUFFER) boundArrayBuffer = id;
      else if (target === ELEMENT_ARRAY_BUFFER) boundElementBuffer = id;
    }),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(), disableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), vertexAttrib4f: vi.fn(),
    useProgram: vi.fn(), viewport: vi.fn(), clearColor: vi.fn(), clearDepth: vi.fn(), clear: vi.fn(),
    enable: vi.fn(), depthFunc: vi.fn(),
    depthMask: vi.fn((on: boolean) => {
      state.depthMaskOn = on;
      depthMaskCalls.push(on);
    }),
    cullFace: vi.fn(), frontFace: vi.fn(),
    blendFuncSeparate: vi.fn(), activeTexture: vi.fn(), pixelStorei: vi.fn(), texParameteri: vi.fn(),
    texImage2D: vi.fn(), bindTexture: vi.fn(), createTexture: vi.fn(() => ({ id: ++serial })), deleteTexture: vi.fn(),
    uniformMatrix4fv: vi.fn(), uniformMatrix3fv: vi.fn(), uniform4fv: vi.fn(), uniform3f: vi.fn(),
    uniform2fv: vi.fn(), uniform1i: vi.fn(), uniform1f: vi.fn(),
    drawElements: vi.fn((_mode: number, count: number) => {
      draws.push({ arrayBuffer: boundArrayBuffer, elementBuffer: boundElementBuffer, count, depthMask: state.depthMaskOn });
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
    clearDraws: (): void => {
      draws.length = 0;
      depthMaskCalls.length = 0;
    },
    draws: (): DrawRecord[] => draws.slice(),
    depthMaskCalls: (): boolean[] => depthMaskCalls.slice(),
    /** draw 绑定的 ARRAY_BUFFER id → 内置 primitive 名（box/sphere/cylinder/quad），外部模型返回 undefined。
     *  构造期固定创建 4 个 primitive（各 vertex+index 两个 buffer，顺序 box/sphere/cylinder/quad），
     *  据此用「创建序」映射 primitive 名，不依赖绝对 id。 */
    primitiveOf: (draw: DrawRecord): string | undefined => {
      const names = ['box', 'sphere', 'cylinder', 'quad'];
      for (let i = 0; i < names.length; i++) {
        const vertexId = createdBufferIds[i * 2];
        const indexId = createdBufferIds[i * 2 + 1];
        if (draw.arrayBuffer === vertexId && draw.elementBuffer === indexId) return names[i]!;
      }
      return undefined;
    },
    /** 模拟 context 丢失。 */
    lose: (): void => {
      state.lost = true;
      dispatch('webglcontextlost');
    },
    restore: (): void => {
      state.lost = false;
      dispatch('webglcontextrestored');
    },
  };
}

// ── frame / entity 构造 ──────────────────────────────────────────────────────────────────────────────────────

/** 内置 primitive buffer 的 id：按 primitive 名取 draw 里 arrayBuffer。 */
function entityOf(overrides: Partial<RenderEntity> & Pick<RenderEntity, 'id' | 'pos' | 'color'>): RenderEntity {
  return {
    type: 'player',
    yaw: 0,
    pitch: 0,
    scale: { x: 1, y: 1, z: 1 },
    emissive: [0, 0, 0, 0],
    model: 'box',
    visible: true,
    animation: 'idle',
    frame: 0,
    ...overrides,
  };
}

function makeFrame(overrides: Partial<RenderFrame> = {}): RenderFrame {
  return {
    frame: 1,
    time: 0,
    status: 'playing',
    camera: { position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 10, fov: 1, near: 0.1, far: 50 },
    entities: [],
    colliders: [],
    ambientColor: [0.3, 0.3, 0.3, 1],
    fogColor: [0.05, 0.05, 0.1, 0],
    fogNear: 20,
    fogFar: 60,
    events: [],
    ...overrides,
  };
}

describe('W-285 · SB-05 · decorations 可见性与 alpha 跳过（同 entity 口径）', () => {
  it('visible:false / alpha=0 decoration 不产生任何 draw；visible:true alpha=1 正常绘（修前红）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      mock.clearDraws();
      renderer.render(makeFrame({
        decorations: [
          entityOf({ id: 1, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1], visible: false }),
          entityOf({ id: 2, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 0] }),
          entityOf({ id: 3, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1], visible: true }),
        ],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(1);
      expect(mock.primitiveOf(draws[0]!)).toBe('box');
    } finally {
      renderer.dispose();
    }
  });

  it('alpha<=0 entity 与 decoration 行为一致（不绘）；entities 既有语义不变（alpha<=0 跳过）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      mock.clearDraws();
      renderer.render(makeFrame({
        entities: [entityOf({ id: 1, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 0] })],
        decorations: [entityOf({ id: 2, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 0] })],
      }));
      expect(mock.draws()).toHaveLength(0);
    } finally {
      renderer.dispose();
    }
  });
});

describe('W-285 · SB-05 · 透明分流：depthMask(false) 区间绘制并恢复（try/finally）', () => {
  it('alpha0.5 decoration 在 depthMask(false) 区间绘制、结束后恢复 true；不透明项在 depthMask(true) 阶段（修前红）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      mock.clearDraws();
      renderer.render(makeFrame({
        entities: [entityOf({ id: 1, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1] })],
        decorations: [entityOf({ id: 2, pos: { x: 0, y: 0, z: 0 }, color: [0, 1, 0, 0.5] })],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(2);
      // 不透明（entities + opaque decoration）先绘，depthMask=true；透明 decoration 在 depthMask=false 区间
      expect(draws[0]!.depthMask).toBe(true);
      expect(draws[1]!.depthMask).toBe(false);
      expect(mock.depthMaskCalls()).toEqual([false, true]);
    } finally {
      renderer.dispose();
    }
  });

  it('绘制抛错时 depthMask 仍恢复 true（异常安全）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      // 让 drawElements 抛错
      (mock.api.drawElements as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('draw exploded');
      });
      expect(() => renderer.render(makeFrame({
        decorations: [entityOf({ id: 1, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 0.5] })],
      }))).toThrow('draw exploded');
      expect(mock.state.depthMaskOn).toBe(true);
      // 构造期有一次初始 depthMask(true)（既有行为），本次 render 序列为 [false, true]（末两位）
      const calls = mock.depthMaskCalls();
      expect(calls.slice(-2)).toEqual([false, true]);
    } finally {
      (mock.api.drawElements as ReturnType<typeof vi.fn>).mockImplementation(() => {});
      renderer.dispose();
    }
  });
});

describe('W-285 · SB-05 · 半透明 decorations+entities 统一远→近排序', () => {
  it('纯 decorations 透明项按相机距离远→近绘制（修前红）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      // 相机在 z=10：z=6 远于 z=9（距相机 4 < 1? —— z=9 距 1，z=6 距 4，z=2 距 8）
      mock.clearDraws();
      const alpha = 0.5;
      renderer.render(makeFrame({
        decorations: [
          entityOf({ id: 1, pos: { x: 0, y: 0, z: 2 }, color: [1, 0, 0, alpha], model: 'quad' }),
          entityOf({ id: 2, pos: { x: 0, y: 0, z: 6 }, color: [0, 1, 0, alpha], model: 'cylinder' }),
          entityOf({ id: 3, pos: { x: 0, y: 0, z: 9 }, color: [0, 0, 1, alpha], model: 'sphere' }),
        ],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(3);
      // 全部在 depthMask=false 区间
      expect(draws.every(d => d.depthMask === false)).toBe(true);
      // 用不同 primitive 区分各项：远→近 = quad(z=2,距8) → cylinder(z=6,距4) → sphere(z=9,距1)
      const prims = draws.map(d => mock.primitiveOf(d));
      expect(prims).toEqual(['quad', 'cylinder', 'sphere']);
    } finally {
      renderer.dispose();
    }
  });

  it('混合 decorations+entities 透明项按同一距离交错排序（修前分批会红）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      // 用不同 primitive 区分来源：entities 用 'sphere'，decorations 用 'box'
      mock.clearDraws();
      const alpha = 0.5;
      // 相机 z=10，距离由远到近：d1(z=1,距9) → e1(z=3,距7) → d2(z=5,距5) → e2(z=7,距3) → d3(z=9,距1)
      renderer.render(makeFrame({
        entities: [
          entityOf({ id: 11, pos: { x: 0, y: 0, z: 3 }, color: [1, 1, 1, alpha], model: 'sphere' }),
          entityOf({ id: 12, pos: { x: 0, y: 0, z: 7 }, color: [1, 1, 1, alpha], model: 'sphere' }),
        ],
        decorations: [
          entityOf({ id: 21, pos: { x: 0, y: 0, z: 1 }, color: [1, 0, 0, alpha] }),
          entityOf({ id: 22, pos: { x: 0, y: 0, z: 5 }, color: [0, 1, 0, alpha] }),
          entityOf({ id: 23, pos: { x: 0, y: 0, z: 9 }, color: [0, 0, 1, alpha] }),
        ],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(5);
      expect(draws.every(d => d.depthMask === false)).toBe(true);
      const prims = draws.map(d => mock.primitiveOf(d));
      // 远→近：box(z1) sphere(z3) box(z5) sphere(z7) box(z9)
      expect(prims).toEqual(['box', 'sphere', 'box', 'sphere', 'box']);
    } finally {
      renderer.dispose();
    }
  });

  it('不透明→透明先后保持：alpha=1 项（含 decoration）先于透明项、depthMask=true 阶段（回归）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      mock.clearDraws();
      renderer.render(makeFrame({
        entities: [entityOf({ id: 11, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1], model: 'sphere' })],
        decorations: [
          entityOf({ id: 21, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1] }),
          entityOf({ id: 22, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 0.5] }),
        ],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(3);
      expect(draws.slice(0, 2).every(d => d.depthMask === true)).toBe(true);
      expect(draws[2]!.depthMask).toBe(false);
      const prims = draws.map(d => mock.primitiveOf(d));
      expect(new Set(prims.slice(0, 2))).toEqual(new Set(['box', 'sphere']));
      expect(prims[2]).toBe('box');
    } finally {
      renderer.dispose();
    }
  });
});

describe('W-285 · SB-05 · colliders 三态语义与默认外观回归', () => {
  it('decorations 提供时不画 colliders；undefined 画 colliders；[] 两者皆不画（回归）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const collider = { id: 1, kind: 'box' as const, min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } };

      mock.clearDraws();
      renderer.render(makeFrame({ colliders: [collider] }));
      expect(mock.draws()).toHaveLength(1); // undefined → collider box

      mock.clearDraws();
      renderer.render(makeFrame({ colliders: [collider], decorations: [] }));
      expect(mock.draws()).toHaveLength(0); // [] → 皆不画

      mock.clearDraws();
      renderer.render(makeFrame({ colliders: [collider], decorations: [entityOf({ id: 1, pos: { x: 0, y: 0, z: 0 }, color: [1, 1, 1, 1] })] }));
      expect(mock.draws()).toHaveLength(1); // 提供时不重绘 colliders
    } finally {
      renderer.dispose();
    }
  });

  it('默认 visible/alpha=1 decorations 外观路径保持：每项恰好一次 draw、绑定内置 primitive（回归）', () => {
    const mock = createTrackedGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      mock.clearDraws();
      renderer.render(makeFrame({
        decorations: [
          entityOf({ id: 1, pos: { x: 1, y: 0, z: 0 }, color: [1, 1, 1, 1], model: 'quad' }),
          entityOf({ id: 2, pos: { x: 2, y: 0, z: 0 }, color: [1, 1, 1, 1], model: 'cylinder' }),
        ],
      }));
      const draws = mock.draws();
      expect(draws).toHaveLength(2);
      expect(draws.every(d => d.depthMask === true)).toBe(true);
      expect(draws.map(d => mock.primitiveOf(d))).toEqual(['quad', 'cylinder']);
    } finally {
      renderer.dispose();
    }
  });
});
