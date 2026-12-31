/**
 * W-140 · seed 校验常驻用例（补 W-138 A-1：新行为零常驻断言）
 * 钉住 November GameEngine 的 seed 安全整数校验——删掉校验，本文件必红。
 */
import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/core';
import type { EngineConfig } from '../src/engine/core';
import type { LevelConfig } from '../src/types';

function makeLevel(): LevelConfig {
  return {
    id: 'seed-validation',
    name: 'seed validation',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-test',
  };
}

/** W-140 造红判据：非法 seed 必须抛 RangeError，且 message 点名 seed 与静默塌缩。 */
function expectSeedRejected(config: Omit<EngineConfig, 'seed'> & { seed?: number }): void {
  const make = () => new GameEngine(config as EngineConfig);
  expect(make).toThrowError(RangeError);
  expect(make).toThrowError(/seed.*静默变成 0/);
}

describe('W-140 · November seed 安全整数校验（常驻）', () => {
  it('漏传 seed → RangeError', () => {
    expectSeedRejected({ level: makeLevel() });
  });

  it('seed = NaN → RangeError', () => {
    expectSeedRejected({ level: makeLevel(), seed: Number.NaN });
  });

  it('seed = Infinity → RangeError', () => {
    expectSeedRejected({ level: makeLevel(), seed: Number.POSITIVE_INFINITY });
  });

  it('seed = -Infinity → RangeError', () => {
    expectSeedRejected({ level: makeLevel(), seed: Number.NEGATIVE_INFINITY });
  });

  it('边界合法 seed（42 / 0 / -1 / 2**32）不抛——防过度拦截', () => {
    for (const seed of [42, 0, -1, 2 ** 32]) {
      expect(() => new GameEngine({ level: makeLevel(), seed })).not.toThrow();
    }
  });
});
