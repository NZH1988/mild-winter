/**
 * W-235 · 阶段十四 · 三引擎同帧多意图边沿与 look／summary 对齐 —— 跨引擎同输入同期望矩阵
 *
 * 【背景】旧行为：November／January 适配器每次 `pushInput` 重建整帧输入并整帧覆盖，
 * 同帧先 `jump` 后 `move` 会把已受理未消费的 `jump` 边沿吞掉，`act` 却仍返回 `ok:true`
 * （违背 `01 §4.4-5` 非冲突意图不得互相覆盖）。December 靠 `setAIGameInput` 的 `||=` 积累正常。
 * 本文件是三家的**同一张矩阵**（不只各家旧单测）：同输入 → 同期望。
 *
 * 【矩阵覆盖】
 *   1. 同帧 `jump→move`（x=0.5,y=0）：下一固定步边界既起跳又水平移动，move 不吞 jump；
 *   2. `move→jump` 与 `jump→move` 等价（到达顺序不改变结果）；
 *   3. 同帧 `jump→attack`（January 旧回归）：attack 不吞 jump；
 *   4. 重复 `jump` 同窗：每固定步边界合并为一次（与只投一次逐字段相同）；
 *   5. 重复 `move` 同窗：覆盖（最后一次为准，与只投最后一次逐字段相同）；
 *   6. 跨步持续 `held`：按住跨多个固定步边界持续生效，松开即停；
 *   7. 意图消费一致、拒绝码一致（unknown-kind／invalid-params）；
 *   8. `describe().summary` 四项最低清单对照（①类别 ②连续轴覆盖 ③边沿/离散重复规则 ④act 即时拒绝码）。
 *
 * 允许各家物理数值不同（坐标轴口径、速度量纲本来就不同）；**语义必须一致**——
 * 所以断言的是「起跳（grounded=false）」「水平位移>0」「两份状态逐字段相等」这类同期望量。
 */

import { describe, expect, it } from 'vitest';
import type { EnsoProvider, EnsoSnapshot } from '@mildwinter/enso';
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

const DT = 1 / 60;

/* ───────────────── 归一化视图：三家坐标轴不同，统一成 (hx,hz)=水平面、v=竖直 ───────────────── */

interface Pos3 {
  readonly hx: number;
  readonly hz: number;
  readonly v: number;
}
interface View {
  readonly grounded: boolean;
  readonly pos: Pos3;
  /** 水平速度（与 pos 同一归一化轴：hx/hz 为地面平面） */
  readonly vel: { readonly hx: number; readonly hz: number };
}
interface Pending {
  readonly jump: boolean;
  readonly attack: boolean;
  /** 引擎输入帧里摇杆/移动的水平分量（-1..1；与到达顺序无关地按最后值） */
  readonly moveX: number;
  /** 持续键（来自捕获的控制态，三家同形的非协议面 captureControl） */
  readonly held: readonly string[];
}

interface Harness {
  readonly id: 'november' | 'december' | 'january';
  readonly provider: EnsoProvider;
  /** 推进到玩家在地面上（仍停在固定步边界）。 */
  settle(): void;
  /** 恰好推进一个固定步边界。 */
  boundary(): void;
  snapshot(): EnsoSnapshot;
  view(): View;
  pending(): Pending;
}

const asRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (value === null || typeof value !== 'object') throw new Error(`${label} 应为对象`);
  return value as Record<string, unknown>;
};
const num = (record: Record<string, unknown>, key: string, label: string): number => {
  const value = record[key];
  if (typeof value !== 'number') throw new Error(`${label}.${key} 应为数值，收到 ${String(value)}`);
  return value;
};
const playerOf = (provider: EnsoProvider): Record<string, unknown> => {
  const player = asRecord(provider.snapshot().state, 'state')['player'];
  if (player === null || player === undefined) throw new Error('快照里没有 player');
  return asRecord(player, 'player');
};
const heldOf = (provider: EnsoProvider): readonly string[] => {
  // W-238：captureControl 的输入态迁到 `input` 子对象（与 snapshot().state.input 同形）。
  const control = (provider as unknown as { captureControl(): { input: { held: readonly string[] } } }).captureControl();
  return control.input.held;
};

/* ───────────────── November ───────────────── */

function novemberHarness(): Harness {
  const level: NovLevelConfig = {
    id: 'w235',
    name: 'w235',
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
  const engine = new NovemberEngine({ level, seed: 7 });
  const provider = createNovemberEnsoProvider(engine);
  const internal = engine as unknown as {
    aigameInput?: {
      buttons: Record<string, { pressed: boolean; held: boolean }>;
      stick: { x: number; y: number };
    };
  };
  const boundary = (): void => { engine.update(DT); };
  return {
    id: 'november',
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) boundary();
    },
    boundary,
    snapshot: () => provider.snapshot(),
    view: () => {
      const player = playerOf(provider);
      const position = asRecord(player['position'], 'player.position');
      const velocity = asRecord(player['velocity'], 'player.velocity');
      return {
        grounded: player['grounded'] === true,
        pos: { hx: num(position, 'x', 'position'), hz: 0, v: num(position, 'y', 'position') },
        vel: { hx: num(velocity, 'x', 'velocity'), hz: 0 },
      };
    },
    pending: () => {
      const input = internal.aigameInput;
      return {
        jump: input?.buttons['jump']?.pressed === true,
        attack: input?.buttons['attack']?.pressed === true,
        moveX: input?.stick.x ?? 0,
        held: heldOf(provider),
      };
    },
  };
}

/* ───────────────── December ───────────────── */

function decemberHarness(): Harness {
  const level: DecLevelConfig = {
    id: 1,
    name: 'w235',
    width: 8,
    height: 8,
    tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'player', type: 'player' as const, pos: decemberVec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
  const engine = new DecemberEngine(level, 7);
  const provider = createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT });
  const internal = engine as unknown as {
    aigameInput?: { jump?: boolean; attack?: boolean; move: { x: number; y: number } };
  };
  const boundary = (): void => { engine.step(); };
  return {
    id: 'december',
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) boundary();
    },
    boundary,
    snapshot: () => provider.snapshot(),
    view: () => {
      const player = playerOf(provider);
      const position = asRecord(player['position'], 'player.position');
      const velocity = asRecord(player['velocity'], 'player.velocity');
      return {
        grounded: player['grounded'] === true,
        // December：位置 (x,y)=地面平面、z 向上为正
        pos: { hx: num(position, 'x', 'position'), hz: num(position, 'y', 'position'), v: num(position, 'z', 'position') },
        vel: { hx: num(velocity, 'x', 'velocity'), hz: num(velocity, 'y', 'velocity') },
      };
    },
    pending: () => {
      const input = internal.aigameInput;
      return {
        jump: input?.jump === true,
        attack: input?.attack === true,
        moveX: input?.move.x ?? 0,
        held: heldOf(provider),
      };
    },
  };
}

/* ───────────────── January ───────────────── */

function januaryHarness(): Harness {
  const level = createArenaLevel({ spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }] });
  const engine = new JanuaryEngine(level, {
    seed: level.seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
  const provider = createJanuaryEnsoProvider(engine);
  const internal = engine as unknown as {
    aigameInput?: { jump?: boolean; attack?: boolean; move: { x: number; y: number } };
  };
  const boundary = (): void => { engine.step(); };
  return {
    id: 'january',
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) boundary();
    },
    boundary,
    snapshot: () => provider.snapshot(),
    view: () => {
      const player = playerOf(provider);
      const position = asRecord(player['position'], 'player.position');
      const velocity = asRecord(player['velocity'], 'player.velocity');
      return {
        grounded: player['grounded'] === true,
        // January：y 向上为正，xz 是地面平面
        pos: { hx: num(position, 'x', 'position'), hz: num(position, 'z', 'position'), v: num(position, 'y', 'position') },
        vel: { hx: num(velocity, 'x', 'velocity'), hz: num(velocity, 'z', 'velocity') },
      };
    },
    pending: () => {
      const input = internal.aigameInput;
      return {
        jump: input?.jump === true,
        attack: input?.attack === true,
        moveX: input?.move.x ?? 0,
        held: heldOf(provider),
      };
    },
  };
}

const factories: ReadonlyArray<() => Harness> = [novemberHarness, decemberHarness, januaryHarness];

const horizontalDelta = (a: View, b: View): number => Math.hypot(b.pos.hx - a.pos.hx, b.pos.hz - a.pos.hz);
/** 「move 生效」的跨引擎同期望量：同一步边界里水平位置已位移，或水平速度已非零（January 首步先加速、位移<0.01 被投影两位小数取整）。 */
const moveApplied = (a: View, b: View): boolean =>
  horizontalDelta(a, b) > 0 || Math.hypot(b.vel.hx, b.vel.hz) > 0;

/* ───────────────── 矩阵 ───────────────── */

describe('W-235 · 跨引擎同输入同期望矩阵（三引擎同表）', () => {
  for (const factory of factories) {
    const probe = factory();
    describe(`${probe.id}`, () => {
      it('同帧 jump→move（x=0.5,y=0）：下一固定步边界既起跳又水平移动，move 不吞 jump', () => {
        const h = factory();
        h.settle();
        expect(h.view().grounded).toBe(true);
        const before = h.snapshot();

        expect(h.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(h.provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        // 受理≠生效：固定步边界之前世界状态逐字段不变（W-238 起 `state.input` 是输入态投影，
        // 摇杆意图受理当刻即在 `state.input` 可见；边沿动作不进 held）
        const after = h.snapshot();
        const world = (state: Readonly<Record<string, unknown>>): Record<string, unknown> => {
          const { input: _input, ...rest } = state;
          return rest;
        };
        expect(world(after.state)).toEqual(world(before.state));
        expect(after.state['input']).toEqual({ held: [], move: { x: 0.5, y: 0 }, look: { x: 0, y: 0 } });
        // 未消费输入里两个意图同时在场
        const pending = h.pending();
        expect(pending.jump, '先到的 jump 边沿必须还在未消费输入里').toBe(true);
        expect(pending.moveX).toBeCloseTo(0.5, 10);

        const p0 = h.view();
        h.boundary();
        const p1 = h.view();
        expect(p1.grounded, '下一固定步边界必须真的起跳（jump 边沿不能被后到的 move 吞掉）').toBe(false);
        expect(moveApplied(p0, p1), 'move 摇杆必须在同一边界同时生效（水平位移>0 或水平速度非零）').toBe(true);
        // 边沿消费后不重复：再查输入位已清
        expect(h.pending().jump).toBe(false);
        // 竖直方向确实离地：v 坐标朝跳跃方向变化
        expect(p1.pos.v).not.toBe(p0.pos.v);
      });

      it('move→jump 与 jump→move 等价（非冲突意图不因到达顺序互相覆盖）', () => {
        const a = factory();
        a.settle();
        expect(a.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(a.provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        a.boundary();

        const b = factory();
        b.settle();
        expect(b.provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        expect(b.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(b.pending().jump).toBe(true);
        expect(b.pending().moveX).toBeCloseTo(0.5, 10);
        b.boundary();

        expect(b.view().grounded, 'move→jump：jump 也必须生效').toBe(false);
        expect(b.snapshot().state, '两种到达顺序的同一窗口结果逐字段相等').toEqual(a.snapshot().state);
      });

      it('同帧 jump→attack：attack 不吞 jump，两个边沿都在未消费输入里', () => {
        const h = factory();
        h.settle();
        expect(h.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(h.provider.act({ kind: 'attack' })).toEqual({ ok: true });
        const pending = h.pending();
        expect(pending.jump, 'jump 边沿被后到的 attack 吞掉').toBe(true);
        expect(pending.attack, 'attack 边沿也必须保留').toBe(true);
        h.boundary();
        expect(h.view().grounded, '下一固定步边界仍必须起跳').toBe(false);
        expect(h.pending().attack).toBe(false);
        expect(h.pending().jump).toBe(false);
      });

      it('重复 jump 同窗：每边界合并为一次（与只投一次的结果逐字段相同）', () => {
        const once = factory();
        once.settle();
        expect(once.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        once.boundary();

        const twice = factory();
        twice.settle();
        expect(twice.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(twice.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(twice.pending().jump).toBe(true);
        twice.boundary();

        expect(twice.view().grounded).toBe(false);
        expect(twice.snapshot().state, '重复 jump 不叠加、合并为一次').toEqual(once.snapshot().state);
      });

      it('重复 move 同窗：覆盖（最后一次为准），与只投最后一次的结果逐字段相同', () => {
        const single = factory();
        single.settle();
        const s0 = single.view();
        expect(single.provider.act({ kind: 'move', params: { x: -0.5, y: 0 } })).toEqual({ ok: true });
        single.boundary();
        expect(moveApplied(s0, single.view())).toBe(true);

        const pair = factory();
        pair.settle();
        const p0 = pair.view();
        expect(pair.provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        expect(pair.provider.act({ kind: 'move', params: { x: -0.5, y: 0 } })).toEqual({ ok: true });
        expect(pair.pending().moveX, '连续轴重复投递为覆盖：以最后一次 -0.5 为准').toBeCloseTo(-0.5, 10);
        pair.boundary();
        expect(moveApplied(p0, pair.view())).toBe(true);
        expect(pair.snapshot().state, '覆盖（不叠加）：与只投最后一次逐字段相同').toEqual(single.snapshot().state);
      });

      it('跨步持续 held：按住跨多个固定步边界持续生效，松开即停', () => {
        const h = factory();
        h.settle();
        const p0 = h.view();
        expect(h.provider.act({ kind: 'left' })).toEqual({ ok: true });
        expect(h.pending().held).toContain('left');

        h.boundary();
        const p1 = h.view();
        expect(moveApplied(p0, p1), '按住 left 第一步必须水平位移或获得水平速度').toBe(true);

        h.boundary();
        const p2 = h.view();
        expect(h.pending().held, '跨过固定步边界后持续键仍在按住（不是被边界消费）').toContain('left');
        expect(moveApplied(p1, p2), '跨步持续：第二步仍水平位移或水平速度非零').toBe(true);

        // 松开即停：投 pressed:false → 按住集合移除、摇杆/移动归零
        expect(h.provider.act({ kind: 'left', params: { pressed: false } })).toEqual({ ok: true });
        expect(h.pending().held).not.toContain('left');
        expect(h.pending().moveX).toBe(0);
        h.boundary();
        const p3 = h.view();
        expect(p3.grounded, '松开不能把角色弄离地').toBe(true);
        // 第三步的位移显著小于按住时的第二步（惯性衰减中，但不再由按键驱动）
        expect(horizontalDelta(p2, p3)).toBeLessThanOrEqual(horizontalDelta(p1, p2) + 1e-9);
      });

      it('意图消费与拒绝码一致：unknown-kind／invalid-params 三家同码', () => {
        const h = factory();
        expect(h.provider.act({ kind: 'not-a-real-kind' })).toEqual({ ok: false, rejected: 'unknown-kind' });
        expect(h.provider.act({ kind: 'move', params: { x: Number.NaN, y: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
        expect(h.provider.act({ kind: 'jump', params: { pressed: false } })).toEqual({ ok: true });
      });
    });
  }
});

/* ───────────────── summary 四项最低清单 ───────────────── */

describe('W-235 · 三引擎 summary 四项最低清单（与实测一致）', () => {
  for (const factory of factories) {
    const probe = factory();
    const summary = probe.provider.describe().summary;
    describe(`${probe.id}`, () => {
      it('①条目类别：持续／连续轴／边沿／离散 四类都写明', () => {
        for (const token of ['持续', '连续轴', '边沿', '离散']) expect(summary, `summary 缺类别关键词「${token}」`).toContain(token);
      });

      it('②连续轴重复投递＝覆盖（不叠加）', () => {
        expect(summary).toContain('连续轴重复投递为覆盖（后到覆盖先到，不叠加）');
      });

      it('③边沿重复投递＝每固定步边界窗口合并为一次（不叠加）＋非冲突不互相覆盖', () => {
        expect(summary).toContain('边沿重复投递：同一固定步边界窗口内重复投递同一动作合并为一次（不叠加）');
        expect(summary).toContain('同帧多意图规则（非冲突意图不互相覆盖）');
        if (probe.id === 'december') {
          // 离散指令：Dec 独有，按到达顺序逐条结算（不去重）
          expect(summary).toContain('离散指令重复投递：全部按到达顺序排队、逐条结算（不去重）');
        } else {
          expect(summary).toContain('离散：本引擎无离散指令动作');
        }
      });

      it('④act() 即时拒绝码清单三家同文', () => {
        expect(summary).toContain('act() 即时拒绝码');
        for (const code of ['not-playing', 'unknown-kind', 'invalid-params']) expect(summary).toContain(code);
      });

      if (probe.id === 'december') {
        it('December 专项：look 不再被写成边沿（连续轴＋一次性）', () => {
          // 旧 summary 的边沿括号里含 look（按下当帧生效一次）——必须消失
          expect(summary).not.toContain('jump/attack/special/dash/reload/interact/look/skill/pickup');
          expect(summary).toContain('连续轴（move、look');
          expect(summary).toContain('look 是一次性连续输入');
        });
      }
      if (probe.id === 'january') {
        it('January 专项：look 一次性与归零写进 summary', () => {
          expect(summary).toContain('look 是一次性连续输入');
          expect(summary).toContain('边界消费后归零、不随后续无关动作重放');
        });
      }
      if (probe.id === 'november') {
        it('November 专项：summary 不承诺本引擎没有的 look', () => {
          expect(summary).not.toContain('look');
        });
      }
    });
  }
});
