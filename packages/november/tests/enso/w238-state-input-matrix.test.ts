/**
 * W-238 · 阶段十四 · 输入态进协议快照与恢复闭合（`state.input`）—— 跨引擎同场景矩阵
 *
 * 【背景】三家 `held`/`analogMove`/`look` 原是适配器私有字段，`snapshot().state` 不投影；
 * 只按引擎快照恢复时适配器旧 `held` 残留，后续无关动作一 `pushInput` 旧键复活（暗缝 3）。
 * 本单按 Q3 终裁（`01 §4.2` 输入投影）给出三家同名同forma 固定 `state.input`：
 *   `{ held: string[], move: { x, y }, look: { x, y } }`——始终建键，空输入也是
 *   `{ held: [], move: {x:0,y:0}, look: {x:0,y:0} }`；`restoreControl` 按同一投影重建。
 *
 * 【矩阵覆盖（三家同一张表）】
 *   1. 空态固定形状 + `checkSnapshot` 纯 JSON 通过；
 *   2. `held` 排序去重、只含持续类（边沿/离散不进 held）；
 *   3. `move` 规范化夹取 [-1,1]、重复投递覆盖不叠加；
 *   4. `look` 待消费可见 → 边界消费归零 → 无关动作不重放（无该轴引擎恒 {0,0} 且拒绝该动作）；
 *   5. 投影不泄内部引用（改返回值不动内部；两次快照不共享容器）；
 *   6. `captureControl().input` 与 `snapshot().state.input` 同形同源、JSON 往返相等；
 *   7. 恢复闭合：保存→推进→恢复→同输入续推，与不间断运行逐字段一致（含引擎指纹/checksum）；
 *   8. 只恢复引擎快照不恢复 `state.input`：旧键复活（构造对照）＋正确路径不复活；
 *   9. `restoreControl` 新形/旧形都收；混用、未知键、非法 held/轴一律拒绝；恢复不共享引用；
 *  10. December 引擎新增两法（`getAIGameInput`/`restoreAIGameLook`）的最小语义与不进 checksum。
 */

import { describe, expect, it } from 'vitest';
import { checkSnapshot } from '@mildwinter/enso';
import type { EnsoAction, EnsoProvider, EnsoSnapshot } from '@mildwinter/enso';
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

/* ───────────────── 归一化工具 ───────────────── */

interface EnsoInputProjection {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
}
interface ControlCarrier {
  captureControl(): { readonly input: EnsoInputProjection };
  restoreControl(state: unknown): void;
}
interface Saved {
  readonly snap: unknown;
  readonly control: unknown;
}

interface Harness {
  readonly id: 'november' | 'december' | 'january';
  /** 是否有连续朝向轴（November 无）。 */
  readonly lookCapable: boolean;
  readonly provider: EnsoProvider;
  /** 推进到玩家站在地面上（仍停在固定步边界）。 */
  settle(): void;
  /** 恰好推进一个固定步边界。 */
  boundary(): void;
  snapshot(): EnsoSnapshot;
  control(): { readonly input: EnsoInputProjection };
  restoreControl(state: unknown): void;
  /** 引擎快照指纹（JSON；三家各自确定性口径）。 */
  fingerprint(): string;
  /** 引擎内部 checksum（November/December 有；January 无 → null）。 */
  checksum(): number | null;
  /** 存档：引擎快照 + 适配器控制态。 */
  save(): Saved;
  /** 正确读档：先引擎快照、再按 `state.input` 重建适配器输入态。 */
  restore(saved: Saved): void;
  /** 只恢复引擎快照（不恢复 `state.input`）——对照用。 */
  restoreSnapshotOnly(snap: unknown): void;
}

const asRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (value === null || typeof value !== 'object') throw new Error(`${label} 应为对象`);
  return value as Record<string, unknown>;
};
const inputOf = (provider: EnsoProvider): EnsoInputProjection =>
  asRecord(asRecord(provider.snapshot().state, 'state')['input'], 'state.input') as unknown as EnsoInputProjection;
const worldOf = (provider: EnsoProvider): Record<string, unknown> => {
  const { input: _input, ...world } = asRecord(provider.snapshot().state, 'state');
  return world;
};
const playerOf = (provider: EnsoProvider): Record<string, unknown> => {
  const player = asRecord(provider.snapshot().state, 'state')['player'];
  if (player === null || player === undefined) throw new Error('快照里没有 player');
  return asRecord(player, 'player');
};
const shapeOf = (input: EnsoInputProjection): string => Object.keys(input as unknown as Record<string, unknown>).sort().join('/');
const jsonRoundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/* ───────────────── November ───────────────── */

function novemberHarness(): Harness {
  const level: NovLevelConfig = {
    id: 'w238',
    name: 'w238',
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
  type Snap = ReturnType<typeof engine.createSnapshot>;
  return {
    id: 'november',
    lookCapable: false,
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) engine.update(DT);
    },
    boundary: () => { engine.update(DT); },
    snapshot: () => provider.snapshot(),
    control: () => provider.captureControl(),
    restoreControl: (state) => { provider.restoreControl(state); },
    fingerprint: () => JSON.stringify(engine.createSnapshot()),
    checksum: () => engine.computeChecksum(),
    save: () => ({ snap: engine.createSnapshot(), control: provider.captureControl() }),
    restore: (saved) => {
      engine.restoreSnapshot(saved.snap as Snap);
      provider.restoreControl(jsonRoundTrip(saved.control));
    },
    restoreSnapshotOnly: (snap) => { engine.restoreSnapshot(snap as Snap); },
  };
}

/* ───────────────── December ───────────────── */

function decemberHarness(): Harness {
  const level: DecLevelConfig = {
    id: 1,
    name: 'w238',
    width: 8,
    height: 8,
    tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'player', type: 'player' as const, pos: decemberVec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
  const engine = new DecemberEngine(level, 7);
  const provider = createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT });
  type Snap = ReturnType<typeof engine.createSnapshot>;
  return {
    id: 'december',
    lookCapable: true,
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) engine.step();
    },
    boundary: () => { engine.step(); },
    snapshot: () => provider.snapshot(),
    control: () => provider.captureControl(),
    restoreControl: (state) => { provider.restoreControl(state); },
    fingerprint: () => JSON.stringify(engine.createSnapshot()),
    checksum: () => engine.computeChecksum(),
    save: () => ({ snap: engine.createSnapshot(), control: provider.captureControl() }),
    restore: (saved) => {
      engine.restoreSnapshot(saved.snap as Snap);
      provider.restoreControl(jsonRoundTrip(saved.control));
    },
    restoreSnapshotOnly: (snap) => { engine.restoreSnapshot(snap as Snap); },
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
  type Snap = ReturnType<typeof engine.getSnapshot>;
  return {
    id: 'january',
    lookCapable: true,
    provider,
    settle: () => {
      for (let i = 0; i < 60 && playerOf(provider)['grounded'] !== true; i += 1) engine.step();
    },
    boundary: () => { engine.step(); },
    snapshot: () => provider.snapshot(),
    control: () => provider.captureControl(),
    restoreControl: (state) => { provider.restoreControl(state); },
    fingerprint: () => JSON.stringify(engine.getSnapshot()),
    checksum: () => null,
    save: () => ({ snap: engine.getSnapshot(), control: provider.captureControl() }),
    restore: (saved) => {
      engine.restoreSnapshot(saved.snap as Snap);
      provider.restoreControl(jsonRoundTrip(saved.control));
    },
    restoreSnapshotOnly: (snap) => { engine.restoreSnapshot(snap as Snap); },
  };
}

const factories: ReadonlyArray<() => Harness> = [novemberHarness, decemberHarness, januaryHarness];

/* ───────────────── 恢复闭合用的公共动作脚本 ───────────────── */

/** 共同前缀（三家动作名都合法）：持续键 → 摇杆 → 边沿；look 只对有该轴的引擎投。返回存档点协议快照。 */
function runPrefix(h: Harness): EnsoSnapshot {
  h.settle();
  expect(h.provider.act({ kind: 'right' })).toEqual({ ok: true });
  h.boundary();
  h.boundary();
  expect(h.provider.act({ kind: 'move', params: { x: 0.4, y: 0 } })).toEqual({ ok: true });
  h.boundary();
  expect(h.provider.act({ kind: 'jump' })).toEqual({ ok: true });
  h.boundary();
  if (h.lookCapable) {
    // 未消费的待消费 look 正是「适配器私有输入态」的典型：存档时必须一起进 state.input
    expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
  } else {
    expect(h.provider.act({ kind: 'attack' })).toEqual({ ok: true });
  }
  return h.provider.snapshot();
}

/** 续推动作脚本（保存点之后）：每步投一个动作再推进一步。 */
function continuationSteps(): ReadonlyArray<EnsoAction> {
  return [
    { kind: 'move', params: { x: -0.3, y: 0 } },
    { kind: 'attack' },
    { kind: 'up' },
    { kind: 'jump' },
    { kind: 'up', params: { pressed: false } },
    { kind: 'move', params: { x: 0, y: 0 } },
    { kind: 'left' },
    { kind: 'left', params: { pressed: false } },
  ];
}

interface StepRecord {
  readonly snapshot: string;
  readonly fingerprint: string;
  readonly checksum: number | null;
}

function runContinuation(h: Harness): StepRecord[] {
  const records: StepRecord[] = [];
  // 第 0 步：不投任何新动作，直接推进一步——读档后引擎输入帧必须已按 state.input 重建好
  // （January 的 restoreSnapshot 会删 aigameInput，靠 restoreControl 重投；其余两家引擎快照自带输入帧）。
  h.boundary();
  records.push({
    snapshot: JSON.stringify(h.provider.snapshot()),
    fingerprint: h.fingerprint(),
    checksum: h.checksum(),
  });
  for (const action of continuationSteps()) {
    expect(h.provider.act(action), `续推动作 ${action.kind} 必须受理`).toEqual({ ok: true });
    h.boundary();
    records.push({
      snapshot: JSON.stringify(h.provider.snapshot()),
      fingerprint: h.fingerprint(),
      checksum: h.checksum(),
    });
  }
  return records;
}

/* ───────────────── 矩阵 ───────────────── */

describe('W-238 · 三家 state.input 固定形状与恢复闭合（跨引擎同场景矩阵）', () => {
  for (const factory of factories) {
    const probe = factory();
    describe(`${probe.id}`, () => {
      it('空态：始终建键、形状固定（held:[], move{0,0}, look{0,0}），纯 JSON 过 checkSnapshot', () => {
        const h = factory();
        const input = inputOf(h.provider);
        expect(shapeOf(input)).toBe('held/look/move');
        expect(input).toEqual({ held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } });
        const snap = h.snapshot();
        expect(checkSnapshot(snap).ok, 'W-232 checkSnapshot 纯 JSON 必须过').toBe(true);
        expect(jsonRoundTrip(snap)).toEqual(snap);
      });

      it('held：只列持续类、排序去重；边沿/离散动作不进 held', () => {
        const h = factory();
        h.settle();
        expect(h.provider.act({ kind: 'right' })).toEqual({ ok: true });
        expect(h.provider.act({ kind: 'up' })).toEqual({ ok: true });
        expect(h.provider.act({ kind: 'right' }), '重复按下：集合幂等').toEqual({ ok: true });
        expect(h.provider.act({ kind: 'jump' }), '边沿动作').toEqual({ ok: true });
        expect(h.provider.act({ kind: 'attack' }), '边沿动作').toEqual({ ok: true });
        const held = inputOf(h.provider).held;
        expect(held).toEqual(['right', 'up']);
        expect(held).not.toContain('jump');
        expect(held).not.toContain('attack');
        expect(new Set(held).size, 'held 不得有重复项').toBe(held.length);
        expect([...held].sort(), 'held 必须已排序').toEqual([...held]);
      });

      it('move：规范化夹取 [-1,1]，重复投递覆盖不叠加', () => {
        const h = factory();
        h.settle();
        expect(h.provider.act({ kind: 'move', params: { x: 2, y: -0.5 } })).toEqual({ ok: true });
        expect(inputOf(h.provider).move, '超界有限值夹到 [-1,1]').toEqual({ x: 1, y: -0.5 });
        expect(h.provider.act({ kind: 'move', params: { x: -0.25, y: 0.75 } })).toEqual({ ok: true });
        expect(inputOf(h.provider).move, '重复投递为覆盖（后到覆盖先到）').toEqual({ x: -0.25, y: 0.75 });
        expect(h.provider.act({ kind: 'move', params: { x: 0, y: 0 } })).toEqual({ ok: true });
        expect(inputOf(h.provider).move).toEqual({ x: 0, y: 0 });
      });

      it('look：待消费可见 → 边界消费归零 → 无关动作不重放（无该轴引擎恒 {0,0} 且拒绝该动作）', () => {
        const h = factory();
        h.settle();
        if (!h.lookCapable) {
          expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: false, rejected: 'unknown-kind' });
          expect(inputOf(h.provider).look).toEqual({ x: 0, y: 0 });
          h.boundary();
          expect(inputOf(h.provider).look).toEqual({ x: 0, y: 0 });
          return;
        }
        expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        expect(inputOf(h.provider).look, '未消费的 look 必须在投影里可见').toEqual({ x: 0.5, y: 0 });
        h.boundary();
        expect(inputOf(h.provider).look, '边界消费后归零').toEqual({ x: 0, y: 0 });
        expect(h.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(inputOf(h.provider).look, '无关动作不得重放已消费的 look').toEqual({ x: 0, y: 0 });
      });

      it('投影不泄内部引用：改返回值不动内部，两次快照不共享容器', () => {
        const h = factory();
        h.settle();
        expect(h.provider.act({ kind: 'right' })).toEqual({ ok: true });
        const input = inputOf(h.provider) as unknown as { held: string[]; move: { x: number; y: number }; look: { x: number; y: number } };
        input.held.push('cheat');
        input.move.x = 0.99;
        input.look.x = 0.5;
        const fresh = inputOf(h.provider);
        expect(fresh.held, '内部 held 集合不受返回值篡改影响').toEqual(['right']);
        expect(fresh.move).toEqual({ x: 0, y: 0 });
        expect(fresh.look).toEqual({ x: 0, y: 0 });

        const a = inputOf(h.provider);
        const b = inputOf(h.provider);
        expect(a).not.toBe(b);
        expect(a.held).not.toBe(b.held);
        expect(a.move).not.toBe(b.move);
        expect(a.look).not.toBe(b.look);
      });

      it('captureControl().input 与 snapshot().state.input 同形同源（空态/非空态/待消费 look）', () => {
        const h = factory();
        expect(h.control().input, '空态同源').toEqual(inputOf(h.provider));
        expect(shapeOf(h.control().input)).toBe('held/look/move');
        h.settle();
        expect(h.provider.act({ kind: 'right' })).toEqual({ ok: true });
        expect(h.provider.act({ kind: 'move', params: { x: 0.25, y: 0 } })).toEqual({ ok: true });
        if (h.lookCapable) expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        const fromSnapshot = inputOf(h.provider);
        const fromControl = h.control().input;
        expect(fromControl, '非空态同形同源').toEqual(fromSnapshot);
        expect(shapeOf(fromControl)).toBe('held/look/move');
        expect(jsonRoundTrip(fromControl), 'control.input 必须纯 JSON 往返相等').toEqual(fromSnapshot);
        expect(checkSnapshot(h.snapshot()).ok).toBe(true);
      });

      it('look 归位与清零：非零 look 装回待消费槽；零 look 清掉陈旧值，后续动作不重放', () => {
        const h = factory();
        h.settle();
        if (!h.lookCapable) {
          expect(
            () => h.restoreControl({ input: { held: [], move: { x: 0, y: 0 }, look: { x: 0.5, y: 0 } } }),
            'November 无朝向轴：非零 look 不得被静默吞掉',
          ).toThrow();
          h.restoreControl({ input: { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } } });
          expect(inputOf(h.provider).look).toEqual({ x: 0, y: 0 });
          return;
        }
        // 先造一个待消费 look（陈旧值）
        expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
        expect(inputOf(h.provider).look).toEqual({ x: 0.5, y: 0 });
        // 回滚到空输入态：零 look 必须把待消费槽清掉
        h.restoreControl({ input: { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } } });
        expect(inputOf(h.provider).look, '零 look 清陈旧').toEqual({ x: 0, y: 0 });

        // 对照：从未投过 look 的同前缀实例
        const never = factory();
        never.settle();
        expect(h.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        expect(never.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        h.boundary();
        never.boundary();
        expect(h.fingerprint(), '清掉后的续推必须与从未投过 look 的对照逐字节一致（旧 look 不得重放）')
          .toBe(never.fingerprint());
        expect(inputOf(h.provider).look).toEqual({ x: 0, y: 0 });

        // 非零 look：按投影装回待消费槽（投影可见），下一次边界生效一次
        h.restoreControl({ input: { held: [], move: { x: 0, y: 0 }, look: { x: -0.5, y: 0 } } });
        expect(inputOf(h.provider).look, '装回的待消费 look 在投影里可见').toEqual({ x: -0.5, y: 0 });
        h.boundary();
        expect(inputOf(h.provider).look, '边界消费后归零').toEqual({ x: 0, y: 0 });
      });

      it('恢复闭合：保存→推进→恢复→同输入续推，与不间断运行逐字段一致（含指纹/checksum）', () => {
        const steady = factory();
        const steadyAtSave = runPrefix(steady);
        const savedSteady = steady.save();
        const expected = runContinuation(steady);

        const loaded = factory();
        const loadedAtSave = runPrefix(loaded);
        const saved = loaded.save();
        expect(loadedAtSave, '同前缀两次运行的存档点快照逐字段一致').toEqual(steadyAtSave);
        expect(JSON.stringify(jsonRoundTrip(saved)), '同前缀两次运行存档 JSON 往返逐字节一致').toBe(JSON.stringify(savedSteady));

        // 存档之后把世界与适配器输入态都「弄脏」：新持续键、新摇杆、推进两步、边沿
        expect(loaded.provider.act({ kind: 'up' })).toEqual({ ok: true });
        expect(loaded.provider.act({ kind: 'move', params: { x: 0.9, y: 0.3 } })).toEqual({ ok: true });
        expect(loaded.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        loaded.boundary();
        loaded.boundary();
        expect(inputOf(loaded.provider).held, '脏状态确实写进了适配器').toEqual(['right', 'up']);

        // 正确读档：引擎快照 + 按 state.input 重建适配器输入态（control 走 JSON 往返）
        loaded.restore(saved);
        expect(loaded.provider.snapshot(), '读档后协议快照必须逐字段回到存档点').toEqual(steadyAtSave);

        // 同输入续推
        const actual = runContinuation(loaded);
        expect(actual.length).toBe(expected.length);
        for (let index = 0; index < expected.length; index += 1) {
          expect(actual[index]!.snapshot, `续推第 ${index + 1} 步协议快照必须与不间断一致`).toBe(expected[index]!.snapshot);
          expect(actual[index]!.fingerprint, `续推第 ${index + 1} 步引擎快照指纹必须与不间断一致`).toBe(expected[index]!.fingerprint);
          expect(actual[index]!.checksum, `续推第 ${index + 1} 步引擎 checksum 必须与不间断一致`).toBe(expected[index]!.checksum);
        }
      });

      it('只恢复引擎快照：November 按 W-303 重建输入态、旧 held 不残留且与参照一致；Dec/Jan 维持既有对照；显式路径不复活', () => {
        // 参照：T0（按住 right 走两步）→ 只发 jump → 一步（干净世界）
        const reference = factory();
        reference.settle();
        expect(reference.provider.act({ kind: 'right' })).toEqual({ ok: true });
        reference.boundary();
        reference.boundary();
        const t0 = reference.save();
        expect(reference.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        reference.boundary();
        const referenceWorld = JSON.stringify(worldOf(reference.provider));

        // A · 只恢复引擎快照（不调用 restoreControl）：November 由 W-303 按快照内 aigameInput 重建输入态；
        // December/January 未在 W-303 范围内，维持既有旧缺口对照语义。
        const novemberRebuild = probe.id === 'november';
        const stale = factory();
        stale.settle();
        expect(stale.provider.act({ kind: 'right' })).toEqual({ ok: true });
        stale.boundary();
        stale.boundary();
        expect(stale.provider.act({ kind: 'left' }), 'T1 新增持续键（与 right 抵消）').toEqual({ ok: true });
        stale.boundary();
        stale.boundary();
        expect(inputOf(stale.provider).held).toEqual(['left', 'right']);
        stale.restoreSnapshotOnly(t0.snap);
        expect(
          inputOf(stale.provider).held,
          novemberRebuild
            ? '只恢复引擎快照：November 按快照重建持续输入态，旧键 left 不残留'
            : '只恢复引擎快照：December/January 未在本单范围，旧 held 仍残留（既有对照）',
        ).toEqual(novemberRebuild ? ['right'] : ['left', 'right']);
        expect(stale.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        stale.boundary();
        const staleWorld = JSON.stringify(worldOf(stale.provider));
        if (novemberRebuild) {
          expect(
            staleWorld,
            'November 读档后旧键不复活：世界结果与 T0+jump 的干净参照一致',
          ).toBe(referenceWorld);
        } else {
          expect(
            staleWorld,
            'December/January 旧键 left 在无关动作 jump 后复活：世界结果与参照不同（既有对照）',
          ).not.toBe(referenceWorld);
        }

        // B · 显式路径（引擎快照 + restoreControl）：同样操作后与干净参照逐字段一致
        const clean = factory();
        clean.settle();
        expect(clean.provider.act({ kind: 'right' })).toEqual({ ok: true });
        clean.boundary();
        clean.boundary();
        expect(clean.provider.act({ kind: 'left' })).toEqual({ ok: true });
        clean.boundary();
        clean.boundary();
        clean.restore(t0);
        expect(inputOf(clean.provider).held, '按 state.input 重建后旧键不残留').toEqual(['right']);
        expect(clean.provider.act({ kind: 'jump' })).toEqual({ ok: true });
        clean.boundary();
        expect(
          JSON.stringify(worldOf(clean.provider)),
          '正确恢复路径下旧键不复活：世界与 T0+jump 参照一致',
        ).toBe(referenceWorld);
      });

      it('restoreControl：旧形仍收（迁移兼容）、新形同构；混用/未知键/非法 held 与轴一律拒绝', () => {
        const h = factory();
        // 旧形是各家历史形状：December `{held,analogMove}`（从未有 look）、November `{held,analogMove}`、
        // January `{held,look,analogMove}`——旧形按原语义重建，不得与 state.input 新形混用。
        const legacy: Record<string, unknown> = h.id === 'january'
          ? { held: ['left'], look: { x: 0.3, y: 0 }, analogMove: { x: 0, y: 0.25 } }
          : h.id === 'november'
            ? { held: ['up'], analogMove: { x: 0, y: 0.25 } }
            : { held: ['right'], analogMove: { x: 0, y: 0.25 } };
        h.restoreControl(legacy);
        expect(inputOf(h.provider), '旧形按原语义重建').toEqual({
          held: h.id === 'january' ? ['left'] : h.id === 'november' ? ['up'] : ['right'],
          move: { x: 0, y: 0.25 },
          look: h.id === 'january' ? { x: 0.3, y: 0 } : { x: 0, y: 0 },
        });

        const fresh: EnsoInputProjection = {
          held: ['right', 'up'],
          move: { x: 0.5, y: -0.25 },
          look: h.lookCapable ? { x: 0.5, y: 0 } : { x: 0, y: 0 },
        };
        h.restoreControl({ input: fresh });
        expect(inputOf(h.provider), '新形按 state.input 投影重建').toEqual(fresh);

        expect(() => h.restoreControl({ input: fresh, held: ['right'], analogMove: { x: 0, y: 0 } }), '两形不得混用').toThrow();
        expect(() => h.restoreControl({ input: fresh, extra: 1 }), '未知顶层键').toThrow();
        expect(() => h.restoreControl({ held: ['right'], analogMove: { x: 0, y: 0 }, extra: 1 }), '旧形未知键').toThrow();
        expect(() => h.restoreControl({ input: { held: ['right'], move: { x: 0, y: 0 } } }), 'input 缺 look 键').toThrow();
        expect(() => h.restoreControl({ input: { ...fresh, held: ['jump'] } }), 'held 只收持续类动作名').toThrow();
        expect(() => h.restoreControl({ input: { ...fresh, move: { x: Number.NaN, y: 0 } } }), 'move 非有限数').toThrow();
        expect(() => h.restoreControl({ input: { ...fresh, look: { x: '0.5', y: 0 } } }), 'look 非数值').toThrow();
        expect(() => h.restoreControl(null), 'null control').toThrow();
        if (h.lookCapable) {
          expect(inputOf(h.provider).held, '被拒调用不得留下半更新状态').toEqual(['right', 'up']);
        } else {
          expect(() => h.restoreControl({ input: { ...fresh, look: { x: 0.5, y: 0 } } }), '无朝向轴引擎不接受非零 look').toThrow();
        }
        if (h.id === 'december') {
          // 旧形无 look 概念：不得动引擎待消费 look（旧行为不变）；新形才归位
          expect(h.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
          h.restoreControl(legacy);
          expect(inputOf(h.provider).look, '旧形不动引擎待消费 look').toEqual({ x: 0.5, y: 0 });
        }
      });

      it('恢复不共享引用：传入的 control/input 对象与内部状态互不影响', () => {
        const h = factory();
        const passed = {
          input: {
            held: ['right'],
            move: { x: 0.25, y: 0 },
            look: h.lookCapable ? { x: 0.5, y: 0 } : { x: 0, y: 0 },
          },
        };
        h.restoreControl(passed);
        passed.input.held.push('up');
        passed.input.move.x = 0.9;
        passed.input.look.x = -0.9;
        const after = inputOf(h.provider);
        expect(after).toEqual({
          held: ['right'],
          move: { x: 0.25, y: 0 },
          look: h.lookCapable ? { x: 0.5, y: 0 } : { x: 0, y: 0 },
        });
        expect(h.control().input).not.toBe(passed.input);
        const captured = h.control();
        (captured.input as unknown as { held: string[] }).held.push('cheat');
        expect(inputOf(h.provider).held, '改 captureControl 返回值不得动内部').toEqual(['right']);
      });
    });
  }
});

describe('W-238 · December 引擎新增两法（getAIGameInput / restoreAIGameLook）', () => {
  const engineOf = (): {
    engine: DecemberEngine;
    provider: ReturnType<typeof createDecemberEnsoProvider>;
  } => {
    const level: DecLevelConfig = {
      id: 1,
      name: 'w238-engine',
      width: 8,
      height: 8,
      tileSize: 64,
      tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
      spawnPoints: [{ id: 'player', type: 'player' as const, pos: decemberVec3(64, 64, 32) }],
      depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
    };
    const engine = new DecemberEngine(level, 7);
    return { engine, provider: createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT }) };
  };

  it('getAIGameInput：无未消费帧为 null；返回拷贝（改不动引擎内部）；消费后 look 消失', () => {
    const { engine, provider } = engineOf();
    expect(engine.getAIGameInput(), '开局没有未消费输入帧').toBeNull();

    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    const pending = engine.getAIGameInput();
    expect(pending, 'look 投递后存在未消费输入帧').not.toBeNull();
    expect(pending?.look).toEqual({ x: 0.5, y: 0 });
    if (pending?.look) pending.look.x = 0.99;
    expect(engine.getAIGameInput()?.look, '返回的是拷贝').toEqual({ x: 0.5, y: 0 });

    engine.step();
    expect(engine.getAIGameInput()?.look, '边界消费后 look 键已删').toBeUndefined();
  });

  it('restoreAIGameLook：装回/清零只动 look 一个键，且不进引擎内部 checksum（不触碰旧锚）', () => {
    const { engine, provider } = engineOf();
    provider.act({ kind: 'right' });
    engine.step();
    const baseChecksum = engine.computeChecksum();
    const baseFrame = JSON.stringify(engine.createSnapshot());

    engine.restoreAIGameLook({ x: 0.5, y: 0 });
    expect(engine.getAIGameInput()?.look).toEqual({ x: 0.5, y: 0 });
    expect(engine.computeChecksum(), 'look 不进 checksum（state.input 是协议投影，不改内部指纹）').toBe(baseChecksum);
    const afterInstall = JSON.parse(JSON.stringify(engine.createSnapshot())) as { aigameInput: { look?: unknown } | null };
    expect(afterInstall.aigameInput?.look).toEqual({ x: 0.5, y: 0 });

    engine.restoreAIGameLook(null);
    expect(engine.getAIGameInput()?.look, 'null 清掉 look 键（不写 undefined）').toBeUndefined();
    expect(Object.hasOwn(engine.getAIGameInput() ?? {}, 'look'), '删键而不是写 undefined').toBe(false);
    expect(engine.computeChecksum()).toBe(baseChecksum);
    expect(JSON.stringify(engine.createSnapshot()), '装回再清除后引擎快照逐字节回到原样').toBe(baseFrame);

    // 无未消费帧时给非零 look：以空帧承接，下一步边界照常消费并删除
    expect(() => provider.act({ kind: 'jump' })).not.toThrow();
    engine.step();
    engine.restoreAIGameLook(null);
    engine.restoreAIGameLook({ x: -1, y: 0 });
    expect(engine.getAIGameInput()?.look).toEqual({ x: -1, y: 0 });
    engine.step();
    expect(engine.getAIGameInput()?.look).toBeUndefined();
  });
});
