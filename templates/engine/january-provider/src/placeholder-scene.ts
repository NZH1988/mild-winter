/**
 * January Provider 模板 · 最小占位场景（W-287 · SB-04）
 *
 * 用 January **公开 API** 起一局能跑的最小局面：
 *   - `createArenaLevel()`（公开工厂）：默认竞技场——地面/掩体/平台三块碰撞体、一个玩家出生点、一个敌人出生点；
 *   - `new GameEngine(level, { seed })`：`seed` 必须由调用方显式传入（D-027，引擎不内置回落）。
 * 不预置玩法、不写规则、不改引擎内部状态；玩家想加玩法就改这里与 `provider.ts` 之外的游戏层文件。
 */

import { GameEngine, createArenaLevel } from '@mildwinter/january';

/** 造一个占位引擎（默认种子 1；同 seed 必得同一开局）。 */
export function createPlaceholderEngine(seed = 1): GameEngine {
  return new GameEngine(createArenaLevel(), { seed });
}
