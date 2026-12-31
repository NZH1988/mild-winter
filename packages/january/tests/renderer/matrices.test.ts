import { describe, expect, it } from 'vitest';
import { cameraOrbit, composeMat4, lookAtMat4, movementToWorld, multiplyMat4, normalMat3FromMat4, perspectiveMat4, rotateYawPitch, transformPoint } from '../../src/math3d.js';
import { norm3, vec3, type Vec3 } from '../../src/types.js';

const transformNormal = (matrix: Float32Array, normal: Vec3): Vec3 => ({
  x: matrix[0]! * normal.x + matrix[3]! * normal.y + matrix[6]! * normal.z,
  y: matrix[1]! * normal.x + matrix[4]! * normal.y + matrix[7]! * normal.z,
  z: matrix[2]! * normal.x + matrix[5]! * normal.y + matrix[8]! * normal.z,
});

describe('renderer matrix pipeline', () => {
  it('keeps normals independent of non-uniform model scale', () => {
    const position = vec3(3, -2, 5);
    const yaw = 0.6;
    const pitch = -0.35;
    const unscaled = normalMat3FromMat4(composeMat4(position, yaw, pitch, vec3(1, 1, 1)));
    const scaled = normalMat3FromMat4(composeMat4(position, yaw, pitch, vec3(2, 5, 3)));

    const axes = [vec3(1, 0, 0), vec3(0, 1, 0), vec3(0, 0, 1)];
    for (const axis of axes) {
      const unscaledNormal = norm3(transformNormal(unscaled, axis));
      const scaledNormal = norm3(transformNormal(scaled, axis));
      expect(scaledNormal.x).toBeCloseTo(unscaledNormal.x, 6);
      expect(scaledNormal.y).toBeCloseTo(unscaledNormal.y, 6);
      expect(scaledNormal.z).toBeCloseTo(unscaledNormal.z, 6);
    }

    const localX = norm3(transformNormal(scaled, vec3(1, 0, 0)));
    expect(Math.hypot(localX.x, localX.y, localX.z)).toBeCloseTo(1, 6);
    expect(localX.x).toBeCloseTo(Math.cos(yaw), 6);
    expect(localX.y).toBeCloseTo(0, 6);
    expect(localX.z).toBeCloseTo(-Math.sin(yaw), 6);
  });

  it('keeps pitched model axes orthonormal and right-handed', () => {
    const yaw = 0.4;
    const pitch = 0.3;
    const matrix = composeMat4(vec3(), yaw, pitch, vec3(1, 1, 1));
    const right = norm3({ x: matrix[0]!, y: matrix[1]!, z: matrix[2]! });
    const up = norm3({ x: matrix[4]!, y: matrix[5]!, z: matrix[6]! });
    const forward = norm3({ x: matrix[8]!, y: matrix[9]!, z: matrix[10]! });
    expect(right.x * up.x + right.y * up.y + right.z * up.z).toBeCloseTo(0, 6);
    expect(up.x * forward.x + up.y * forward.y + up.z * forward.z).toBeCloseTo(0, 6);
    expect(forward.y).toBeCloseTo(Math.sin(pitch), 6);
    const cross = {
      x: right.y * up.z - right.z * up.y,
      y: right.z * up.x - right.x * up.z,
      z: right.x * up.y - right.y * up.x,
    };
    expect(cross.x).toBeCloseTo(forward.x, 6);
    expect(cross.y).toBeCloseTo(forward.y, 6);
    expect(cross.z).toBeCloseTo(forward.z, 6);
  });

  it('matches yaw/pitch vector rotation to the renderer model basis', () => {
    const yaw = -0.7;
    const pitch = 0.35;
    const local = vec3(0.4, -0.2, 1.3);
    const matrix = composeMat4(vec3(), yaw, pitch, vec3(1, 1, 1));
    const rotated = rotateYawPitch(local, yaw, pitch);
    expect(rotated.x).toBeCloseTo(matrix[0]! * local.x + matrix[4]! * local.y + matrix[8]! * local.z, 6);
    expect(rotated.y).toBeCloseTo(matrix[1]! * local.x + matrix[5]! * local.y + matrix[9]! * local.z, 6);
    expect(rotated.z).toBeCloseTo(matrix[2]! * local.x + matrix[6]! * local.y + matrix[10]! * local.z, 6);
  });

  it('projects the orbit camera target to the center of the clip volume', () => {
    const camera = {
      target: vec3(1, 2, -3),
      yaw: 0.7,
      pitch: 0.4,
      distance: 6,
      fov: Math.PI / 3,
      near: 0.1,
      far: 100,
    };
    const view = lookAtMat4(cameraOrbit(camera), camera.target);
    const projection = perspectiveMat4(camera.fov, 16 / 9, camera.near, camera.far);
    const clip = transformPoint(multiplyMat4(projection, view), camera.target);

    expect(clip.x).toBeCloseTo(0, 6);
    expect(clip.y).toBeCloseTo(0, 6);
    expect(clip.z).toBeGreaterThan(-1);
    expect(clip.z).toBeLessThan(1);
  });

  it('places the orbit camera behind the camera-relative forward direction', () => {
    const camera = { target: vec3(), yaw: Math.PI, pitch: 0, distance: 9 };
    const position = cameraOrbit(camera);
    expect(position.z).toBeCloseTo(9);
    expect(position.x).toBeCloseTo(0);
  });

  it('maps local movement X to camera screen-right and Y to camera forward', () => {
    for (const yaw of [0, Math.PI / 2, Math.PI]) {
      const camera = { target: vec3(), yaw, pitch: 0, distance: 9 };
      const view = lookAtMat4(cameraOrbit(camera), camera.target);
      const screenRight = norm3({ x: view[0]!, y: view[4]!, z: view[8]! });
      const screenForward = norm3({ x: -view[2]!, y: -view[6]!, z: -view[10]! });
      const right = movementToWorld({ x: 1, y: 0 }, yaw);
      const forward = movementToWorld({ x: 0, y: 1 }, yaw);
      expect(right.x).toBeCloseTo(screenRight.x, 6);
      expect(right.y).toBeCloseTo(screenRight.y, 6);
      expect(right.z).toBeCloseTo(screenRight.z, 6);
      expect(forward.x).toBeCloseTo(screenForward.x, 6);
      expect(forward.y).toBeCloseTo(screenForward.y, 6);
      expect(forward.z).toBeCloseTo(screenForward.z, 6);
    }
  });

  it('scales horizontal clip coordinates by camera aspect ratio', () => {
    const view = lookAtMat4(vec3(0, 0, 5), vec3());
    const point = vec3(1, 0, 0);
    const wide = transformPoint(multiplyMat4(perspectiveMat4(Math.PI / 3, 2, 0.1, 50), view), point);
    const square = transformPoint(multiplyMat4(perspectiveMat4(Math.PI / 3, 1, 0.1, 50), view), point);

    expect(wide.x).toBeCloseTo(square.x / 2, 6);
    expect(wide.y).toBeCloseTo(square.y, 6);
  });
});
