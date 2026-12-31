import { describe, expect, it, vi } from 'vitest';
import { WebGL3DRenderer } from '../../src/renderer/index.js';
import {
  JANUARY_3D_HEMISPHERE_UNIFORMS,
  evaluateRigFactor,
  prepareLighting3D,
} from '../../src/renderer/lighting-contract.js';
import type { MinimalCanvas, MinimalWebGLRenderingContext, RenderFrame } from '../../src/types.js';

/**
 * W-250 · B7 可选半球环境光专项测试。
 *
 * 两条硬要求被这里钉死：
 * 1. **默认不启用 ＝ 与加入本能力之前逐字段/逐 uniform 相同**（旧锚不动的代码侧保证）；
 * 2. 启用时**纯表现**：只改 `PreparedLighting3D.hemisphere` 与 q，不碰 state/snapshot/replay。
 */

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
    colliders: [{ id: 1, kind: 'box', min: { x: -8, y: -1.5, z: -8 }, max: { x: 8, y: -0.5, z: 8 } }],
    ambientColor: [0.25, 0.3, 0.4, 1],
    fogColor: [0.03, 0.05, 0.09, 0],
    fogNear: 15,
    fogFar: 60,
    events: [],
  };
}

function createMockWebGL() {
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
    getAttribLocation: vi.fn((_p: unknown, name: string) => (name === 'aPosition' ? 0 : name === 'aNormal' ? 1 : name === 'aTexCoord' ? 2 : 3)),
    getUniformLocation: vi.fn((_p: unknown, name: string) => ({ id: ++serial, name })),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({ id: ++serial })),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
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
    viewport: vi.fn(),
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
    drawElements: vi.fn(),
    getError: vi.fn(() => 0),
    isContextLost: vi.fn(() => false),
  };
  const gl = api as unknown as MinimalWebGLRenderingContext;
  const canvasApi = {
    width: 96,
    height: 96,
    clientWidth: 96,
    clientHeight: 96,
    getContext: vi.fn(() => gl),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  return { canvas: canvasApi as unknown as MinimalCanvas, api };
}

/** 取某个 uniform 名最后写入的 3 分量值（uniform3f）。 */
function lastUniform3(mock: ReturnType<typeof createMockWebGL>, name: string): number[] | null {
  const locations = mock.api.getUniformLocation.mock.calls
    .map((call, index) => ({ name: String(call[1]), value: mock.api.getUniformLocation.mock.results[index]!.value }))
    .filter((entry) => entry.name === name);
  if (locations.length === 0) return null;
  const location = locations[locations.length - 1]!.value;
  const calls = mock.api.uniform3f.mock.calls.filter((call) => call[0] === location);
  if (calls.length === 0) return null;
  const last = calls[calls.length - 1]!;
  return [last[1] as number, last[2] as number, last[3] as number];
}

/** 取某个 uniform 名最后写入的 1 分量值（uniform1f）。 */
function lastUniform1(mock: ReturnType<typeof createMockWebGL>, name: string): number | null {
  const locations = mock.api.getUniformLocation.mock.calls
    .map((call, index) => ({ name: String(call[1]), value: mock.api.getUniformLocation.mock.results[index]!.value }))
    .filter((entry) => entry.name === name);
  if (locations.length === 0) return null;
  const location = locations[locations.length - 1]!.value;
  const calls = mock.api.uniform1f.mock.calls.filter((call) => call[0] === location);
  if (calls.length === 0) return null;
  return calls[calls.length - 1]![1] as number;
}

describe('W-250 B7 · 半球环境光 · 契约层', () => {
  it('未启用（缺省 / null）时输出对象不出现 hemisphere 键（与 W-210 冻结输出逐字段一致）', () => {
    expect(prepareLighting3D({})).toEqual({ ambient: [1, 1, 1], directional: null });
    expect(prepareLighting3D({ hemisphere: null })).toEqual({ ambient: [1, 1, 1], directional: null });
    expect('hemisphere' in (prepareLighting3D({}) as object)).toBe(false);
    expect('hemisphere' in (prepareLighting3D({ hemisphere: null }) as object)).toBe(false);
  });

  it('{} 缺省：sky 白、ground 黑、intensity 1', () => {
    const prepared = prepareLighting3D({ hemisphere: {} })!;
    expect(prepared.hemisphere).toEqual({ sky: [1, 1, 1], ground: [0, 0, 0] });
  });

  it('intensity 乘进 sky/ground（与方向光 color×intensity 同口径）', () => {
    const prepared = prepareLighting3D({
      hemisphere: { sky: [0.8, 0.6, 0.4], ground: [0.2, 0.1, 0], intensity: 0.5 },
    })!;
    expect(prepared.hemisphere!.sky[0]).toBeCloseTo(0.4, 12);
    expect(prepared.hemisphere!.ground[0]).toBeCloseTo(0.1, 12);
    expect(prepared.hemisphere!.sky[2]).toBeCloseTo(0.2, 12);
  });

  it('intensity=0 与不启用数学等价（q 完全一致）', () => {
    const base = { ambient: [0.2, 0.2, 0.2] as const, directional: { direction: [0, 1, 0] as const, color: [0.3, 0.3, 0.3] as const } };
    const without = prepareLighting3D(base)!;
    const zeroed = prepareLighting3D({
      ...base,
      hemisphere: { sky: [1, 1, 1], ground: [1, 1, 1], intensity: 0 },
    })!;
    for (const normal of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0.3, 0.5, -0.8]] as const) {
      expect(evaluateRigFactor(normal, zeroed)).toEqual(evaluateRigFactor(normal, without));
    }
  });

  it('参考数学：朝上取天顶、朝下取地面、水平居中（手算对照）', () => {
    const prepared = prepareLighting3D({
      ambient: [0.2, 0.2, 0.2],
      hemisphere: { sky: [1, 1, 1], ground: [0, 0, 0], intensity: 0.5 },
    })!;
    // 朝上：hemiMix=1 → hemi=0.5 → q=0.2+0.5=0.7
    expect(evaluateRigFactor([0, 1, 0], prepared)[0]).toBeCloseTo(0.7, 12);
    // 朝下：hemiMix=0 → hemi=0 → q=0.2
    expect(evaluateRigFactor([0, -1, 0], prepared)[0]).toBeCloseTo(0.2, 12);
    // 水平：hemiMix=0.5 → hemi=0.25 → q=0.45
    expect(evaluateRigFactor([1, 0, 0], prepared)[0]).toBeCloseTo(0.45, 12);
  });

  it('参考数学：ambient 满白时仍被 min(1) 钳制（不越过 1）', () => {
    const prepared = prepareLighting3D({ hemisphere: { sky: [1, 1, 1], ground: [0, 0, 0] } })!;
    expect(evaluateRigFactor([0, 1, 0], prepared)).toEqual([1, 1, 1]);
  });

  it('unlit 时半球不生效（q 恒 1）', () => {
    const prepared = prepareLighting3D({ ambient: [0.1, 0.1, 0.1], hemisphere: { sky: [1, 0, 0] } })!;
    expect(evaluateRigFactor([0, 1, 0], prepared, true)).toEqual([1, 1, 1]);
  });

  it('造红：半球字段非法 → TypeError / RangeError 且原文可辨', () => {
    expect(() => prepareLighting3D({ hemisphere: [] })).toThrow(TypeError);
    expect(() => prepareLighting3D({ hemisphere: [] })).toThrow(/hemisphere 必须是 HemisphereLight 对象或 null/);
    expect(() => prepareLighting3D({ hemisphere: { zenith: [1, 1, 1] } })).toThrow(/hemisphere\.zenith 不是契约字段/);
    expect(() => prepareLighting3D({ hemisphere: { sky: null } })).toThrow(/hemisphere\.sky 必须是长度 3 的数组/);
    expect(() => prepareLighting3D({ hemisphere: { sky: [1, 2, 1] } })).toThrow(/hemisphere\.sky\[1\] 必须在 0\.\.1/);
    expect(() => prepareLighting3D({ hemisphere: { ground: [0, 0, -1] } })).toThrow(/hemisphere\.ground\[2\] 必须在 0\.\.1/);
    expect(() => prepareLighting3D({ hemisphere: { intensity: 3 } })).toThrow(/hemisphere\.intensity 必须在 0\.\.2/);
    expect(() => prepareLighting3D({ hemisphere: { intensity: Number.NaN } })).toThrow(/hemisphere\.intensity 必须是有限数/);
  });
});

describe('W-250 B7 · 半球环境光 · 渲染器 uniform', () => {
  it('GLSL 含半球分支，且默认由 uHemiEnabled 关掉（不进分支）', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      const source = mock.api.shaderSource.mock.calls.map((call) => String(call[1])).join('\n');
      expect(source).toContain('uniform float uHemiEnabled;');
      expect(source).toContain('uniform vec3 uHemiSky;');
      expect(source).toContain('uniform vec3 uHemiGround;');
      expect(source).toContain('if (uHemiEnabled > 0.5) {');
      expect(source).toContain('mix(uHemiGround, uHemiSky, hemiMix)');
      // W-211 冻结的 rigFactor 行原文不得被改动
      expect(source).toContain('vec3 rigFactor = min(vec3(1.0), uRigAmbient + uRigColor * rigDiffuse);');
    } finally {
      renderer.dispose();
    }
  });

  it('默认（不传 lighting / lighting:null / {}）→ uHemiEnabled=0 且 sky/ground 归零', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      for (const options of [undefined, { lighting: null }, { lighting: {} }]) {
        mock.api.uniform1f.mockClear();
        mock.api.uniform3f.mockClear();
        renderer.render(makeFrame(), options as never);
        expect(lastUniform1(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.enabled)).toBe(0);
        expect(lastUniform3(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.sky)).toEqual([0, 0, 0]);
        expect(lastUniform3(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.ground)).toEqual([0, 0, 0]);
      }
    } finally {
      renderer.dispose();
    }
  });

  it('启用时写入 sky/ground（已乘 intensity），enabled=1', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.render(makeFrame(), {
        lighting: {
          ambient: [0.3, 0.3, 0.3],
          hemisphere: { sky: [0.9, 0.8, 0.7], ground: [0.1, 0.05, 0], intensity: 0.5 },
        },
      });
      expect(lastUniform1(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.enabled)).toBe(1);
      const sky = lastUniform3(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.sky)!;
      const ground = lastUniform3(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.ground)!;
      expect(sky[0]).toBeCloseTo(0.45, 6);
      expect(sky[2]).toBeCloseTo(0.35, 6);
      expect(ground[0]).toBeCloseTo(0.05, 6);
      expect(ground[2]).toBeCloseTo(0, 6);
    } finally {
      renderer.dispose();
    }
  });

  it('不残留：上一帧启用、下一帧无灯 → 回到 enabled=0 与全零', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.render(makeFrame(), { lighting: { hemisphere: { sky: [1, 1, 1], intensity: 1 } } });
      expect(lastUniform1(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.enabled)).toBe(1);
      renderer.render(makeFrame());
      expect(lastUniform1(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.enabled)).toBe(0);
      expect(lastUniform3(mock, JANUARY_3D_HEMISPHERE_UNIFORMS.sky)).toEqual([0, 0, 0]);
    } finally {
      renderer.dispose();
    }
  });

  it('半球不改变既有四个 rig uniform 的取值口径', () => {
    const mock = createMockWebGL();
    const renderer = new WebGL3DRenderer(mock.canvas);
    try {
      renderer.render(makeFrame(), {
        lighting: { ambient: [0.4, 0.4, 0.4], hemisphere: { sky: [1, 1, 1] } },
      });
      expect(lastUniform1(mock, 'uRigEnabled')).toBe(1);
      expect(lastUniform3(mock, 'uRigAmbient')).toEqual([0.4, 0.4, 0.4]);
      expect(lastUniform3(mock, 'uRigColor')).toEqual([0, 0, 0]);
    } finally {
      renderer.dispose();
    }
  });
});
