/**
 * January Provider 模板 · ENSO 五方法接线（W-287 · SB-04）
 *
 * 接线分工（与 de/nov 模板同一套做法）：
 *   - 引擎侧 `@mildwinter/january/enso` 是 January 的**公开 AI 入口**，已实现五方法
 *     （describe / snapshot / actions / act / reset）：`createJanuaryEnsoProvider(engine, options)`。
 *     模板**不重写协议适配器**，只做「公开工厂 + 快照出口守卫 + 参数显式声明」；
 *   - `guardProvider`（`@mildwinter/enso`）在装配点包一层快照出口守卫，不是引擎自己在 snapshot() 里自查；
 *   - `seed` 由调用方显式声明，缺省取引擎当前 `rngSeed`；`JanuaryEnsoProvider` 要求它等于引擎当前
 *     `rngSeed`（不等直接抛 RangeError，换种子请走 `reset({ seed })`）。
 * 要驱动自己的规则（新动作/新状态）时，按 `docs/写出侧补遗-自定义规则与ENSO快照.md` 的路径 A/B 在游戏层加工，
 * 不要在游戏层改引擎语义。
 *
 * 本文件只教接线，不教玩法。
 */

import { guardProvider } from '@mildwinter/enso';
import type { GameEngine } from '@mildwinter/january';
import { createJanuaryEnsoProvider, type JanuaryEnsoProvider } from '@mildwinter/january/enso';

export interface GameProviderOptions {
  /** 初始种子；缺省取引擎当前 `rngSeed`。必须与引擎一致，否则构造抛 RangeError。 */
  readonly seed?: number;
}

/**
 * 装配一个受守卫的 January ENSO Provider（唯一入口）。
 * 五方法由 `createJanuaryEnsoProvider` 实现，本函数只做守卫包装与显式参数转交。
 */
export function createGameProvider(engine: GameEngine, options: GameProviderOptions = {}): JanuaryEnsoProvider {
  const seed = options.seed ?? engine.state.rngSeed;
  return guardProvider(createJanuaryEnsoProvider(engine, { seed }), 'january-provider-template');
}
