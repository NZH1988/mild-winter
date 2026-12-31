/**
 * January 公共建模工具 · 网格原语与合并/变换（阶段十五 W-250 · B8 最小公共化）
 *
 * 来源：`games/pelican-courier/src/model/mesh.ts` 中已验证的纯代码几何（鹈鹕实跑验证），
 * 只抽**通用、无游戏专属规则**的部分。游戏专属内容（建筑配色/POI/道路/角色 hero/scarf/车轮弧板）
 * 明确留在游戏侧，不进本模块。
 *
 * 设计边界：
 * - 本模块只做 CPU 侧几何生成与合并，产出 `MeshData`（扁平数组，直接喂给 `buildGLB`）。
 * - 向量/矩阵**不重复造**：公共面直接使用 January 已有 `types.ts`（Vec3/Mat4/vec3/norm3/...）与
 *   `math3d.ts`（multiplyMat4/transformPoint/...）。本文件内仅有私有扁平数组 helper（供顶点批量运算）。
 * - 顶点上限按 uint32 索引预算（`MAX_MESH_VERTICES`），不再沿用鹈鹕的 65535 硬限——
 *   GLB 层超过 65535 顶点时自动写 uint32 索引（5125），由 `parseGLB` 的 `splitLargePrimitive` 拆分（W-247 能力）。
 * - 无外部依赖、无外部资源。
 */

/** 三角形网格（扁平）：`pos`/`norm` 各为 3×顶点数，`idx` 为 3×三角形数。 */
export interface MeshData {
  pos: number[];
  norm: number[];
  idx: number[];
}

/** uint32 索引预算下的顶点上限（2^32-1，实际受内存限制）。 */
export const MAX_MESH_VERTICES = 0xffffffff;

/** 退化三角形面积平方阈值（低于此值视为退化，polishMesh 时丢弃）。 */
export const DEGENERATE_AREA_EPSILON = 1e-11;

export const emptyMesh = (): MeshData => ({ pos: [], norm: [], idx: [] });

/* ─────────────── 私有：扁平数组向量运算（仅供本模块批量顶点处理） ─────────────── */

type A3 = [number, number, number];

const a3 = (x: number, y: number, z: number): A3 => [x, y, z];
const aAdd = (a: A3, b: A3): A3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const aSub = (a: A3, b: A3): A3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const aMul = (a: A3, s: number): A3 => [a[0] * s, a[1] * s, a[2] * s];
const aDot = (a: A3, b: A3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const aCross = (a: A3, b: A3): A3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const aLen = (a: A3): number => Math.hypot(a[0], a[1], a[2]);
const aNorm = (a: A3): A3 => {
  const l = aLen(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
};
const aLerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Catmull-Rom 样条：控制点数组 + t∈[0,1]。点数 <2 时返回首点。 */
function catmullRom(points: A3[], t: number): A3 {
  const n = points.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1) return points[0]!;
  const seg = Math.max(0, Math.min(1, t)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(seg));
  const u = seg - i;
  const p0 = points[Math.max(0, i - 1)]!;
  const p1 = points[i]!;
  const p2 = points[i + 1]!;
  const p3 = points[Math.min(n - 1, i + 2)]!;
  const u2 = u * u;
  const u3 = u2 * u;
  const out: A3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    out[k] = 0.5 * (
      2 * p1[k]! +
      (-p0[k]! + p2[k]!) * u +
      (2 * p0[k]! - 5 * p1[k]! + 4 * p2[k]! - p3[k]!) * u2 +
      (-p0[k]! + 3 * p1[k]! - 3 * p2[k]! + p3[k]!) * u3
    );
  }
  return out;
}

/** 点应用 4×4 矩阵（列主序，与 January Mat4 一致）。 */
function applyPointTo3(m: Float32Array, p: A3): A3 {
  return [
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  ];
}

/** 方向应用 4×4 矩阵的线性部分（跳过平移）。 */
function applyDirTo3(m: Float32Array, d: A3): A3 {
  return [
    m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
    m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
    m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
  ];
}

/**
 * 合并多个网格为一个（索引按顶点偏移重排）。
 *
 * 用途：把若干原语拼成一个可打包网格；与 `buildGLB` 的多 primitive 是两种组织方式
 * （合并＝一个 primitive 一份材质；多 primitive＝一个 mesh 多个材质/子网格）。
 *
 * @throws {RangeError} 顶点数超过 `MAX_MESH_VERTICES`
 */
export function meshFromParts(parts: MeshData[]): MeshData {
  const out = emptyMesh();
  for (const p of parts) {
    const base = out.pos.length / 3;
    for (let i = 0; i < p.pos.length; i++) out.pos.push(p.pos[i]!);
    for (let i = 0; i < p.norm.length; i++) out.norm.push(p.norm[i]!);
    for (let i = 0; i < p.idx.length; i++) out.idx.push(p.idx[i]! + base);
  }
  const vertexCount = out.pos.length / 3;
  if (vertexCount > MAX_MESH_VERTICES) {
    throw new RangeError(`meshFromParts：合并后顶点数 ${vertexCount} 超过上限 ${MAX_MESH_VERTICES}`);
  }
  return out;
}

/** 刚体变换整个网格（位置走全矩阵，法线走线性部分并重新归一化）。 */
export function transformMesh(m: MeshData, mat: Float32Array): MeshData {
  const out: MeshData = { pos: new Array(m.pos.length), norm: new Array(m.norm.length), idx: m.idx.slice() };
  for (let i = 0; i < m.pos.length; i += 3) {
    const p = applyPointTo3(mat, [m.pos[i]!, m.pos[i + 1]!, m.pos[i + 2]!]);
    out.pos[i] = p[0]; out.pos[i + 1] = p[1]; out.pos[i + 2] = p[2];
    const n = aNorm(applyDirTo3(mat, [m.norm[i]!, m.norm[i + 1]!, m.norm[i + 2]!]));
    out.norm[i] = n[0]; out.norm[i + 1] = n[1]; out.norm[i + 2] = n[2];
  }
  return out;
}

/**
 * 抛光网格：先按最终绕序丢弃退化三角形，再按面积权重累加平滑法线，最后按法线校绕序
 * （法线与绕序严格同源，避免背光/黑面）。
 *
 * @param flipAll 是否整体翻转三角形绕序（参数曲面原始朝内时用 true）
 */
export function polishMesh(m: MeshData, flipAll = false): MeshData {
  const vCount = m.pos.length / 3;
  const buckets = new Map<string, number>();
  const weldOf = new Int32Array(vCount);
  const weldedPos: A3[] = [];
  for (let i = 0; i < vCount; i++) {
    const x = m.pos[i * 3]!, y = m.pos[i * 3 + 1]!, z = m.pos[i * 3 + 2]!;
    const key = `${Math.round(x * 20000)}_${Math.round(y * 20000)}_${Math.round(z * 20000)}`;
    let id = buckets.get(key);
    if (id === undefined) {
      id = weldedPos.length;
      buckets.set(key, id);
      weldedPos.push([x, y, z]);
    }
    weldOf[i] = id;
  }
  const accum = new Float64Array(weldedPos.length * 3).fill(0);
  const tris: Array<[number, number, number]> = [];
  for (let i = 0; i < m.idx.length; i += 3) {
    const a = m.idx[i]!;
    const b = flipAll ? m.idx[i + 2]! : m.idx[i + 1]!;
    const c = flipAll ? m.idx[i + 1]! : m.idx[i + 2]!;
    const p0: A3 = [m.pos[a * 3]!, m.pos[a * 3 + 1]!, m.pos[a * 3 + 2]!];
    const p1: A3 = [m.pos[b * 3]!, m.pos[b * 3 + 1]!, m.pos[b * 3 + 2]!];
    const p2: A3 = [m.pos[c * 3]!, m.pos[c * 3 + 1]!, m.pos[c * 3 + 2]!];
    const n = aCross(aSub(p1, p0), aSub(p2, p0));
    if (aLen(n) < DEGENERATE_AREA_EPSILON) continue;
    tris.push([a, b, c]);
    for (const vi of [a, b, c]) {
      const w = weldOf[vi]! * 3;
      accum[w]! += n[0]; accum[w + 1]! += n[1]; accum[w + 2]! += n[2];
    }
  }
  const smoothNorm: A3[] = [];
  for (let w = 0; w < weldedPos.length; w++) {
    smoothNorm.push(aNorm([accum[w * 3]!, accum[w * 3 + 1]!, accum[w * 3 + 2]!]));
  }
  const normArr: number[] = new Array(vCount * 3).fill(0);
  for (let i = 0; i < vCount; i++) {
    const n = smoothNorm[weldOf[i]!]!;
    normArr[i * 3] = n[0]; normArr[i * 3 + 1] = n[1]; normArr[i * 3 + 2] = n[2];
  }
  const outIdx: number[] = [];
  for (const [a, b, c] of tris) {
    const p0: A3 = [m.pos[a * 3]!, m.pos[a * 3 + 1]!, m.pos[a * 3 + 2]!];
    const p1: A3 = [m.pos[b * 3]!, m.pos[b * 3 + 1]!, m.pos[b * 3 + 2]!];
    const p2: A3 = [m.pos[c * 3]!, m.pos[c * 3 + 1]!, m.pos[c * 3 + 2]!];
    const faceN = aCross(aSub(p1, p0), aSub(p2, p0));
    const va = a * 3, vb = b * 3, vc = c * 3;
    const vn: A3 = [
      normArr[va]! + normArr[vb]! + normArr[vc]!,
      normArr[va + 1]! + normArr[vb + 1]! + normArr[vc + 1]!,
      normArr[va + 2]! + normArr[vb + 2]! + normArr[vc + 2]!,
    ];
    if (aDot(faceN, vn) < 0) outIdx.push(a, c, b);
    else outIdx.push(a, b, c);
  }
  return { pos: m.pos.slice(), norm: normArr, idx: outIdx };
}

/** 参数网格曲面：`fn(u,v)`，u/v∈[0,1]，生成 nu×nv 四边形格。`flip=true` 表示原始朝内需翻转。 */
export function gridSurface(nu: number, nv: number, fn: (u: number, v: number) => A3, flip = false): MeshData {
  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const p = fn(i / nu, j / nv);
      pos.push(p[0], p[1], p[2]);
      norm.push(0, 1, 0);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j;
      const b = (i + 1) * (nv + 1) + j;
      const c = (i + 1) * (nv + 1) + (j + 1);
      const d = i * (nv + 1) + (j + 1);
      idx.push(a, b, d, b, c, d);
    }
  }
  return polishMesh({ pos, norm, idx }, flip);
}

export interface TubeOptions {
  radialSegs?: number;
  samples?: number;
  capStart?: boolean;
  capEnd?: boolean;
  /** 截面函数：t∈[0,1]，返回 [侧向半径, 另一轴半径] 或统一标量半径。 */
  radius: (t: number) => number | [number, number];
  /** 初始截面参考方向提示。 */
  hintUp?: A3;
}

/** 沿 Catmull-Rom 曲线的平行输运圆/椭圆管（无扭转跳变），可选两端风扇端盖。 */
export function tubeAlong(points: A3[], opts: TubeOptions): MeshData {
  if (points.length < 2) throw new RangeError(`tubeAlong：至少需要 2 个控制点，收到 ${points.length}`);
  const radial = opts.radialSegs ?? 16;
  const totalLen = (() => { let s = 0; for (let i = 1; i < points.length; i++) s += aLen(aSub(points[i]!, points[i - 1]!)); return s; })();
  const samples = opts.samples ?? Math.max(12, Math.ceil(totalLen * 90));
  const centers: A3[] = [];
  const tangents: A3[] = [];
  for (let i = 0; i <= samples; i++) centers.push(catmullRom(points, i / samples));
  for (let i = 0; i <= samples; i++) {
    const a = centers[Math.max(0, i - 1)]!, b = centers[Math.min(samples, i + 1)]!;
    tangents.push(aNorm(aSub(b, a)));
  }
  const normals: A3[] = [];
  const binormals: A3[] = [];
  let prevN = opts.hintUp ? aNorm(opts.hintUp) : (Math.abs(tangents[0]![1]) < 0.9 ? [0, 1, 0] as A3 : [1, 0, 0] as A3);
  prevN = aNorm(aSub(prevN, aMul(tangents[0]!, aDot(prevN, tangents[0]!))));
  for (let i = 0; i <= samples; i++) {
    const T = tangents[i]!;
    const proj = aSub(prevN, aMul(T, aDot(prevN, T)));
    const N = aLen(proj) > 1e-8 ? aNorm(proj) : prevN;
    normals.push(N);
    binormals.push(aNorm(aCross(T, N)));
    prevN = N;
  }

  const parts: MeshData[] = [];
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const r = opts.radius(t);
    const rx = Array.isArray(r) ? r[0] : r;
    const rz = Array.isArray(r) ? r[1] : r;
    const C = centers[i]!, N = normals[i]!, B = binormals[i]!;
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const p = aAdd(C, aAdd(aMul(N, Math.cos(a) * rx), aMul(B, Math.sin(a) * rz)));
      pos.push(p[0], p[1], p[2]);
    }
  }
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = (i + 1) * (radial + 1) + j;
      const c = b + 1;
      const d = a + 1;
      idx.push(a, b, d, b, c, d);
    }
  }
  const normArr: number[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const r = opts.radius(t);
    const rx = Array.isArray(r) ? r[0] : r;
    const rz = Array.isArray(r) ? r[1] : r;
    const N = normals[i]!, B = binormals[i]!;
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const n = aNorm(aAdd(aMul(N, Math.cos(a) / Math.max(rx, 1e-4)), aMul(B, Math.sin(a) / Math.max(rz, 1e-4))));
      normArr.push(n[0], n[1], n[2]);
    }
  }
  const bodyIdx: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!, b = idx[i + 1]!, c = idx[i + 2]!;
    const p0: A3 = [pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!];
    const p1: A3 = [pos[b * 3]!, pos[b * 3 + 1]!, pos[b * 3 + 2]!];
    const p2: A3 = [pos[c * 3]!, pos[c * 3 + 1]!, pos[c * 3 + 2]!];
    const fn = aCross(aSub(p1, p0), aSub(p2, p0));
    const vn: A3 = [
      normArr[a * 3]! + normArr[b * 3]! + normArr[c * 3]!,
      normArr[a * 3 + 1]! + normArr[b * 3 + 1]! + normArr[c * 3 + 1]!,
      normArr[a * 3 + 2]! + normArr[b * 3 + 2]! + normArr[c * 3 + 2]!,
    ];
    if (aLen(fn) > DEGENERATE_AREA_EPSILON) {
      if (aDot(fn, vn) < 0) bodyIdx.push(a, c, b); else bodyIdx.push(a, b, c);
    }
  }
  parts.push({ pos, norm: normArr, idx: bodyIdx });

  const cap = (ringIndex: number, flip: boolean): MeshData => {
    const C = centers[ringIndex]!, T = tangents[ringIndex]!;
    const sign = flip ? -1 : 1;
    const t = ringIndex / samples;
    const r = opts.radius(t);
    const rx = Array.isArray(r) ? r[0] : r;
    const rz = Array.isArray(r) ? r[1] : r;
    const N = normals[ringIndex]!, B = binormals[ringIndex]!;
    const cpos: number[] = [C[0] + T[0] * 0.001 * sign, C[1] + T[1] * 0.001 * sign, C[2] + T[2] * 0.001 * sign];
    const cnorm: number[] = [T[0] * sign, T[1] * sign, T[2] * sign];
    const cidx: number[] = [];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const p = aAdd(C, aAdd(aMul(N, Math.cos(a) * rx), aMul(B, Math.sin(a) * rz)));
      cpos.push(p[0] + T[0] * 0.001 * sign, p[1] + T[1] * 0.001 * sign, p[2] + T[2] * 0.001 * sign);
      cnorm.push(T[0] * sign, T[1] * sign, T[2] * sign);
    }
    for (let j = 1; j <= radial; j++) {
      if (sign > 0) cidx.push(0, j, j + 1); else cidx.push(0, j + 1, j);
    }
    return { pos: cpos, norm: cnorm, idx: cidx };
  };
  if (opts.capStart !== false) parts.push(cap(0, true));
  if (opts.capEnd !== false) parts.push(cap(samples, false));
  return meshFromParts(parts);
}

/** 两点间直线圆管。 */
export function pipeBetween(a: A3, b: A3, r: number, radialSegs = 12): MeshData {
  if (!(r > 0)) throw new RangeError(`pipeBetween：半径必须为正数，收到 ${r}`);
  return tubeAlong([a, b], { radius: () => r, radialSegs, samples: 2, hintUp: [1, 0, 0] });
}

/** 轴对齐椭球（精确椭球法线，最顺滑）。 */
export function ellipsoid(rx: number, ry: number, rz: number, segs = 28, rings = 18, center: A3 = [0, 0, 0]): MeshData {
  if (!(rx > 0) || !(ry > 0) || !(rz > 0)) {
    throw new RangeError(`ellipsoid：三个半径都必须为正数，收到 ${rx},${ry},${rz}`);
  }
  const m = gridSurface(segs, rings, (u, v) => {
    const th = u * Math.PI, ph = v * Math.PI * 2;
    return [rx * Math.sin(th) * Math.cos(ph), ry * Math.cos(th), rz * Math.sin(th) * Math.sin(ph)];
  }, true);
  for (let i = 0; i < m.pos.length; i += 3) {
    const x = m.pos[i]!, y = m.pos[i + 1]!, z = m.pos[i + 2]!;
    const n = aNorm([x / (rx * rx), y / (ry * ry), z / (rz * rz)]);
    m.norm[i] = n[0]; m.norm[i + 1] = n[1]; m.norm[i + 2] = n[2];
  }
  const shifted = transformMesh(m, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, center[0], center[1], center[2], 1]));
  for (let i = 0; i < shifted.pos.length; i += 3) {
    const x = shifted.pos[i]!, y = shifted.pos[i + 1]!, z = shifted.pos[i + 2]!;
    const n = aNorm([x / (rx * rx), y / (ry * ry), z / (rz * rz)]);
    shifted.norm[i] = n[0]; shifted.norm[i + 1] = n[1]; shifted.norm[i + 2] = n[2];
  }
  return shifted;
}

/** 圆环：`axis='x'` 环面在 YZ 平面，`axis='y'` 环面在 XZ 平面；`arc` 默认整圈。 */
export function torus(R: number, r: number, axis: 'x' | 'y' = 'x', arc = Math.PI * 2, radialSegs = 44, tubeSegs = 14): MeshData {
  if (!(R > 0) || !(r > 0)) throw new RangeError(`torus：R 与 r 都必须为正数，收到 R=${R}, r=${r}`);
  return gridSurface(radialSegs, tubeSegs, (u, v) => {
    const a = u * arc, b = v * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    if (axis === 'x') return [r * sb, (R + r * cb) * ca, (R + r * cb) * sa];
    return [(R + r * cb) * ca, r * sb, (R + r * cb) * sa];
  }, axis === 'y');
}

/** 轴对齐长方体（每面独立顶点，平面法线，各面绕序按法线校正）。 */
export function boxMesh(w: number, h: number, d: number, center: A3 = [0, 0, 0]): MeshData {
  if (!(w > 0) || !(h > 0) || !(d > 0)) {
    throw new RangeError(`boxMesh：三边长度都必须为正数，收到 ${w},${h},${d}`);
  }
  const x = w / 2, y = h / 2, z = d / 2;
  const corners: A3[] = [
    [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
    [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],
  ];
  const faces: Array<[number, number, number, number, A3]> = [
    [4, 5, 6, 7, [0, 0, 1]],
    [1, 0, 3, 2, [0, 0, -1]],
    [5, 1, 2, 6, [1, 0, 0]],
    [0, 4, 7, 3, [-1, 0, 0]],
    [7, 6, 2, 3, [0, 1, 0]],
    [0, 1, 5, 4, [0, -1, 0]],
  ];
  const pos: number[] = [], norm: number[] = [], idx: number[] = [];
  for (const [a, b, c, d2, n] of faces) {
    const base = pos.length / 3;
    for (const ci of [a, b, c, d2]) {
      const p = corners[ci]!;
      pos.push(p[0] + center[0], p[1] + center[1], p[2] + center[2]);
      norm.push(n[0], n[1], n[2]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const outIdx: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i]!, b = idx[i + 1]!, c = idx[i + 2]!;
    const p0: A3 = [pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!];
    const p1: A3 = [pos[b * 3]!, pos[b * 3 + 1]!, pos[b * 3 + 2]!];
    const p2: A3 = [pos[c * 3]!, pos[c * 3 + 1]!, pos[c * 3 + 2]!];
    const fn = aCross(aSub(p1, p0), aSub(p2, p0));
    const vn: A3 = [norm[a * 3]!, norm[a * 3 + 1]!, norm[a * 3 + 2]!];
    if (aDot(fn, vn) < 0) outIdx.push(a, c, b); else outIdx.push(a, b, c);
  }
  return { pos, norm, idx: outIdx };
}

/** 校验网格结构自洽（长度配比、索引越界、非有限数）。返回问题清单（空数组＝合法）。 */
export function meshIssues(m: MeshData): string[] {
  const issues: string[] = [];
  if (m.pos.length % 3 !== 0) issues.push(`pos 长度 ${m.pos.length} 不是 3 的倍数`);
  if (m.norm.length !== m.pos.length) issues.push(`norm 长度 ${m.norm.length} 与 pos 长度 ${m.pos.length} 不匹配`);
  if (m.idx.length % 3 !== 0) issues.push(`idx 长度 ${m.idx.length} 不是 3 的倍数`);
  const vertexCount = m.pos.length / 3;
  let badNonFinite = 0;
  for (const v of m.pos) if (!Number.isFinite(v)) badNonFinite++;
  for (const v of m.norm) if (!Number.isFinite(v)) badNonFinite++;
  if (badNonFinite > 0) issues.push(`存在 ${badNonFinite} 个非有限数值`);
  let outOfRange = 0;
  for (const i of m.idx) if (!Number.isInteger(i) || i < 0 || i >= vertexCount) outOfRange++;
  if (outOfRange > 0) issues.push(`存在 ${outOfRange} 个越界/非整数索引（顶点数 ${vertexCount}）`);
  return issues;
}
