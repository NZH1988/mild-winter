/**
 * December Provider 模板 · 占位场景（W-160）
 *
 * 只建一个空/占位场景：平地 + 玩家出生点。**不含玩法**（无敌人、无规则、无胜负、无关卡设计）——
 * 玩法由游戏作者在 S4-2 自己写。
 * 只用 `@mildwinter/december` 的公开导出面；不引用引擎内部实现。
 */

import { GameEngine, vec3, type IsoLevelConfig, type IsoTile } from '@mildwinter/december';

export const PLACEHOLDER_TILE_SIZE = 64;
const PLACEHOLDER_WIDTH = 8;
const PLACEHOLDER_HEIGHT = 8;

/** 最小占位关卡：8×8 平地 + 中央玩家出生点。 */
export function createPlaceholderLevel(): IsoLevelConfig {
  const tiles: IsoTile[] = [];
  for (let index = 0; index < PLACEHOLDER_WIDTH * PLACEHOLDER_HEIGHT; index += 1) {
    tiles.push({ type: 'floor', height: 0 });
  }
  return {
    id: 1,
    name: 'placeholder',
    width: PLACEHOLDER_WIDTH,
    height: PLACEHOLDER_HEIGHT,
    tileSize: PLACEHOLDER_TILE_SIZE,
    tiles,
    spawnPoints: [{
      id: 'player',
      type: 'player',
      pos: vec3(4 * PLACEHOLDER_TILE_SIZE, 4 * PLACEHOLDER_TILE_SIZE, 32),
    }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

/** 用公开构造器建引擎（seed 必须显式传：安全整数）。 */
export function createPlaceholderEngine(seed = 1, fixedDt?: number): GameEngine {
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}`);
  }
  const config = fixedDt === undefined ? {} : { fixedDt };
  return new GameEngine(createPlaceholderLevel(), seed, config);
}
