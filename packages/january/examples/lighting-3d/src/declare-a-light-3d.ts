/**
 * 示例 · 声明一盏 3D 灯（阶段十一 S11-1 · W-210）
 *
 * 运行：npx vitest run packages/january/examples/lighting-3d
 * 本文件只演示契约层声明/校验/参考 q 计算；真实 GLSL 接光与 renderer options 归 W-211。
 */
import {
  directionFrom,
  evaluateRigFactor,
  prepareLighting3D,
  type LightRig,
  type RenderOptions,
} from '@mildwinter/january';

/**
 * 一盏从右前上方照来的暖光：环境光压到约 50–65%（必须 <1 留余量，方向光才看得见），
 * 方向光沿三维方向 (1,1,2) 照来（x/y/z 全参与）。
 */
export const eveningLight3D: LightRig = {
  ambient: [0.5, 0.55, 0.65],
  directional: {
    direction: directionFrom(1, 1, 2),
    color: [1, 0.95, 0.8],
    intensity: 0.8,
  },
};

/** 光的开关：`undefined`（不写这个键）/ `null` / 一个 LightRig。 */
export type LightingSwitch3D = LightRig | null | undefined;

/** 把灯挂到 RenderOptions。不写 `lighting` 键就是无光路径（逐字节回基线）。 */
export function withLighting3D(lighting: LightingSwitch3D): RenderOptions {
  return lighting === undefined ? {} : { lighting };
}

/** 一句话说清这盏 3D 灯准备成什么；无光路径返回 null。 */
export function describeLighting3D(lighting: LightingSwitch3D): string | null {
  const prepared = prepareLighting3D(lighting);
  if (prepared === null) return null;
  const { ambient, directional } = prepared;
  if (directional === null) return `只有环境光：${ambient.join('/')}（1 = 不压暗）`;
  return `环境光 ${ambient.join('/')}；方向光 (${directional.direction.join(', ')})，色×强度 ${directional.color.join('/')}`;
}

/** 参考 q：给定表面法线返回应乘在 base×light 上的 RGB 因子（unlit 时恒 1）。 */
export function qForUpFacingSurface(lighting: LightingSwitch3D, unlit = false): readonly [number, number, number] {
  return evaluateRigFactor([0, 1, 0], prepareLighting3D(lighting), unlit);
}

/** 非法的灯不会悄悄变成「无光」，而是抛错——这里把错误原样转成文字交给调用方。 */
export function tryLighting3D(lighting: unknown): string | null {
  try {
    prepareLighting3D(lighting);
    return null;
  } catch (error) {
    return error instanceof TypeError || error instanceof RangeError ? `${error.name}：${error.message}` : null;
  }
}
