import { add3, clamp, dot3, len3, mul3, norm3, sub3, vec3 } from '../types.js';
import type { Aabb, Collider, CollisionFilter, Entity3D, PhysicsBody, Vec3 } from '../types.js';
import { DEFAULT_FILTER } from '../types.js';

export interface SweepHit { time: number; normal: Vec3; point: Vec3 }
export interface Obb { center: Vec3; halfExtents: Vec3; yaw: number; pitch: number }
export interface PhysicsTuning { moveSpeed: number; acceleration: number; airAcceleration: number; gravity: number; terminalVelocity: number; jumpSpeed: number; coyoteFrames: number; jumpBufferFrames: number }

export function createPhysicsBody(overrides: Partial<PhysicsBody> = {}): PhysicsBody {
  const pos = overrides.pos ? { ...overrides.pos } : vec3();
  const mass = overrides.mass ?? (overrides.invMass === undefined ? 1 : overrides.invMass > 0 ? 1 / overrides.invMass : 0);
  const invMass = mass > 0 ? 1 / mass : 0;
  const body: PhysicsBody = {
    pos,
    prevPos: { ...pos },
    vel: vec3(),
    aabb: { min: vec3(-0.4, 0, -0.4), max: vec3(0.4, 1.8, 0.4) },
    grounded: false,
    wasGrounded: false,
    coyoteFrames: 0,
    jumpBufferFrames: 0,
    friction: 0.86,
    restitution: 0,
    moveInput: vec3(),
    jumpPressed: false,
    controlLockFrames: 0,
    collisionFilter: { ...DEFAULT_FILTER },
    ...overrides,
    mass,
    invMass,
  };
  body.pos = { ...pos };
  body.prevPos = overrides.prevPos ? { ...overrides.prevPos } : { ...pos };
  body.vel = { ...(overrides.vel ?? vec3()) };
  body.aabb = overrides.aabb
    ? { min: { ...overrides.aabb.min }, max: { ...overrides.aabb.max } }
    : { min: vec3(-0.4, 0, -0.4), max: vec3(0.4, 1.8, 0.4) };
  body.moveInput = { ...(overrides.moveInput ?? vec3()) };
  body.collisionFilter = { ...(overrides.collisionFilter ?? DEFAULT_FILTER) };
  return body;
}

export function aabbFromBody(body: PhysicsBody): Aabb {
  return { min: add3(body.pos, body.aabb.min), max: add3(body.pos, body.aabb.max) };
}

export function aabbFromCenter(center: Vec3, halfExtents: Vec3): Aabb {
  return { min: sub3(center, halfExtents), max: add3(center, halfExtents) };
}

export function aabbCenter(a: Aabb): Vec3 {
  return mul3(add3(a.min, a.max), 0.5);
}

export function aabbExtents(a: Aabb): Vec3 {
  return mul3(sub3(a.max, a.min), 0.5);
}

export function aabbOverlap(a: Aabb, b: Aabb): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y && a.min.z < b.max.z && a.max.z > b.min.z;
}

export function pointInAabb(point: Vec3, box: Aabb): boolean {
  return point.x >= box.min.x && point.x <= box.max.x && point.y >= box.min.y && point.y <= box.max.y && point.z >= box.min.z && point.z <= box.max.z;
}

/**
 * W-282（阶段十九 SB-06）：`sweepAabb` 平行轴（`|delta| < 1e-12`）的边界容差。
 * 口径与 `aabbOverlap` 的严格不等号一致——贴合（含浮点残差 ≤ 本容差）不算在盒内、不构成穿透；
 * 只作用于「运动轴平行」的 slab 判定，不放宽运动轴的真实阻挡，也不改盒子尺寸。
 */
const SWEEP_PARALLEL_EPSILON = 1e-9;

export function sweepAabb(start: Vec3, end: Vec3, box: Aabb): SweepHit | null {
  const delta = sub3(end, start);
  if (start.x > box.min.x && start.x < box.max.x && start.y > box.min.y && start.y < box.max.y && start.z > box.min.z && start.z < box.max.z) {
    const axis = Math.abs(delta.x) > Math.abs(delta.y) && Math.abs(delta.x) > Math.abs(delta.z) ? 'x' : Math.abs(delta.y) > Math.abs(delta.z) ? 'y' : 'z';
    const normal = vec3();
    normal[axis] = delta[axis] > 0 ? -1 : 1;
    return { time: 0, normal, point: start };
  }
  let enter = 0;
  let exit = 1;
  let normal = vec3();
  let collided = false;
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(delta[axis]) < 1e-12) {
      // W-282（SB-06）：贴合 slab 边界（start 在边界上或数值噪声内）视为盒外。
      // 旧实现用严格 `start > box.max`：脚底 y 恰等 Minkowski 外扩盒 max.y 时被当成「盒内」，
      // 水平进入点误落相邻砖侧面（x≈0.7 隐形墙）。min/max 两侧同口径（头顶贴顶板底面同理）。
      if (
        start[axis] <= box.min[axis] + SWEEP_PARALLEL_EPSILON ||
        start[axis] >= box.max[axis] - SWEEP_PARALLEL_EPSILON
      ) {
        return null;
      }
      continue;
    }
    const inverse = 1 / delta[axis];
    let near = (box.min[axis] - start[axis]) * inverse;
    let far = (box.max[axis] - start[axis]) * inverse;
    if (near > far) { [near, far] = [far, near]; }
    if (near > enter || (enter === 0 && near >= -1e-9 && exit >= 0)) {
      enter = Math.max(0, near);
      normal = vec3();
      normal[axis] = delta[axis] > 0 ? -1 : 1;
      collided = true;
    }
    exit = Math.min(exit, far);
    if (enter > exit) return null;
  }
  if (!collided || enter < 0 || enter > 1) return null;
  return { time: enter, normal, point: add3(start, mul3(delta, enter)) };
}

/** 供 `rayAabb` 的 `RangeError` 消息使用：把实际输入转成可读文本（数字原样、字符串引号包裹、其它带类型）。 */
function describeRayInput(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'number') return String(value);
  if (value === undefined || value === null) return String(value);
  return `${String(value)} (${typeof value})`;
}

/**
 * 射线 vs AABB（W-283 · 阶段十九 SB-01）：`maxDistance` 为**必填米制射程**，`direction` 只表朝向、内部归一化。
 * - `maxDistance` 仅有限非负合法（`Number.isFinite(maxDistance) && maxDistance >= 0`）；未传（`undefined`）/`NaN`/`±Infinity`/负数
 *   一律抛 `RangeError`（消息含实际值可读）；`0` 合法：零射程无长度，盒外自然返回 `null`
 *   （起点在盒内仍按 `sweepAabb` 既有约定 `time=0`、`point=origin`，返回不变量 `0<=time<=maxDistance` 与 `|point-origin|=time` 均成立）。
 * - `direction` 任一分量非有限（`NaN`/`±Infinity`）或不是 `{x,y,z}` 向量 → 抛 `RangeError`（不把 NaN 归一化塞给 sweep）；
 *   零长度方向（含 `{0,0,0}`）→ 返回 `null`（不抛异常炸宿主，即使起点在盒内也不返回伪命中）。
 * - 方向内部归一化 `u = direction / |direction|`（非单位不抛错）：`end = origin + u * maxDistance`，交给 `sweepAabb(origin, end, box)`；
 *   返回 `time = t * maxDistance`（**米**），满足 `0 <= time <= maxDistance`，`point` 距 `origin` 的欧氏距离等于 `time`（同一米制尺度）。
 * - 原本合规调用（有限 `maxDistance` ＋单位方向）修前修后逐字段一致（单位方向除以 1 不变），G1 像素锚/既有行为零漂移。
 * - 本函数只包 `sweepAabb`，不改其 SB-06 平行轴贴合容差与其它物理语义。
 */
export function rayAabb(origin: Vec3, direction: Vec3, box: Aabb, maxDistance: number): SweepHit | null {
  if (typeof maxDistance !== 'number' || !Number.isFinite(maxDistance) || maxDistance < 0) {
    throw new RangeError(`rayAabb: maxDistance 必须是有限非负数（米制射程），收到 ${describeRayInput(maxDistance)}`);
  }
  const directionInput: unknown = direction;
  if (directionInput === null || typeof directionInput !== 'object') {
    throw new RangeError(`rayAabb: direction 必须是 {x, y, z} 数值向量，收到 ${describeRayInput(directionInput)}`);
  }
  if (!Number.isFinite(direction.x) || !Number.isFinite(direction.y) || !Number.isFinite(direction.z)) {
    throw new RangeError(
      `rayAabb: direction 分量必须是有限数，收到 {x: ${describeRayInput(direction.x)}, y: ${describeRayInput(direction.y)}, z: ${describeRayInput(direction.z)}}`,
    );
  }
  const length = len3(direction);
  if (length === 0) return null;
  const unit = mul3(direction, 1 / length);
  const hit = sweepAabb(origin, add3(origin, mul3(unit, maxDistance)), box);
  if (!hit) return null;
  return { ...hit, time: hit.time * maxDistance };
}

export function resolvePenetration(box: Aabb, solid: Aabb): Vec3 {
  const center = sub3(aabbCenter(box), aabbCenter(solid));
  const overlaps = (['x', 'y', 'z'] as const).map(axis => ({
    axis,
    depth: Math.min(box.max[axis] - solid.min[axis], solid.max[axis] - box.min[axis]),
    direction: center[axis] < 0 ? -1 : 1,
  })).filter(item => item.depth >= 0).sort((a, b) => a.depth - b.depth);
  const best = overlaps[0]!;
  const out = vec3();
  out[best.axis] = best.depth * best.direction;
  return out;
}

export function integrateBody(body: PhysicsBody, colliders: Collider[], tuning: PhysicsTuning, dt: number, bounds?: Aabb): void {
  body.prevPos = { ...body.pos };
  body.wasGrounded = body.grounded;
  body.grounded = false;
  body.coyoteFrames = body.wasGrounded ? tuning.coyoteFrames : Math.max(0, body.coyoteFrames - 1);
  body.jumpBufferFrames = Math.max(0, body.jumpBufferFrames - 1);
  body.controlLockFrames = Math.max(0, body.controlLockFrames - 1);
  if (body.jumpBufferFrames > 0 && (body.grounded || body.wasGrounded || body.coyoteFrames > 0)) {
    body.vel.y = tuning.jumpSpeed;
    body.grounded = false;
    body.wasGrounded = false;
    body.coyoteFrames = 0;
    body.jumpBufferFrames = 0;
    // W-120：不写 undefined 值（D-025 采甲：赋值型改删键；读法均为真值判断）
    delete body.platformId;
  }
  body.jumpPressed = false;

  const moveLength = Math.hypot(body.moveInput.x, body.moveInput.z);
  const input = moveLength > 1 ? mul3({ x: body.moveInput.x, y: 0, z: body.moveInput.z }, 1 / moveLength) : { x: body.moveInput.x, y: 0, z: body.moveInput.z };
  const acceleration = body.wasGrounded ? tuning.acceleration : tuning.airAcceleration;
  const targetX = input.x * tuning.moveSpeed;
  const targetZ = input.z * tuning.moveSpeed;
  const blend = clamp(acceleration * dt / Math.max(0.001, tuning.moveSpeed), 0, 1);
  body.vel.x += (targetX - body.vel.x) * (moveLength > 0 ? blend : body.wasGrounded ? body.friction : 0);
  body.vel.z += (targetZ - body.vel.z) * (moveLength > 0 ? blend : body.wasGrounded ? body.friction : 0);
  body.vel.y = Math.max(-tuning.terminalVelocity, body.vel.y - tuning.gravity * dt);
  if (body.wasGrounded && body.vel.y <= 0) body.vel.y = Math.min(0, body.vel.y);

  const sweepMotion = (displacement: Vec3, vertical: boolean): void => {
    for (let pass = 0; pass < 3; pass++) {
      if (Math.abs(displacement.x) + Math.abs(displacement.y) + Math.abs(displacement.z) < 1e-10) return;
      const target = add3(body.pos, displacement);
      let nearest: { hit: SweepHit; collider: Collider } | null = null;
      const current = aabbFromBody(body);
      for (const collider of colliders) {
        const oneWay = collider.kind === 'platform' || collider.oneway === true;
        if (!vertical && oneWay) continue;
        if (oneWay && (body.vel.y > 0 || current.max.y < collider.max.y - 0.08 || (body.platformId === collider.id && current.min.y < collider.max.y - 0.03))) continue;
        const expanded = {
          min: sub3(collider.min, body.aabb.max),
          max: sub3(collider.max, body.aabb.min),
        };
        const hit = sweepAabb(body.pos, target, expanded);
        if (hit && hit.time <= 1 && (!nearest || hit.time < nearest.hit.time)) nearest = { hit, collider };
      }
      if (!nearest) { body.pos = target; return; }
      body.pos = add3(body.pos, mul3(displacement, nearest.hit.time));
      displacement = mul3(displacement, Math.max(0, 1 - nearest.hit.time));
      const n = nearest.hit.normal;
      const speed = body.vel.x * n.x + body.vel.y * n.y + body.vel.z * n.z;
      if (speed < 0) {
        body.vel.x -= speed * n.x * (1 + body.restitution);
        body.vel.y -= speed * n.y * (1 + body.restitution);
        body.vel.z -= speed * n.z * (1 + body.restitution);
      }
      if (n.y > 0.5) {
        body.grounded = true;
        body.coyoteFrames = tuning.coyoteFrames;
        body.platformId = nearest.collider.id;
      }
    }
  };
  sweepMotion(vec3(body.vel.x * dt, 0, body.vel.z * dt), false);
  sweepMotion(vec3(0, body.vel.y * dt, 0), true);

  if (bounds) {
    const box = aabbFromBody(body);
    body.pos.x = clamp(body.pos.x, bounds.min.x - body.aabb.min.x, bounds.max.x - body.aabb.max.x);
    body.pos.z = clamp(body.pos.z, bounds.min.z - body.aabb.min.z, bounds.max.z - body.aabb.max.z);
    if (box.max.y > bounds.max.y) { body.pos.y += bounds.max.y - box.max.y; body.vel.y = Math.min(0, body.vel.y); }
  }
}

export function resolveBodyColliders(body: PhysicsBody, colliders: Collider[]): void {
  for (let pass = 0; pass < 3; pass++) {
    let corrected = false;
    const box = aabbFromBody(body);
    for (const collider of colliders) {
      const oneWay = collider.kind === 'platform' || collider.oneway === true;
      if (oneWay && (body.vel.y > 0 || body.prevPos.y + body.aabb.min.y < collider.max.y - 0.02)) continue;
      if (!aabbOverlap(box, collider)) continue;
      const push = resolvePenetration(box, collider);
      body.pos = add3(body.pos, push);
      if (push.y > 0) { body.grounded = true; body.vel.y = Math.max(0, body.vel.y); }
      if (push.y < 0) body.vel.y = Math.min(0, body.vel.y);
      if (push.x !== 0) body.vel.x = 0;
      if (push.z !== 0) body.vel.z = 0;
      corrected = true;
      break;
    }
    if (!corrected) break;
  }
}

const ENTITY_SEPARATION_EPSILON = 1e-6;
const ENTITY_SEPARATION_GAP = 1e-4;

export function separateEntities(a: Entity3D, b: Entity3D): boolean {
  if (!a.physics || !b.physics || !a.active || !b.active || a.type === 'projectile' || b.type === 'projectile') return false;
  if (!shouldCollideBodies(a.physics.collisionFilter, b.physics.collisionFilter)) return false;
  const aa = aabbFromBody(a.physics);
  const bb = aabbFromBody(b.physics);
  if (!aabbOverlap(aa, bb)) return false;
  const overlapX = Math.min(aa.max.x, bb.max.x) - Math.max(aa.min.x, bb.min.x);
  const overlapZ = Math.min(aa.max.z, bb.max.z) - Math.max(aa.min.z, bb.min.z);
  if (overlapX <= ENTITY_SEPARATION_EPSILON && overlapZ <= ENTITY_SEPARATION_EPSILON) return false;
  const axis = overlapX <= overlapZ ? 'x' : 'z';
  const depth = axis === 'x' ? overlapX : overlapZ;
  if (depth <= ENTITY_SEPARATION_EPSILON) return false;
  const delta = sub3(a.physics.pos, b.physics.pos);
  const sign = delta[axis] < 0 ? -1 : 1;
  const normal = vec3();
  normal[axis] = sign;
  const total = a.physics.invMass + b.physics.invMass;
  if (total <= 0) return false;
  const correction = depth + ENTITY_SEPARATION_GAP;
  a.physics.pos = add3(a.physics.pos, mul3(normal, correction * a.physics.invMass / total));
  b.physics.pos = sub3(b.physics.pos, mul3(normal, correction * b.physics.invMass / total));
  a.pos = { ...a.physics.pos };
  b.pos = { ...b.physics.pos };
  const relative = (a.physics.vel.x - b.physics.vel.x) * normal.x + (a.physics.vel.z - b.physics.vel.z) * normal.z;
  if (relative < 0) {
    const impulse = -relative / total;
    a.physics.vel = add3(a.physics.vel, mul3(normal, impulse * a.physics.invMass));
    b.physics.vel = sub3(b.physics.vel, mul3(normal, impulse * b.physics.invMass));
  }
  return true;
}

export function shouldCollideBodies(a: CollisionFilter, b: CollisionFilter): boolean {
  if (a.group !== 0 && a.group === b.group) return a.group > 0;
  return (a.category & b.mask) !== 0 && (b.category & a.mask) !== 0;
}

export function separateEntityList(entities: Entity3D[]): void {
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) separateEntities(entities[i]!, entities[j]!);
  }
}

export function obbAxes(obb: Obb): Vec3[] {
  const cy = Math.cos(obb.yaw), sy = Math.sin(obb.yaw);
  const cp = Math.cos(obb.pitch), sp = Math.sin(obb.pitch);
  return [
    { x: cy, y: 0, z: -sy },
    { x: -sy * sp, y: cp, z: -cy * sp },
    { x: sy * cp, y: sp, z: cy * cp },
  ];
}

export function obbVertices(obb: Obb): Vec3[] {
  const axes = obbAxes(obb);
  const out: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1, sz = i & 4 ? 1 : -1;
    out.push(add3(obb.center, add3(add3(mul3(axes[0]!, obb.halfExtents.x * sx), mul3(axes[1]!, obb.halfExtents.y * sy)), mul3(axes[2]!, obb.halfExtents.z * sz))));
  }
  return out;
}

export function obbAabbOverlap(obb: Obb, box: Aabb): boolean {
  const axes = obbAxes(obb);
  const testAxes = [...axes, vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)];
  for (const a of axes) for (const b of axes) testAxes.push(norm3({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }));
  const center = aabbCenter(box);
  const half = aabbExtents(box);
  const delta = sub3(center, obb.center);
  for (const axis of testAxes) {
    if (len3(axis) < 1e-8) continue;
    const distance = Math.abs(delta.x * axis.x + delta.y * axis.y + delta.z * axis.z);
    const radius = half.x * Math.abs(axis.x) + half.y * Math.abs(axis.y) + half.z * Math.abs(axis.z)
      + obb.halfExtents.x * Math.abs(axis.x * axes[0]!.x + axis.y * axes[0]!.y + axis.z * axes[0]!.z)
      + obb.halfExtents.y * Math.abs(axis.x * axes[1]!.x + axis.y * axes[1]!.y + axis.z * axes[1]!.z)
      + obb.halfExtents.z * Math.abs(axis.x * axes[2]!.x + axis.y * axes[2]!.y + axis.z * axes[2]!.z);
    if (distance >= radius - 1e-8) return false;
  }
  return true;
}

export function sweepObbAabb(start: Vec3, end: Vec3, halfExtents: Vec3, yaw: number, pitch: number, target: Aabb): SweepHit | null {
  const axes = obbAxes({ center: start, halfExtents, yaw, pitch });
  const testAxes = [...axes, vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)];
  for (const a of axes) for (const b of axes) testAxes.push(norm3({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }));
  const targetCenter = aabbCenter(target);
  const targetHalf = aabbExtents(target);
  const initial = sub3(targetCenter, start);
  const motion = sub3(end, start);
  let enter = 0;
  let exit = 1;
  let entryAxis: Vec3 | undefined;
  let entrySign = 1;
  for (const axis of testAxes) {
    if (len3(axis) < 1e-8) continue;
    const radius = targetHalf.x * Math.abs(axis.x) + targetHalf.y * Math.abs(axis.y) + targetHalf.z * Math.abs(axis.z)
      + halfExtents.x * Math.abs(dot3(axis, axes[0]!))
      + halfExtents.y * Math.abs(dot3(axis, axes[1]!))
      + halfExtents.z * Math.abs(dot3(axis, axes[2]!));
    const centerDistance = dot3(initial, axis);
    const velocity = dot3(motion, axis);
    if (Math.abs(velocity) < 1e-12) {
      if (Math.abs(centerDistance) > radius + 1e-9) return null;
      continue;
    }
    let near = (centerDistance - radius) / velocity;
    let far = (centerDistance + radius) / velocity;
    if (near > far) [near, far] = [far, near];
    if (near > enter) {
      enter = near;
      entryAxis = axis;
      entrySign = velocity > 0 ? -1 : 1;
    }
    exit = Math.min(exit, far);
    if (enter > exit) return null;
  }
  if (enter < 0 || enter > 1) return null;
  const fallback = norm3(sub3(start, targetCenter));
  const normal = entryAxis ? mul3(norm3(entryAxis), entrySign) : len3(fallback) > 1e-8 ? fallback : vec3(0, 1, 0);
  return { time: enter, normal, point: add3(start, mul3(motion, enter)) };
}
