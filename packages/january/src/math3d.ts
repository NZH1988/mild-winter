import { add3, clamp, cross3, dot3, len3, mul3, norm3, sub3, vec3 } from './types.js';
import type { AimRay, Camera3D, Mat4, Vec2, Vec3 } from './types.js';

export const identityMat4 = (): Mat4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] = a[row]! * b[col * 4]! + a[4 + row]! * b[col * 4 + 1]! + a[8 + row]! * b[col * 4 + 2]! + a[12 + row]! * b[col * 4 + 3]!;
    }
  }
  return out;
}

export function perspectiveMat4(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

export function lookAtMat4(eye: Vec3, target: Vec3, up: Vec3 = { x: 0, y: 1, z: 0 }): Mat4 {
  const z = norm3(sub3(eye, target));
  const x = norm3(cross3(up, z));
  const y = cross3(z, x);
  return new Float32Array([
    x.x, y.x, z.x, 0,
    x.y, y.y, z.y, 0,
    x.z, y.z, z.z, 0,
    -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
  ]);
}

export function invertMat4(m: Mat4): Mat4 {
  const out = new Float32Array(16);
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!;
  const a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!;
  const a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return identityMat4();
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const w = m[3]! * p.x + m[7]! * p.y + m[11]! * p.z + m[15]!;
  return {
    x: (m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!) / (w || 1),
    y: (m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!) / (w || 1),
    z: (m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!) / (w || 1),
  };
}

export function normalMat3FromMat4(m: Mat4): Float32Array {
  const inv = invertMat4(m);
  return new Float32Array([inv[0]!, inv[4]!, inv[8]!, inv[1]!, inv[5]!, inv[9]!, inv[2]!, inv[6]!, inv[10]!]);
}

export function composeMat4(pos: Vec3, yaw: number, pitch: number, scale: Vec3): Mat4 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const model = new Float32Array([
    cy * scale.x, 0, -sy * scale.x, 0,
    -sy * sp * scale.y, cp * scale.y, -cy * sp * scale.y, 0,
    sy * cp * scale.z, sp * scale.z, cy * cp * scale.z, 0,
    pos.x, pos.y, pos.z, 1,
  ]);
  return model;
}

/* ────────────────────────────────────────────────────────────────────────────
 * W-248 · 方向与相机的**唯一口径**（January）
 *
 * 为什么有这一节：January 里「前向／右向／相机位置」过去散落在三处手算
 * （`sin(h),cos(h)`、`h+π`、肩部偏移），游戏作者容易把符号搞反——本仓 W-247 之前的
 * 两次「左右反了」就是这类手算事故。现在把口径收成三个纯函数 + 一个工厂 + 一个检查器，
 * 下面这段文档就是**约定本身**（有测试逐条钉住，见 tests/renderer/camera-direction.test.ts）。
 *
 * 坐标系与约定：
 *   · 右手系，**y 轴向上**；俯仰角为正表示**向下看**（forward.y = -sin(pitch)）。
 *   · **yaw 绕 +Y 轴右手旋转**：yaw=0 前向 = +Z；yaw=+π/2 前向 = +X；yaw=+π 前向 = -Z；yaw=-π/2 前向 = -X。
 *   · **右向 = 前向 × (+Y)**（与渲染的 lookAtMat4 视图 x 轴同源）：yaw=0 右向 = -X；yaw=+π/2 右向 = +Z。
 *   · 鼠标右拖（look.x > 0）→ 引擎把 yaw 调小（engine/core.ts:608 `camera.yaw -= input.look.x * 0.0025`）
 *     → 前向朝**右向**一侧转，即「往右看」；与《鹈鹕外卖员》「鼠标右拖向右看」是同一类约定。
 *
 * Camera3D 的**两套轨道（双轨保留）**——不删旧字段、不破坏已有调用：
 *   A 轨道「orbit」（引擎默认 useCameraAim=false）：
 *       权威 = target / yaw / pitch / distance；**position 由 cameraOrbit 派生**。
 *   B 轨道「aim」（useCameraAim=true）：
 *       权威 = yaw / pitch / distance / fov；position / target / aim 每帧由 resolveCameraPose 派生
 *       （带肩部偏移），**不满足 A 轨道的 orbit 等式**。
 *   渲染侧（renderer/index.ts:643）只看 position / target（lookAtMat4）；yaw/pitch/distance 是仿真侧权威。
 *
 * 防呆三件套：createCamera3D（统一构造）＋ camera3DConsistencyIssues（按轨查自洽）＋ 本段口径文档。
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 水平前向（单位向量，y=0）。yaw=0 → +Z；yaw=+π/2 → +X；yaw=-π/2 → -X。
 * 与 lookAtMat4 的视图坐标系一致：相机从 position 看向 target 时，视线方向即本函数在对应 pitch 下的取值。
 */
export function forwardFromYaw(yaw: number): Vec3 {
  return { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
}

/**
 * 水平右向（单位向量，y=0）＝ **前向 × (+Y)**。yaw=0 → -X；yaw=+π/2 → +Z；yaw=π → +X。
 * 与 `movementToWorld` 的 move.x、lookAtMat4 视图矩阵的 x 轴同源。
 */
export function rightFromYaw(yaw: number): Vec3 {
  const forward = forwardFromYaw(yaw);
  return { x: -forward.z, y: 0, z: forward.x };
}

/**
 * 带俯仰的前向（相机看出去的方向，单位向量）。pitch > 0 = **向下看**（y 分量 = -sin(pitch)）。
 * 与 A 轨道的 `cameraOrbit` 同源：position = target − forward(yaw,pitch) · distance。
 */
export function forwardFromYawPitch(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return { x: Math.sin(yaw) * cp, y: -Math.sin(pitch), z: Math.cos(yaw) * cp };
}

/** 兼容旧名：与 `forwardFromYaw` 同一公式、逐位相同（旧调用零影响）。 */
export function yawDirection(yaw: number): Vec3 {
  return forwardFromYaw(yaw);
}

export function movementToWorld(move: Vec2, yaw: number): Vec3 {
  const forward = forwardFromYaw(yaw);
  const right = rightFromYaw(yaw);
  return add3(mul3(right, move.x), mul3(forward, move.y));
}

/**
 * A 轨道（orbit）的相机位置：`position = target − forward(yaw,pitch) · distance`。
 *
 * **算式刻意冻结**：本函数是既有像素锚（lowpoly-3d 逐字节比对）的路径，
 * 若改写成 `target − forwardFromYawPitch(...) · distance`，会引入 ~3.5e-15 的末位漂移
 * （sin(yaw+π) 与 −sin(yaw) 的末位差），有可能打破逐字节锚。故保持原表达式不动，
 * 只在文档里声明它与唯一口径同源——一致性由测试逐位钉住。
 */
export function cameraOrbit(camera: { target: Vec3; yaw: number; pitch: number; distance: number }): Vec3 {
  const cp = Math.cos(camera.pitch);
  const orbitYaw = camera.yaw + Math.PI;
  return add3(camera.target, {
    x: Math.sin(orbitYaw) * cp * camera.distance,
    y: Math.sin(camera.pitch) * camera.distance,
    z: Math.cos(orbitYaw) * cp * camera.distance,
  });
}

export const CAMERA_DEFAULT_DISTANCE = 8;
export const CAMERA_MIN_DISTANCE = 3.8;
export const CAMERA_MAX_DISTANCE = 12;
export const CAMERA_ZOOM_SCALE = 0.005;
export const CAMERA_SIMULATION_ASPECT = 16 / 9;

export interface DeterministicCameraPose {
  position: Vec3;
  target: Vec3;
  distance: number;
  aim: AimRay;
}

export function resolveCameraPose(playerPos: Vec3, camera: Camera3D): DeterministicCameraPose {
  const distance = clamp(Number.isFinite(camera.distance) ? camera.distance : CAMERA_DEFAULT_DISTANCE, CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE);
  const fov = Number.isFinite(camera.fov) && camera.fov > 0 ? camera.fov : Math.PI / 3;
  // W-248：前向改用唯一口径 `forwardFromYawPitch`（与原 `norm3(rotateYawPitch((0,0,1), yaw, -pitch))` 逐位相同，已用 2 万随机样本 + 88 边界点实测，见 tests/renderer/camera-direction.test.ts）。
  const forward = norm3(forwardFromYawPitch(camera.yaw, camera.pitch));
  const right = norm3(cross3(forward, vec3(0, 1, 0)));
  const origin = add3(playerPos, vec3(0, 1.15, 0));
  const target = add3(origin, mul3(forward, 32));
  let position: Vec3;
  if (camera.firstPerson) {
    position = add3(origin, mul3(forward, 0.12));
  } else {
    const shoulder = clamp(0.2 * Math.tan(fov / 2) * distance * CAMERA_SIMULATION_ASPECT, 0.45, 1.6);
    position = add3(origin, add3(mul3(forward, -distance), add3(mul3(right, shoulder), vec3(0, 0.2, 0))));
  }
  return { position, target, distance, aim: { origin: position, direction: norm3(sub3(target, position)) } };
}

export function rayFromCamera(camera: { position: Vec3; target: Vec3; yaw: number; pitch: number; distance: number; fov: number }, ndc: Vec2, aspect: number): { origin: Vec3; direction: Vec3 } {
  const forward = norm3(sub3(camera.target, camera.position));
  const right = norm3(cross3({ x: 0, y: 1, z: 0 }, forward));
  const up = cross3(forward, right);
  const tan = Math.tan(camera.fov / 2);
  const direction = norm3(add3(add3(forward, mul3(right, ndc.x * tan * aspect)), mul3(up, ndc.y * tan)));
  return { origin: camera.position, direction };
}

export function angleLerp(a: number, b: number, t: number): number {
  const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + delta * clamp(t, 0, 1);
}

export function rotateY(v: Vec3, yaw: number): Vec3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: c * v.x + s * v.z, y: v.y, z: -s * v.x + c * v.z };
}

export function rotateYawPitch(v: Vec3, yaw: number, pitch: number): Vec3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  return {
    x: cy * v.x - sy * sp * v.y + sy * cp * v.z,
    y: cp * v.y + sp * v.z,
    z: -sy * v.x - cy * sp * v.y + cy * cp * v.z,
  };
}

export function distanceToSegment(point: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub3(b, a);
  const denominator = dot3(ab, ab);
  if (denominator === 0) return len3(sub3(point, a));
  const t = clamp(dot3(sub3(point, a), ab) / denominator, 0, 1);
  return len3(sub3(point, add3(a, mul3(ab, t))));
}

/* ────────────────────────────────────────────────────────────────────────────
 * W-248 · 统一相机工厂（createCamera3D）＋ 双轨一致性检查器
 *
 * 工厂的**权威字段**：`target` / `yaw` / `pitch` / `distance`（＋ `fov`/`near`/`far`）；
 * `position` 一律由 `cameraOrbit` 派生（逐位等于引擎现行轨道值），
 * 因此工厂产物天然满足 `position / target / yaw / pitch / distance` 互相自洽。
 *
 * 坏值策略：
 *   · 非有限数、fov ≤ 0、near ≤ 0、far ≤ near → **抛 RangeError**（坏值失败关闭，不静默兜底）。
 *   · distance 为正有限但超界 → **夹取**到 [CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE]
 *     （与引擎现行 resolveCameraPose 的夹取一致）；夹取后 position 与 distance 仍然自洽。
 * ──────────────────────────────────────────────────────────────────────────── */

export const CAMERA_DEFAULT_FOV = Math.PI / 3;
export const CAMERA_DEFAULT_NEAR = 0.1;
export const CAMERA_DEFAULT_FAR = 150;

export interface Camera3DFactoryOptions {
  /** A 轨道的注视点（世界坐标）。 */
  target: Vec3;
  /** 绕 +Y 的右手旋转角（弧度）：0 → 前向 +Z；+π/2 → 前向 +X。 */
  yaw: number;
  /** 俯仰角（弧度）：> 0 向下看。 */
  pitch: number;
  /** 相机到注视点的距离：超界自动夹到 [CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE]。 */
  distance: number;
  /** 视场角（弧度），缺省 CAMERA_DEFAULT_FOV。 */
  fov?: number;
  near?: number;
  far?: number;
  firstPerson?: boolean;
}

export function createCamera3D(options: Camera3DFactoryOptions): Camera3D {
  const { target } = options;
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.z)) {
    throw new RangeError('createCamera3D: target 必须是有限三分量');
  }
  if (!Number.isFinite(options.yaw)) throw new RangeError('createCamera3D: yaw 必须是有限数');
  if (!Number.isFinite(options.pitch)) throw new RangeError('createCamera3D: pitch 必须是有限数');
  if (!Number.isFinite(options.distance) || options.distance <= 0) throw new RangeError('createCamera3D: distance 必须是正有限数');
  const fov = options.fov ?? CAMERA_DEFAULT_FOV;
  const near = options.near ?? CAMERA_DEFAULT_NEAR;
  const far = options.far ?? CAMERA_DEFAULT_FAR;
  if (!Number.isFinite(fov) || fov <= 0) throw new RangeError('createCamera3D: fov 必须是正有限数');
  if (!Number.isFinite(near) || near <= 0) throw new RangeError('createCamera3D: near 必须是正有限数');
  if (!Number.isFinite(far) || far <= near) throw new RangeError('createCamera3D: far 必须是有限数且大于 near');

  const distance = clamp(options.distance, CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE);
  const camera: Camera3D = {
    position: cameraOrbit({ target, yaw: options.yaw, pitch: options.pitch, distance }),
    target: { x: target.x, y: target.y, z: target.z },
    yaw: options.yaw,
    pitch: options.pitch,
    distance,
    fov,
    near,
    far,
  };
  if (options.firstPerson !== undefined) camera.firstPerson = options.firstPerson;
  return camera;
}

/** 相机轨道：A 轨道（orbit，position 由 cameraOrbit 派生）｜B 轨道（aim，position/target 由 resolveCameraPose 派生）。 */
export type Camera3DTrack = 'orbit' | 'aim';

export interface Camera3DConsistencyIssue {
  /** 出问题的字段名。 */
  field: string;
  /** 人类可读的说明。 */
  detail: string;
}

/** 一致性判定的绝对容差（世界坐标单位为米）。 */
export const CAMERA_CONSISTENCY_EPSILON = 1e-6;

/**
 * 双轨防呆检查器：按轨道检查 `Camera3D` 的字段是否自洽。
 *
 * · `track='orbit'`（A 轨道，默认）：检查 position 是否等于 `cameraOrbit` 派生值、
 *   `|target − position|` 是否等于 distance、`target − position` 方向是否等于 `forwardFromYawPitch(yaw,pitch)`。
 * · `track='aim'`（B 轨道）：position/target 每帧由 `resolveCameraPose` 派生（带肩部偏移），
 *   **不适用 orbit 等式**；只检查形状与瞄准向量（aimOrigin/aimDirection 为单位向量）。
 *
 * 返回空数组＝自洽。纯只读：不修改任何相机状态。
 */
export function camera3DConsistencyIssues(camera: Camera3D, track: Camera3DTrack = 'orbit'): Camera3DConsistencyIssue[] {
  const issues: Camera3DConsistencyIssue[] = [];
  const finiteVec = (v: Vec3 | undefined): boolean => v !== undefined && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
  if (!finiteVec(camera.position)) issues.push({ field: 'position', detail: 'position 必须是有限三分量' });
  if (!finiteVec(camera.target)) issues.push({ field: 'target', detail: 'target 必须是有限三分量' });
  if (!Number.isFinite(camera.yaw)) issues.push({ field: 'yaw', detail: 'yaw 必须是有限数' });
  if (!Number.isFinite(camera.pitch)) issues.push({ field: 'pitch', detail: 'pitch 必须是有限数' });
  if (!Number.isFinite(camera.distance) || camera.distance <= 0) issues.push({ field: 'distance', detail: 'distance 必须是正有限数' });
  if (!Number.isFinite(camera.fov) || camera.fov <= 0) issues.push({ field: 'fov', detail: 'fov 必须是正有限数' });
  if (!Number.isFinite(camera.near) || camera.near <= 0) issues.push({ field: 'near', detail: 'near 必须是正有限数' });
  if (!Number.isFinite(camera.far) || camera.far <= camera.near) issues.push({ field: 'far', detail: 'far 必须是有限数且大于 near' });
  if (issues.length > 0) return issues;

  if (track === 'orbit') {
    const expected = cameraOrbit(camera);
    const drift = Math.max(
      Math.abs(expected.x - camera.position.x),
      Math.abs(expected.y - camera.position.y),
      Math.abs(expected.z - camera.position.z),
    );
    if (drift > CAMERA_CONSISTENCY_EPSILON) {
      issues.push({ field: 'position', detail: `position 与 orbit 派生值漂移 ${drift.toExponential(3)}（A 轨道下 position 应由 cameraOrbit 派生）` });
    }
    const span = len3(sub3(camera.target, camera.position));
    if (Math.abs(span - camera.distance) > CAMERA_CONSISTENCY_EPSILON) {
      issues.push({ field: 'distance', detail: `|target-position| = ${span.toFixed(6)} 与 distance = ${camera.distance} 不一致` });
    }
    const direction = norm3(sub3(camera.target, camera.position));
    const forward = forwardFromYawPitch(camera.yaw, camera.pitch);
    if (dot3(direction, forward) < 1 - 1e-5) {
      issues.push({ field: 'target', detail: 'target→position 方向与 forwardFromYawPitch(yaw,pitch) 不一致（yaw/pitch 与 position/target 不同源）' });
    }
  } else {
    if (camera.aimOrigin !== undefined && !finiteVec(camera.aimOrigin)) {
      issues.push({ field: 'aimOrigin', detail: 'aimOrigin 必须是有限三分量' });
    }
    if (camera.aimDirection !== undefined) {
      if (!finiteVec(camera.aimDirection)) {
        issues.push({ field: 'aimDirection', detail: 'aimDirection 必须是有限三分量' });
      } else if (Math.abs(len3(camera.aimDirection) - 1) > CAMERA_CONSISTENCY_EPSILON) {
        issues.push({ field: 'aimDirection', detail: 'aimDirection 必须是单位向量' });
      }
    }
  }
  return issues;
}
