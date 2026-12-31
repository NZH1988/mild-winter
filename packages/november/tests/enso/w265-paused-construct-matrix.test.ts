/**
 * W-265 · Provider 暂停态与构造/seed/version 契约（HB-04+HB-05）· 三引擎矩阵
 *
 * 覆盖：
 * - 暂停且未终局：snapshot().status.phase==='paused'；act 一律 not-playing（不消费意图、不改状态）；
 *   actions() 为空；resume 后恢复；暂停中 reset() 可用；
 * - 优先级：终局 won/lost ＞ paused ＞ playing；
 * - 构造 seed：非法值/与引擎种子不一致 → RangeError + code:'invalid-seed'（三引擎对齐）；
 * - stepSeconds：Dec 必填且有限正数；Nov/Jan 不强制；
 * - ensoVersion 三处 === ENSO_VERSION；summary 写明暂停行为。
 */
import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, type EnsoProvider } from '@mildwinter/enso';
import { GameEngine as NovemberEngine } from '../../src/engine/core.js';
import type { LevelConfig as NovLevelConfig } from '../../src/types.js';
import { createNovemberEnsoProvider } from '../../src/enso/index.js';
import { GameEngine as DecemberEngine, vec3 as decemberVec3, PHYSICS_DT as DEC_DT } from '@mildwinter/december';
import type { IsoLevelConfig as DecLevelConfig } from '@mildwinter/december';
import { createDecemberEnsoProvider } from '@mildwinter/december/enso';
import { GameEngine as JanuaryEngine, createArenaLevel } from '@mildwinter/january';
import { createJanuaryEnsoProvider } from '@mildwinter/january/enso';
import { DEFAULT_CLIPS } from '../../../january/src/animation/index.js';
import { chase, attack, idle } from '../../../january/src/ai/index.js';

/* ───────────────── 关卡（最小可玩；布局固定） ───────────────── */

function novemberLevel(): NovLevelConfig {
  return {
    id: 'w265',
    name: 'w265',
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
    music: 'm',
  };
}

function decemberLevel(): DecLevelConfig {
  return {
    id: 1,
    name: 'w265',
    width: 8,
    height: 8,
    tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'player', type: 'player', pos: decemberVec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

function januaryLevel(): ReturnType<typeof createArenaLevel> {
  return createArenaLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }],
  });
}

/* ───────────────── 三引擎 rig ───────────────── */

interface Rig {
  readonly id: 'november' | 'december' | 'january';
  readonly provider: EnsoProvider;
  pause(paused: boolean): void;
  step(): void;
  reset(): void;
  engineSeed(): number;
  /** 强行把引擎置为终局（won 或 lost），用于优先级测试。 */
  forceTerminal(): void;
  /** Nov 有引擎级 state.paused 字段；Dec/Jan 没有。 */
  engineStateHasPausedField(): boolean;
}

function makeNovember(seed = 7): Rig {
  const engine = new NovemberEngine({ level: novemberLevel(), seed });
  const provider = createNovemberEnsoProvider(engine);
  return {
    id: 'november',
    provider,
    pause: (paused) => engine.setPaused(paused),
    step: () => engine.update(1 / 60),
    reset: () => provider.reset(),
    engineSeed: () => engine.state.seed,
    forceTerminal: () => {
      const player = [...engine.state.entities.values()].find((entity) => entity.type === 'player');
      if (!player) throw new Error('fixture: 找不到 player');
      player.active = false;
    },
    engineStateHasPausedField: () => typeof engine.state.paused === 'boolean',
  };
}

function makeDecember(seed = 42): Rig {
  const engine = new DecemberEngine(decemberLevel(), seed);
  const provider = createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT });
  return {
    id: 'december',
    provider,
    pause: (paused) => engine.setPaused(paused),
    step: () => engine.step(),
    reset: () => provider.reset(),
    engineSeed: () => engine.state.rngSeed,
    forceTerminal: () => { engine.state.status = 'won'; },
    engineStateHasPausedField: () => 'paused' in (engine.state as unknown as Record<string, unknown>),
  };
}

function makeJanuary(seed = 123): Rig {
  const engine = new JanuaryEngine(januaryLevel(), {
    seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
  const provider = createJanuaryEnsoProvider(engine);
  return {
    id: 'january',
    provider,
    pause: (paused) => engine.setPaused(paused),
    step: () => engine.step(),
    reset: () => provider.reset(),
    engineSeed: () => engine.state.rngSeed,
    forceTerminal: () => { engine.state.status = 'won'; },
    engineStateHasPausedField: () => 'paused' in (engine.state as unknown as Record<string, unknown>),
  };
}

const RIGS = [makeNovember, makeDecember, makeJanuary];

function stateJson(provider: EnsoProvider): string {
  return JSON.stringify(provider.snapshot().state);
}

function catchError(fn: () => unknown): unknown {
  try { fn(); return undefined; } catch (error) { return error; }
}

function expectInvalidSeed(fn: () => unknown, label: string): void {
  const error = catchError(fn);
  expect(error, label).toBeInstanceOf(RangeError);
  expect((error as { code?: string }).code, label).toBe('invalid-seed');
}

/* ───────────────── 暂停态矩阵 ───────────────── */

describe('W-265 HB-04 · 暂停态三引擎矩阵', () => {
  for (const make of RIGS) {
    it(`${make().id}：暂停 → phase=paused、act 全 not-playing、状态不变、actions 空`, () => {
      const rig = make();
      rig.step();
      rig.pause(true);
      expect(rig.provider.snapshot().status.phase).toBe('paused');
      const before = stateJson(rig.provider);
      expect(rig.provider.actions()).toEqual([]);
      // 暂停拒绝并入既有「非 playing」判定位点：wait / 未知 kind / 非法参数一律 not-playing
      expect(rig.provider.act({ kind: 'wait' })).toEqual({ ok: false, rejected: 'not-playing' });
      expect(rig.provider.act({ kind: 'fly' })).toEqual({ ok: false, rejected: 'not-playing' });
      expect(rig.provider.act({ kind: 'move', params: { x: Number.NaN } })).toEqual({ ok: false, rejected: 'not-playing' });
      expect(stateJson(rig.provider)).toBe(before);
      if (rig.engineStateHasPausedField()) {
        const state = rig.provider.snapshot().state as Record<string, unknown>;
        const timing = state['timing'] as Record<string, unknown> | undefined;
        const projected = state['paused'] === true || timing?.['paused'] === true;
        expect(projected).toBe(true);
      }
    });

    it(`${make().id}：离散 RPG 意图在暂停态不入队（Dec）`, () => {
      const rig = make();
      if (rig.id !== 'december') return;
      rig.step();
      rig.pause(true);
      expect(rig.provider.act({ kind: 'equip', params: { itemId: 'charm' } })).toEqual({ ok: false, rejected: 'not-playing' });
      const state = rig.provider.snapshot().state as Record<string, unknown>;
      expect('pendingRpgIntents' in state).toBe(false);
    });

    it(`${make().id}：resume 后 act 恢复、推进恢复`, () => {
      const rig = make();
      rig.step();
      rig.pause(true);
      expect(rig.provider.act({ kind: 'wait' })).toMatchObject({ ok: false, rejected: 'not-playing' });
      rig.pause(false);
      expect(rig.provider.snapshot().status.phase).toBe('playing');
      expect(rig.provider.act({ kind: 'wait' })).toEqual({ ok: true });
      const frame0 = rig.provider.snapshot().frame;
      rig.step();
      expect(rig.provider.snapshot().frame).toBeGreaterThan(frame0);
    });

    it(`${make().id}：暂停中 reset() 可用，回到 playing`, () => {
      const rig = make();
      rig.step();
      rig.pause(true);
      expect(rig.provider.snapshot().status.phase).toBe('paused');
      expect(() => rig.reset()).not.toThrow();
      expect(rig.provider.snapshot().status.phase).toBe('playing');
      expect(rig.provider.act({ kind: 'wait' })).toEqual({ ok: true });
    });

    it(`${make().id}：终局优先于暂停（won/lost 不被 paused 覆盖）`, () => {
      const rig = make();
      rig.pause(true);
      rig.forceTerminal();
      const phase = rig.provider.snapshot().status.phase;
      expect(phase === 'won' || phase === 'lost').toBe(true);
      expect(rig.provider.act({ kind: 'wait' })).toEqual({ ok: false, rejected: 'not-playing' });
    });
  }
});

/* ───────────────── 构造 seed 契约 ───────────────── */

describe('W-265 HB-05 · 构造 seed 契约（三引擎）', () => {
  const BAD_SEEDS: Array<[string, unknown]> = [
    ['NaN', Number.NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['负数', -1],
    ['非整数', 1.5],
    ['超安全整数', Number.MAX_SAFE_INTEGER + 1],
    ['非 number', '7'],
  ];

  for (const make of RIGS) {
    it(`${make().id}：非法 seed → RangeError + code invalid-seed；与引擎种子不一致同样拒绝`, () => {
      const rig = make();
      for (const [label, seed] of BAD_SEEDS) {
        expectInvalidSeed(() => {
          if (rig.id === 'december') {
            const engine = new DecemberEngine(decemberLevel(), 42);
            createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT, seed: seed as number });
          } else if (rig.id === 'november') {
            const engine = new NovemberEngine({ level: novemberLevel(), seed: 7 });
            createNovemberEnsoProvider(engine, { seed: seed as number });
          } else {
            const engine = new JanuaryEngine(januaryLevel(), {
              seed: 123, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle], winWhenEnemiesDefeated: false,
            });
            createJanuaryEnsoProvider(engine, { seed: seed as number });
          }
        }, `${rig.id}/${label}`);
      }
      // 与引擎当前种子不一致
      expectInvalidSeed(() => {
        if (rig.id === 'december') {
          const engine = new DecemberEngine(decemberLevel(), 42);
          createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT, seed: 43 });
        } else if (rig.id === 'november') {
          const engine = new NovemberEngine({ level: novemberLevel(), seed: 7 });
          createNovemberEnsoProvider(engine, { seed: 8 });
        } else {
          const engine = new JanuaryEngine(januaryLevel(), {
            seed: 123, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle], winWhenEnemiesDefeated: false,
          });
          createJanuaryEnsoProvider(engine, { seed: 124 });
        }
      }, `${rig.id}/mismatch`);
    });

    it(`${make().id}：省略 seed 或传与引擎相同的合法 seed → 正常构造`, () => {
      const rig = make();
      const seed = rig.engineSeed();
      expect(() => {
        if (rig.id === 'december') {
          const engine = new DecemberEngine(decemberLevel(), seed);
          createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT, seed });
        } else if (rig.id === 'november') {
          const engine = new NovemberEngine({ level: novemberLevel(), seed });
          createNovemberEnsoProvider(engine, { seed });
        } else {
          const engine = new JanuaryEngine(januaryLevel(), {
            seed, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle ], winWhenEnemiesDefeated: false,
          });
          createJanuaryEnsoProvider(engine, { seed });
        }
      }).not.toThrow();
      expect(rig.provider.snapshot().status.phase).toBe('playing');
    });
  }
});

/* ───────────────── stepSeconds 差异 ───────────────── */

describe('W-265 HB-05 · stepSeconds 差异（Dec 必填，Nov/Jan 不强制）', () => {
  it('December：缺失/0/负数/NaN/Infinity → RangeError（不偷塞默认）', () => {
    const engine = new DecemberEngine(decemberLevel(), 42);
    for (const bad of [undefined, 0, -1, Number.NaN, Infinity]) {
      const error = catchError(() => createDecemberEnsoProvider(engine, (bad === undefined ? {} : { stepSeconds: bad }) as never));
      expect(error, String(bad)).toBeInstanceOf(RangeError);
      expect((error as { code?: string }).code, String(bad)).toBeUndefined();
    }
  });

  it('November/January：不传 stepSeconds 仍能构造', () => {
    const nov = new NovemberEngine({ level: novemberLevel(), seed: 7 });
    expect(() => createNovemberEnsoProvider(nov)).not.toThrow();
    const jan = new JanuaryEngine(januaryLevel(), {
      seed: 123, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle], winWhenEnemiesDefeated: false,
    });
    expect(() => createJanuaryEnsoProvider(jan)).not.toThrow();
  });
});

/* ───────────────── ensoVersion / summary ───────────────── */

describe('W-265 HB-05 · ensoVersion 与 summary', () => {
  for (const make of RIGS) {
    it(`${make().id}：describe().ensoVersion === ENSO_VERSION 且 summary 写明暂停行为`, () => {
      const rig = make();
      const descriptor = rig.provider.describe();
      expect(descriptor.ensoVersion).toBe(ENSO_VERSION);
      expect(descriptor.summary).toContain('paused');
      expect(descriptor.summary).toContain('not-playing');
      expect(descriptor.summary).toContain('reset()');
    });
  }
});
