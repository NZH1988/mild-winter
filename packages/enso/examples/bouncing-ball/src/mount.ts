/**
 * 弹跳球 · 宿主装配点（W-134 验收 11）
 *
 * 【为什么有这个文件】
 * D-026 裁示：守卫的接线形态是「宿主/装配层在挂载处包一层」，**不是**每个引擎自己
 * 在 `snapshot()` 里调 `validateProvider`（三个自觉点必漏，W-116 教训）。
 * 弹跳球是目前仓内唯一"从零装配一个 provider 交给运行时"的示例，所以装配点写在这里，
 * 作为三引擎适配器（W-119 / W-121 / December）接线时的样板：**工厂函数返回守卫后的 provider**。
 *
 * 装配层之外的人（测试、AI 驱动器、RunLoop）拿到的都该是这里返回的东西——
 * 于是"忘了包"不是一种可能的疏忽，而是明显不同的一条代码路径。
 */

import { guardProvider } from '../../../src/index.js';
import { BouncingBallProvider } from './provider.js';

/** 装配一个受守卫的弹跳球 provider（唯一入口）。 */
export function mountBouncingBall(seed = 1): BouncingBallProvider {
  return guardProvider(new BouncingBallProvider(seed), 'bouncing-ball');
}
