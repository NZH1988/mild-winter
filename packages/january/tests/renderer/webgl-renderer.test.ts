import { readGlbFixture } from './glb-fixture.js';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WebGL3DRenderer, renderFrameToCanvas } from '../../src/renderer/index.js';
import { directionFrom } from '../../src/renderer/lighting-contract.js';
import type { RenderOptions } from '../../src/renderer/lighting-contract.js';
import type { MinimalCanvas, MinimalTexImageSource, MinimalWebGLRenderingContext, RenderFrame } from '../../src/types.js';

/**
 * W-120：仓内 tsconfig 的 lib 不含 DOM（工单验收 2）。
 * 真实 WebGL 冒烟块（describe.skipIf）在 headless 下永不执行，但类型必须成立 ——
 * 故在测试文件内自备最小浏览器 / WebGL 形状：不新增全局 .d.ts（那等于绕过验收 2），不用 as any。
 */
interface TestRealWebGLContext extends MinimalWebGLRenderingContext {
  readonly VIEWPORT: number;
  readonly CURRENT_PROGRAM: number;
  readonly ARRAY_BUFFER_BINDING: number;
  readonly ELEMENT_ARRAY_BUFFER_BINDING: number;
  readPixels(x: number, y: number, width: number, height: number, format: number, type: number, pixels: ArrayBufferView): void;
  getParameter(pname: number): unknown;
  getExtension(name: string): { loseContext(): void } | null;
}

interface TestCanvas2DContext {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
}

interface TestCanvas {
  width: number;
  height: number;
  getContext(contextId: 'webgl'): TestRealWebGLContext | null;
  getContext(contextId: '2d'): TestCanvas2DContext | null;
}

declare const document: { createElement(tag: 'canvas'): TestCanvas };
declare const HTMLCanvasElement: { new (): TestCanvas };
declare const window: { devicePixelRatio: number };

const hasWebGL = typeof document !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && (() => {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl === null) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
})();

function makeCanvas(): TestCanvas {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  return canvas;
}

function makeFrame(): RenderFrame {
  return {
    frame: 1,
    time: 0,
    status: 'playing',
    camera: {
      position: { x: 3, y: 3, z: 4 },
      target: { x: 0, y: 0.5, z: 0 },
      yaw: 0.64,
      pitch: 0.4,
      distance: 5.8,
      fov: Math.PI / 3,
      near: 0.1,
      far: 100,
    },
    entities: [{
      id: 1,
      type: 'player',
      pos: { x: 0, y: 0.5, z: 0 },
      yaw: 0.3,
      pitch: -0.1,
      scale: { x: 1.2, y: 1.6, z: 1.2 },
      color: [0.1, 0.85, 0.2, 1],
      emissive: [0.02, 0.25, 0.03, 0],
      model: 'sphere',
      visible: true,
      animation: 'idle',
      frame: 0,
      hp: 10,
      maxHp: 10,
    }],
    colliders: [{
      id: 1,
      kind: 'box',
      min: { x: -8, y: -1.5, z: -8 },
      max: { x: 8, y: -0.5, z: 8 },
    }],
    ambientColor: [0.25, 0.3, 0.4, 1],
    fogColor: [0.03, 0.05, 0.09, 0],
    fogNear: 15,
    fogFar: 60,
    events: [],
  };
}

function readPixel(gl: TestRealWebGLContext, x: number, y: number): Uint8Array {
  const pixel = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return pixel;
}

function createMockWebGL() {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const state = { lost: false };
  const uploads: Array<{ target: number; data: Float32Array | Uint16Array | Uint8Array }> = [];
  let serial = 0;
  const api = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    UNSIGNED_SHORT: 0x1403,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    DEPTH_TEST: 0x0b71,
    LEQUAL: 0x0203,
    CULL_FACE: 0x0b44,
    BACK: 0x0405,
    CCW: 0x0901,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ONE: 1,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    NO_ERROR: 0,
    createShader: vi.fn(() => ({ id: ++serial })),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    getShaderInfoLog: vi.fn(() => ''),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({ id: ++serial })),
    attachShader: vi.fn(),
    detachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: vi.fn(() => ''),
    getAttribLocation: vi.fn((_program: unknown, name: string) => name === 'aPosition' ? 0 : name === 'aNormal' ? 1 : name === 'aTexCoord' ? 2 : 3),
    getUniformLocation: vi.fn((_program: unknown, name: string) => ({ id: ++serial, name })),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({ id: ++serial })),
    bindBuffer: vi.fn(),
    bufferData: vi.fn((target: number, data: Float32Array | Uint16Array | Uint8Array) => {
      uploads.push({ target, data });
    }),
    deleteBuffer: vi.fn(),
    createTexture: vi.fn(() => ({ id: ++serial })),
    deleteTexture: vi.fn(),
    bindTexture: vi.fn(),
    activeTexture: vi.fn(),
    pixelStorei: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    useProgram: vi.fn(),
    enable: vi.fn(),
    depthFunc: vi.fn(),
    depthMask: vi.fn(),
    cullFace: vi.fn(),
    frontFace: vi.fn(),
    blendFuncSeparate: vi.fn(),
    clearColor: vi.fn(),
    clearDepth: vi.fn(),
    viewport: vi.fn((_x: number, _y: number, _width: number, _height: number) => undefined),
    clear: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    disableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    vertexAttrib4f: vi.fn(),
    uniformMatrix4fv: vi.fn(),
    uniformMatrix3fv: vi.fn(),
    uniform4fv: vi.fn(),
    uniform3f: vi.fn(),
    uniform2fv: vi.fn(),
    uniform1i: vi.fn(),
    uniform1f: vi.fn(),
    drawElements: vi.fn((_mode: number, _count: number, _type: number, _offset: number) => undefined),
    getError: vi.fn(() => 0),
    isContextLost: vi.fn(() => state.lost),
  };
  const gl = api as unknown as MinimalWebGLRenderingContext;
  const canvasApi = {
    width: 96,
    height: 96,
    clientWidth: 96,
    clientHeight: 96,
    getContext: vi.fn(() => gl),
    addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      let handlers = listeners.get(type);
      if (handlers === undefined) {
        handlers = new Set();
        listeners.set(type, handlers);
      }
      handlers.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    }),
  };
  const canvas = canvasApi as unknown as MinimalCanvas;

  const dispatch = (type: string): ReturnType<typeof vi.fn> => {
    const preventDefault = vi.fn();
    const event = { preventDefault } as unknown as Event;
    for (const listener of listeners.get(type) ?? []) listener(event);
    return preventDefault;
  };

  return {
    canvas,
    canvasApi,
    gl,
    api,
    uploads,
    listeners,
    lose: () => {
      state.lost = true;
      return dispatch('webglcontextlost');
    },
    restore: () => {
      state.lost = false;
      dispatch('webglcontextrestored');
    },
  };
}

function expectOutwardGeometry(vertices: Float32Array, indices: Uint16Array): void {
  const vertexCount = vertices.length / 8;
  expect(Number.isInteger(vertexCount)).toBe(true);
  expect(indices.length % 3).toBe(0);

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * 8;
    expect(Math.abs(vertices[offset]!)).toBeLessThanOrEqual(0.50001);
    expect(Math.abs(vertices[offset + 1]!)).toBeLessThanOrEqual(0.50001);
    expect(Math.abs(vertices[offset + 2]!)).toBeLessThanOrEqual(0.50001);
    const normalLength = Math.hypot(vertices[offset + 3]!, vertices[offset + 4]!, vertices[offset + 5]!);
    expect(normalLength).toBeCloseTo(1, 5);
    expect(vertices[offset + 6]!).toBeGreaterThanOrEqual(0);
    expect(vertices[offset + 6]!).toBeLessThanOrEqual(1);
    expect(vertices[offset + 7]!).toBeGreaterThanOrEqual(0);
    expect(vertices[offset + 7]!).toBeLessThanOrEqual(1);
  }

  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    const a = indices[triangle]! * 8;
    const b = indices[triangle + 1]! * 8;
    const c = indices[triangle + 2]! * 8;
    expect(indices[triangle]!).toBeLessThan(vertexCount);
    expect(indices[triangle + 1]!).toBeLessThan(vertexCount);
    expect(indices[triangle + 2]!).toBeLessThan(vertexCount);
    const ab = [vertices[b]! - vertices[a]!, vertices[b + 1]! - vertices[a + 1]!, vertices[b + 2]! - vertices[a + 2]!];
    const ac = [vertices[c]! - vertices[a]!, vertices[c + 1]! - vertices[a + 1]!, vertices[c + 2]! - vertices[a + 2]!];
    const faceNormal = [
      ab[1]! * ac[2]! - ab[2]! * ac[1]!,
      ab[2]! * ac[0]! - ab[0]! * ac[2]!,
      ab[0]! * ac[1]! - ab[1]! * ac[0]!,
    ];
    expect(Math.hypot(...faceNormal)).toBeGreaterThan(0.000001);
    const averageNormal = [
      vertices[a + 3]! + vertices[b + 3]! + vertices[c + 3]!,
      vertices[a + 4]! + vertices[b + 4]! + vertices[c + 4]!,
      vertices[a + 5]! + vertices[b + 5]! + vertices[c + 5]!,
    ];
    const facing = faceNormal[0]! * averageNormal[0]! + faceNormal[1]! * averageNormal[1]! + faceNormal[2]! * averageNormal[2]!;
    expect(facing).toBeGreaterThan(0);
  }
}

describe('WebGL3DRenderer primitive geometry and resource lifecycle', () => {
  it('uploads deterministic position/normal/UV meshes and draws every selected primitive', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    const shaderSources = mock.api.shaderSource.mock.calls.map(call => String(call[1]));
    expect(shaderSources[0]).toContain('attribute vec2 aTexCoord');
    expect(shaderSources[0]).toContain('varying vec2 vTexCoord');
    expect(shaderSources[1]).toContain('uniform sampler2D uTexture');

    try {
      const vertexUploads = mock.uploads.filter((upload) => upload.target === mock.gl.ARRAY_BUFFER).map((upload) => upload.data as Float32Array);
      const indexUploads = mock.uploads.filter((upload) => upload.target === mock.gl.ELEMENT_ARRAY_BUFFER).map((upload) => upload.data as Uint16Array);
      expect(vertexUploads).toHaveLength(4);
      expect(indexUploads).toHaveLength(4);
      for (let primitive = 0; primitive < 4; primitive++) {
        expectOutwardGeometry(vertexUploads[primitive]!, indexUploads[primitive]!);
        const uvs = Array.from(vertexUploads[primitive]!).filter((_value, index) => index % 8 >= 6)
        expect(new Set(uvs).size).toBeGreaterThanOrEqual(2)
      }
      expect(new Set(indexUploads.map((indices) => indices.length)).size).toBe(4);

      const frame = makeFrame();
      const entity = frame.entities[0]!;
      frame.colliders = [];
      frame.entities = [
        { ...entity, id: 1, model: 'box' },
        { ...entity, id: 2, model: 'sphere' },
        { ...entity, id: 3, model: 'cylinder' },
        { ...entity, id: 4, model: 'quad', billboard: true },
      ];
      renderer.render(frame);

      expect(mock.api.drawElements.mock.calls.map((call) => call[1])).toEqual(indexUploads.map((indices) => indices.length));
      expect(mock.api.getError).toHaveReturnedWith(mock.gl.NO_ERROR);
    } finally {
      renderer.dispose();
    }
  });

  it('uploads articulated model parts, falls back for missing IDs, and restores retained models', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    // W-120＋W-261：默认走仓内可携带 fixture（与旧仓 orbit-hunter 资产逐字节同 sha256），
    // 支持 JANUARY_MODEL_DIR 覆盖，缺资产照旧抛错不静默 skip。
    const bytes = readGlbFixture(
      process.env.JANUARY_MODEL_DIR ?? resolve(process.cwd(), 'packages/january/tests/assets/orbit-hunter-models'),
      'orbit-ranger',
    );
    const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    try {
      renderer.setModel('ranger', source);
      expect(renderer.hasModel('ranger')).toBe(true);
      const initialBuffers = mock.api.createBuffer.mock.calls.length;
      const frame = makeFrame();
      frame.colliders = [];
      frame.entities[0]!.modelId = 'ranger';
      frame.entities[0]!.animationTime = 0.25;
      mock.api.drawElements.mockClear();
      renderer.render(frame);
      expect(mock.api.drawElements.mock.calls.length).toBeGreaterThan(15);
      expect(mock.api.uniformMatrix4fv).toHaveBeenCalled();
      expect(mock.api.getError).toHaveReturnedWith(mock.gl.NO_ERROR);

      frame.entities[0]!.modelId = 'missing';
      mock.api.drawElements.mockClear();
      renderer.render(frame);
      expect(mock.api.drawElements).toHaveBeenCalledOnce();
      frame.entities[0]!.modelId = 'ranger';
      mock.lose();
      mock.restore();
      expect(renderer.hasModel('ranger')).toBe(true);
      expect(mock.api.createBuffer.mock.calls.length).toBe(initialBuffers * 2);
      renderer.deleteModel('ranger');
      expect(renderer.hasModel('ranger')).toBe(false);
    } finally {
      renderer.dispose();
    }
  });

  it('caches/uploads/binds textures, applies UV material uniforms, and falls back for missing IDs', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    const source = { width: 2, height: 2 } as MinimalTexImageSource;
    const uniform = (name: string): { id: number; name: string } => {
      const index = mock.api.getUniformLocation.mock.calls.findIndex(call => call[1] === name)
      return mock.api.getUniformLocation.mock.results[index]!.value
    }

    try {
      renderer.setTexture('hull', source)
      renderer.setTexture('hull', source)
      expect(renderer.hasTexture('hull')).toBe(true)
      expect(mock.api.createTexture).toHaveBeenCalledTimes(2) // white fallback + one cached material
      expect(mock.api.texImage2D).toHaveBeenCalledTimes(3)
      expect(mock.api.texImage2D).toHaveBeenLastCalledWith(mock.gl.TEXTURE_2D, 0, mock.gl.RGBA, mock.gl.RGBA, mock.gl.UNSIGNED_BYTE, source)
      expect(mock.api.pixelStorei).toHaveBeenCalledWith(mock.gl.UNPACK_FLIP_Y_WEBGL, 1)
      const texture = mock.api.createTexture.mock.results[1]!.value
      const white = mock.api.createTexture.mock.results[0]!.value
      const frame = makeFrame()
      frame.colliders = []
      frame.entities[0]!.textureId = 'hull'
      frame.entities[0]!.uvTransform = { offset: [0.25, 0.5], scale: [0.25, 0.25], rotation: 0.3 }
      frame.entities[0]!.material = { alphaTest: 0.02, unlit: true }
      renderer.render(frame)
      expect(mock.api.bindTexture).toHaveBeenLastCalledWith(mock.gl.TEXTURE_2D, texture)
      expect(mock.api.uniform1i).toHaveBeenCalledWith(uniform('uTexture'), 0)
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uUseTexture'), 1)
      expect(mock.api.uniform2fv).toHaveBeenCalledWith(uniform('uUvOffset'), [0.25, 0.5])
      expect(mock.api.uniform2fv).toHaveBeenCalledWith(uniform('uUvScale'), [0.25, 0.25])
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uUvRotation'), 0.3)
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uAlphaTest'), 0.02)
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uUnlit'), 1)
      expect(mock.api.vertexAttribPointer).toHaveBeenCalledWith(2, 2, mock.gl.FLOAT, false, 32, 24)
      expect(mock.api.getError).toHaveReturnedWith(mock.gl.NO_ERROR)

      frame.entities[0]!.textureId = 'not-loaded'
      renderer.render(frame)
      expect(mock.api.bindTexture).toHaveBeenLastCalledWith(mock.gl.TEXTURE_2D, white)
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uUseTexture'), 1)
      frame.decorations = [{ ...frame.entities[0]!, id: 10, model: 'quad', billboard: true }]
      frame.entities = []
      frame.colliders = [makeFrame().colliders[0]!]
      mock.api.drawElements.mockClear()
      renderer.render(frame)
      expect(mock.api.drawElements).toHaveBeenCalledOnce()
      expect(mock.api.uniform1f).toHaveBeenCalledWith(uniform('uBillboard'), 1)
      renderer.deleteTexture('hull')
      expect(renderer.hasTexture('hull')).toBe(false)
      expect(mock.api.deleteTexture).toHaveBeenCalledWith(texture)
    } finally {
      renderer.dispose()
    }
    expect(mock.api.deleteTexture).toHaveBeenCalledTimes(2)
  });

  it('re-uploads retained texture sources after context restoration and deletes restored objects', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas)
    const source = { width: 4, height: 4 } as MinimalTexImageSource
    renderer.setTexture('station', source)
    const firstTexture = mock.api.createTexture.mock.results[1]!.value
    expect(renderer.isContextLost()).toBe(false)
    mock.lose()
    expect(renderer.isContextLost()).toBe(true)
    expect(mock.api.deleteTexture).not.toHaveBeenCalled()
    mock.restore()
    expect(renderer.isContextLost()).toBe(false)
    expect(mock.api.createTexture).toHaveBeenCalledTimes(4)
    expect(mock.api.texImage2D).toHaveBeenLastCalledWith(mock.gl.TEXTURE_2D, 0, mock.gl.RGBA, mock.gl.RGBA, mock.gl.UNSIGNED_BYTE, source)
    expect(renderer.hasTexture('station')).toBe(true)
    const frame = makeFrame()
    frame.colliders = []
    frame.entities[0]!.textureId = 'station'
    renderer.render(frame)
    expect(mock.api.bindTexture).toHaveBeenLastCalledWith(mock.gl.TEXTURE_2D, mock.api.createTexture.mock.results[3]!.value)
    expect(mock.api.deleteTexture).not.toHaveBeenCalledWith(firstTexture)
    expect(mock.api.getError).toHaveReturnedWith(mock.gl.NO_ERROR)
    renderer.dispose()
    expect(renderer.hasTexture('station')).toBe(false)
    expect(mock.api.deleteTexture).toHaveBeenCalledTimes(2)
  })

  it('defers texture uploads/deletions during context loss and reconciles them on restoration', () => {
    const mock = createMockWebGL()
    const renderer = new WebGL3DRenderer(mock.canvas)
    const source = { width: 1, height: 1 } as MinimalTexImageSource
    renderer.setTexture('old', source)
    mock.lose()
    renderer.setTexture('late', source)
    renderer.deleteTexture('old')
    expect(mock.api.texImage2D).toHaveBeenCalledTimes(2)
    mock.restore()
    expect(renderer.hasTexture('old')).toBe(false)
    expect(renderer.hasTexture('late')).toBe(true)
    expect(mock.api.createTexture).toHaveBeenCalledTimes(4) // two initial + restored white + late
    expect(mock.api.texImage2D).toHaveBeenCalledTimes(4)
    renderer.dispose()
    expect(mock.api.deleteTexture).toHaveBeenCalledTimes(2)
  })

  it('prevents context loss, recreates all GL resources on restoration, and preserves viewport settings', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    vi.stubGlobal('window', { devicePixelRatio: 2 });

    try {
      renderer.resize(12, 8);
      renderer.render(makeFrame());
      const initialProgram = mock.api.createProgram.mock.results[0]!.value;
      expect(mock.canvas.width).toBe(24);
      expect(mock.canvas.height).toBe(16);

      const preventDefault = mock.lose();
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(() => renderer.render(makeFrame())).toThrow(/context is lost/);
      expect(() => renderer.resize(20, 10)).toThrow(/context is lost/);
      expect(mock.canvas.width).toBe(24);
      expect(mock.canvas.height).toBe(16);

      mock.restore();
      expect(mock.api.createProgram).toHaveBeenCalledTimes(2);
      expect(mock.api.createProgram.mock.results[1]!.value).not.toBe(initialProgram);
      expect(mock.api.createShader).toHaveBeenCalledTimes(4);
      expect(mock.api.compileShader).toHaveBeenCalledTimes(4);
      expect(mock.api.linkProgram).toHaveBeenCalledTimes(2);
      // W-211：每个 program 新增 4 个 rig uniform（uRigEnabled/uRigAmbient/uRigDirection/uRigColor），原 20×2=40 → 24×2=48。
      // W-250（B7）：再新增 3 个半球 uniform（uHemiEnabled/uHemiSky/uHemiGround），24×2=48 → 27×2=54。
      expect(mock.api.getUniformLocation).toHaveBeenCalledTimes(54);
      expect(mock.api.createBuffer).toHaveBeenCalledTimes(16);
      expect(mock.api.bufferData).toHaveBeenCalledTimes(16);
      expect(mock.api.createTexture).toHaveBeenCalledTimes(2);
      expect(mock.api.texImage2D).toHaveBeenCalledTimes(2);
      expect(mock.api.viewport).toHaveBeenLastCalledWith(0, 0, 24, 16);
      expect(mock.api.enable).toHaveBeenCalledTimes(6);
      expect(mock.canvas.width).toBe(24);
      expect(mock.canvas.height).toBe(16);
      expect(() => renderer.render(makeFrame())).not.toThrow();

      renderer.dispose();
      renderer.dispose();
      expect(mock.api.deleteProgram).toHaveBeenCalledOnce();
      expect(mock.api.deleteShader).toHaveBeenCalledTimes(2);
      expect(mock.api.deleteBuffer).toHaveBeenCalledTimes(8);
      expect(mock.api.deleteTexture).toHaveBeenCalledOnce();
      expect(mock.canvasApi.removeEventListener).toHaveBeenCalledTimes(2);
      const afterDisposeLoss = mock.lose();
      mock.restore();
      expect(afterDisposeLoss).not.toHaveBeenCalled();
      expect(mock.api.createProgram).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      renderer.dispose();
    }
  });

  it('drops invalid resources without GL deletion when disposed during context loss', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);

    mock.lose();
    renderer.dispose();
    mock.restore();

    expect(mock.api.deleteProgram).not.toHaveBeenCalled();
    expect(mock.api.deleteShader).not.toHaveBeenCalled();
    expect(mock.api.deleteBuffer).not.toHaveBeenCalled();
    expect(mock.api.createProgram).toHaveBeenCalledOnce();
    expect(mock.canvasApi.removeEventListener).toHaveBeenCalledTimes(2);
  });

  it('reports restoration compilation failures instead of retaining invalid resources', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    mock.lose();
    mock.api.getShaderParameter.mockReturnValue(false);
    mock.api.getShaderInfoLog.mockReturnValue('simulated restore compile failure');

    mock.restore();

    expect(() => renderer.render(makeFrame())).toThrow(/could not restore/);
    expect(mock.api.createProgram).toHaveBeenCalledOnce();
    expect(mock.api.deleteShader).toHaveBeenCalledOnce();
    expect(() => renderer.dispose()).not.toThrow();
  });
});

describe.skipIf(!hasWebGL)('WebGL3DRenderer with a real WebGL 1 context', () => {
  it('samples an uploaded texture while untextured entities retain solid-color lighting', () => {
    const canvas = makeCanvas();
    const renderer = new WebGL3DRenderer(canvas as unknown as MinimalCanvas);
    const gl = canvas.getContext('webgl')!;
    const source = document.createElement('canvas');
    source.width = source.height = 2;
    const context = source.getContext('2d')!;
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 2, 2);
    const frame = makeFrame();
    try {
      renderer.setTexture('red', source);
      frame.entities[0]!.color = [1, 1, 1, 1];
      frame.entities[0]!.emissive = [0, 0, 0, 0];
      frame.entities[0]!.textureId = 'red';
      renderer.render(frame);
      const textured = readPixel(gl, 48, 48);
      expect(textured[0]).toBeGreaterThan(100);
      expect(textured[0]).toBeGreaterThan(textured[1]! * 2);
      delete frame.entities[0]!.textureId;
      frame.entities[0]!.color = [0.1, 0.85, 0.2, 1];
      renderer.render(frame);
      const solid = readPixel(gl, 48, 48);
      expect(solid[1]).toBeGreaterThan(solid[0]!);
      expect(solid[1]).toBeGreaterThan(solid[2]!);

      frame.entities[0]!.textureId = 'not-loaded';
      frame.entities[0]!.color = [1, 1, 1, 1];
      frame.entities[0]!.emissive = [0, 0, 0, 0];
      renderer.render(frame);
      const fallback = readPixel(gl, 48, 48);
      expect(fallback[0]).toBeGreaterThan(100);
      expect(fallback[1]).toBeGreaterThan(100);
      expect(fallback[2]).toBeGreaterThan(100);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      renderer.dispose();
    }
  })

  it('draws lit entity and collider boxes over a transparent fog-colored clear', () => {
    const canvas = makeCanvas();
    const renderer = new WebGL3DRenderer(canvas as unknown as MinimalCanvas);
    const gl = canvas.getContext('webgl')!;
    const frame = makeFrame();

    try {
      renderer.render(frame);
      const background = readPixel(gl, 0, 95);
      const entity = readPixel(gl, 48, 48);
      expect(background[3]).toBe(0);
      expect(entity[3]).toBe(255);
      expect(entity[1]).toBeGreaterThan(entity[0]!);
      expect(entity[1]).toBeGreaterThan(entity[2]!);

      frame.entities = [];
      renderer.render(frame);
      const collider = readPixel(gl, 48, 20);
      expect(collider[3]).toBeGreaterThan(0);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      renderer.dispose();
    }
  });

  it('caps resize pixel ratio at two and updates the viewport', () => {
    const canvas = makeCanvas();
    const renderer = new WebGL3DRenderer(canvas as unknown as MinimalCanvas);
    const gl = canvas.getContext('webgl')!;
    const pixelRatio = vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(3);

    try {
      renderer.resize(12, 8);
      expect(canvas.width).toBe(24);
      expect(canvas.height).toBe(16);
      expect(Array.from(gl.getParameter(gl.VIEWPORT) as number[])).toEqual([0, 0, 24, 16]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      pixelRatio.mockRestore();
      renderer.dispose();
    }
  });

  it('releases GL resources and rejects use after disposal', () => {
    const canvas = makeCanvas();
    const renderer = new WebGL3DRenderer(canvas as unknown as MinimalCanvas);
    const gl = canvas.getContext('webgl')!;

    renderer.render(makeFrame());
    renderer.dispose();
    renderer.dispose();

    expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBeNull();
    expect(gl.getParameter(gl.ARRAY_BUFFER_BINDING)).toBeNull();
    expect(gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING)).toBeNull();
    expect(() => renderer.render(makeFrame())).toThrow(/disposed/);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it('renders through the canvas convenience function and releases its program', () => {
    const canvas = makeCanvas();
    const gl = canvas.getContext('webgl')!;

    renderFrameToCanvas(makeFrame(), canvas as unknown as MinimalCanvas);

    expect(readPixel(gl, 48, 48)[3]).toBe(255);
    expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBeNull();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});

function rigUniform3(mock: ReturnType<typeof createMockWebGL>, name: string): [number, number, number] | undefined {
  const calls = mock.api.uniform3f.mock.calls.filter(call => {
    const location = call[0] as { name?: string } | null;
    return location?.name === name;
  });
  const last = calls.at(-1);
  return last === undefined ? undefined : [last[1] as number, last[2] as number, last[3] as number];
}

function rigUniform1(mock: ReturnType<typeof createMockWebGL>, name: string): number | undefined {
  const calls = mock.api.uniform1f.mock.calls.filter(call => {
    const location = call[0] as { name?: string } | null;
    return location?.name === name;
  });
  const last = calls.at(-1);
  return last === undefined ? undefined : last[1] as number;
}

describe('W-211 · January 3D 接光（RenderOptions.lighting 真实进 WebGL1 路径）', () => {
  it('fragment shader 使用 W-210 冻结 uniform 名与 q 公式；unlit/emissive/fog 顺序不变', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const shaderSources = mock.api.shaderSource.mock.calls.map(call => String(call[1]));
      const fragment = shaderSources[1]!;
      expect(fragment).toContain('uniform float uRigEnabled;');
      expect(fragment).toContain('uniform vec3 uRigAmbient;');
      expect(fragment).toContain('uniform vec3 uRigDirection;');
      expect(fragment).toContain('uniform vec3 uRigColor;');
      expect(fragment).toContain('if (uRigEnabled > 0.5) {');
      expect(fragment).toContain('float rigDiffuse = max(dot(normalize(vNormal), normalize(uRigDirection)), 0.0);');
      expect(fragment).toContain('vec3 rigFactor = min(vec3(1.0), uRigAmbient + uRigColor * rigDiffuse);');
      expect(fragment).toContain('rigFactor = mix(rigFactor, vec3(1.0), uUnlit);');
      expect(fragment).toContain('color *= rigFactor;');
      expect(fragment).toContain('color += uEmissive.rgb;');
      // fog 必须在 rig/emissive 之后（保留旧行顺序）
      expect(fragment.indexOf('color += uEmissive.rgb;')).toBeLessThan(fragment.indexOf('float viewDistance'));

      const names = mock.api.getUniformLocation.mock.calls.map(call => String(call[1]));
      expect(names).toEqual(expect.arrayContaining(['uRigEnabled', 'uRigAmbient', 'uRigDirection', 'uRigColor']));
    } finally {
      renderer.dispose();
    }
  });

  it('无光/中性/带光统一走 prepareLighting3D；每次 render 重设 rig uniform 不残留', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const frame = makeFrame();
      renderer.render(frame);
      expect(rigUniform1(mock, 'uRigEnabled')).toBe(0);
      expect(rigUniform3(mock, 'uRigAmbient')).toEqual([1, 1, 1]);
      expect(rigUniform3(mock, 'uRigDirection')).toEqual([0, 0, 1]);
      expect(rigUniform3(mock, 'uRigColor')).toEqual([0, 0, 0]);

      renderer.render(frame, { lighting: null });
      expect(rigUniform1(mock, 'uRigEnabled')).toBe(0);

      renderer.render(frame, { lighting: {} });
      expect(rigUniform1(mock, 'uRigEnabled')).toBe(1);
      expect(rigUniform3(mock, 'uRigAmbient')).toEqual([1, 1, 1]);
      expect(rigUniform3(mock, 'uRigColor')).toEqual([0, 0, 0]);

      const direction = directionFrom(1, 1, 2);
      renderer.render(frame, {
        lighting: {
          ambient: [0.5, 0.55, 0.65],
          directional: { direction, color: [1, 0.95, 0.8], intensity: 0.8 },
        },
      });
      expect(rigUniform1(mock, 'uRigEnabled')).toBe(1);
      expect(rigUniform3(mock, 'uRigAmbient')).toEqual([0.5, 0.55, 0.65]);
      const directionUniform = rigUniform3(mock, 'uRigDirection')!;
      expect(directionUniform).toHaveLength(3);
      for (let index = 0; index < 3; index++) {
        expect(directionUniform[index]!).toBeCloseTo(direction[index]!, 6);
      }
      const colorUniform = rigUniform3(mock, 'uRigColor')!;
      expect(colorUniform[0]!).toBeCloseTo(0.8, 6);
      expect(colorUniform[1]!).toBeCloseTo(0.76, 6);
      expect(colorUniform[2]!).toBeCloseTo(0.64, 6);

      // 下一次不带 options 必须回到无光（不能残留上一帧灯光）
      renderer.render(frame);
      expect(rigUniform1(mock, 'uRigEnabled')).toBe(0);
      expect(rigUniform3(mock, 'uRigColor')).toEqual([0, 0, 0]);
    } finally {
      renderer.dispose();
    }
  });

  it('坏 lighting 失败关闭：在 viewport/clear/任何 uniform/draw 之前抛出冻结原文', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const frame = makeFrame();
      mock.api.viewport.mockClear();
      mock.api.clearColor.mockClear();
      mock.api.clear.mockClear();
      mock.api.uniform1f.mockClear();
      mock.api.uniform3f.mockClear();
      mock.api.drawElements.mockClear();

      let caught: unknown;
      try {
        renderer.render(frame, { lighting: { ambient: [1, 2, 0] } } as unknown as RenderOptions);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RangeError);
      expect((caught as Error).message).toBe('LightRig：ambient[1] 必须在 0..1，收到 2');
      expect(mock.api.viewport).not.toHaveBeenCalled();
      expect(mock.api.clearColor).not.toHaveBeenCalled();
      expect(mock.api.clear).not.toHaveBeenCalled();
      expect(mock.api.uniform1f).not.toHaveBeenCalled();
      expect(mock.api.uniform3f).not.toHaveBeenCalled();
      expect(mock.api.drawElements).not.toHaveBeenCalled();

      let typeCaught: unknown;
      try {
        renderer.render(frame, { lighting: { ambient: null } } as unknown as RenderOptions);
      } catch (error) {
        typeCaught = error;
      }
      expect(typeCaught).toBeInstanceOf(TypeError);
      expect((typeCaught as Error).message).toBe('LightRig：ambient 必须是长度 3 的数组，收到 null');
      expect(mock.api.clear).not.toHaveBeenCalled();
      expect(mock.api.drawElements).not.toHaveBeenCalled();
    } finally {
      renderer.dispose();
    }
  });

  it('renderFrameToCanvas 第三参 options 透传 lighting 并释放 program', () => {
    const mock = createMockWebGL();
    mock.api.uniform1f.mockClear();
    mock.api.uniform3f.mockClear();
    renderFrameToCanvas(makeFrame(), mock.canvas, {
      lighting: { ambient: [0.25, 0.5, 0.75] },
    });
    expect(rigUniform1(mock, 'uRigEnabled')).toBe(1);
    expect(rigUniform3(mock, 'uRigAmbient')).toEqual([0.25, 0.5, 0.75]);
    expect(rigUniform3(mock, 'uRigDirection')).toEqual([0, 0, 1]);
    expect(rigUniform3(mock, 'uRigColor')).toEqual([0, 0, 0]);
    expect(mock.api.deleteProgram).toHaveBeenCalled();

    mock.api.uniform1f.mockClear();
    renderFrameToCanvas(makeFrame(), mock.canvas);
    expect(rigUniform1(mock, 'uRigEnabled')).toBe(0);
  });
});
