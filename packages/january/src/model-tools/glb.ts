/**
 * January 公共建模工具 · GLB 2.0 打包（阶段十五 W-250 · B8 最小公共化）
 *
 * 来源：`games/pelican-courier/src/model/glb.ts` 已验证的纯代码 GLB 打包，抽为公共面并**补齐 W-247 能力**：
 * 1. **COLOR_0 顶点色**（float32 VEC4，与 `parseGLB` 的 `readVertexColors` 对齐）；
 * 2. **多 primitive**（一个 mesh 可含多组 顶点/索引/材质，对应一个节点的多个子网格）；
 * 3. **大网格**（顶点数 > 65535 时自动写 uint32 索引 5125，交由 `parseGLB.splitLargePrimitive` 拆分）。
 *
 * 向后兼容承诺（有测试钉死）：**只给单 `mesh`、无顶点色的旧式输入，产出的 GLB 字节与 W-250 之前的
 * 鹈鹕实现逐字节相同**。因此既有产物、既有视觉证据与旧锚不受影响。
 *
 * 边界：不新增依赖；不写外部资源；不做动画/蒙皮（沿用 `parseGLB` 的 CLIP 能力，由调用方另行提供）。
 */

import type { MeshData } from './mesh.js';
import { meshIssues } from './mesh.js';

/**
 * RGBA 颜色（0..1）。
 *
 * 注意：不复用 `types.ts` 的 `RGB`（那里是历史命名的 **4** 元组），也不导出同名 `RGB`，
 * 避免包根 `export *` 出现同名冲突；自发光用内联三元组类型。
 */
export type RGBA = [number, number, number, number];

/** 单个 primitive：一份网格 + 一份材质（可带顶点色）。 */
export interface MeshPrimitive {
  readonly mesh: MeshData;
  /** 材质基色；缺省 [1,1,1,1]。 */
  readonly color?: RGBA;
  /** 自发光；缺省 [0,0,0]。 */
  readonly emissive?: readonly [number, number, number];
  /**
   * 顶点色（COLOR_0）：长度必须是顶点数×4（RGBA）或×3（RGB，alpha 补 1），值域 0..1。
   * 与 `mesh.pos.length/3` 必须严格配比，否则抛 `RangeError`。
   */
  readonly vertexColors?: readonly number[];
}

/** 一个装配节点：可挂单网格（旧式）或多 primitive（新式），二者互斥。 */
export interface RigPartSpec {
  readonly name: string;
  /** 父节点名；缺省挂根（`name === 'root'` 时自身为根）。 */
  readonly parent?: string;
  /** 局部变换（4×4 列主序）；缺省单位矩阵。 */
  readonly local?: Float32Array;
  /** 旧式：单网格。 */
  readonly mesh?: MeshData;
  /** 新式：多 primitive。与 `mesh` 互斥。 */
  readonly primitives?: readonly MeshPrimitive[];
  /** 旧式单网格的材质基色；缺省 [1,1,1,1]。 */
  readonly color?: RGBA;
  /** 旧式单网格的自发光；缺省 [0,0,0]。 */
  readonly emissive?: readonly [number, number, number];
  /** 旧式单网格的顶点色（COLOR_0），语义与 `MeshPrimitive.vertexColors` 相同。 */
  readonly vertexColors?: readonly number[];
}

/** 索引类型阈值：顶点数超过此值时必须用 uint32 索引。 */
export const GLB_UINT16_VERTEX_LIMIT = 65535;

/** 打包结果：`bytes` 为完整 GLB，`order` 为 DFS 前序节点名（与 `parseGLB` 的 nodes 顺序一致）。 */
export interface GLBBuildResult {
  readonly bytes: ArrayBuffer;
  readonly order: readonly string[];
}

function matToQuat(m: Float32Array): [number, number, number, number] {
  const m00 = m[0]!, m01 = m[4]!, m02 = m[8]!;
  const m10 = m[1]!, m11 = m[5]!, m12 = m[9]!;
  const m20 = m[2]!, m21 = m[6]!, m22 = m[10]!;
  const trace = m00 + m11 + m22;
  let x = 0, y = 0, z = 0, w = 1;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
}

const IDENTITY4 = (): Float32Array => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** 把节点规格归一成 primitive 列表（旧式单网格 = 一个 primitive）。 */
function primitivesOf(spec: RigPartSpec): readonly MeshPrimitive[] {
  if (spec.mesh !== undefined && spec.primitives !== undefined) {
    throw new TypeError(`part ${spec.name}: mesh 与 primitives 互斥，只能给一个`);
  }
  if (spec.primitives !== undefined) {
    if (spec.primitives.length === 0) throw new RangeError(`part ${spec.name}: primitives 不能为空数组`);
    return spec.primitives;
  }
  if (spec.mesh !== undefined) {
    return [{
      mesh: spec.mesh,
      ...(spec.color ? { color: spec.color } : {}),
      ...(spec.emissive ? { emissive: spec.emissive } : {}),
      ...(spec.vertexColors ? { vertexColors: spec.vertexColors } : {}),
    }];
  }
  return [];
}

/** 校验单个 primitive（结构 + 顶点色配比/值域）。非法输入抛错（fail-closed，不产出坏 GLB）。 */
function validatePrimitive(partName: string, primitive: MeshPrimitive, index: number): void {
  const where = primitive2Where(partName, index);
  const issues = meshIssues(primitive.mesh);
  if (issues.length > 0) throw new RangeError(`${where}: 网格不合法 —— ${issues.join('；')}`);
  const vertexCount = primitive.mesh.pos.length / 3;
  if (vertexCount === 0) throw new RangeError(`${where}: 顶点数为 0（空网格不能打包）`);
  if (primitive.vertexColors !== undefined) {
    const len = primitive.vertexColors.length;
    if (len !== vertexCount * 4 && len !== vertexCount * 3) {
      throw new RangeError(`${where}: vertexColors 长度 ${len} 必须等于顶点数 ${vertexCount} × 4 或 × 3`);
    }
    for (const value of primitive.vertexColors) {
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new RangeError(`${where}: vertexColors 存在越界或非有限值（要求 0..1）`);
      }
    }
  }
  for (const [label, triple] of [['color', primitive.color], ['emissive', primitive.emissive]] as const) {
    if (triple === undefined) continue;
    const need = label === 'color' ? 4 : 3;
    if (triple.length !== need) throw new RangeError(`${where}: ${label} 必须为 ${need} 个分量，收到 ${triple.length}`);
    for (const value of triple) {
      if (!Number.isFinite(value)) throw new RangeError(`${where}: ${label} 存在非有限值`);
    }
  }
}

function primitive2Where(partName: string, index: number): string {
  return `part ${partName} primitive[${index}]`;
}

/**
 * 打包一个 GLB 2.0 文件。
 *
 * @param parts 任意顺序的节点描述；按 `parent` 关系做 DFS 前序重排，使 `parseGLB` 的 nodes 顺序与
 *              本函数的 `order` 严格一致（`setModel` 依赖该一致性）。
 * @returns `bytes` 可直接 `parseGLB(bytes)`；`order` 可用于断言。
 * @throws {TypeError} 节点重名、`mesh`/`primitives` 同时给出、父节点缺失、节点树成环
 * @throws {RangeError} 空 parts、孤立节点、空网格、顶点色配比/值域非法、材质分量数错
 */
export function buildGLB(parts: readonly RigPartSpec[]): GLBBuildResult {
  const byName = new Map<string, RigPartSpec>();
  for (const p of parts) {
    if (byName.has(p.name)) throw new TypeError(`Duplicate part name: ${p.name}`);
    byName.set(p.name, p);
  }
  const root = byName.get('root') ?? parts[0];
  if (!root) throw new RangeError('Empty parts');

  const childMap = new Map<string, RigPartSpec[]>();
  for (const p of parts) {
    const parentName = p.name === root.name ? undefined : (p.parent ?? root.name);
    if (parentName === undefined) continue;
    if (!byName.has(parentName)) throw new TypeError(`Missing parent ${parentName} for ${p.name}`);
    const arr = childMap.get(parentName) ?? [];
    arr.push(p);
    childMap.set(parentName, arr);
  }

  const ordered: RigPartSpec[] = [];
  const onPath = new Set<string>();
  const done = new Set<string>();
  const dfs = (spec: RigPartSpec): void => {
    if (done.has(spec.name)) return;
    if (onPath.has(spec.name)) throw new TypeError(`Cycle in node tree at ${spec.name}`);
    onPath.add(spec.name);
    ordered.push(spec);
    for (const c of childMap.get(spec.name) ?? []) dfs(c);
    onPath.delete(spec.name);
    done.add(spec.name);
  };
  dfs(root);
  if (ordered.length !== parts.length) {
    const orphans = parts.filter((p) => !done.has(p.name)).map((p) => p.name);
    throw new RangeError(`Unreachable nodes in rig: ${orphans.join(', ')}`);
  }

  const nodeIndex = new Map<string, number>();
  ordered.forEach((s, i) => nodeIndex.set(s.name, i));

  const bufferViews: Array<Record<string, number>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const meshes: Array<Record<string, unknown>> = [];
  const materials: Array<Record<string, unknown>> = [];
  const binChunks: Array<{ bytes: Uint8Array; length: number }> = [];
  let binLength = 0;

  const pushBytes = (bytes: Uint8Array, length: number): number => {
    const offset = (binLength + 3) & ~3;
    binLength = offset + length;
    binChunks.push({ bytes, length });
    const viewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: length });
    return viewIndex;
  };

  const meshIndexOfNode = new Map<string, number>();

  ordered.forEach((spec) => {
    const primitives = primitivesOf(spec);
    if (primitives.length === 0) return;
    const primitiveDocs: Array<Record<string, unknown>> = [];
    primitives.forEach((primitive, primitiveIndex) => {
      validatePrimitive(spec.name, primitive, primitiveIndex);
      const m = primitive.mesh;
      const vCount = m.pos.length / 3;
      // 大网格：超过 uint16 上限自动切 uint32（W-247 parser 的 splitLargePrimitive 负责拆分）
      const useUint32 = vCount > GLB_UINT16_VERTEX_LIMIT;
      const pBytes = new Uint8Array(new Float32Array(m.pos).buffer);
      const nBytes = new Uint8Array(new Float32Array(m.norm).buffer);
      const pView = pushBytes(pBytes, pBytes.byteLength);
      const nView = pushBytes(nBytes, nBytes.byteLength);
      const pAcc = accessors.length;
      accessors.push({ bufferView: pView, componentType: 5126, count: vCount, type: 'VEC3' });
      const nAcc = accessors.length;
      accessors.push({ bufferView: nView, componentType: 5126, count: vCount, type: 'VEC3' });

      const attributes: Record<string, number> = { POSITION: pAcc, NORMAL: nAcc };

      // COLOR_0 插在 NORMAL 之后、indices 之前：保证「无顶点色」时字节布局与旧实现完全一致
      if (primitive.vertexColors !== undefined) {
        const rgba: number[] = [];
        const stride = primitive.vertexColors.length / vCount;
        for (let v = 0; v < vCount; v++) {
          rgba.push(
            primitive.vertexColors[v * stride]!,
            primitive.vertexColors[v * stride + 1]!,
            primitive.vertexColors[v * stride + 2]!,
            stride === 4 ? primitive.vertexColors[v * stride + 3]! : 1,
          );
        }
        const cBytes = new Uint8Array(new Float32Array(rgba).buffer);
        const cView = pushBytes(cBytes, cBytes.byteLength);
        attributes.COLOR_0 = accessors.length;
        accessors.push({ bufferView: cView, componentType: 5126, count: vCount, type: 'VEC4' });
      }

      const iBytes = useUint32
        ? new Uint8Array(new Uint32Array(m.idx).buffer)
        : new Uint8Array(new Uint16Array(m.idx).buffer);
      const iView = pushBytes(iBytes, iBytes.byteLength);
      const iAcc = accessors.length;
      accessors.push({
        bufferView: iView,
        componentType: useUint32 ? 5125 : 5123,
        count: m.idx.length,
        type: 'SCALAR',
      });

      const col = primitive.color ?? [1, 1, 1, 1];
      const em = primitive.emissive ?? [0, 0, 0];
      const matIdx = materials.length;
      materials.push({
        pbrMetallicRoughness: { baseColorFactor: [col[0], col[1], col[2], col[3]], metallicFactor: 0, roughnessFactor: 1 },
        emissiveFactor: [em[0], em[1], em[2]],
      });
      primitiveDocs.push({ attributes, indices: iAcc, material: matIdx, mode: 4 });
    });
    meshIndexOfNode.set(spec.name, meshes.length);
    meshes.push({ primitives: primitiveDocs });
  });

  const jsonNodes = ordered.map((spec) => {
    const local = spec.local ?? IDENTITY4();
    const children = (childMap.get(spec.name) ?? []).map((c) => nodeIndex.get(c.name)!);
    const node: Record<string, unknown> = {
      name: spec.name,
      translation: [local[12]!, local[13]!, local[14]!],
      rotation: matToQuat(local),
    };
    if (children.length > 0) node.children = children;
    const mi = meshIndexOfNode.get(spec.name);
    if (mi !== undefined) node.mesh = mi;
    return node;
  });

  const doc = {
    asset: { version: '2.0', generator: 'xiaoyue-pelican-procedural' },
    buffers: [{ byteLength: 0 }], // placeholder，下面按补齐后的长度回填
    bufferViews,
    accessors,
    materials,
    meshes,
    nodes: jsonNodes,
    scenes: [{ nodes: [nodeIndex.get(root.name)!] }],
    scene: 0,
  };

  const paddedBinLen = (binLength + 3) & ~3;
  const bin = new Uint8Array(paddedBinLen);
  let cursor = 0;
  for (const ch of binChunks) {
    cursor = (cursor + 3) & ~3;
    bin.set(ch.bytes.subarray(0, ch.length), cursor);
    cursor += ch.length;
  }
  (doc.buffers[0] as { byteLength: number }).byteLength = paddedBinLen;

  let jsonText = JSON.stringify(doc);
  while (jsonText.length % 4 !== 0) jsonText += ' ';
  const jsonBytes = new TextEncoder().encode(jsonText);
  const total = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jsonBytes.byteLength).set(jsonBytes);
  const binHeader = 20 + jsonBytes.byteLength;
  dv.setUint32(binHeader, bin.byteLength, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  new Uint8Array(out, binHeader + 8, bin.byteLength).set(bin);

  return { bytes: out, order: ordered.map((s) => s.name) };
}

/** 读取 GLB 容器里的 JSON 文档（只读解析，用于证据/自检；不做完整 glTF 校验）。 */
export function readGLBJson(bytes: ArrayBuffer): Record<string, unknown> {
  const view = new DataView(bytes);
  if (bytes.byteLength < 20) throw new RangeError('GLB 太短');
  if (view.getUint32(0, true) !== 0x46546c67) throw new RangeError('GLB 魔术字不符');
  if (view.getUint32(4, true) !== 2) throw new RangeError('GLB 版本必须为 2');
  const jsonLength = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new RangeError('首个 chunk 必须是 JSON');
  const text = new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength));
  return JSON.parse(text) as Record<string, unknown>;
}
