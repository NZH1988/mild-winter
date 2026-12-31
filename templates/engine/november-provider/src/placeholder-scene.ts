/**
 * November Provider 模板 · 占位场景（W-188）
 *
 * 只建一个空/占位场景：平地 + 玩家出生点。**不含玩法**（无敌人、无规则、无胜负、无关卡设计）——
 * 玩法由游戏作者自己写。
 * 只用 `@mildwinter/november` 的公开导出面；不引用引擎内部实现。
 */

import { GameEngine, type LevelConfig } from '@mildwinter/november';

export const PLACEHOLDER_WIDTH = 800;
export const PLACEHOLDER_HEIGHT = 480;
export const PLACEHOLDER_GROUND_Y = 400;

/** 最小占位关卡：一块平地 + 中央玩家出生点（脚底贴地）。 */
export function createPlaceholderLevel(): LevelConfig {
  return {
    id: 'november-placeholder',
    name: 'November placeholder',
    width: PLACEHOLDER_WIDTH,
    height: PLACEHOLDER_HEIGHT,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{
      id: 'player',
      pos: { x: PLACEHOLDER_WIDTH / 2, y: PLACEHOLDER_GROUND_Y - 4 },
      type: 'player',
    }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: PLACEHOLDER_GROUND_Y }, max: { x: PLACEHOLDER_WIDTH, y: PLACEHOLDER_HEIGHT } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: PLACEHOLDER_WIDTH, y: PLACEHOLDER_HEIGHT } },
    cameraLerp: 0.1,
    music: '',
  };
}

/** 用公开构造器建引擎（seed 必须显式传：安全整数）。 */
export function createPlaceholderEngine(seed = 1): GameEngine {
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`seed 必须是安全整数，收到 ${String(seed)}`);
  }
  return new GameEngine({ level: createPlaceholderLevel(), seed });
}
