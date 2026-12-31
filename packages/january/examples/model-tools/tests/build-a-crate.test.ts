import { describe, expect, it } from 'vitest';
import * as january from '@mildwinter/january';
import { buildAndReviewCrate, buildCrateParts, CRATE_CORNER_COLORS } from '../src/build-a-crate.js';

describe('W-250 B8 · 公共建模工具示例（可跑，不依赖鹈鹕代码）', () => {
  it('示例通过包入口 @mildwinter/january 解析（公开导出齐全）', () => {
    expect(typeof january.buildGLB).toBe('function');
    expect(typeof january.boxMesh).toBe('function');
    expect(typeof january.parseGLB).toBe('function');
    expect(typeof january.orbitReviewShots).toBe('function');
    expect(typeof january.JANUARY_3D_HEMISPHERE_UNIFORMS).toBe('object');
  });

  it('整链路：打包 → 回读 → 机位，摘要自洽', () => {
    const summary = buildAndReviewCrate(1);
    expect(summary.nodeNames).toEqual(['root', 'crate']);
    expect(summary.submeshCount).toBe(2);
    expect(summary.hasVertexColors).toBe(true);
    expect(summary.shotNames).toEqual(['front', 'back', 'left', 'right', 'top', 'iso']);
    expect(summary.shotCount).toBe(6);
    expect(summary.glbBytes).toBeGreaterThan(100);
    // 目标点应落在 320×180 画面中心
    expect(summary.centerPixel.x).toBeCloseTo(160, 4);
    expect(summary.centerPixel.y).toBeCloseTo(90, 4);
  });

  it('顶点色来自示例常量（逐面 4 顶点同色）', () => {
    const parts = buildCrateParts(1);
    const crate = parts.find((p) => p.name === 'crate')!;
    const colors = crate.primitives![0]!.vertexColors!;
    expect(colors.length).toBe(24 * 4);
    expect(colors.slice(0, 4)).toEqual([...CRATE_CORNER_COLORS[0]]);
    expect(colors.slice(4, 8)).toEqual([...CRATE_CORNER_COLORS[1]]);
  });

  it('尺寸参数生效：顶点数不变（字节同）但机位距离按尺寸等比放大', () => {
    const small = buildAndReviewCrate(1);
    const big = buildAndReviewCrate(3);
    // GLB 体积只取决于顶点/索引数量，缩放坐标不改变字节数
    expect(big.glbBytes).toBe(small.glbBytes);
    expect(big.centerPixel.x).toBeCloseTo(small.centerPixel.x, 4);

    const distanceOf = (size: number): number => {
      const shot = january.orbitReviewShots(january.boundsOfMeshes([january.boxMesh(size, size, size)]), { only: ['front'] })[0]!;
      return Math.hypot(shot.position.x - shot.target.x, shot.position.y - shot.target.y, shot.position.z - shot.target.z);
    };
    expect(distanceOf(3)).toBeCloseTo(distanceOf(1) * 3, 6);
  });
});
