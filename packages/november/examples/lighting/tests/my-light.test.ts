/**
 * 示例测试 · 验证你自己写的第一盏灯（照抄这个文件，换成你的灯）
 *
 * 运行：npx vitest run packages/december/examples/lighting
 * 文档 `docs/光照-第一束光.md` §1.5 登的就是本文件（测试钉死逐字相同）。
 */
import { describe, expect, it } from 'vitest';
import { directionFrom, prepareLighting, type LightRig } from '@mildwinter/november';

/** 从左上照来的冷色光，环境光压到 70%。方向 = 指向光源所在的那一侧（屏幕 x 向右、y 向下，所以左上是负 x、负 y）。 */
export const coldLight: LightRig = {
  ambient: [0.7, 0.7, 0.7],
  directional: { direction: directionFrom(-1, -1), color: [0.8, 0.9, 1] },
};

describe('我的第一盏灯', () => {
  it('量化结果与我按文档 §4.3 手算的一致', () => {
    expect(prepareLighting(coldLight)).toEqual({
      ambient: [179, 179, 179],                                   // floor(0.7 × 256) = floor(179.2)
      directional: {
        dirX: -46341,                                             // 左上 45°：65536 ÷ √2 ≈ 46340.95，四舍五入得 46341
        dirY: -46341,
        scale: [204, 230, 256],                                   // floor(0.8 × 256)、floor(0.9 × 256)、floor(1 × 256)
      },
    });
  });

  it('方向没归一化不会被悄悄放过', () => {
    expect(() => prepareLighting({ directional: { direction: [-0.7, -0.7, 0] } })).toThrow(RangeError);
  });
});
