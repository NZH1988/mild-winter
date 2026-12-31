/**
 * 示例 · 声明一盏灯，并把它交给渲染上下文（阶段十 S10-1）
 *
 * 运行：npx vitest run packages/december/examples/lighting
 * 本文件在 December 与 November 各有一份，除包名外一字不改（测试钉死）。
 */
import { directionFrom, prepareLighting, type LightRig, type RenderContext } from '@mildwinter/november';

/**
 * 一盏从右上斜射的暖光：环境光整体压到约 60%（蓝通道故意留高一点，压出偏冷的傍晚底色），
 * 方向光照亮朝右上的那一侧（屏幕 x 向右、y 向下）。
 */
export const eveningLight: LightRig = {
  ambient: [0.6, 0.6, 0.7],
  directional: { direction: directionFrom(1, -1), color: [1, 0.95, 0.8], intensity: 0.8 },
};

/** 光的开关：`undefined`（不写这个键）/ `null` / 一个 LightRig。 */
export type LightingSwitch = LightRig | null | undefined;

/** 把灯挂到渲染上下文。不写 `lighting` 键就是无光路径。 */
export function withLighting(lighting: LightingSwitch): Pick<RenderContext, 'lighting'> {
  return lighting === undefined ? {} : { lighting };
}

/** 一句话说清这盏灯量化后是什么；无光路径返回 null。 */
export function describeLighting(lighting: LightingSwitch): string | null {
  const prepared = prepareLighting(lighting);
  if (prepared === null) return null;
  const { ambient, directional } = prepared;
  if (directional === null) return `只有环境光：${ambient.join('/')}（256 = 不压暗）`;
  return `环境光 ${ambient.join('/')}；方向光 (${directional.dirX}, ${directional.dirY})，方向光系数 ${directional.scale.join('/')}`;
}

/** 非法的灯不会悄悄变成「无光」，而是抛错——这里把错误原样转成文字交给调用方。 */
export function tryLighting(lighting: unknown): string | null {
  try {
    prepareLighting(lighting);
    return null;
  } catch (error) {
    return error instanceof TypeError || error instanceof RangeError ? `${error.name}：${error.message}` : null;
  }
}
