/**
 * January Provider 模板 · 渲染挂载测试（W-287 · SB-04）
 *
 * 用最小 WebGL mock（零新依赖、不读外部模型/素材）验证「渲染接线能跑」：
 *   - `createRenderContext` 在给定 canvas 上建起 `WebGL3DRenderer`（GL 资源创建完成）；
 *   - `drawFrame` 把引擎当前状态画成一帧（有 drawElements 调用，且两帧次数一致＝每帧都在画同一局面）；
 *   - `dispose()` 释放 GPU 资源后，再画会抛错（不是静默成功）。
 * 像素级外观不在这里断言（那属引擎渲染器的测试）；这里只证明接线没断。
 */

import { describe, expect, it } from 'vitest';
import type { MinimalCanvas, MinimalWebGLRenderingContext } from '@mildwinter/january';
import { createPlaceholderEngine } from '../../src/placeholder-scene.js';
import { createRenderContext, drawFrame } from '../../src/render-mount.js';

/** 最小 WebGL1 mock：只覆盖 January 渲染器用到的常量/方法，记录 drawElements 与 deleteBuffer 次数。 */
function createMinimalWebGl() {
  let serial = 0;
  let drawCount = 0;
  let deleteCount = 0;
  const gl = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, FLOAT: 0x1406,
    TRIANGLES: 0x0004, UNSIGNED_SHORT: 0x1403, TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0, RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401, UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601, CLAMP_TO_EDGE: 0x812f, DEPTH_TEST: 0x0b71, LEQUAL: 0x0203, CULL_FACE: 0x0b44,
    BACK: 0x0405, CCW: 0x0901, BLEND: 0x0be2, SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, ONE: 1,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, NO_ERROR: 0,
    createShader: () => ({ id: ++serial }),
    deleteShader: () => undefined,
    shaderSource: () => undefined,
    compileShader: () => undefined,
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    createProgram: () => ({ id: ++serial }),
    deleteProgram: () => undefined,
    attachShader: () => undefined,
    detachShader: () => undefined,
    linkProgram: () => undefined,
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => undefined,
    getAttribLocation: (_program: unknown, name: string) => (
      name === 'aPosition' ? 0 : name === 'aNormal' ? 1 : name === 'aTexCoord' ? 2 : 3
    ),
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    uniform1f: () => undefined,
    uniform1i: () => undefined,
    uniform2fv: () => undefined,
    uniform3f: () => undefined,
    uniform4fv: () => undefined,
    uniformMatrix3fv: () => undefined,
    uniformMatrix4fv: () => undefined,
    createBuffer: () => ({ id: ++serial }),
    deleteBuffer: () => { deleteCount += 1; },
    bindBuffer: () => undefined,
    bufferData: () => undefined,
    enableVertexAttribArray: () => undefined,
    disableVertexAttribArray: () => undefined,
    vertexAttribPointer: () => undefined,
    vertexAttrib4f: () => undefined,
    drawElements: () => { drawCount += 1; },
    createTexture: () => ({ id: ++serial }),
    deleteTexture: () => { deleteCount += 1; },
    bindTexture: () => undefined,
    texParameteri: () => undefined,
    texImage2D: () => undefined,
    activeTexture: () => undefined,
    pixelStorei: () => undefined,
    viewport: () => undefined,
    clearColor: () => undefined,
    clearDepth: () => undefined,
    clear: () => undefined,
    enable: () => undefined,
    depthFunc: () => undefined,
    depthMask: () => undefined,
    cullFace: () => undefined,
    frontFace: () => undefined,
    blendFuncSeparate: () => undefined,
    getError: () => 0,
    isContextLost: () => false,
  };
  const canvas = {
    width: 96,
    height: 96,
    clientWidth: 96,
    clientHeight: 96,
    getContext: () => gl,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  } as unknown as MinimalCanvas;
  return {
    canvas,
    gl: gl as unknown as MinimalWebGLRenderingContext,
    drawCount: () => drawCount,
    deleteCount: () => deleteCount,
  };
}

describe('January Provider 模板 · 渲染挂载接线', () => {
  it('createRenderContext + drawFrame 每帧有真实 drawElements 调用', () => {
    const mock = createMinimalWebGl();
    const context = createRenderContext({ canvas: mock.canvas });
    const engine = createPlaceholderEngine(1);
    expect(mock.drawCount()).toBe(0);

    drawFrame(context, engine);
    const firstFrame = mock.drawCount();
    expect(firstFrame).toBeGreaterThan(0);

    drawFrame(context, engine);
    expect(mock.drawCount()).toBe(firstFrame * 2);
  });

  it('dispose 释放渲染器后 drawFrame 抛错，且 dispose 可重复调用', () => {
    const mock = createMinimalWebGl();
    const context = createRenderContext({ canvas: mock.canvas });
    const engine = createPlaceholderEngine(1);
    drawFrame(context, engine);
    expect(mock.deleteCount()).toBe(0);

    context.dispose();
    expect(mock.deleteCount()).toBeGreaterThan(0);
    expect(() => drawFrame(context, engine)).toThrow();
    expect(() => context.dispose()).not.toThrow();
  });
});
