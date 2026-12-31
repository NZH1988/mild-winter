import { describe, expect, it } from 'vitest';
import { boxMesh } from '../../src/model-tools/mesh.js';
import {
  REVIEW_SHOT_ORDER,
  boundsCenter,
  boundsOfMeshes,
  boundsRadius,
  isPointVisible,
  orbitReviewShots,
  projectPoint,
  recenterShot,
  shotMatrices,
  zoomShot,
} from '../../src/model-tools/review.js';
import { vec3 } from '../../src/types.js';

describe('W-250 B8 · 多机位审阅辅助', () => {
  it('boundsOfMeshes / center / radius：与几何一致', () => {
    const bounds = boundsOfMeshes([boxMesh(2, 4, 6)]);
    expect(bounds.min).toEqual({ x: -1, y: -2, z: -3 });
    expect(bounds.max).toEqual({ x: 1, y: 2, z: 3 });
    expect(boundsCenter(bounds)).toEqual({ x: 0, y: 0, z: 0 });
    expect(boundsRadius(bounds)).toBeCloseTo(Math.hypot(2, 4, 6) / 2, 10);
  });

  it('空网格集合：零盒，不抛错', () => {
    const bounds = boundsOfMeshes([]);
    expect(bounds.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(bounds.max).toEqual({ x: 0, y: 0, z: 0 });
    expect(boundsRadius(bounds)).toBe(0);
  });

  it('orbitReviewShots：默认 6 个标准机位，顺序固定', () => {
    const shots = orbitReviewShots(boundsOfMeshes([boxMesh(2, 2, 2)]));
    expect(shots.map((s) => s.name)).toEqual([...REVIEW_SHOT_ORDER]);
    expect(shots.length).toBe(6);
    for (const shot of shots) {
      expect(shot.width).toBe(320);
      expect(shot.height).toBe(180);
      expect(shot.far).toBeGreaterThan(shot.near);
    }
  });

  it('orbitReviewShots：机位朝向包围盒中心，only 过滤生效', () => {
    const bounds = boundsOfMeshes([boxMesh(2, 2, 2, [10, 0, 0])]);
    const [front] = orbitReviewShots(bounds, { only: ['front'] });
    expect(front!.target).toEqual({ x: 10, y: 0, z: 0 });
    expect(front!.position.z).toBeGreaterThan(front!.target.z);
    expect(front!.position.x).toBeCloseTo(10, 10);
  });

  it('shotMatrices：三个矩阵形状一致，可相乘', () => {
    const [shot] = orbitReviewShots(boundsOfMeshes([boxMesh(1, 1, 1)]), { only: ['iso'] });
    const m = shotMatrices(shot!);
    expect(m.view.length).toBe(16);
    expect(m.projection.length).toBe(16);
    expect(m.viewProjection.length).toBe(16);
    for (const v of m.viewProjection) expect(Number.isFinite(v)).toBe(true);
  });

  it('projectPoint：目标点落在画面中心，深度为正', () => {
    const [shot] = orbitReviewShots(boundsOfMeshes([boxMesh(2, 2, 2)]), { only: ['front'] });
    const p = projectPoint(shot!, shot!.target);
    expect(p.pixel.x).toBeCloseTo(shot!.width / 2, 6);
    expect(p.pixel.y).toBeCloseTo(shot!.height / 2, 6);
    expect(p.depth).toBeGreaterThan(0);
    expect(isPointVisible(shot!, shot!.target)).toBe(true);
  });

  it('isPointVisible：包围盒外的远方点不可见', () => {
    const [shot] = orbitReviewShots(boundsOfMeshes([boxMesh(2, 2, 2)]), { only: ['front'] });
    expect(isPointVisible(shot!, vec3(1000, 0, 0))).toBe(false);
  });

  it('recenterShot / zoomShot：改目标与推拉距离，不改尺寸', () => {
    const [shot] = orbitReviewShots(boundsOfMeshes([boxMesh(2, 2, 2)]), { only: ['front'] });
    const moved = recenterShot(shot!, vec3(0, 5, 0));
    expect(moved.target).toEqual({ x: 0, y: 5, z: 0 });
    expect(moved.width).toBe(shot!.width);

    const far = zoomShot(shot!, 2);
    const near = zoomShot(shot!, 0.5);
    const dFar = Math.hypot(far.position.x - far.target.x, far.position.y - far.target.y, far.position.z - far.target.z);
    const dNear = Math.hypot(near.position.x - near.target.x, near.position.y - near.target.y, near.position.z - near.target.z);
    expect(dFar).toBeGreaterThan(dNear);
  });

  it('造红：非法宽高/视场/距离倍数/缩放比抛 RangeError', () => {
    const bounds = boundsOfMeshes([boxMesh(1, 1, 1)]);
    expect(() => orbitReviewShots(bounds, { width: 0 })).toThrow(RangeError);
    expect(() => orbitReviewShots(bounds, { height: -10 })).toThrow(RangeError);
    expect(() => orbitReviewShots(bounds, { width: 320.5 })).toThrow(RangeError);
    expect(() => orbitReviewShots(bounds, { fov: 0 })).toThrow(RangeError);
    expect(() => orbitReviewShots(bounds, { distanceScale: -1 })).toThrow(RangeError);
    const [shot] = orbitReviewShots(bounds, { only: ['front'] });
    expect(() => zoomShot(shot!, 0)).toThrow(RangeError);
  });
});
