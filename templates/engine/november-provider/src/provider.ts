/**
 * November Provider 模板 · ENSO 五方法接线（W-188）
 *
 * 接线分工：
 *   - 引擎侧 `@mildwinter/november` 已提供 `NovemberEnsoProvider`（五方法：describe / snapshot /
 *     actions / act / reset）——模板不重写协议适配器，只负责「工厂 + 快照守卫 + 参数显式声明」。
 *   - `guardProvider` 包一层快照出口守卫：宿主/装配层在挂载处包，不是引擎自己在 snapshot() 里自查。
 *   - `seed` 由调用方显式声明；`NovemberEnsoProvider` 要求它与引擎当前 seed 一致（换 seed 请新建引擎）。
 *
 * 本文件只教接线，不教玩法。
 */

import { guardProvider } from '@mildwinter/enso';
import { NovemberEnsoProvider, type GameEngine } from '@mildwinter/november';

export interface GameProviderOptions {
  /** 初始种子；缺省取引擎当前 seed。必须与引擎 seed 一致，否则 Provider 构造抛 RangeError。 */
  readonly seed?: number;
}

/**
 * 装配一个受守卫的 November ENSO Provider（唯一入口）。
 * 五方法由 NovemberEnsoProvider 实现，本函数只做守卫包装与显式参数转交。
 */
export function createGameProvider(engine: GameEngine, options: GameProviderOptions = {}): NovemberEnsoProvider {
  const seed = options.seed ?? engine.state.seed;
  return guardProvider(new NovemberEnsoProvider(engine, { seed }), 'november-provider-template');
}
