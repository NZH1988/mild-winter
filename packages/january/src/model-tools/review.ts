/**
 * January 公共建模工具 · 多机位审阅辅助（阶段十五 W-250 · B8 最小公共化）
 *
 * 来源：`games/pelican-courier/scripts/render-building-showcase.mjs` / `building-showcase-entry.ts`
 * 里「多机位特写」的**通用部分**——机位定义与矩阵计算。浏览器脚本本身（无头 Edge + CDP）留在游戏/证据侧，
 * 不进公共包（否则等于把 G1 浏览器取证路径焊进引擎）。
 *
 * 提供什么：
 * - `boundsOfMeshes`：由网格算包围盒（自动机位取景用）。
 * - `orbitReviewShots`：围绕包围盒生成 6 个标准机位（前/后/左/右/顶/等距）。
 * - `shotMatrices`：机位 → view / projection / viewProjection（复用 `math3d.ts` 的 `lookAtMat4`/`perspectiveMat4`）。
 * - `projectPoint`：世界点 → 归一化设备坐标与像素坐标（无头断言「东西在画面里」用）。
 *
 * 纯函数、无 IO、无外部资源；不依赖任何渲染器实例。
 */

import { lookAtMat4, multiplyMat4, perspectiveMat4, transformPoint } from '../math3d.js';
import type { Aabb, Mat4, Vec3 } from '../types.js';
import { clamp, lerp3, vec3 } from '../types.js';
import type { MeshData } from './mesh.js';

/** 一个审阅机位。 */
export interface ReviewShot {
  readonly name: string;
  readonly position: Vec3;
  readonly target: Vec3;
  /** 上方向；缺省 +Y。 */
  readonly up: Vec3;
  /** 垂直视场角（弧度）；缺省 60°。 */
  readonly fov: number;
  readonly near: number;
  readonly far: number;
  /** 输出画布尺寸（像素）。 */
  readonly width: number;
  readonly height: number;
}

export interface ReviewShotOptions {
  /** 输出宽（像素）；缺省 320。 */
  readonly width?: number;
  /** 输出高（像素）；缺省 180。 */
  readonly height?: number;
  /** 视场角（弧度）；缺省 π/3。 */
  readonly fov?: number;
  /** 机位距离对包围球半径的倍数；缺省 2.6。 */
  readonly distanceScale?: number;
  /** 只取这些机位（缺省全部 6 个）。 */
  readonly only?: readonly ReviewShotName[];
}

export type ReviewShotName = 'front' | 'back' | 'left' | 'right' | 'top' | 'iso';

/** 标准机位顺序（与输出数组顺序一致）。 */
export const REVIEW_SHOT_ORDER: readonly ReviewShotName[] = ['front', 'back', 'left', 'right', 'top', 'iso'];

/** 由若干网格求合并包围盒（无顶点时返回原点零盒）。 */
export function boundsOfMeshes(meshes: readonly MeshData[]): Aabb {
  let min = vec3(Infinity, Infinity, Infinity);
  let max = vec3(-Infinity, -Infinity, -Infinity);
  let any = false;
  for (const mesh of meshes) {
    for (let i = 0; i < mesh.pos.length; i += 3) {
      any = true;
      const x = mesh.pos[i]!, y = mesh.pos[i + 1]!, z = mesh.pos[i + 2]!;
      if (x < min.x) min = vec3(x, min.y, min.z);
      if (y < min.y) min = vec3(min.x, y, min.z);
      if (z < min.z) min = vec3(min.x, min.y, z);
      if (x > max.x) max = vec3(x, max.y, max.z);
      if (y > max.y) max = vec3(max.x, y, max.z);
      if (z > max.z) max = vec3(max.x, max.y, z);
    }
  }
  if (!any) return { min: vec3(), max: vec3() };
  return { min, max };
}

/** 包围盒中心。 */
export function boundsCenter(bounds: Aabb): Vec3 {
  return vec3(
    (bounds.min.x + bounds.max.x) / 2,
    (bounds.min.y + bounds.max.y) / 2,
    (bounds.min.z + bounds.max.z) / 2,
  );
}

/** 包围球半径（半对角线长；退化盒返回 0）。 */
export function boundsRadius(bounds: Aabb): number {
  const dx = bounds.max.x - bounds.min.x;
  const dy = bounds.max.y - bounds.min.y;
  const dz = bounds.max.z - bounds.min.z;
  return Math.hypot(dx, dy, dz) / 2;
}

const UNIT_DIRECTIONS: Record<ReviewShotName, Vec3> = {
  front: vec3(0, 0, 1),
  back: vec3(0, 0, -1),
  left: vec3(-1, 0, 0),
  right: vec3(1, 0, 0),
  top: vec3(0, 1, 0.0001),
  iso: vec3(1, 0.85, 1),
};

/**
 * 围绕包围盒生成标准机位（相机在 `center + dir × radius × distanceScale` 处看向中心）。
 *
 * @throws {RangeError} `distanceScale`/`fov` 非正，或宽高非正整数
 */
export function orbitReviewShots(bounds: Aabb, options: ReviewShotOptions = {}): ReviewShot[] {
  const width = options.width ?? 320;
  const height = options.height ?? 180;
  const fov = options.fov ?? Math.PI / 3;
  const distanceScale = options.distanceScale ?? 2.6;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`orbitReviewShots：width/height 必须是正整数，收到 ${width}×${height}`);
  }
  if (!(fov > 0) || !Number.isFinite(fov)) throw new RangeError(`orbitReviewShots：fov 必须为正有限数，收到 ${fov}`);
  if (!(distanceScale > 0) || !Number.isFinite(distanceScale)) {
    throw new RangeError(`orbitReviewShots：distanceScale 必须为正有限数，收到 ${distanceScale}`);
  }
  const center = boundsCenter(bounds);
  const radius = boundsRadius(bounds);
  const distance = Math.max(radius * distanceScale, 1e-3);
  const names = options.only ?? REVIEW_SHOT_ORDER;
  return names.map((name) => {
    const dir = UNIT_DIRECTIONS[name];
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const position = vec3(
      center.x + (dir.x / len) * distance,
      center.y + (dir.y / len) * distance,
      center.z + (dir.z / len) * distance,
    );
    return {
      name,
      position,
      target: center,
      up: name === 'top' ? vec3(0, 0, -1) : vec3(0, 1, 0),
      fov,
      near: Math.max(distance / 1000, 1e-3),
      far: Math.max(distance * 4, (boundsRadius(bounds) || 1) * 4),
      width,
      height,
    };
  });
}

/** 机位的三个矩阵（列主序，可直接传给 `WebGL3DRenderer` 之外的任何 GL 管线/断言）。 */
export interface ReviewShotMatrices {
  readonly view: Mat4;
  readonly projection: Mat4;
  readonly viewProjection: Mat4;
}

/** 由机位算 view/projection/viewProjection。 */
export function shotMatrices(shot: ReviewShot): ReviewShotMatrices {
  const view = lookAtMat4(shot.position, shot.target, shot.up);
  const projection = perspectiveMat4(shot.fov, shot.width / shot.height, shot.near, shot.far);
  return { view, projection, viewProjection: multiplyMat4(projection, view) };
}

/** 世界点在机位下的投影结果。 */
export interface ProjectedPoint {
  /** 归一化设备坐标（-1..1，y 向上）。 */
  readonly ndc: Vec3;
  /** 视口像素坐标（左上为原点，y 向下）。 */
  readonly pixel: { readonly x: number; readonly y: number };
  /** 线性深度（view 空间 -z，正数表示在相机前方）。 */
  readonly depth: number;
}

/** 世界点 → NDC / 像素 / 深度。 */
export function projectPoint(shot: ReviewShot, point: Vec3): ProjectedPoint {
  const { view, projection } = shotMatrices(shot);
  const eye = transformPoint(view, point);
  const clip = transformPoint(projection, eye);
  const ndc = vec3(clip.x, clip.y, clip.z);
  return {
    ndc,
    pixel: {
      x: ((ndc.x + 1) / 2) * shot.width,
      y: ((1 - ndc.y) / 2) * shot.height,
    },
    depth: -eye.z,
  };
}

/** 该点是否落在画面内且未被近/远平面裁掉。 */
export function isPointVisible(shot: ReviewShot, point: Vec3, margin = 0): boolean {
  const projected = projectPoint(shot, point);
  const m = clamp(margin, 0, 1);
  const lo = -1 - m;
  const hi = 1 + m;
  return projected.depth >= shot.near
    && projected.depth <= shot.far
    && projected.ndc.x >= lo && projected.ndc.x <= hi
    && projected.ndc.y >= lo && projected.ndc.y <= hi;
}

/** 机位在包围盒上取景后，把目标点平移到画面中心（便于对比同一物体不同角度）。 */
export function recenterShot(shot: ReviewShot, point: Vec3): ReviewShot {
  return { ...shot, target: vec3(point.x, point.y, point.z) };
}

/** 沿「目标→机位」方向按比例推近/拉远（ratio > 1 拉远，< 1 推近）。 */
export function zoomShot(shot: ReviewShot, ratio: number): ReviewShot {
  if (!(ratio > 0) || !Number.isFinite(ratio)) throw new RangeError(`zoomShot：ratio 必须为正有限数，收到 ${ratio}`);
  return { ...shot, position: lerp3(shot.target, shot.position, ratio) };
}
