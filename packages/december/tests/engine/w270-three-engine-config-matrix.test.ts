/**
 * W-270 · 阶段十七 HB-13：三引擎构造 config 校验与 timeScale 入口 · 跨引擎矩阵
 *
 * 覆盖：
 * - Dec/Jan 构造期拒绝固定步长配置：`fixedDt:0/负/NaN/Infinity/非数`、`maxSubSteps:0/负/小数/NaN/非数`，
 *   抛 RangeError 且错误消息点名字段；合法 config 正常建、默认路径不误伤；
 * - Nov 没有自定义 fixedDt 通道（固定步长 = PHYSICS_DT）：显式传入不同值构造期抛错，显式同值放行；
 *   Nov 既有 timeScale / maxSubSteps 合法性校验保持，合法值仍生效；
 * - Dec/Jan `setTimeScale` 只收非负有限数（含 0），拒绝负数/NaN/Infinity/非数且不改 state；
 * - Nov `setTimeScale` 合法值仍写入回放 controls（回放 timeScale 记录机制不破）。
 *
 * 说明：本文件只读断言构造/入口契约，不改时钟算法、默认玩法数值或回放格式。
 */
import { describe, expect, it } from 'vitest';
import { GameEngine as DecemberEngine } from '../../src/engine/core.js';
import { PHYSICS_DT as DEC_DT } from '../../src/types.js';
import type { EngineConfig as DecEngineConfig } from '../../src/types.js';
import { testLevel as decemberLevel } from '../fixtures.js';
import { GameEngine as NovemberEngine } from '../../../november/src/engine/core.js';
import type { EngineConfig as NovEngineConfig } from '../../../november/src/engine/core.js';
import { PHYSICS_DT as NOV_DT } from '../../../november/src/physics/index.js';
import type { LevelConfig as NovLevelConfig } from '../../../november/src/types.js';
import { payloadOf } from '../../../november/tests/envelope-helpers.js';
import { createArenaLevel, GameEngine as JanuaryEngine } from '../../../january/src/engine/core.js';
import type { EngineConfig as JanEngineConfig } from '../../../january/src/types.js';
import { vec3 } from '../../../january/src/types.js';

/* ───────────────── 非法输入矩阵（同一组喂三引擎） ───────────────── */

const INVALID_FIXED_DT: ReadonlyArray<readonly [string, unknown]> = [
  ['0', 0],
  ['负数', -DEC_DT],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['-Infinity', Number.NEGATIVE_INFINITY],
  ['null', null],
  ['字符串', '0.016'],
];

const INVALID_MAX_SUB_STEPS: ReadonlyArray<readonly [string, unknown]> = [
  ['0', 0],
  ['负数', -1],
  ['小数', 1.5],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['null', null],
  ['字符串', '8'],
];

const INVALID_TIME_SCALE: ReadonlyArray<readonly [string, unknown]> = [
  ['负数', -1],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['-Infinity', Number.NEGATIVE_INFINITY],
  ['null', null],
  ['字符串', '0.5'],
];

/**
 * Nov 的 `timeScale` / `maxSubSteps` 走 `?? 缺省` 语义：显式 `null` 视同未传（现状，HB-13 必做矩阵
 * 只要求 0/负/小数/NaN 与负数/NaN/Infinity），故 Nov 的既有校验回归不含 null；Dec/Jan 无此缺省语义。
 */
const INVALID_MAX_SUB_STEPS_NOV = INVALID_MAX_SUB_STEPS.filter(([, value]) => value !== null);
const INVALID_TIME_SCALE_NOV = INVALID_TIME_SCALE.filter(([, value]) => value !== null);

function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectRangeError(fn: () => unknown, field: string): void {
  const error = capture(fn);
  expect(error).toBeInstanceOf(RangeError);
  expect((error as Error).message).toContain(field);
}

function expectErrorMessage(fn: () => unknown, field: string): void {
  const error = capture(fn);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(field);
}

function expectNoThrow(fn: () => unknown): void {
  expect(capture(fn)).toBeUndefined();
}

/* ───────────────── December ───────────────── */

function createDecember(config?: Partial<DecEngineConfig>): DecemberEngine {
  return new DecemberEngine(decemberLevel(), 7, config);
}

function badDecemberConfig(patch: Record<string, unknown>): Partial<DecEngineConfig> {
  return patch as unknown as Partial<DecEngineConfig>;
}

describe('W-270 · December 构造 config 早爆校验', () => {
  for (const [label, value] of INVALID_FIXED_DT) {
    it(`fixedDt=${label} 在构造期拒绝`, () => {
      expectRangeError(() => createDecember(badDecemberConfig({ fixedDt: value })), 'fixedDt');
    });
  }

  for (const [label, value] of INVALID_MAX_SUB_STEPS) {
    it(`maxSubSteps=${label} 在构造期拒绝`, () => {
      expectRangeError(() => createDecember(badDecemberConfig({ maxSubSteps: value })), 'maxSubSteps');
    });
  }

  it('默认与合法 config 正常建、时钟值生效且输出不误伤', () => {
    const byDefault = createDecember();
    expect(byDefault.fixedDt).toBe(DEC_DT);
    expect(byDefault.state.frame).toBe(0);
    expect(byDefault.state.timeScale).toBe(1);

    const custom = createDecember({ fixedDt: 1 / 120, maxSubSteps: 3 });
    expect(custom.fixedDt).toBe(1 / 120);
    expect(custom.createSnapshot().config.maxSubSteps).toBe(3);
    expect(custom.state.frame).toBe(0);
    expect(custom.state.timeScale).toBe(1);
  });
});

describe('W-270 · December timeScale 入口', () => {
  it('合法值（含 0）写入 state，并随快照字段保留', () => {
    const engine = createDecember();
    engine.setTimeScale(0.5);
    expect(engine.state.timeScale).toBe(0.5);
    expect(engine.createSnapshot().state.timeScale).toBe(0.5);

    engine.setTimeScale(0);
    expect(engine.state.timeScale).toBe(0);
  });

  for (const [label, value] of INVALID_TIME_SCALE) {
    it(`setTimeScale(${label}) 拒绝且不改 state`, () => {
      const engine = createDecember();
      engine.setTimeScale(0.5);
      expectRangeError(() => engine.setTimeScale(value as number), 'timeScale');
      expect(engine.state.timeScale).toBe(0.5);
    });
  }
});

/* ───────────────── January ───────────────── */

function januaryLevel(): ReturnType<typeof createArenaLevel> {
  return createArenaLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(0, 0.01, 0) }],
    triggers: [],
  });
}

function createJanuary(config?: Partial<JanEngineConfig>): JanuaryEngine {
  return new JanuaryEngine(januaryLevel(), {
    seed: 1337,
    aiBehaviors: [],
    winWhenEnemiesDefeated: false,
    ...(config ? { config } : {}),
  });
}

function badJanuaryConfig(patch: Record<string, unknown>): Partial<JanEngineConfig> {
  return patch as unknown as Partial<JanEngineConfig>;
}

describe('W-270 · January 构造 config 早爆校验', () => {
  for (const [label, value] of INVALID_FIXED_DT) {
    it(`fixedDt=${label} 在构造期拒绝`, () => {
      expectRangeError(() => createJanuary(badJanuaryConfig({ fixedDt: value })), 'fixedDt');
    });
  }

  for (const [label, value] of INVALID_MAX_SUB_STEPS) {
    it(`maxSubSteps=${label} 在构造期拒绝`, () => {
      expectRangeError(() => createJanuary(badJanuaryConfig({ maxSubSteps: value })), 'maxSubSteps');
    });
  }

  it('默认与合法 config 正常建、时钟值生效且输出不误伤', () => {
    const byDefault = createJanuary();
    expect(byDefault.config.fixedDt).toBe(1 / 60);
    expect(byDefault.state.frame).toBe(0);
    expect(byDefault.state.timeScale).toBe(1);

    const custom = createJanuary({ fixedDt: 1 / 120, maxSubSteps: 3 });
    expect(custom.config.fixedDt).toBe(1 / 120);
    expect(custom.config.maxSubSteps).toBe(3);
    expect(custom.getSnapshot().config.maxSubSteps).toBe(3);
    expect(custom.state.frame).toBe(0);
    expect(custom.state.timeScale).toBe(1);
  });
});

describe('W-270 · January timeScale 入口', () => {
  it('合法值（含 0）写入 state，并随快照字段保留', () => {
    const engine = createJanuary();
    engine.setTimeScale(0.5);
    expect(engine.state.timeScale).toBe(0.5);
    expect(engine.getSnapshot().state.timeScale).toBe(0.5);

    engine.setTimeScale(0);
    expect(engine.state.timeScale).toBe(0);
  });

  for (const [label, value] of INVALID_TIME_SCALE) {
    it(`setTimeScale(${label}) 拒绝且不改 state`, () => {
      const engine = createJanuary();
      engine.setTimeScale(0.5);
      expectRangeError(() => engine.setTimeScale(value as number), 'timeScale');
      expect(engine.state.timeScale).toBe(0.5);
    });
  }
});

/* ───────────────── November ───────────────── */

function novLevel(): NovLevelConfig {
  return {
    id: 'w270', name: 'w270', width: 2000, height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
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
    music: 'm',
  };
}

function createNovember(patch: Record<string, unknown> = {}): NovemberEngine {
  return new NovemberEngine({ level: novLevel(), seed: 7, ...patch } as unknown as NovEngineConfig);
}

describe('W-270 · November 显式 fixedDt（无自定义通道）', () => {
  for (const [label, value] of INVALID_FIXED_DT) {
    it(`显式 fixedDt=${label} 构造期拒绝，不静默忽略`, () => {
      expectErrorMessage(() => createNovember({ fixedDt: value }), 'fixedDt');
    });
  }

  it('显式 fixedDt 与 PHYSICS_DT 同值放行', () => {
    expectNoThrow(() => createNovember({ fixedDt: NOV_DT }));
  });

  it('既有 maxSubSteps / timeScale 合法性校验保持', () => {
    for (const [, value] of INVALID_MAX_SUB_STEPS_NOV) {
      expectErrorMessage(() => createNovember({ maxSubSteps: value }), 'maxSubSteps');
    }
    for (const [, value] of INVALID_TIME_SCALE_NOV) {
      expectErrorMessage(() => createNovember({ timeScale: value }), 'timeScale');
    }
    const engine = createNovember({ maxSubSteps: 3, timeScale: 0.5 });
    expect(engine.createSnapshot().engineTimeScale).toBe(0.5);
    engine.update(NOV_DT * 10);
    expect(engine.state.frame).toBe(3);
  });

  it('setTimeScale 合法值仍进入回放 controls（原记录机制保留）', () => {
    const engine = createNovember();
    engine.startReplayRecording();
    engine.setTimeScale(0.5);
    const replay = payloadOf(engine.stopRecording());
    expect(replay.controls).toEqual([{ tick: 0, type: 'timeScale', value: 0.5 }]);

    const rejected = createNovember();
    expectErrorMessage(() => rejected.setTimeScale(-1), 'timeScale');
    expectErrorMessage(() => rejected.setTimeScale(Number.NaN), 'timeScale');
    expectErrorMessage(() => rejected.setTimeScale(Number.POSITIVE_INFINITY), 'timeScale');
  });
});
