/**
 * W-227 · B-3：November `update(deltaTime)` 单次推进的固定子步上限（maxSubSteps）
 *
 * 【行为契约】
 *   - `EngineConfig.maxSubSteps`：缺省 8，必须为正整数（非法即抛错）；
 *   - 单次 `update` 最多推进 `maxSubSteps` 个固定子步（对齐 02 §3.2 R2 的意图）；
 *   - 溢出策略＝discard：丢弃超出的整步，只保留小数余量 → `accumulator ∈ [0, PHYSICS_DT)`（同 R3）；
 *   - 未达上限时行为与旧版一致（小数累积、小 dt 不丢步）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, NOV_DEFAULT_MAX_SUB_STEPS } from '../src/engine/core.js';
import { PHYSICS_DT } from '../src/physics';
import type { LevelConfig } from '../src/types.js';

function makeLevel(): LevelConfig {
  return {
    id: 'cap',
    name: 'cap',
    width: 1000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 100, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'g',
      aabb: { min: { x: 0, y: 104 }, max: { x: 1000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

describe('W-227 · November update 子步上限（B-3）', () => {
  it('缺省 maxSubSteps = 8，且配置非法即抛错', () => {
    expect(NOV_DEFAULT_MAX_SUB_STEPS).toBe(8);
    expect(() => new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: 0 })).toThrow();
    expect(() => new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: -1 })).toThrow();
    expect(() => new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: 1.5 })).toThrow();
    expect(() => new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: Number.NaN })).toThrow();
    expect(() => new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: 4 })).not.toThrow();
  });

  it('大 dt 单次推进不超过上限：update(DT*60) 只走 8 步，整步溢出被丢弃', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    engine.update(PHYSICS_DT * 60);
    expect(engine.state.frame).toBe(8);
    // 60 个整步只执行 8 步，余下整步被丢弃；余量永远落在 [0, PHYSICS_DT)，不会攒成下一次补跑雪崩。
    // （DT*60 的浮点表示略小于 1 秒，故余量可能是贴近 DT 的小数——仍在 [0, DT) 内，合法。）
    const accumulator = engine.createSnapshot().accumulator;
    expect(accumulator).toBeGreaterThanOrEqual(0);
    expect(accumulator).toBeLessThan(PHYSICS_DT);
  });

  it('溢出时保留小数余量：accumulator 落在 [0, PHYSICS_DT)（discard 语义）', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    engine.update(PHYSICS_DT * 60 + PHYSICS_DT * 0.25);
    expect(engine.state.frame).toBe(8);
    const accumulator = engine.createSnapshot().accumulator;
    expect(accumulator).toBeGreaterThan(0);
    expect(accumulator).toBeLessThan(PHYSICS_DT);
    expect(accumulator).toBeCloseTo(PHYSICS_DT * 0.25, 10);
  });

  it('自定义 maxSubSteps 生效：maxSubSteps=3 时 update(DT*10) 只走 3 步', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: 3 });
    engine.update(PHYSICS_DT * 10);
    expect(engine.state.frame).toBe(3);
    expect(engine.createSnapshot().accumulator).toBeLessThan(1e-9);
  });

  it('未达上限时行为不变：小 dt 累积、离散小步不丢', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    engine.update(PHYSICS_DT * 0.25);
    engine.update(PHYSICS_DT * 0.25);
    expect(engine.state.frame).toBe(0);
    engine.update(PHYSICS_DT * 0.5);
    expect(engine.state.frame).toBe(1);
    engine.update(PHYSICS_DT * 5);
    expect(engine.state.frame).toBe(6);
    expect(engine.createSnapshot().accumulator).toBeLessThan(1e-9);
  });
});
