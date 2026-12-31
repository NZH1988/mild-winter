import { composeMat4, lookAtMat4, normalMat3FromMat4, perspectiveMat4 } from '../math3d.js';
import { JANUARY_3D_HEMISPHERE_UNIFORMS, JANUARY_3D_RIG_UNIFORMS, prepareLighting3D } from './lighting-contract.js';
import type { PreparedLighting3D, RenderOptions } from './lighting-contract.js';
import { parseGLB, sampleCharacterModel } from './model.js';
import type { CharacterModel, ModelNode } from './model.js';
import { norm3, vec3 } from '../types.js';
import type { Collider, GameState, Mat4, MinimalCanvas, MinimalImageElement, MinimalTexImageSource, MinimalWebGLBuffer, MinimalWebGLContextEvent, MinimalWebGLProgram, MinimalWebGLRenderingContext, MinimalWebGLShader, MinimalWebGLTexture, MinimalWebGLUniformLocation, RGB, RenderEntity, RenderFrame, UVTransform, Vec3 } from '../types.js';
import { loadImageElement } from '@mildwinter/shared/minimal-dom';

/**
 * headless 下的最小浏览器全局声明（W-120）。
 * 运行期取浏览器全局（浏览器里行为与旧仓完全一致）；
 * headless 下 window 不存在 —— 渲染器本就是浏览器专属路径，ReferenceError 是诚实失败。
 * （W-177：Image 构造已换调 shared/minimal-dom 工厂，本文件不再直接 new Image()。）
 */
declare const window: { readonly devicePixelRatio: number };

const copyVec3 = (value: Vec3): Vec3 => ({ x: value.x, y: value.y, z: value.z });
const copyRGB = (value: RGB): RGB => [value[0]!, value[1]!, value[2]!, value[3]!];

const copyCollider = (collider: Collider): Collider => {
  const copy: Collider = {
    id: collider.id,
    kind: collider.kind,
    min: copyVec3(collider.min),
    max: copyVec3(collider.max),
  };
  if (collider.tag !== undefined) copy.tag = collider.tag;
  if (collider.oneway !== undefined) copy.oneway = collider.oneway;
  return copy;
};

export function buildRenderFrame(state: GameState): RenderFrame {
  const entities: RenderEntity[] = [];
  for (const entity of state.entities) {
    // Simulation activity and visual visibility are separate; hidden active entities stay in the frame.
    if (!entity.active) continue;
    const rendered: RenderEntity = {
      id: entity.id,
      type: entity.type,
      pos: copyVec3(entity.pos),
      yaw: entity.facing,
      pitch: entity.pitch,
      scale: copyVec3(entity.visual.scale),
      color: copyRGB(entity.visual.color),
      emissive: copyRGB(entity.visual.emissive),
      model: entity.visual.model,
      visible: entity.visual.visible,
      animation: entity.animState,
      frame: entity.animFrame,
    };
    if (entity.physics !== undefined) {
      rendered.gait = {
        phase: 0,
        speed: Math.hypot(entity.physics.vel.x, entity.physics.vel.z),
        grounded: entity.physics.grounded,
        verticalVelocity: entity.physics.vel.y,
      };
    }
    if (entity.combat !== undefined) {
      rendered.hp = entity.combat.hp;
      rendered.maxHp = entity.combat.maxHp;
    }
    entities.push(rendered);
  }

  const camera = {
    position: copyVec3(state.camera.position),
    target: copyVec3(state.camera.target),
    yaw: state.camera.yaw,
    pitch: state.camera.pitch,
    distance: state.camera.distance,
    fov: state.camera.fov,
    near: state.camera.near,
    far: state.camera.far,
    ...(state.camera.firstPerson !== undefined ? { firstPerson: state.camera.firstPerson } : {}),
    ...(state.camera.aimOrigin !== undefined ? { aimOrigin: copyVec3(state.camera.aimOrigin) } : {}),
    ...(state.camera.aimDirection !== undefined ? { aimDirection: copyVec3(state.camera.aimDirection) } : {}),
  };
  return {
    frame: state.frame,
    time: state.time,
    status: state.status,
    camera,
    entities,
    colliders: state.level.colliders.map(copyCollider),
    ambientColor: copyRGB(state.level.ambientColor),
    fogColor: copyRGB(state.level.fogColor),
    fogNear: state.level.fogNear,
    fogFar: state.level.fogFar,
    events: [],
  };
}

export const createRenderFrame = buildRenderFrame;

const VERTEX_SHADER_SOURCE = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec2 aTexCoord;
attribute vec4 aColor;

uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProjection;
uniform mat3 uNormalMatrix;
uniform float uBillboard;

varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec2 vTexCoord;
varying vec4 vColor;

void main() {
  vec3 cameraRight = vec3(uView[0][0], uView[1][0], uView[2][0]);
  vec3 cameraUp = vec3(uView[0][1], uView[1][1], uView[2][1]);
  vec4 worldPosition = uModel * vec4(aPosition, 1.0);
  if (uBillboard > 0.5) {
    worldPosition = uModel * vec4(0.0, 0.0, 0.0, 1.0)
      + vec4(-cameraRight * aPosition.x + cameraUp * aPosition.y, 0.0);
  }
  vWorldPosition = worldPosition.xyz;
  vNormal = uBillboard > 0.5 ? -vec3(uView[0][2], uView[1][2], uView[2][2]) : uNormalMatrix * aNormal;
  vTexCoord = uBillboard > 0.5 ? vec2(1.0 - aTexCoord.x, aTexCoord.y) : aTexCoord;
  vColor = aColor;
  gl_Position = uProjection * uView * worldPosition;
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision mediump float;

uniform vec4 uColor;
uniform vec4 uEmissive;
uniform vec4 uAmbientColor;
uniform vec4 uFogColor;
uniform vec3 uCameraPosition;
uniform vec3 uLightDirection;
uniform float uFogNear;
uniform float uFogFar;
uniform sampler2D uTexture;
uniform float uUseTexture;
uniform vec2 uUvOffset;
uniform vec2 uUvScale;
uniform float uUvRotation;
uniform float uAlphaTest;
uniform float uUnlit;
uniform float uRigEnabled;
uniform vec3 uRigAmbient;
uniform vec3 uRigDirection;
uniform vec3 uRigColor;
uniform float uHemiEnabled;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;

varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec2 vTexCoord;
varying vec4 vColor;

void main() {
  vec2 uv = vTexCoord - 0.5;
  float c = cos(uUvRotation);
  float s = sin(uUvRotation);
  uv = mat2(c, -s, s, c) * uv + 0.5;
  uv = uv * uUvScale + uUvOffset;
  vec4 sampled = texture2D(uTexture, uv);
  if (uUseTexture > 0.5 && sampled.a <= uAlphaTest) discard;
  vec4 base = uUseTexture > 0.5 ? sampled * uColor : uColor;
  // W-247：glTF COLOR_0 线性乘进 base（baseColorFactor/材质色 × 顶点色）；无 COLOR_0 时 aColor 常量为 (1,1,1,1)，精确恒等。
  base *= vColor;
  vec3 normal = normalize(vNormal);
  float diffuse = max(dot(normal, normalize(uLightDirection)), 0.0);
  float fill = max(dot(normal, normalize(vec3(0.45, 0.25, -0.85))), 0.0);
  vec3 light = uAmbientColor.rgb * 0.65 + vec3(diffuse * 0.7 + fill * 0.15);
  light = mix(light, vec3(1.0), uUnlit);
  vec3 color = base.rgb * light;
  if (uRigEnabled > 0.5) {
    float rigDiffuse = max(dot(normalize(vNormal), normalize(uRigDirection)), 0.0);
    vec3 rigFactor = min(vec3(1.0), uRigAmbient + uRigColor * rigDiffuse);
    if (uHemiEnabled > 0.5) {
      // W-250 B7：半球环境光——法线朝上取天顶色、朝下取地面色，中间线性混合
      float hemiMix = normal.y * 0.5 + 0.5;
      rigFactor = min(vec3(1.0), rigFactor + mix(uHemiGround, uHemiSky, hemiMix));
    }
    rigFactor = mix(rigFactor, vec3(1.0), uUnlit);
    color *= rigFactor;
  }
  color += uEmissive.rgb;
  float viewDistance = distance(vWorldPosition, uCameraPosition);
  float fogFactor = clamp((viewDistance - uFogNear) / max(uFogFar - uFogNear, 0.0001), 0.0, 1.0);
  fogFactor = fogFactor * fogFactor * (3.0 - 2.0 * fogFactor);
  float alpha = mix(base.a, uFogColor.a, fogFactor);
  gl_FragColor = vec4(mix(color, uFogColor.rgb, fogFactor), alpha);
}
`;

const BOX_VERTICES = addPlanarUVs(new Float32Array([
  -0.5, -0.5, 0.5, 0, 0, 1,
  0.5, -0.5, 0.5, 0, 0, 1,
  0.5, 0.5, 0.5, 0, 0, 1,
  -0.5, 0.5, 0.5, 0, 0, 1,
  0.5, -0.5, -0.5, 0, 0, -1,
  -0.5, -0.5, -0.5, 0, 0, -1,
  -0.5, 0.5, -0.5, 0, 0, -1,
  0.5, 0.5, -0.5, 0, 0, -1,
  0.5, -0.5, 0.5, 1, 0, 0,
  0.5, -0.5, -0.5, 1, 0, 0,
  0.5, 0.5, -0.5, 1, 0, 0,
  0.5, 0.5, 0.5, 1, 0, 0,
  -0.5, -0.5, -0.5, -1, 0, 0,
  -0.5, -0.5, 0.5, -1, 0, 0,
  -0.5, 0.5, 0.5, -1, 0, 0,
  -0.5, 0.5, -0.5, -1, 0, 0,
  -0.5, 0.5, 0.5, 0, 1, 0,
  0.5, 0.5, 0.5, 0, 1, 0,
  0.5, 0.5, -0.5, 0, 1, 0,
  -0.5, 0.5, -0.5, 0, 1, 0,
  -0.5, -0.5, -0.5, 0, -1, 0,
  0.5, -0.5, -0.5, 0, -1, 0,
  0.5, -0.5, 0.5, 0, -1, 0,
  -0.5, -0.5, 0.5, 0, -1, 0,
]));

function addPlanarUVs(vertices: Float32Array): Float32Array {
  const result = new Float32Array(vertices.length / 6 * 8);
  for (let i = 0, j = 0; i < vertices.length; i += 6, j += 8) {
    const x = vertices[i]!, y = vertices[i + 1]!, z = vertices[i + 2]!;
    const nx = vertices[i + 3]!, ny = vertices[i + 4]!, nz = vertices[i + 5]!;
    const u = Math.abs(nx) > 0.5 ? z + 0.5 : Math.abs(nz) > 0.5 ? x + 0.5 : x + 0.5;
    const v = Math.abs(ny) > 0.5 ? z + 0.5 : y + 0.5;
    result.set([x, y, z, nx, ny, nz, u, v], j);
  }
  return result;
}

const BOX_INDICES = new Uint16Array([
  0, 1, 2, 0, 2, 3,
  4, 5, 6, 4, 6, 7,
  8, 9, 10, 8, 10, 11,
  12, 13, 14, 12, 14, 15,
  16, 17, 18, 16, 18, 19,
  20, 21, 22, 20, 22, 23,
]);

type PrimitiveModel = RenderEntity['model'];
const QUAD_VERTICES = new Float32Array([
  -0.5, -0.5, 0, 0, 0, 1, 0, 0,
  0.5, -0.5, 0, 0, 0, 1, 1, 0,
  0.5, 0.5, 0, 0, 0, 1, 1, 1,
  -0.5, 0.5, 0, 0, 0, 1, 0, 1,
]);
const QUAD_INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);

interface PrimitiveGeometry {
  vertices: Float32Array;
  indices: Uint16Array;
  /** 可选 COLOR_0 RGBA float32（每顶点 4 分量）；内置几何不传，仅模型子网格带 COLOR_0 时存在。 */
  colors?: Float32Array;
}

const createSphereGeometry = (): PrimitiveGeometry => {
  const segments = 12;
  const bands = 6;
  const vertices: number[] = [0, 0.5, 0, 0, 1, 0, 0.5, 1];
  const indices: number[] = [];

  for (let band = 1; band < bands; band++) {
    const theta = (band / bands) * Math.PI;
    const ringRadius = 0.5 * Math.sin(theta);
    const y = 0.5 * Math.cos(theta);
    for (let segment = 0; segment <= segments; segment++) {
      const phi = (segment / segments) * Math.PI * 2;
      const cosPhi = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      vertices.push(
        ringRadius * cosPhi, y, ringRadius * sinPhi,
        Math.sin(theta) * cosPhi, Math.cos(theta), Math.sin(theta) * sinPhi,
        segment / segments, band / bands,
      );
    }
  }

  const bottomIndex = vertices.length / 8;
  vertices.push(0, -0.5, 0, 0, -1, 0, 0.5, 0);

  for (let segment = 0; segment < segments; segment++) {
    indices.push(0, 2 + segment, 1 + segment);
  }

  for (let band = 1; band < bands - 1; band++) {
    const upperStart = 1 + (band - 1) * (segments + 1);
    const lowerStart = upperStart + segments + 1;
    for (let segment = 0; segment < segments; segment++) {
      const upper = upperStart + segment;
      const upperNext = upper + 1;
      const lower = lowerStart + segment;
      const lowerNext = lower + 1;
      indices.push(upper, upperNext, lower, upperNext, lowerNext, lower);
    }
  }

  const lastRingStart = 1 + (bands - 2) * (segments + 1);
  for (let segment = 0; segment < segments; segment++) {
    indices.push(lastRingStart + segment, lastRingStart + segment + 1, bottomIndex);
  }

  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
};

const createCylinderGeometry = (): PrimitiveGeometry => {
  const segments = 12;
  const vertices: number[] = [];
  const indices: number[] = [];

  // Duplicate the seam so each side can carry the full 0..1 UV range.
  for (let segment = 0; segment <= segments; segment++) {
    const phi = (segment / segments) * Math.PI * 2;
    const x = 0.5 * Math.cos(phi);
    const z = 0.5 * Math.sin(phi);
    vertices.push(x, -0.5, z, x * 2, 0, z * 2, segment / segments, 1);
    vertices.push(x, 0.5, z, x * 2, 0, z * 2, segment / segments, 0);
  }

  for (let segment = 0; segment < segments; segment++) {
    const bottom = segment * 2;
    const top = bottom + 1;
    const bottomNext = bottom + 2;
    const topNext = top + 2;
    indices.push(bottom, top, bottomNext, bottomNext, top, topNext);
  }

  const topCenter = vertices.length / 8;
  vertices.push(0, 0.5, 0, 0, 1, 0, 0.5, 0.5);
  const topRing = topCenter + 1;
  for (let segment = 0; segment <= segments; segment++) {
    const phi = (segment / segments) * Math.PI * 2;
    vertices.push(0.5 * Math.cos(phi), 0.5, 0.5 * Math.sin(phi), 0, 1, 0, 0.5 + Math.cos(phi) * 0.5, 0.5 + Math.sin(phi) * 0.5);
  }
  for (let segment = 0; segment < segments; segment++) {
    indices.push(topCenter, topRing + segment + 1, topRing + segment);
  }

  const bottomCenter = vertices.length / 8;
  vertices.push(0, -0.5, 0, 0, -1, 0, 0.5, 0.5);
  const bottomRing = bottomCenter + 1;
  for (let segment = 0; segment <= segments; segment++) {
    const phi = (segment / segments) * Math.PI * 2;
    vertices.push(0.5 * Math.cos(phi), -0.5, 0.5 * Math.sin(phi), 0, -1, 0, 0.5 + Math.cos(phi) * 0.5, 0.5 + Math.sin(phi) * 0.5);
  }
  for (let segment = 0; segment < segments; segment++) {
    indices.push(bottomCenter, bottomRing + segment, bottomRing + segment + 1);
  }

  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
};

const PRIMITIVE_GEOMETRIES: Record<PrimitiveModel, PrimitiveGeometry> = {
  box: { vertices: BOX_VERTICES, indices: BOX_INDICES },
  sphere: createSphereGeometry(),
  cylinder: createCylinderGeometry(),
  quad: { vertices: QUAD_VERTICES, indices: QUAD_INDICES },
};

const COLLIDER_COLOR: RGB = [0.34, 0.38, 0.46, 1];
const PLATFORM_COLOR: RGB = [0.28, 0.48, 0.38, 1];
const NO_EMISSION: RGB = [0, 0, 0, 0];
const LIGHT_DIRECTION = norm3({ x: -0.45, y: 0.85, z: 0.35 });

interface RendererUniforms {
  model: MinimalWebGLUniformLocation;
  view: MinimalWebGLUniformLocation;
  projection: MinimalWebGLUniformLocation;
  normalMatrix: MinimalWebGLUniformLocation;
  color: MinimalWebGLUniformLocation;
  emissive: MinimalWebGLUniformLocation;
  ambientColor: MinimalWebGLUniformLocation;
  fogColor: MinimalWebGLUniformLocation;
  cameraPosition: MinimalWebGLUniformLocation;
  lightDirection: MinimalWebGLUniformLocation;
  fogNear: MinimalWebGLUniformLocation;
  fogFar: MinimalWebGLUniformLocation;
  texture: MinimalWebGLUniformLocation;
  useTexture: MinimalWebGLUniformLocation;
  uvOffset: MinimalWebGLUniformLocation;
  uvScale: MinimalWebGLUniformLocation;
  uvRotation: MinimalWebGLUniformLocation;
  alphaTest: MinimalWebGLUniformLocation;
  unlit: MinimalWebGLUniformLocation;
  billboard: MinimalWebGLUniformLocation;
  rigEnabled: MinimalWebGLUniformLocation;
  rigAmbient: MinimalWebGLUniformLocation;
  rigDirection: MinimalWebGLUniformLocation;
  rigColor: MinimalWebGLUniformLocation;
  hemiEnabled: MinimalWebGLUniformLocation;
  hemiSky: MinimalWebGLUniformLocation;
  hemiGround: MinimalWebGLUniformLocation;
}

interface PrimitiveGpuResources {
  vertexBuffer: MinimalWebGLBuffer;
  indexBuffer: MinimalWebGLBuffer;
  indexCount: number;
  colorBuffer?: MinimalWebGLBuffer;
}

/**
 * W-247：模型 GPU 资源包。
 * flat 按 model.nodes 数组序平铺（与基线 flatMap 完全同序）；hasMulti=false 时旧模型走基线 flat[meshIndex++] 路径保证像素零变，
 * 含多子网格节点时按 byNode 精确分组绘制，避免节点错位。
 */
interface ModelGpuBundle {
  flat: PrimitiveGpuResources[];
  byNode: Map<ModelNode, PrimitiveGpuResources[]>;
  hasMulti: boolean;
}

function destroyGpuMesh(gl: MinimalWebGLRenderingContext, mesh: PrimitiveGpuResources): void {
  gl.deleteBuffer(mesh.vertexBuffer);
  gl.deleteBuffer(mesh.indexBuffer);
  if (mesh.colorBuffer !== undefined) gl.deleteBuffer(mesh.colorBuffer);
}

function destroyModelGpuBundle(gl: MinimalWebGLRenderingContext, bundle: ModelGpuBundle): void {
  for (const mesh of bundle.flat) destroyGpuMesh(gl, mesh);
}

interface RendererResources {
  program: MinimalWebGLProgram;
  vertexShader: MinimalWebGLShader;
  fragmentShader: MinimalWebGLShader;
  positionLocation: number;
  normalLocation: number;
  texCoordLocation: number;
  colorLocation: number;
  uniforms: RendererUniforms;
  primitives: Record<PrimitiveModel, PrimitiveGpuResources>;
  models: Map<string, ModelGpuBundle>;
  whiteTexture: MinimalWebGLTexture;
  textures: Map<string, MinimalWebGLTexture>;
}

export type TextureSource = MinimalTexImageSource;

const PRIMITIVE_MODELS = ['box', 'sphere', 'cylinder', 'quad'] as const;

const canvasWidth = (canvas: MinimalCanvas): number => canvas.clientWidth || canvas.width || 1;
const canvasHeight = (canvas: MinimalCanvas): number => canvas.clientHeight || canvas.height || 1;
const distanceSquared = (a: Vec3, b: Vec3): number => {
  const x = a.x - b.x;
  const y = a.y - b.y;
  const z = a.z - b.z;
  return x * x + y * y + z * z;
};

export class WebGL3DRenderer {
  private readonly canvas: MinimalCanvas;
  private readonly gl: MinimalWebGLRenderingContext;
  private resources: RendererResources | null = null;
  private width = 1;
  private height = 1;
  private disposed = false;
  private contextLost = true;
  private restorationError: unknown = null;
  /** Retain CPU image sources so a restored context can re-upload the same materials. */
  private readonly textureSources = new Map<string, TextureSource>();
  private readonly modelSources = new Map<string, ArrayBuffer>();
  private readonly parsedModels = new Map<string, CharacterModel>();
  private clearAlpha = 1;

  private readonly handleContextLost = (event: MinimalWebGLContextEvent): void => {
    if (this.disposed) return;
    event.preventDefault();
    this.contextLost = true;
    this.restorationError = null;
    // Context loss has already invalidated these objects; drop them without issuing GL calls.
    this.releaseResources(false);
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) return;
    this.releaseResources(!this.gl.isContextLost());
    this.contextLost = false;
    this.restorationError = null;
    try {
      this.resources = this.createResources();
      this.configureRenderState();
    } catch (error) {
      this.releaseResources(!this.gl.isContextLost());
      this.restorationError = error;
    }
  };

  constructor(canvas: MinimalCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (gl === null) {
      throw new Error('WebGL 1 is unavailable: canvas.getContext("webgl") returned null.');
    }
    this.gl = gl;

    try {
      canvas.addEventListener('webglcontextlost', this.handleContextLost);
      canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
      this.resources = this.createResources();
      this.contextLost = false;
      this.configureRenderState();
      this.resize(canvasWidth(canvas), canvasHeight(canvas));
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Let a CSS/renderer-owned skybox show through pixels without scene geometry. */
  setTransparentClear(enabled: boolean): void {
    this.assertActive();
    this.clearAlpha = enabled ? 0 : 1;
  }

  /** Presentation loops can keep scheduling frames while the browser restores the context. */
  isContextLost(): boolean {
    return this.contextLost || this.gl.isContextLost();
  }

  /** Upload/cache a texture by stable ID. Repeated IDs replace their image in place. */
  setTexture(id: string, source: TextureSource): void {
    if (this.disposed) throw new Error('WebGL3DRenderer has been disposed.');
    if (!id.trim()) throw new RangeError('Texture ID must not be empty.');
    if (this.contextLost || this.gl.isContextLost()) {
      this.textureSources.set(id, source);
      return;
    }
    const resources = this.assertActive();
    const previousSource = this.textureSources.get(id);
    this.textureSources.set(id, source);
    const existing = resources.textures.get(id);
    const texture = existing ?? this.gl.createTexture();
    if (texture === null) throw new Error(`WebGL could not create texture ${id}.`);
    try {
      this.uploadTexture(texture, source);
      resources.textures.set(id, texture);
      const error = this.gl.getError();
      if (error !== this.gl.NO_ERROR) throw new Error(`WebGL texture upload failed with error code 0x${error.toString(16)}.`);
    } catch (error) {
      if (existing === undefined) {
        this.gl.deleteTexture(texture);
        this.textureSources.delete(id);
      } else if (previousSource !== undefined) {
        this.textureSources.set(id, previousSource);
      }
      throw error;
    }
  }

  hasTexture(id: string): boolean {
    return this.textureSources.has(id);
  }

  deleteTexture(id: string): void {
    if (this.disposed) throw new Error('WebGL3DRenderer has been disposed.');
    this.textureSources.delete(id);
    if (this.contextLost || this.gl.isContextLost()) return;
    this.assertActive();
    const texture = this.resources!.textures.get(id);
    if (texture !== undefined) {
      this.gl.deleteTexture(texture);
      this.resources!.textures.delete(id);
    }
  }

  /** Convenience image loader; callers may instead pass AssetRegistry.loadImage results to setTexture. */
  async loadTexture(id: string, url: string): Promise<void> {
    // W-177：内核换调 shared/minimal-dom 工厂（crossOrigin 走 opts）；
    // 失败时保留本引擎原有错误信息（行为不变）。
    let image: Awaited<ReturnType<typeof loadImageElement>>;
    try {
      image = await loadImageElement(url, { crossOrigin: 'anonymous' });
    } catch {
      throw new Error(`Texture image failed to load: ${id}`);
    }
    if (this.disposed) return;
    this.setTexture(id, image);
  }

  hasModel(id: string): boolean {
    return this.modelSources.has(id);
  }

  /**
   * Parse and upload before mutating the registry; malformed models never replace a working fallback.
   * W-284（SB-08）：同 id 覆盖先成功建好新 bundle → 再销毁旧代 GPU buffers → 最后替换表项；
   * 解析或创建阶段失败时旧模型/旧 bundle/旧 `modelSources`/`parsedModels` 原样保留（`createModelGpuBundle` 自己清理半成品），不泄漏、不替换、不污染。
   * `contextLost` 分支保持既有语义：只更新 `modelSources`/`parsedModels`，不建 GPU bundle（恢复时按 sources 重建）。
   */
  setModel(id: string, source: ArrayBuffer): void {
    if (this.disposed) throw new Error('WebGL3DRenderer has been disposed.');
    if (!id.trim()) throw new RangeError('Model ID must not be empty.');
    const model = parseGLB(source);
    if (this.contextLost || this.gl.isContextLost()) {
      this.modelSources.set(id, source.slice(0));
      this.parsedModels.set(id, model);
      return;
    }
    const resources = this.assertActive();
    const existing = resources.models.get(id);
    const bundle = this.createModelGpuBundle(model);
    if (existing !== undefined) destroyModelGpuBundle(this.gl, existing);
    this.modelSources.set(id, source.slice(0));
    this.parsedModels.set(id, model);
    resources.models.set(id, bundle);
  }

  private createModelGpuBundle(model: CharacterModel): ModelGpuBundle {
    const bundle: ModelGpuBundle = { flat: [], byNode: new Map(), hasMulti: false };
    try {
      for (const node of model.nodes) {
        if (node.mesh === undefined) continue;
        if (node.submeshes !== undefined) bundle.hasMulti = true;
        const submeshes = node.submeshes ?? [node.mesh];
        const list = submeshes.map(submesh => this.createPrimitiveResources(submesh));
        bundle.byNode.set(node, list);
        bundle.flat.push(...list);
      }
      return bundle;
    } catch (error) {
      destroyModelGpuBundle(this.gl, bundle);
      throw error;
    }
  }

  deleteModel(id: string): void {
    if (this.disposed) throw new Error('WebGL3DRenderer has been disposed.');
    this.modelSources.delete(id);
    this.parsedModels.delete(id);
    if (this.contextLost || this.gl.isContextLost()) return;
    const resources = this.assertActive();
    const existing = resources.models.get(id);
    if (existing !== undefined) destroyModelGpuBundle(this.gl, existing);
    resources.models.delete(id);
  }

  async loadModel(id: string, url: string): Promise<void> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Model request failed: ${id} (HTTP ${response.status})`);
    this.setModel(id, await response.arrayBuffer());
  }

  render(frame: RenderFrame, options?: RenderOptions): void {
    const resources = this.assertActive();
    // 失败关闭（W-211）：坏 lighting 在发出任何 GL 绘制命令前抛出，不产生半受光帧。
    const lighting = prepareLighting3D(options?.lighting);
    const gl = this.gl;
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(frame.fogColor[0]!, frame.fogColor[1]!, frame.fogColor[2]!, this.clearAlpha);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(resources.program);
    this.applyRigUniforms(resources, lighting);

    const view = lookAtMat4(frame.camera.position, frame.camera.target);
    const projection = perspectiveMat4(frame.camera.fov, this.width / this.height, frame.camera.near, frame.camera.far);
    gl.uniformMatrix4fv(resources.uniforms.view, false, view);
    gl.uniformMatrix4fv(resources.uniforms.projection, false, projection);
    gl.uniform3f(resources.uniforms.cameraPosition, frame.camera.position.x, frame.camera.position.y, frame.camera.position.z);
    gl.uniform3f(resources.uniforms.lightDirection, LIGHT_DIRECTION.x, LIGHT_DIRECTION.y, LIGHT_DIRECTION.z);
    gl.uniform4fv(resources.uniforms.ambientColor, frame.ambientColor);
    gl.uniform4fv(resources.uniforms.fogColor, frame.fogColor);
    gl.uniform1f(resources.uniforms.fogNear, frame.fogNear);
    gl.uniform1f(resources.uniforms.fogFar, frame.fogFar);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resources.whiteTexture);
    gl.uniform1i(resources.uniforms.texture, 0);

    if (frame.decorations === undefined) {
      for (const collider of frame.colliders) {
        const size = vec3(
          collider.max.x - collider.min.x,
          collider.max.y - collider.min.y,
          collider.max.z - collider.min.z,
        );
        const center = vec3(
          (collider.min.x + collider.max.x) / 2,
          (collider.min.y + collider.max.y) / 2,
          (collider.min.z + collider.max.z) / 2,
        );
        this.drawBox(resources, composeMat4(center, 0, 0, size), collider.kind === 'platform' ? PLATFORM_COLOR : COLLIDER_COLOR, NO_EMISSION);
      }
    } else {
      // W-285（SB-05）：decorations 与 entities 同型（RenderEntity[]）同语义——
      // visible=false 或 alpha<=0 跳过；alpha>=1 走不透明阶段；0<alpha<1 与半透明 entities
      // 合并进同一透明集合按相机距离远→近统一排序（不得分两批错序）。
      for (const decoration of frame.decorations) {
        if (decoration.visible && decoration.color[3]! > 0 && decoration.color[3]! >= 1) {
          this.drawEntity(resources, decoration);
        }
      }
    }

    for (const entity of frame.entities) {
      if (!entity.visible || entity.color[3]! <= 0 || entity.color[3]! < 1) continue;
      this.drawEntity(resources, entity);
    }

    // W-285（SB-05）：半透明 decorations 与半透明 entities 合并统一排序（远→近）。
    const transparentEntities = frame.entities.filter((entity) => entity.visible && entity.color[3]! > 0 && entity.color[3]! < 1);
    if (frame.decorations !== undefined) {
      for (const decoration of frame.decorations) {
        if (decoration.visible && decoration.color[3]! > 0 && decoration.color[3]! < 1) transparentEntities.push(decoration);
      }
    }
    if (transparentEntities.length > 0) {
      transparentEntities.sort((a, b) => distanceSquared(b.pos, frame.camera.position) - distanceSquared(a.pos, frame.camera.position));
      gl.depthMask(false);
      try {
        for (const entity of transparentEntities) this.drawEntity(resources, entity);
      } finally {
        gl.depthMask(true);
      }
    }

    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
      throw new Error(`WebGL rendering failed with error code 0x${error.toString(16)}.`);
    }
  }

  resize(width: number, height: number): void {
    this.assertActive();
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new RangeError('WebGL renderer resize requires finite positive width and height.');
    }
    const devicePixelRatio = typeof window === 'undefined' ? 1 : window.devicePixelRatio;
    const pixelRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? Math.min(devicePixelRatio, 2) : 1;
    this.width = Math.max(1, Math.round(width * pixelRatio));
    this.height = Math.max(1, Math.round(height * pixelRatio));
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.gl.viewport(0, 0, this.width, this.height);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.releaseResources(!this.gl.isContextLost());
    this.textureSources.clear();
    this.modelSources.clear();
    this.parsedModels.clear();
  }

  private createResources(): RendererResources {
    const gl = this.gl;
    let vertexShader: MinimalWebGLShader | null = null;
    let fragmentShader: MinimalWebGLShader | null = null;
    let program: MinimalWebGLProgram | null = null;
    const primitives: Partial<Record<PrimitiveModel, PrimitiveGpuResources>> = {};
    const textures = new Map<string, MinimalWebGLTexture>();
    const models = new Map<string, ModelGpuBundle>();
    let whiteTexture: MinimalWebGLTexture | null = null;

    try {
      vertexShader = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
      fragmentShader = this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
      program = gl.createProgram();
      if (program === null) throw new Error('WebGL could not create a shader program.');
      gl.attachShader(program, vertexShader);
      gl.attachShader(program, fragmentShader);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) || 'unknown link error';
        throw new Error(`WebGL program linking failed: ${log}`);
      }
      gl.detachShader(program, vertexShader);
      gl.detachShader(program, fragmentShader);

      const positionLocation = gl.getAttribLocation(program, 'aPosition');
      const normalLocation = gl.getAttribLocation(program, 'aNormal');
      const texCoordLocation = gl.getAttribLocation(program, 'aTexCoord');
      const colorLocation = gl.getAttribLocation(program, 'aColor');
      if (positionLocation < 0 || normalLocation < 0 || texCoordLocation < 0 || colorLocation < 0) {
        throw new Error('WebGL program is missing a position, normal, texture coordinate, or vertex color attribute.');
      }

      const uniforms: RendererUniforms = {
        model: this.requireUniform(program, 'uModel'),
        view: this.requireUniform(program, 'uView'),
        projection: this.requireUniform(program, 'uProjection'),
        normalMatrix: this.requireUniform(program, 'uNormalMatrix'),
        color: this.requireUniform(program, 'uColor'),
        emissive: this.requireUniform(program, 'uEmissive'),
        ambientColor: this.requireUniform(program, 'uAmbientColor'),
        fogColor: this.requireUniform(program, 'uFogColor'),
        cameraPosition: this.requireUniform(program, 'uCameraPosition'),
        lightDirection: this.requireUniform(program, 'uLightDirection'),
        fogNear: this.requireUniform(program, 'uFogNear'),
        fogFar: this.requireUniform(program, 'uFogFar'),
        texture: this.requireUniform(program, 'uTexture'),
        useTexture: this.requireUniform(program, 'uUseTexture'),
        uvOffset: this.requireUniform(program, 'uUvOffset'),
        uvScale: this.requireUniform(program, 'uUvScale'),
        uvRotation: this.requireUniform(program, 'uUvRotation'),
        alphaTest: this.requireUniform(program, 'uAlphaTest'),
        unlit: this.requireUniform(program, 'uUnlit'),
        billboard: this.requireUniform(program, 'uBillboard'),
        rigEnabled: this.requireUniform(program, JANUARY_3D_RIG_UNIFORMS.enabled),
        rigAmbient: this.requireUniform(program, JANUARY_3D_RIG_UNIFORMS.ambient),
        rigDirection: this.requireUniform(program, JANUARY_3D_RIG_UNIFORMS.direction),
        rigColor: this.requireUniform(program, JANUARY_3D_RIG_UNIFORMS.color),
        hemiEnabled: this.requireUniform(program, JANUARY_3D_HEMISPHERE_UNIFORMS.enabled),
        hemiSky: this.requireUniform(program, JANUARY_3D_HEMISPHERE_UNIFORMS.sky),
        hemiGround: this.requireUniform(program, JANUARY_3D_HEMISPHERE_UNIFORMS.ground),
      };

      for (const model of PRIMITIVE_MODELS) {
        primitives[model] = this.createPrimitiveResources(PRIMITIVE_GEOMETRIES[model]);
      }

      whiteTexture = gl.createTexture();
      if (whiteTexture === null) throw new Error('WebGL could not create the white fallback texture.');
      this.uploadTexture(whiteTexture, new Uint8Array([255, 255, 255, 255]), 1, 1);
      for (const [id, source] of this.textureSources) {
        const texture = gl.createTexture();
        if (texture === null) throw new Error(`WebGL could not restore texture ${id}.`);
        this.uploadTexture(texture, source);
        textures.set(id, texture);
      }
      for (const [id, source] of this.modelSources) {
        const model = this.parsedModels.get(id) ?? parseGLB(source);
        models.set(id, this.createModelGpuBundle(model));
      }

      return {
        program,
        vertexShader,
        fragmentShader,
        positionLocation,
        normalLocation,
        texCoordLocation,
        colorLocation,
        uniforms,
        primitives: primitives as Record<PrimitiveModel, PrimitiveGpuResources>,
        models,
        whiteTexture,
        textures,
      };
    } catch (error) {
      if (program !== null) gl.deleteProgram(program);
      if (vertexShader !== null) gl.deleteShader(vertexShader);
      if (fragmentShader !== null) gl.deleteShader(fragmentShader);
      for (const model of PRIMITIVE_MODELS) {
        const primitive = primitives[model];
        if (primitive === undefined) continue;
        gl.deleteBuffer(primitive.vertexBuffer);
        gl.deleteBuffer(primitive.indexBuffer);
      }
      if (whiteTexture !== null) gl.deleteTexture(whiteTexture);
      for (const texture of textures.values()) gl.deleteTexture(texture);
      for (const meshes of models.values()) destroyModelGpuBundle(gl, meshes);
      throw error;
    }
  }

  private createPrimitiveResources(geometry: PrimitiveGeometry): PrimitiveGpuResources {
    const gl = this.gl;
    const vertexBuffer = gl.createBuffer();
    if (vertexBuffer === null) throw new Error('WebGL could not create a primitive vertex buffer.');
    let indexBuffer: MinimalWebGLBuffer | null = null;
    let colorBuffer: MinimalWebGLBuffer | null = null;
    try {
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
      indexBuffer = gl.createBuffer();
      if (indexBuffer === null) throw new Error('WebGL could not create a primitive index buffer.');
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
      if (geometry.colors !== undefined) {
        colorBuffer = gl.createBuffer();
        if (colorBuffer === null) throw new Error('WebGL could not create a model color buffer.');
        gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, geometry.colors, gl.STATIC_DRAW);
      }
      return { vertexBuffer, indexBuffer, indexCount: geometry.indices.length, ...(colorBuffer !== null ? { colorBuffer } : {}) };
    } catch (error) {
      if (colorBuffer !== null) gl.deleteBuffer(colorBuffer);
      if (indexBuffer !== null) gl.deleteBuffer(indexBuffer);
      gl.deleteBuffer(vertexBuffer);
      throw error;
    }
  }

  private uploadTexture(texture: MinimalWebGLTexture, source: TextureSource | Uint8Array, width?: number, height?: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (width !== undefined && height !== undefined) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source as Uint8Array);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as MinimalTexImageSource);
    }
  }

  private releaseResources(deleteResources: boolean): void {
    const resources = this.resources;
    this.resources = null;
    if (resources === null || !deleteResources) return;
    const gl = this.gl;
    gl.deleteProgram(resources.program);
    gl.deleteShader(resources.vertexShader);
    gl.deleteShader(resources.fragmentShader);
    for (const model of PRIMITIVE_MODELS) {
      const primitive = resources.primitives[model];
      gl.deleteBuffer(primitive.vertexBuffer);
      gl.deleteBuffer(primitive.indexBuffer);
    }
    gl.deleteTexture(resources.whiteTexture);
    for (const texture of resources.textures.values()) gl.deleteTexture(texture);
    for (const meshes of resources.models.values()) destroyModelGpuBundle(gl, meshes);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  }

  private configureRenderState(): void {
    const resources = this.resources;
    if (resources === null) throw new Error('WebGL renderer resources are unavailable.');
    const gl = this.gl;
    gl.useProgram(resources.program);
    gl.uniform3f(resources.uniforms.lightDirection, LIGHT_DIRECTION.x, LIGHT_DIRECTION.y, LIGHT_DIRECTION.z);
    gl.uniform1f(resources.uniforms.rigEnabled, 0);
    gl.uniform3f(resources.uniforms.rigAmbient, 1, 1, 1);
    gl.uniform3f(resources.uniforms.rigDirection, 0, 0, 1);
    gl.uniform3f(resources.uniforms.rigColor, 0, 0, 0);
    gl.uniform1f(resources.uniforms.hemiEnabled, 0);
    gl.uniform3f(resources.uniforms.hemiSky, 0, 0, 0);
    gl.uniform3f(resources.uniforms.hemiGround, 0, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.viewport(0, 0, this.width, this.height);
  }

  private compileShader(type: number, source: string): MinimalWebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (shader === null) {
      throw new Error(`WebGL could not create a ${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader.`);
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'unknown compile error';
      gl.deleteShader(shader);
      throw new Error(`WebGL shader compilation failed: ${log}`);
    }
    return shader;
  }

  private requireUniform(program: MinimalWebGLProgram, name: string): MinimalWebGLUniformLocation {
    const location = this.gl.getUniformLocation(program, name);
    if (location === null) throw new Error(`WebGL program is missing uniform ${name}.`);
    return location;
  }

  private drawEntity(resources: RendererResources, entity: RenderEntity): void {
    if (entity.modelId !== undefined) {
      const source = this.modelSources.get(entity.modelId);
      const bundle = resources.models.get(entity.modelId);
      if (source !== undefined && bundle !== undefined) {
        const model = this.parsedModels.get(entity.modelId)!;
        const parts = sampleCharacterModel(model, entity.animation, entity.animationTime ?? 0, composeMat4(entity.pos, entity.yaw, entity.pitch, entity.scale), entity.gait);
        if (!bundle.hasMulti) {
          // W-247 兼容铁律：旧单图元模型沿用基线 flat[meshIndex++] 索引配对，draw 序列与像素逐字节不变。
          let meshIndex = 0;
          for (const part of parts) {
            const mesh = part.node.mesh!;
            const color: RGB = [mesh.color[0] * entity.color[0]!, mesh.color[1] * entity.color[1]!, mesh.color[2] * entity.color[2]!, mesh.color[3] * entity.color[3]!];
            const emissive: RGB = [mesh.emissive[0] + entity.emissive[0]!, mesh.emissive[1] + entity.emissive[1]!, mesh.emissive[2] + entity.emissive[2]!, 1];
            this.drawGeometry(resources, bundle.flat[meshIndex++]!, part.matrix, color, emissive);
          }
          return;
        }
        for (const part of parts) {
          const gpuList = bundle.byNode.get(part.node) ?? [];
          const submeshes = part.node.submeshes ?? (part.node.mesh === undefined ? [] : [part.node.mesh]);
          for (let i = 0; i < gpuList.length; i++) {
            const mesh = submeshes[i]!;
            const color: RGB = [mesh.color[0] * entity.color[0]!, mesh.color[1] * entity.color[1]!, mesh.color[2] * entity.color[2]!, mesh.color[3] * entity.color[3]!];
            const emissive: RGB = [mesh.emissive[0] + entity.emissive[0]!, mesh.emissive[1] + entity.emissive[1]!, mesh.emissive[2] + entity.emissive[2]!, 1];
            this.drawGeometry(resources, gpuList[i]!, part.matrix, color, emissive);
          }
        }
        return;
      }
    }
    this.drawPrimitive(
      resources,
      entity.model,
      composeMat4(entity.pos, entity.yaw, entity.pitch, entity.scale),
      entity.color,
      entity.emissive,
      entity.textureId ?? entity.material?.textureId,
      entity.uvTransform ?? entity.material?.uvTransform,
      entity.material,
      entity.billboard,
    );
  }

  private drawBox(resources: RendererResources, model: Mat4, color: RGB, emissive: RGB): void {
    this.drawPrimitive(resources, 'box', model, color, emissive);
  }

  private drawPrimitive(
    resources: RendererResources,
    primitive: PrimitiveModel,
    model: Mat4,
    color: RGB,
    emissive: RGB,
    textureId?: string,
    uvTransform?: UVTransform,
    material?: RenderEntity['material'],
    billboard = false,
  ): void {
    this.drawGeometry(resources, resources.primitives[primitive], model, color, emissive, textureId, uvTransform, material, billboard);
  }

  private drawGeometry(
    resources: RendererResources,
    geometry: PrimitiveGpuResources,
    model: Mat4,
    color: RGB,
    emissive: RGB,
    textureId?: string,
    uvTransform?: UVTransform,
    material?: RenderEntity['material'],
    billboard = false,
  ): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, geometry.vertexBuffer);
    gl.enableVertexAttribArray(resources.positionLocation);
    gl.vertexAttribPointer(resources.positionLocation, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(resources.normalLocation);
    gl.vertexAttribPointer(resources.normalLocation, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(resources.texCoordLocation);
    gl.vertexAttribPointer(resources.texCoordLocation, 2, gl.FLOAT, false, 32, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indexBuffer);
    gl.uniformMatrix4fv(resources.uniforms.model, false, model);
    gl.uniformMatrix3fv(resources.uniforms.normalMatrix, false, normalMat3FromMat4(model));
    gl.uniform4fv(resources.uniforms.color, color);
    gl.uniform4fv(resources.uniforms.emissive, emissive);
    const requestsTexture = textureId !== undefined;
    const texture = requestsTexture ? resources.textures.get(textureId) : undefined;
    // A requested-but-missing ID still samples the white fallback so material
    // alpha testing and tinting behave consistently with successfully loaded IDs.
    gl.bindTexture(gl.TEXTURE_2D, texture ?? resources.whiteTexture);
    gl.uniform1f(resources.uniforms.useTexture, requestsTexture ? 1 : 0);
    gl.uniform2fv(resources.uniforms.uvOffset, uvTransform?.offset ?? [0, 0]);
    gl.uniform2fv(resources.uniforms.uvScale, uvTransform?.scale ?? [1, 1]);
    gl.uniform1f(resources.uniforms.uvRotation, uvTransform?.rotation ?? 0);
    gl.uniform1f(resources.uniforms.alphaTest, material?.alphaTest ?? 0);
    gl.uniform1f(resources.uniforms.unlit, material?.unlit ? 1 : 0);
    gl.uniform1f(resources.uniforms.billboard, billboard ? 1 : 0);
    if (geometry.colorBuffer !== undefined) {
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry.colorBuffer);
      gl.enableVertexAttribArray(resources.colorLocation);
      gl.vertexAttribPointer(resources.colorLocation, 4, gl.FLOAT, false, 0, 0);
    } else {
      // 非 COLOR_0 网格必须关闭数组并回退白色常量，防止上一个带顶点色的 draw 残留数组污染后续绘制。
      gl.disableVertexAttribArray(resources.colorLocation);
      gl.vertexAttrib4f(resources.colorLocation, 1, 1, 1, 1);
    }
    gl.drawElements(gl.TRIANGLES, geometry.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  private applyRigUniforms(resources: RendererResources, lighting: PreparedLighting3D | null): void {
    const gl = this.gl;
    const hemisphere = lighting?.hemisphere ?? null;
    if (lighting === null) {
      gl.uniform1f(resources.uniforms.rigEnabled, 0);
      gl.uniform3f(resources.uniforms.rigAmbient, 1, 1, 1);
      gl.uniform3f(resources.uniforms.rigDirection, 0, 0, 1);
      gl.uniform3f(resources.uniforms.rigColor, 0, 0, 0);
      gl.uniform1f(resources.uniforms.hemiEnabled, 0);
      gl.uniform3f(resources.uniforms.hemiSky, 0, 0, 0);
      gl.uniform3f(resources.uniforms.hemiGround, 0, 0, 0);
      return;
    }
    gl.uniform1f(resources.uniforms.rigEnabled, 1);
    gl.uniform3f(resources.uniforms.rigAmbient, lighting.ambient[0], lighting.ambient[1], lighting.ambient[2]);
    if (lighting.directional === null) {
      gl.uniform3f(resources.uniforms.rigDirection, 0, 0, 1);
      gl.uniform3f(resources.uniforms.rigColor, 0, 0, 0);
    } else {
      const { direction, color } = lighting.directional;
      gl.uniform3f(resources.uniforms.rigDirection, direction[0], direction[1], direction[2]);
      gl.uniform3f(resources.uniforms.rigColor, color[0], color[1], color[2]);
    }
    // W-250 B7：半球光每次重设（不残留）；intensity=0 时 prepare 已把 sky/ground 乘成 0，
    // 且 enabled 仍为 1 也只会加 0，与关闭数学等价。
    if (hemisphere === null) {
      gl.uniform1f(resources.uniforms.hemiEnabled, 0);
      gl.uniform3f(resources.uniforms.hemiSky, 0, 0, 0);
      gl.uniform3f(resources.uniforms.hemiGround, 0, 0, 0);
    } else {
      gl.uniform1f(resources.uniforms.hemiEnabled, 1);
      gl.uniform3f(resources.uniforms.hemiSky, hemisphere.sky[0], hemisphere.sky[1], hemisphere.sky[2]);
      gl.uniform3f(resources.uniforms.hemiGround, hemisphere.ground[0], hemisphere.ground[1], hemisphere.ground[2]);
    }
  }

  private assertActive(): RendererResources {
    if (this.disposed) throw new Error('WebGL3DRenderer has been disposed.');
    if (this.contextLost || this.gl.isContextLost()) {
      throw new Error('WebGL3DRenderer cannot render because the WebGL context is lost.');
    }
    if (this.restorationError !== null) {
      throw new Error('WebGL3DRenderer could not restore its WebGL resources.', { cause: this.restorationError });
    }
    if (this.resources === null) throw new Error('WebGL3DRenderer resources are unavailable.');
    return this.resources;
  }
}

export function renderFrameToCanvas(frame: RenderFrame, canvas: MinimalCanvas, options?: RenderOptions): void {
  const renderer = new WebGL3DRenderer(canvas);
  try {
    renderer.render(frame, options);
  } finally {
    renderer.dispose();
  }
}
