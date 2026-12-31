/**
 * W-248 · January 相机／方向**唯一口径**的防呆测试
 *
 * 覆盖工单 §一 的 4 项与 §二 的验收：
 *   1. 四基本方向 forward／right（含单位性、正交、right = forward × up）；
 *   2. 与 lookAtMat4／渲染坐标系一致（视图 x 轴＝right、视线＝forward）；
 *   3. 统一工厂 createCamera3D：position／target／yaw／pitch／distance 互相自洽，
 *      且 position 与引擎现行 cameraOrbit **逐位相等**（零数值漂移）；
 *   4. cameraOrbit 现行行为与工厂／渲染口径对齐（不引入第二套相反约定）；
 *   5. 双轨（A 轨道 orbit ／ B 轨道 aim）各自的权威字段与一致性检查；
 *   6. 旧 Camera3D 直接构造路径不回退（渲染仍只吃 position／target）；
 *   7. 鼠标右拖／上拖的方向约定与引擎现行输入映射一致（engine/core.ts:608-609）。
 */

import { describe, expect, it } from 'vitest';
import {
  camera3DConsistencyIssues,
  cameraOrbit,
  createCamera3D,
  forwardFromYaw,
  forwardFromYawPitch,
  lookAtMat4,
  movementToWorld,
  multiplyMat4,
  perspectiveMat4,
  resolveCameraPose,
  rightFromYaw,
  rotateYawPitch,
  transformPoint,
  yawDirection,
} from '../../src/math3d.js';
import { add3, cross3, mul3, norm3, sub3, vec3, type Camera3D, type RenderFrame, type Vec3 } from '../../src/types.js';

const UP: Vec3 = { x: 0, y: 1, z: 0 };
const EPS = 1e-6;

function expectVecClose(actual: Vec3, expected: Vec3, digits = 6): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.z).toBeCloseTo(expected.z, digits);
}

/**
 * 数值逐位相同（IEEE-754 数值相等）：`===` 视 −0 与 +0 为相同。
 * 注意：`expect(x).toBe(y)` 用的是 Object.is（区分 ±0），故此处显式用 `===` 判定。
 * 「会进渲染缓冲」的最终量另由 expectVecStrictEqual（Object.is）严格把关。
 */
function expectVecBitEqual(actual: Vec3, expected: Vec3): void {
  expect(actual.x === expected.x).toBe(true);
  expect(actual.y === expected.y).toBe(true);
  expect(actual.z === expected.z).toBe(true);
}

/** 严格逐位相同（`Object.is`：**区分 −0 与 +0**）——用于「会进渲染缓冲」的量的最终判定。 */
function expectVecStrictEqual(actual: Vec3, expected: Vec3): void {
  expect(Object.is(actual.x, expected.x)).toBe(true);
  expect(Object.is(actual.y, expected.y)).toBe(true);
  expect(Object.is(actual.z, expected.z)).toBe(true);
}

/** 确定性 LCG（门禁 5 禁裸随机，测试同样不用 Math.random）。 */
function makeLcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * **W-248 之前的 resolveCameraPose 原样实现**（参考实现，锁「口径收敛不改数值」）。
 * 算式逐字照抄旧源码，故与新实现比较的是「旧路径 vs 新路径」的最终输出。
 */
function legacyResolveCameraPose(playerPos: Vec3, camera: Camera3D): {
  position: Vec3;
  target: Vec3;
  distance: number;
  aim: { origin: Vec3; direction: Vec3 };
} {
  const distance = Math.min(Math.max(Number.isFinite(camera.distance) ? camera.distance : 8, 3.8), 12);
  const fov = Number.isFinite(camera.fov) && camera.fov > 0 ? camera.fov : Math.PI / 3;
  const forward = norm3(rotateYawPitch({ x: 0, y: 0, z: 1 }, camera.yaw, -camera.pitch));
  const right = norm3(cross3(forward, { x: 0, y: 1, z: 0 }));
  const origin = add3(playerPos, vec3(0, 1.15, 0));
  const target = add3(origin, mul3(forward, 32));
  let position: Vec3;
  if (camera.firstPerson) {
    position = add3(origin, mul3(forward, 0.12));
  } else {
    const shoulder = Math.min(Math.max(0.2 * Math.tan(fov / 2) * distance * (16 / 9), 0.45), 1.6);
    position = add3(origin, add3(mul3(forward, -distance), add3(mul3(right, shoulder), vec3(0, 0.2, 0))));
  }
  return { position, target, distance, aim: { origin: position, direction: norm3(sub3(target, position)) } };
}

describe('W-248 · January 方向唯一口径（forwardFromYaw / rightFromYaw）', () => {
  it('gives the four basic directions exactly (yaw=0 → +Z, +π/2 → +X, π → -Z, -π/2 → -X)', () => {
    expectVecClose(forwardFromYaw(0), { x: 0, y: 0, z: 1 });
    expectVecClose(forwardFromYaw(Math.PI / 2), { x: 1, y: 0, z: 0 });
    expectVecClose(forwardFromYaw(Math.PI), { x: 0, y: 0, z: -1 });
    expectVecClose(forwardFromYaw(-Math.PI / 2), { x: -1, y: 0, z: 0 });
  });

  it('gives the four basic right directions exactly (right = forward × up)', () => {
    expectVecClose(rightFromYaw(0), { x: -1, y: 0, z: 0 });
    expectVecClose(rightFromYaw(Math.PI / 2), { x: 0, y: 0, z: 1 });
    expectVecClose(rightFromYaw(Math.PI), { x: 1, y: 0, z: 0 });
    expectVecClose(rightFromYaw(-Math.PI / 2), { x: 0, y: 0, z: -1 });

    for (const yaw of [0, 0.31, Math.PI / 2, Math.PI, -2.4, 3.9]) {
      expectVecClose(rightFromYaw(yaw), cross3(forwardFromYaw(yaw), UP), 12);
    }
  });

  it('keeps forward/right unit-length and mutually perpendicular', () => {
    for (const yaw of [0, 0.31, Math.PI / 2, Math.PI, -2.4, 3.9, -0.7]) {
      const forward = forwardFromYaw(yaw);
      const right = rightFromYaw(yaw);
      expect(Math.hypot(forward.x, forward.y, forward.z)).toBeCloseTo(1, 12);
      expect(Math.hypot(right.x, right.y, right.z)).toBeCloseTo(1, 12);
      expect(forward.x * right.x + forward.y * right.y + forward.z * right.z).toBeCloseTo(0, 12);
      expect(forward.y).toBe(0);
      expect(right.y).toBe(0);
    }
  });

  it('keeps the legacy yawDirection alias bit-identical to forwardFromYaw', () => {
    for (const yaw of [0, 0.1, 1.3, Math.PI / 2, -2.9, 6.1]) {
      expectVecBitEqual(yawDirection(yaw), forwardFromYaw(yaw));
    }
  });

  it('makes movementToWorld come from the same two helpers (bit-identical to the legacy formula)', () => {
    for (const yaw of [0, 0.42, Math.PI / 2, Math.PI, -1.7]) {
      for (const move of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -0.6, y: 0.35 }]) {
        const legacyForward = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
        const legacyRight = { x: -legacyForward.z, y: 0, z: legacyForward.x };
        const expected = {
          x: legacyRight.x * move.x + legacyForward.x * move.y,
          y: legacyRight.y * move.x + legacyForward.y * move.y,
          z: legacyRight.z * move.x + legacyForward.z * move.y,
        };
        expectVecBitEqual(movementToWorld(move, yaw), expected);
      }
    }
  });

  it('matches the renderer view basis: view x-axis = rightFromYaw, view direction = forwardFromYaw', () => {
    for (const yaw of [0, 0.42, Math.PI / 2, Math.PI, -1.7]) {
      const camera = createCamera3D({ target: vec3(), yaw, pitch: 0, distance: 9 });
      const view = lookAtMat4(camera.position, camera.target);
      const screenRight = norm3({ x: view[0]!, y: view[4]!, z: view[8]! });
      const screenForward = norm3({ x: -view[2]!, y: -view[6]!, z: -view[10]! });
      expectVecClose(screenRight, rightFromYaw(yaw));
      expectVecClose(screenForward, forwardFromYaw(yaw));
    }
  });
});

describe('W-248 · 统一相机工厂 createCamera3D', () => {
  it('derives position through the engine orbit so existing pixel anchors cannot drift', () => {
    for (const yaw of [0, 0.7, Math.PI / 2, -0.35, 3.9]) {
      for (const pitch of [0, 0.45, -0.12, 1.15]) {
        for (const distance of [3.8, 8, 10, 12]) {
          const camera = createCamera3D({ target: vec3(1.5, 2.25, -3.75), yaw, pitch, distance });
          const legacy = cameraOrbit({ target: vec3(1.5, 2.25, -3.75), yaw, pitch, distance });
          expectVecBitEqual(camera.position, legacy);
        }
      }
    }
  });

  it('keeps position / target / yaw / pitch / distance mutually consistent', () => {
    const camera = createCamera3D({ target: vec3(2, 1.5, -4), yaw: 0.63, pitch: 0.31, distance: 9.5 });
    const span = Math.hypot(
      camera.target.x - camera.position.x,
      camera.target.y - camera.position.y,
      camera.target.z - camera.position.z,
    );
    expect(span).toBeCloseTo(camera.distance, 9);
    const direction = norm3({
      x: camera.target.x - camera.position.x,
      y: camera.target.y - camera.position.y,
      z: camera.target.z - camera.position.z,
    });
    expectVecClose(direction, forwardFromYawPitch(camera.yaw, camera.pitch), 9);
    expect(camera3DConsistencyIssues(camera, 'orbit')).toEqual([]);
  });

  it('clamps out-of-range distance and stays self-consistent after clamping', () => {
    const far = createCamera3D({ target: vec3(), yaw: 0.2, pitch: 0.1, distance: 99 });
    expect(far.distance).toBe(12);
    const near = createCamera3D({ target: vec3(), yaw: 0.2, pitch: 0.1, distance: 0.5 });
    expect(near.distance).toBe(3.8);
    expect(camera3DConsistencyIssues(far, 'orbit')).toEqual([]);
    expect(camera3DConsistencyIssues(near, 'orbit')).toEqual([]);
  });

  it('fails closed on malformed input instead of silently defaulting', () => {
    expect(() => createCamera3D({ target: { x: NaN, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 8 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: Infinity, pitch: 0, distance: 8 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: 0, pitch: NaN, distance: 8 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: 0, pitch: 0, distance: 0 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: 0, pitch: 0, distance: 8, fov: 0 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: 0, pitch: 0, distance: 8, near: 0 })).toThrow(RangeError);
    expect(() => createCamera3D({ target: vec3(), yaw: 0, pitch: 0, distance: 8, near: 2, far: 1 })).toThrow(RangeError);
  });
});

describe('W-248 · 双轨防呆（A 轨道 orbit ／ B 轨道 aim）', () => {
  it('accepts a healthy A-track camera and flags a broken one', () => {
    const camera = createCamera3D({ target: vec3(), yaw: 0.4, pitch: 0.2, distance: 8 });
    expect(camera3DConsistencyIssues(camera, 'orbit')).toEqual([]);

    const broken = { ...camera, position: vec3(1, 2, 3) };
    const issues = camera3DConsistencyIssues(broken, 'orbit');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((issue) => issue.field === 'position')).toBe(true);
    expect(issues.some((issue) => issue.field === 'distance')).toBe(true);
  });

  it('flags a camera whose yaw no longer matches its position/target', () => {
    const camera = createCamera3D({ target: vec3(), yaw: 0.4, pitch: 0, distance: 8 });
    const skewed = { ...camera, yaw: camera.yaw + Math.PI / 2 };
    const issues = camera3DConsistencyIssues(skewed, 'orbit');
    expect(issues.some((issue) => issue.field === 'target')).toBe(true);
  });

  it('does not raise false orbit alarms for the aim track (resolveCameraPose output)', () => {
    const camera = createCamera3D({ target: vec3(), yaw: 0.4, pitch: 0.2, distance: 8 });
    const pose = resolveCameraPose(vec3(3, 0, -2), camera);
    const aimCamera = {
      ...camera,
      position: pose.position,
      target: pose.target,
      distance: pose.distance,
      aimOrigin: pose.aim.origin,
      aimDirection: pose.aim.direction,
    };
    // B 轨道：position/target 每帧由 resolveCameraPose 派生，orbit 等式不适用
    expect(camera3DConsistencyIssues(aimCamera, 'aim')).toEqual([]);
    // 形状检查仍然生效：坏瞄准向量必须被报出来
    const brokenAim = { ...aimCamera, aimDirection: { x: 0, y: 0, z: 2 } };
    expect(camera3DConsistencyIssues(brokenAim, 'aim').some((issue) => issue.field === 'aimDirection')).toBe(true);
  });
});

describe('W-248 · 与引擎现行输入映射的方向约定', () => {
  it('turns the view to the right when the mouse is dragged right (engine/core.ts:608)', () => {
    // 引擎现行映射：camera.yaw -= input.look.x * 0.0025（look.x > 0 = 鼠标右拖）
    const yaw = 0.5;
    const lookX = 1;
    const nextYaw = yaw - lookX * 0.0025;
    const before = forwardFromYaw(yaw);
    const after = forwardFromYaw(nextYaw);
    const right = rightFromYaw(yaw);
    const delta = { x: after.x - before.x, y: after.y - before.y, z: after.z - before.z };
    expect(delta.x * right.x + delta.y * right.y + delta.z * right.z).toBeGreaterThan(0);
  });

  it('looks down when the pitch input is positive (engine/core.ts:609)', () => {
    const pitch = 0.2;
    const nextPitch = pitch + 1 * 0.002;
    expect(forwardFromYawPitch(0, nextPitch).y).toBeLessThan(forwardFromYawPitch(0, pitch).y);
    expect(forwardFromYawPitch(0, pitch).y).toBeLessThan(0);
  });
});

describe('W-248 · 口径收敛不改数值（逐位等价锁定）', () => {
  it('keeps resolveCameraPose forward bit-identical to the legacy rotateYawPitch formulation', () => {
    const legacyForward = (yaw: number, pitch: number): Vec3 =>
      norm3(rotateYawPitch({ x: 0, y: 0, z: 1 }, yaw, -pitch));
    const rnd = makeLcg(20261225);
    for (let i = 0; i < 2000; i++) {
      const yaw = (rnd() * 2 - 1) * Math.PI * 4;
      const pitch = (rnd() * 2 - 1) * 1.2;
      expectVecBitEqual(legacyForward(yaw, pitch), norm3(forwardFromYawPitch(yaw, pitch)));
    }
    for (const yaw of [0, 1e-12, Math.PI / 2, -Math.PI / 2, Math.PI, 3.9, -3.9]) {
      for (const pitch of [0, 0.45, -0.12, 1.15, -1.15]) {
        expectVecBitEqual(legacyForward(yaw, pitch), norm3(forwardFromYawPitch(yaw, pitch)));
      }
    }
  });

  it('keeps the renderer-facing pose strictly bit-identical (Object.is, ±0 included)', () => {
    const camera = (yaw: number, pitch: number): Camera3D => ({
      position: vec3(),
      target: vec3(),
      yaw,
      pitch,
      distance: 8,
      fov: Math.PI / 3,
      near: 0.1,
      far: 150,
      firstPerson: false,
    });
    const rnd = makeLcg(20261225);
    for (let i = 0; i < 1000; i++) {
      const yaw = (rnd() * 2 - 1) * Math.PI * 4;
      const pitch = (rnd() * 2 - 1) * 1.2;
      const playerPos = vec3((rnd() * 2 - 1) * 50, rnd() * 10 - 5, (rnd() * 2 - 1) * 50);
      const legacy = legacyResolveCameraPose(playerPos, camera(yaw, pitch));
      const current = resolveCameraPose(playerPos, camera(yaw, pitch));
      expectVecStrictEqual(current.position, legacy.position);
      expectVecStrictEqual(current.target, legacy.target);
      expectVecStrictEqual(current.aim.origin, legacy.aim.origin);
      expectVecStrictEqual(current.aim.direction, legacy.aim.direction);
      expect(current.distance).toBe(legacy.distance);
    }
    // 边界点：yaw=±0、pitch=±0、玩家高度让 origin.y 恰为 0（±0 最容易漏出去的地方）
    for (const yaw of [0, -0, Math.PI / 2, -Math.PI / 2, Math.PI, 0.5, -0.7, 3.9]) {
      for (const pitch of [0, -0, 0.45, -0.12, 1.15, -1.15]) {
        for (const py of [0, 1.5, -1.15, -3]) {
          const playerPos = vec3(3, py, -2);
          const legacy = legacyResolveCameraPose(playerPos, camera(yaw, pitch));
          const current = resolveCameraPose(playerPos, camera(yaw, pitch));
          expectVecStrictEqual(current.position, legacy.position);
          expectVecStrictEqual(current.target, legacy.target);
          expectVecStrictEqual(current.aim.direction, legacy.aim.direction);
        }
      }
    }
  });

  it('keeps the orbit camera off the -forward·d rewrite (the last-bit drift that could break pixel anchors)', () => {
    const camera = { target: vec3(1, 2, -3), yaw: -0.7, pitch: 0, distance: 8 };
    const legacy = cameraOrbit(camera);
    const rewritten = {
      x: camera.target.x - forwardFromYawPitch(camera.yaw, camera.pitch).x * camera.distance,
      y: camera.target.y - forwardFromYawPitch(camera.yaw, camera.pitch).y * camera.distance,
      z: camera.target.z - forwardFromYawPitch(camera.yaw, camera.pitch).z * camera.distance,
    };
    // 两种写法语义相同但末位不同 → 现行写法必须保持原样（这是本单不重写 cameraOrbit 的理由）
    expectVecClose(legacy, rewritten, 9);
    expect(legacy.x === rewritten.x && legacy.y === rewritten.y && legacy.z === rewritten.z).toBe(false);
  });
});

describe('W-248 · 旧路径不回退（渲染只吃 position / target）', () => {
  const frameWith = (camera: RenderFrame['camera']): RenderFrame => ({
    frame: 1,
    time: 1 / 60,
    status: 'playing',
    camera,
    entities: [],
    colliders: [],
    ambientColor: [0.2, 0.25, 0.35, 1],
    fogColor: [0.05, 0.07, 0.1, 0.25],
    fogNear: 8,
    fogFar: 80,
    events: [],
  });

  it('renders a factory camera: the view matrix still puts the camera target at the clip centre', () => {
    const camera = createCamera3D({ target: vec3(1, 2, -3), yaw: 0.7, pitch: 0.4, distance: 6 });
    const frame = frameWith(camera);
    const view = lookAtMat4(frame.camera.position, frame.camera.target);
    const projection = perspectiveMat4(frame.camera.fov, 16 / 9, frame.camera.near, frame.camera.far);
    const clip = transformPoint(multiplyMat4(projection, view), frame.camera.target);
    expect(clip.x).toBeCloseTo(0, 6);
    expect(clip.y).toBeCloseTo(0, 6);
    expect(clip.z).toBeGreaterThan(-1);
    expect(clip.z).toBeLessThan(1);
  });

  it('keeps the hand-built Camera3D path working (renderer follows position/target verbatim)', () => {
    const legacy: RenderFrame['camera'] = {
      position: vec3(0, 5, -8),
      target: vec3(0, 1, 0),
      yaw: 0.4,
      pitch: 0.3,
      distance: 8,
      fov: Math.PI / 3,
      near: 0.1,
      far: 150,
    };
    const frame = frameWith(legacy);
    const view = lookAtMat4(frame.camera.position, frame.camera.target);
    const projection = perspectiveMat4(frame.camera.fov, 16 / 9, frame.camera.near, frame.camera.far);
    const clip = transformPoint(multiplyMat4(projection, view), frame.camera.target);
    expect(clip.x).toBeCloseTo(0, 9);
    expect(clip.y).toBeCloseTo(0, 9);
    // 旧路径不强制自洽：手搓的 position/target 不会被工厂口径改写（只由检查器如实报出）
    expect(camera3DConsistencyIssues(legacy, 'orbit').length).toBeGreaterThan(0);
    expect(EPS).toBeGreaterThan(0);
  });
});
