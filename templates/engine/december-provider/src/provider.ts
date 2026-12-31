/**
 * December Provider 模板 · ENSO 五方法接线（W-160）
 *
 * 接线分工：
 *   - 引擎侧 @mildwinter/december 已提供 `DecemberEnsoProvider`（五方法：describe / snapshot /
 *     actions / act / reset）——模板不重写协议适配器，只负责「工厂 + 快照守卫 + 参数显式声明」。
 *   - `guardProvider` 包一层快照出口守卫（W-134 / D-026 丙′）：宿主/装配层在挂载处包，
 *     不是引擎自己在 snapshot() 里自查。
 *   - `stepSeconds` 由调用方显式声明，不从引擎 import 常量（协议规则四）。
 *
 * 本文件只教接线，不教玩法。
 */

import { guardProvider } from '@mildwinter/enso';
import {
  DecemberEnsoProvider,
  type DecemberEnsoOptions,
  type GameEngine,
} from '@mildwinter/december';

export type GameProviderOptions = DecemberEnsoOptions;

/**
 * 装配一个受守卫的 December ENSO Provider（唯一入口）。
 * 五方法由 DecemberEnsoProvider 实现，本函数只做守卫包装与显式参数转交。
 */
export function createGameProvider(engine: GameEngine, options: GameProviderOptions): DecemberEnsoProvider {
  if (!Number.isFinite(options.stepSeconds) || options.stepSeconds <= 0) {
    throw new RangeError(`stepSeconds 必须是有限正数，收到 ${String(options.stepSeconds)}`);
  }
  return guardProvider(new DecemberEnsoProvider(engine, options), 'december-provider-template');
}
