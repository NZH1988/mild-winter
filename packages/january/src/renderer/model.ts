import { multiplyMat4 } from '../math3d.js';
import type { Mat4, RenderGait } from '../types.js';

interface GltfBuffer { byteLength: number }
interface GltfBufferView { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }
interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
  normalized?: boolean;
  max?: number[];
}
interface GltfPrimitive { attributes: Record<string, number>; indices?: number; material?: number; mode?: number }
interface GltfMesh { primitives: GltfPrimitive[] }
interface GltfMaterial { pbrMetallicRoughness?: { baseColorFactor?: number[] }; emissiveFactor?: number[] }
interface GltfNode {
  name?: string;
  children?: number[];
  mesh?: number;
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface GltfAnimationSampler { input: number; output: number; interpolation?: string }
interface GltfAnimation { name?: string; channels: Array<{ sampler: number; target: { node: number; path: string } }>; samplers: GltfAnimationSampler[] }
interface GltfDocument {
  asset: { version: string };
  buffers: GltfBuffer[];
  bufferViews: GltfBufferView[];
  accessors: GltfAccessor[];
  meshes: GltfMesh[];
  materials?: GltfMaterial[];
  nodes: GltfNode[];
  animations?: GltfAnimation[];
  scenes?: Array<{ nodes: number[] }>;
  scene?: number;
}

/** W-247：每个 GPU 子网格的最大顶点数（uint16 索引下界内留余量；65535 不拆、65536 拆两块）。 */
export const MODEL_MAX_SUBMESH_VERTICES = 65535;

export interface ModelMesh {
  vertices: Float32Array;
  indices: Uint16Array;
  color: [number, number, number, number];
  emissive: [number, number, number, number];
  /** COLOR_0 线性 RGBA（每顶点 4 个已归一化到 [0,1] 的 float32）；仅 primitive 带 COLOR_0 时条件展开。 */
  colors?: Float32Array;
}
export interface ModelNode {
  name: string;
  children: number[];
  local: Mat4;
  mesh?: ModelMesh;
  /** 一个 glTF mesh 的多 primitive 或大网格拆分出的全部子网格；仅在 >1 个子网格时条件展开（含首子网格）。 */
  submeshes?: ModelMesh[];
}
export interface ModelClip {
  duration: number;
  loop: boolean;
  tracks: Array<{ node: number; path: 'translation' | 'rotation' | 'scale'; times: Float32Array; values: Float32Array; interpolation: 'LINEAR' | 'STEP' }>;
}
export interface CharacterModel { roots: number[]; nodes: ModelNode[]; clips: Map<string, ModelClip> }

function identityMatrix(): Mat4 {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

const COMPONENTS = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 } as const;
const COMPONENT_COUNT = { VEC2: 2, VEC3: 3, VEC4: 4, SCALAR: 1 } as const;

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid GLB: ${message}`);
}

function readAccessor(document: GltfDocument, buffers: ArrayBuffer[], index: number): Float32Array | Uint16Array {
  const accessor = document.accessors[index];
  requireCondition(accessor !== undefined, `accessor ${index} is missing`);
  requireCondition(accessor.bufferView !== undefined, `accessor ${index} must have a buffer view`);
  const view = document.bufferViews[accessor.bufferView];
  const buffer = view === undefined ? undefined : buffers[view.buffer];
  requireCondition(view !== undefined && buffer !== undefined, `accessor ${index} has an invalid buffer view`);
  const size = COMPONENTS[accessor.componentType as keyof typeof COMPONENTS];
  requireCondition(size !== undefined, `accessor ${index} has an unsupported component type`);
  const width = COMPONENT_COUNT[accessor.type];
  const bytes = accessor.count * width * size;
  const relativeOffset = accessor.byteOffset ?? 0;
  const offset = (view.byteOffset ?? 0) + relativeOffset;
  requireCondition(Number.isSafeInteger(offset) && offset >= 0 && relativeOffset + bytes <= view.byteLength && offset + bytes <= buffer.byteLength, `accessor ${index} exceeds its buffer view`);
  if (accessor.componentType === 5126) return new Float32Array(buffer, offset, accessor.count * width);
  if (accessor.componentType === 5123) return new Uint16Array(buffer, offset, accessor.count * width);
  throw new Error(`Invalid GLB: accessor ${index} must use float or unsigned short components`);
}

function vector(values: number[] | undefined, fallback: number[]): number[] {
  const value = values ?? fallback;
  requireCondition(value.length === fallback.length && value.every(Number.isFinite), 'node transform is not finite');
  return value.map((component, index) => component ?? fallback[index]!);
}

function trsMatrix(node: GltfNode): Mat4 {
  const [x = 0, y = 0, z = 0] = vector(node.translation, [0, 0, 0]);
  const [qx = 0, qy = 0, qz = 0, qw = 1] = vector(node.rotation, [0, 0, 0, 1]);
  const [sx = 1, sy = 1, sz = 1] = vector(node.scale, [1, 1, 1]);
  const length = Math.hypot(qx, qy, qz, qw);
  requireCondition(length > 0, 'node rotation quaternion is zero');
  const a = qx / length, b = qy / length, c = qz / length, d = qw / length;
  return new Float32Array([
    (1 - 2 * (b * b + c * c)) * sx, 2 * (a * b + c * d) * sy, 2 * (a * c - b * d) * sz, 0,
    2 * (a * b - c * d) * sx, (1 - 2 * (a * a + c * c)) * sy, 2 * (b * c + a * d) * sz, 0,
    2 * (a * c + b * d) * sx, 2 * (b * c - a * d) * sy, (1 - 2 * (a * a + b * b)) * sz, 0,
    x, y, z, 1,
  ]);
}

function accessorView(document: GltfDocument, buffers: ArrayBuffer[], index: number): { accessor: GltfAccessor; view: GltfBufferView; buffer: ArrayBuffer } {
  const accessor = document.accessors[index];
  requireCondition(accessor !== undefined, `accessor ${index} is missing`);
  requireCondition(accessor.bufferView !== undefined, `accessor ${index} must have a buffer view`);
  const view = document.bufferViews[accessor.bufferView];
  const buffer = view === undefined ? undefined : buffers[view.buffer];
  requireCondition(view !== undefined && buffer !== undefined, `accessor ${index} has an invalid buffer view`);
  return { accessor, view, buffer };
}

/** 索引 accessor：5123 走原 readAccessor（与旧路径逐字节一致），5125 uint32 供大网格输入。 */
function readIndices(document: GltfDocument, buffers: ArrayBuffer[], index: number): Uint16Array | Uint32Array {
  const { accessor } = accessorView(document, buffers, index);
  requireCondition(accessor.type === 'SCALAR' && accessor.count >= 0 && Number.isSafeInteger(accessor.count), `index accessor ${index} must be SCALAR`);
  if (accessor.componentType === 5123) {
    const values = readAccessor(document, buffers, index);
    requireCondition(values instanceof Uint16Array, `index accessor ${index} must use unsigned short components`);
    return values;
  }
  requireCondition(accessor.componentType === 5125, `index accessor ${index} must use unsigned short or unsigned int components`);
  const { view, buffer } = accessorView(document, buffers, index);
  requireCondition(view.byteStride === undefined || view.byteStride === 4, `index accessor ${index} has unsupported byteStride`);
  const relativeOffset = accessor.byteOffset ?? 0;
  const offset = (view.byteOffset ?? 0) + relativeOffset;
  const bytes = accessor.count * 4;
  requireCondition(Number.isSafeInteger(offset) && offset >= 0 && offset % 4 === 0 && relativeOffset + bytes <= view.byteLength && offset + bytes <= buffer.byteLength, `index accessor ${index} exceeds its buffer view`);
  return new Uint32Array(buffer, offset, accessor.count);
}

/**
 * COLOR_0（glTF 2.0 §3.7.3.1）：VEC3/VEC4，float32 线性原值或 5121/5123 unsigned normalized。
 * 返回每顶点 RGBA 四分量、全部落在 [0,1]；越界/非有限/类型不符一律抛 Invalid GLB。
 */
function readVertexColors(document: GltfDocument, buffers: ArrayBuffer[], index: number, vertexCount: number): Float32Array {
  const { accessor, view, buffer } = accessorView(document, buffers, index);
  requireCondition(accessor.type === 'VEC3' || accessor.type === 'VEC4', `COLOR_0 accessor ${index} must be VEC3 or VEC4`);
  const componentType = accessor.componentType;
  const size = componentType === 5126 ? 4 : componentType === 5121 ? 1 : componentType === 5123 ? 2 : 0;
  requireCondition(size > 0, `COLOR_0 accessor ${index} has unsupported component type ${componentType}`);
  requireCondition(size === 4 || accessor.normalized === true, `COLOR_0 accessor ${index} integer components must set normalized=true`);
  const width = accessor.type === 'VEC4' ? 4 : 3;
  const elementBytes = width * size;
  const stride = view.byteStride ?? elementBytes;
  const count = accessor.count;
  requireCondition(count === vertexCount && vertexCount > 0, `COLOR_0 accessor ${index} count must match POSITION vertex count`);
  requireCondition(Number.isSafeInteger(stride) && stride >= elementBytes && stride % size === 0, `COLOR_0 accessor ${index} has invalid byteStride`);
  const relativeOffset = accessor.byteOffset ?? 0;
  const offset = (view.byteOffset ?? 0) + relativeOffset;
  const span = (count - 1) * stride + elementBytes;
  requireCondition(Number.isSafeInteger(offset) && offset >= 0 && offset % size === 0 && relativeOffset + span <= view.byteLength && offset + span <= buffer.byteLength, `COLOR_0 accessor ${index} exceeds its buffer view`);
  const data = new DataView(buffer);
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const base = offset + i * stride;
    for (let c = 0; c < 4; c++) {
      let value: number;
      if (c === 3 && width === 3) value = 1;
      else if (size === 4) value = data.getFloat32(base + c * size, true);
      else if (size === 1) value = data.getUint8(base + c) / 255;
      else value = data.getUint16(base + c * 2, true) / 65535;
      requireCondition(Number.isFinite(value) && value >= 0 && value <= 1, `COLOR_0 accessor ${index} color value out of [0,1] range or not finite`);
      out[i * 4 + c] = value;
    }
  }
  return out;
}

function buildPackedMesh(positions: Float32Array, normals: Float32Array, colors: Float32Array | undefined, indices: Uint16Array, color: [number, number, number, number], emissive: [number, number, number, number]): ModelMesh {
  const vertices = new Float32Array(positions.length + normals.length + positions.length / 3 * 2);
  for (let i = 0, j = 0; i < positions.length / 3; i++, j += 3) {
    vertices.set(positions.subarray(j, j + 3), i * 8);
    vertices.set(normals.subarray(j, j + 3), i * 8 + 3);
    vertices[i * 8 + 6] = 0;
    vertices[i * 8 + 7] = 0;
  }
  return { vertices, indices, color, emissive, ...(colors !== undefined ? { colors } : {}) };
}

function splitLargePrimitive(positions: Float32Array, normals: Float32Array, colors: Float32Array | undefined, indices: Uint16Array | Uint32Array, color: [number, number, number, number], emissive: [number, number, number, number]): ModelMesh[] {
  // 按三角形原序贪心装箱，不重排三角形、不重映射共享语义之外的顶点；每块 ≤ MODEL_MAX_SUBMESH_VERTICES。
  const result: ModelMesh[] = [];
  let remap = new Map<number, number>();
  let chunkOld: number[] = [];
  let chunkLocal: number[] = [];
  const flush = (): void => {
    if (chunkLocal.length === 0) return;
    const count = chunkOld.length;
    const subPos = new Float32Array(count * 3);
    const subNorm = new Float32Array(count * 3);
    const subColors = colors === undefined ? undefined : new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const src = chunkOld[i]!;
      subPos.set(positions.subarray(src * 3, src * 3 + 3), i * 3);
      subNorm.set(normals.subarray(src * 3, src * 3 + 3), i * 3);
      if (subColors !== undefined && colors !== undefined) subColors.set(colors.subarray(src * 4, src * 4 + 4), i * 4);
    }
    result.push(buildPackedMesh(subPos, subNorm, subColors, new Uint16Array(chunkLocal), color, emissive));
    remap = new Map();
    chunkOld = [];
    chunkLocal = [];
  };
  const pushVertex = (value: number): void => {
    let local = remap.get(value);
    if (local === undefined) {
      local = chunkOld.length;
      remap.set(value, local);
      chunkOld.push(value);
    }
    chunkLocal.push(local);
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]!, b = indices[t + 1]!, c = indices[t + 2]!;
    let fresh = (remap.has(a) ? 0 : 1) + (remap.has(b) || b === a ? 0 : 1);
    if (!remap.has(c) && c !== a && c !== b) fresh += 1;
    if (remap.size + fresh > MODEL_MAX_SUBMESH_VERTICES) flush();
    pushVertex(a);
    pushVertex(b);
    pushVertex(c);
  }
  flush();
  return result;
}

function parsePrimitive(document: GltfDocument, buffers: ArrayBuffer[], primitive: GltfPrimitive, meshIndex: number): ModelMesh[] {
  requireCondition((primitive.mode ?? 4) === 4 && primitive.indices !== undefined, `mesh ${meshIndex} must be indexed triangles`);
  const position = primitive.attributes.POSITION;
  const normal = primitive.attributes.NORMAL;
  requireCondition(position !== undefined && normal !== undefined, `mesh ${meshIndex} requires POSITION and NORMAL`);
  const positions = readAccessor(document, buffers, position);
  const normals = readAccessor(document, buffers, normal);
  const indices = readIndices(document, buffers, primitive.indices);
  requireCondition(positions instanceof Float32Array && normals instanceof Float32Array, `mesh ${meshIndex} has incompatible attributes`);
  const vertexCount = positions.length / 3;
  requireCondition(positions.length === normals.length && positions.length % 3 === 0 && vertexCount >= 1 && vertexCount < 4294967296, `mesh ${meshIndex} has invalid attribute counts`);
  requireCondition(indices.length > 0 && indices.length % 3 === 0 && indices.every(value => value < vertexCount), `mesh ${meshIndex} has invalid indices`);
  const material = primitive.material === undefined ? undefined : document.materials?.[primitive.material];
  const colorFactor = material?.pbrMetallicRoughness?.baseColorFactor;
  const emissiveFactor = material?.emissiveFactor;
  const color: [number, number, number, number] = colorFactor?.length === 4 && colorFactor.every(Number.isFinite) ? [colorFactor[0]!, colorFactor[1]!, colorFactor[2]!, colorFactor[3]!] : [1, 1, 1, 1];
  const emissive: [number, number, number, number] = emissiveFactor?.length === 3 && emissiveFactor.every(Number.isFinite) ? [emissiveFactor[0]!, emissiveFactor[1]!, emissiveFactor[2]!, 1] : [0, 0, 0, 1];
  const colorIndex = primitive.attributes.COLOR_0;
  const colors = colorIndex === undefined ? undefined : readVertexColors(document, buffers, colorIndex, vertexCount);
  if (vertexCount <= MODEL_MAX_SUBMESH_VERTICES) {
    return [buildPackedMesh(positions, normals, colors, new Uint16Array(indices), color, emissive)];
  }
  return splitLargePrimitive(positions, normals, colors, indices, color, emissive);
}

function parseMesh(document: GltfDocument, buffers: ArrayBuffer[], index: number): ModelMesh[] {
  const mesh = document.meshes[index];
  requireCondition(mesh !== undefined && Array.isArray(mesh.primitives) && mesh.primitives.length > 0, `mesh ${index} must have at least one primitive`);
  const submeshes: ModelMesh[] = [];
  for (const primitive of mesh.primitives) submeshes.push(...parsePrimitive(document, buffers, primitive, index));
  return submeshes;
}

function eulerQuaternion(values: Float32Array, offset: number): [number, number, number, number] {
  const x = values[offset]! / 2, y = values[offset + 1]! / 2, z = values[offset + 2]! / 2;
  const sx = Math.sin(x), cx = Math.cos(x), sy = Math.sin(y), cy = Math.cos(y), sz = Math.sin(z), cz = Math.cos(z);
  return [sx * cy * cz - cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz];
}

function quaternionSlerp(a: number[], b: number[], t: number): number[] {
  let dot = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!;
  const target = dot < 0 ? b.map(value => -value) : b;
  dot = Math.abs(dot);
  if (dot > 0.9995) {
    const result = a.map((value, index) => value + (target[index]! - value) * t);
    const length = Math.hypot(...result);
    return result.map(value => value / length);
  }
  const theta = Math.acos(dot), sin = Math.sin(theta);
  return a.map((value, index) => (value * Math.sin((1 - t) * theta) + target[index]! * Math.sin(t * theta)) / sin);
}

function quaternionMatrix(q: number[], scale: number[], base: Mat4): Mat4 {
  const [x = 0, y = 0, z = 0, w = 1] = q;
  const matrix = new Float32Array([
    (1 - 2 * (y * y + z * z)) * scale[0]!, 2 * (x * y + z * w) * scale[1]!, 2 * (x * z - y * w) * scale[2]!, 0,
    2 * (x * y - z * w) * scale[0]!, (1 - 2 * (x * x + z * z)) * scale[1]!, 2 * (y * z + x * w) * scale[2]!, 0,
    2 * (x * z + y * w) * scale[0]!, 2 * (y * z - x * w) * scale[1]!, (1 - 2 * (x * x + y * y)) * scale[2]!, 0,
    base[12]!, base[13]!, base[14]!, 1,
  ]);
  return matrix;
}

function animatedMatrix(base: Mat4, track: ModelClip['tracks'][number] | undefined, time: number): Mat4 {
  if (track === undefined) return base;
  const last = track.times.length - 1;
  let frame = 0;
  while (frame < last && track.times[frame + 1]! < time) frame++;
  const next = Math.min(last, frame + 1);
  const start = track.times[frame]!, end = track.times[next]!;
  const t = track.interpolation === 'STEP' || end === start ? 0 : Math.min(1, Math.max(0, (time - start) / (end - start)));
  const width = track.path === 'rotation' ? 3 : 3;
  const a = Array.from(track.values.subarray(frame * width, frame * width + width));
  const b = Array.from(track.values.subarray(next * width, next * width + width));
  if (track.path === 'rotation') return quaternionMatrix(quaternionSlerp(eulerQuaternion(track.values, frame * 3), eulerQuaternion(track.values, next * 3), t), [base[0]!, base[5]!, base[10]!], base);
  const values = a.map((value, index) => value + (b[index]! - value) * t);
  if (track.path === 'translation') {
    const result = new Float32Array(base);
    result[12] = values[0]!; result[13] = values[1]!; result[14] = values[2]!;
    return result;
  }
  const result = new Float32Array(base);
  result[0] = values[0]!; result[5] = values[1]!; result[10] = values[2]!;
  return result;
}

export function parseGLB(data: ArrayBuffer): CharacterModel {
  requireCondition(data.byteLength >= 20, 'file is too short');
  const view = new DataView(data);
  requireCondition(view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2, 'expected GLB 2.0 header');
  requireCondition(view.getUint32(8, true) === data.byteLength, 'header length mismatch');
  let offset = 12, json: GltfDocument | null = null, binary: ArrayBuffer | null = null;
  while (offset < data.byteLength) {
    requireCondition(offset + 8 <= data.byteLength, 'truncated chunk header');
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    offset += 8;
    requireCondition(Number.isSafeInteger(length) && offset + length <= data.byteLength, 'chunk exceeds file');
    if (type === 0x4e4f534a) {
      requireCondition(json === null && length % 4 === 0, 'invalid JSON chunk');
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, offset, length))) as GltfDocument;
    } else if (type === 0x004e4942) {
      requireCondition(binary === null && length % 4 === 0, 'invalid BIN chunk');
      binary = data.slice(offset, offset + length);
    }
    offset += length;
  }
  requireCondition(json !== null && binary !== null, 'GLB requires JSON and BIN chunks');
  const document = json;
  requireCondition(document.asset?.version === '2.0' && document.buffers?.length === 1, 'unsupported asset version or buffers');
  requireCondition(document.bufferViews !== undefined && document.accessors !== undefined && document.nodes?.length > 0, 'missing scene arrays');
  requireCondition(document.buffers[0]!.byteLength === binary.byteLength, 'buffer length mismatch');
  const buffers = [binary];
  const nodes: ModelNode[] = document.nodes.map((node, index) => {
    requireCondition(node.mesh === undefined || document.meshes[node.mesh] !== undefined, `node ${index} has an invalid mesh`);
    const submeshes = node.mesh !== undefined ? parseMesh(document, buffers, node.mesh) : undefined;
    return {
      name: node.name ?? `node-${index}`,
      children: node.children ?? [],
      local: trsMatrix(node),
      // W-120：不写 undefined 值（D-025 采甲：构造点条件展开，缺省即缺键）
      // W-247：单子网格时仅 mesh（键集与旧版一致）；多子网格时 mesh=首块、submeshes=全部块。
      ...(submeshes !== undefined ? { mesh: submeshes[0]!, ...(submeshes.length > 1 ? { submeshes } : {}) } : {}),
    };
  });
  for (let i = 0; i < nodes.length; i++) for (const child of nodes[i]!.children) requireCondition(nodes[child] !== undefined && child !== i, 'invalid node hierarchy');
  const clips = new Map<string, ModelClip>();
  for (const animation of document.animations ?? []) {
    const tracks: ModelClip['tracks'] = [];
    let duration = 0;
    for (const channel of animation.channels) {
      const sampler = animation.samplers[channel.sampler];
      requireCondition(sampler !== undefined && nodes[channel.target.node] !== undefined, 'invalid animation channel');
      requireCondition(['translation', 'rotation', 'scale'].includes(channel.target.path), 'unsupported animation path');
      const times = readAccessor(document, buffers, sampler.input);
      const values = readAccessor(document, buffers, sampler.output);
      requireCondition(times instanceof Float32Array && values instanceof Float32Array && times.length > 0, 'animation requires float accessors');
      const width = channel.target.path === 'rotation' ? 3 : 3;
      requireCondition(values.length === times.length * width && times.every((time, index) => Number.isFinite(time) && time >= 0 && (index === 0 || time > times[index - 1]!)), 'invalid animation sampling data');
      duration = Math.max(duration, times[times.length - 1]!);
      tracks.push({ node: channel.target.node, path: channel.target.path as ModelClip['tracks'][number]['path'], times, values, interpolation: sampler.interpolation === 'STEP' ? 'STEP' : 'LINEAR' });
    }
    if (animation.name !== undefined) clips.set(animation.name, { duration, loop: animation.name === 'idle' || animation.name === 'move', tracks });
  }
  const roots = document.scene === undefined ? [0] : document.scenes?.[document.scene]?.nodes ?? [0];
  requireCondition(roots.length > 0 && roots.every(index => nodes[index] !== undefined), 'invalid scene roots');
  return { roots, nodes, clips };
}

function rotationXMatrix(angle: number): Mat4 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

function applyGait(base: Mat4, name: string, gait: RenderGait | undefined): Mat4 {
  if (gait === undefined) return base;
  const moving = gait.grounded && gait.speed > 0.08;
  const strength = Math.min(1, gait.speed / 5.5);
  const swing = moving ? Math.sin(gait.phase) * 0.72 * strength : 0;
  let angle = 0;
  if (/^leg-L$/.test(name)) angle = gait.grounded ? swing : -0.5;
  else if (/^leg-R$/.test(name)) angle = gait.grounded ? -swing : -0.5;
  else if (/^shin-L$/.test(name)) angle = gait.grounded ? Math.max(0, -swing) * 1.15 : 0.85;
  else if (/^shin-R$/.test(name)) angle = gait.grounded ? Math.max(0, swing) * 1.15 : 0.85;
  if (angle !== 0) return multiplyMat4(base, rotationXMatrix(angle));
  if (name === 'pelvis' && moving) {
    const bob = new Float32Array(base);
    bob[13] = bob[13]! + Math.abs(Math.sin(gait.phase)) * 0.045 * strength;
    return bob;
  }
  return base;
}

export function sampleCharacterModel(model: CharacterModel, clip: string | undefined, time: number, entityMatrix: Mat4, gait?: RenderGait): Array<{ node: ModelNode; matrix: Mat4 }> {
  const animation = clip === undefined ? undefined : model.clips.get(clip);
  const sampleTime = animation ? Math.min(animation.duration, Math.max(0, animation.loop ? time % (animation.duration || 1) : time)) : 0;
  const local = model.nodes.map((node, index) => animatedMatrix(node.local, animation?.tracks.find(candidate => candidate.node === index && candidate.path !== 'translation'), sampleTime));
  const output: Array<{ node: ModelNode; matrix: Mat4 }> = [];
  const visit = (index: number, parent: Mat4): void => {
    const node = model.nodes[index]!;
    const track = animation?.tracks.find(candidate => candidate.node === index && candidate.path === 'translation');
    const matrix = multiplyMat4(parent, track === undefined ? applyGait(local[index]!, node.name, gait) : animatedMatrix(node.local, track, sampleTime));
    if (node.mesh !== undefined) output.push({ node, matrix: multiplyMat4(entityMatrix, matrix) });
    for (const child of node.children) visit(child, matrix);
  };
  for (const root of model.roots) visit(root, identityMatrix());
  return output;
}
