/**
 * W-239 · 阶段十四 · `reset({ seed })` 异种子契约三家统一（`01 §4.5` 不变量 3/6）—— 跨引擎同场景矩阵
 *
 * 【背景】原 `01 §4.5` 未定义异种子：November `reset({seed})` 裸抛 `RangeError`（无 code、不支持）；
 * December / January 只把旧初始快照克隆后改 `state.rngSeed/rngState`（「伪换种子」）。
 * 本单按 Q1 终裁（A，`3547841`）统一三家：`reset({seed:S})`（S 非负安全整数）等价
 * 「以 S 和构造时相同初始配置（含关卡配置／补丁）全新创建一局」。
 *
 * 【实现口径】
 *   1. 三家引擎各补**纯初始化口** `createInitialSnapshot(seed)`：走与 constructor 完全相同的初始化路径
 *      （同一关卡配置／配置／rpg／clips／aiBehaviors／entityTemplates…，只换种子），返回「以该种子
 *      新建实例」的初始快照；纯＝不读写本引擎运行时状态、不触发宿主钩子、不消耗随机源。
 *   2. 适配器 `reset({seed})`：先校验种子（非法 → `EnsoInvalidSeedError`，`code:'invalid-seed'`，
 *      此刻尚未改任何状态）→ `restoreSnapshot(engine.createInitialSnapshot(seed))` → 更新当前种子。
 *
 * 【矩阵覆盖（三家同一张表）】
 *   A. 固定关卡：换 seed 后 snapshot / 引擎快照 = 同 seed 全新一局（逐字段）；旧局状态与输入态不残留；
 *   B. 程序化种子布局：构造关卡由布局种子生成（含补丁），换引擎 seed 保留构造布局、不按目标 seed 重生成；
 *   C. 当前种子：无参 reset()／reset({}) 回最近合法 seed；连续两次换同 seed 一致；换回旧 seed；0／-0／MAX；
 *   D. 换 seed 后推进：与新种子全新一局逐帧一致（引擎快照指纹 + checksum）；
 *   E. 纯初始化口：不改本引擎、不消耗随机源、两次同值、等于全新实例；引擎口非法种子 RangeError（同构造口径）；
 *   F. 取证：spy 证明适配器调用的是 `engine.createInitialSnapshot(seed)`；reset 不重放宿主钩子；
 *   G. 非法种子矩阵：非 number／NaN／±Infinity／负数／小数／超安全整数 → `Error` + `code:'invalid-seed'`，
 *      快照／控制态／引擎指纹逐字段不变（先抛后动：原子失败）；多次非法后推进与对照组逐帧一致（不耗随机源）。
 */

import { describe, expect, it } from 'vitest';
import type { EnsoAction, EnsoProvider } from '@mildwinter/enso';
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
/** 两套布局种子（程序化关卡布局用；与引擎 seed 无关）。 */
const LAYOUT_A = 5;
const LAYOUT_B = 9;

/* ───────────────── 归一化工具 ───────────────── */

interface InputProjection {
  readonly held: readonly string[];
  readonly move: { readonly x: number; readonly y: number };
  readonly look: { readonly x: number; readonly y: number };
}

const snapshotJson = (provider: EnsoProvider): string => JSON.stringify(provider.snapshot());
const stateJson = (provider: EnsoProvider): string => JSON.stringify(provider.snapshot().state);
const inputOf = (provider: EnsoProvider): InputProjection => {
  const state = provider.snapshot().state as Record<string, unknown>;
  return state['input'] as unknown as InputProjection;
};
const controlOf = (provider: EnsoProvider): Record<string, unknown> =>
  (provider as unknown as { captureControl(): Record<string, unknown> }).captureControl();
const captureError = (fn: () => void): unknown => {
  try { fn(); return undefined; } catch (error) { return error; }
};

/* ───────────────── 程序化布局：布局种子 → 构造关卡（确定性 LCG） ───────────────── */

function lcg(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/* ───────────────── 统一 rig 接口 ───────────────── */

type RigId = 'november' | 'december' | 'january';

interface SeedRig {
  readonly id: RigId;
  readonly provider: EnsoProvider;
  /** 是否有连续朝向轴（November 无）。 */
  readonly lookCapable: boolean;
  /** 推进恰好一个固定步。 */
  step(): void;
  /** 引擎快照指纹（JSON；含 seed/rngState/实体等引擎事实）。 */
  engineJson(): string;
  /** 引擎内部 checksum（January 无 → null）。 */
  checksum(): number | null;
  /** 直接调引擎纯初始化口 `createInitialSnapshot(seed)` 的快照 JSON（非法种子按引擎口径抛）。 */
  init(seed: number): string;
  /** 在引擎实例上挂 spy，记录 `createInitialSnapshot` 被调用的种子序列。 */
  spyInit(): { readonly calls: number[] };
  unspyInit(): void;
  /** 宿主 `onEntityCreate` 钩子累计触发次数（纯初始化口不得重放）。 */
  hookCount(): number;
}

/* ───────────────── November ───────────────── */

function novemberLevel(layoutSeed: number): NovLevelConfig {
  const rnd = lcg(layoutSeed);
  const spawnPoints: NovLevelConfig['spawnPoints'] = [
    { id: 'player', pos: { x: 300, y: 100 }, type: 'player' },
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `e-${index}`,
      pos: { x: 500 + Math.floor(rnd() * 600), y: 100 },
      type: 'enemy' as const,
      enemyId: 'grunt',
    })),
  ];
  return {
    id: 'w239',
    name: 'w239',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints,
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

function novemberRig(seed: number, layoutSeed = LAYOUT_A): SeedRig {
  const engine = new NovemberEngine({ level: novemberLevel(layoutSeed), seed });
  const provider = createNovemberEnsoProvider(engine);
  return {
    id: 'november',
    provider,
    lookCapable: false,
    step: () => { engine.update(DT); },
    engineJson: () => JSON.stringify(engine.createSnapshot()),
    checksum: () => engine.computeChecksum(),
    init: (target) => JSON.stringify(engine.createInitialSnapshot(target)),
    spyInit: () => {
      const original = engine.createInitialSnapshot.bind(engine);
      const spy = { calls: [] as number[] };
      (engine as unknown as { createInitialSnapshot: (s: number) => unknown }).createInitialSnapshot = (target: number) => {
        spy.calls.push(target);
        return original(target);
      };
      return spy;
    },
    unspyInit: () => { delete (engine as unknown as Record<string, unknown>)['createInitialSnapshot']; },
    hookCount: () => 0,
  };
}

/* ───────────────── December ───────────────── */

function decemberLevel(layoutSeed: number): DecLevelConfig {
  const rnd = lcg(layoutSeed);
  const spawnPoints: DecLevelConfig['spawnPoints'] = [
    { id: 'player', type: 'player', pos: decemberVec3(64, 64, 32) },
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `loot-${index}`,
      type: 'loot' as const,
      pos: decemberVec3(128 + Math.floor(rnd() * 4) * 64, 64, 64 + Math.floor(rnd() * 3) * 64),
    })),
  ];
  return {
    id: 1,
    name: 'w239',
    width: 8,
    height: 8,
    tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints,
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

function decemberRig(seed: number, layoutSeed = LAYOUT_A): SeedRig {
  const hooks = { calls: 0 };
  const engine = new DecemberEngine(decemberLevel(layoutSeed), seed, {}, { onEntityCreate: () => { hooks.calls += 1; } });
  const provider = createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT });
  return {
    id: 'december',
    provider,
    lookCapable: true,
    step: () => { engine.step(); },
    engineJson: () => JSON.stringify(engine.createSnapshot()),
    checksum: () => engine.computeChecksum(),
    init: (target) => JSON.stringify(engine.createInitialSnapshot(target)),
    spyInit: () => {
      const original = engine.createInitialSnapshot.bind(engine);
      const spy = { calls: [] as number[] };
      (engine as unknown as { createInitialSnapshot: (s: number) => unknown }).createInitialSnapshot = (target: number) => {
        spy.calls.push(target);
        return original(target);
      };
      return spy;
    },
    unspyInit: () => { delete (engine as unknown as Record<string, unknown>)['createInitialSnapshot']; },
    hookCount: () => hooks.calls,
  };
}

/* ───────────────── January ───────────────── */

function januaryLevel(layoutSeed: number): ReturnType<typeof createArenaLevel> {
  const rnd = lcg(layoutSeed);
  const spawnPoints = [
    { id: 'player', type: 'player' as const, pos: { x: 0, y: 0.01, z: 0 } },
    ...Array.from({ length: 2 }, (_, index) => ({
      id: `e-${index}`,
      type: 'enemy' as const,
      enemyId: 'grunt',
      pos: { x: 4 + Math.floor(rnd() * 8), y: 0.01, z: 4 + Math.floor(rnd() * 8) },
    })),
  ];
  return createArenaLevel({ spawnPoints });
}

function januaryRig(seed: number, layoutSeed = LAYOUT_A): SeedRig {
  const hooks = { calls: 0 };
  const engine = new JanuaryEngine(januaryLevel(layoutSeed), {
    seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
    hooks: { onEntityCreate: () => { hooks.calls += 1; } },
  });
  const provider = createJanuaryEnsoProvider(engine);
  return {
    id: 'january',
    provider,
    lookCapable: true,
    step: () => { engine.step(); },
    engineJson: () => JSON.stringify(engine.getSnapshot()),
    checksum: () => null,
    init: (target) => JSON.stringify(engine.createInitialSnapshot(target)),
    spyInit: () => {
      const original = engine.createInitialSnapshot.bind(engine);
      const spy = { calls: [] as number[] };
      (engine as unknown as { createInitialSnapshot: (s: number) => unknown }).createInitialSnapshot = (target: number) => {
        spy.calls.push(target);
        return original(target);
      };
      return spy;
    },
    unspyInit: () => { delete (engine as unknown as Record<string, unknown>)['createInitialSnapshot']; },
    hookCount: () => hooks.calls,
  };
}

const RIGS: ReadonlyArray<{ readonly id: RigId; readonly make: (seed: number, layoutSeed?: number) => SeedRig }> = [
  { id: 'november', make: novemberRig },
  { id: 'december', make: decemberRig },
  { id: 'january', make: januaryRig },
];

/* ───────────────── 公共动作脚本 ───────────────── */

/** 三家都合法的动作脚本：持续键 → 摇杆 → 边沿 →（有该轴时）未消费 look。结束后输入态非空。 */
function playScript(rig: SeedRig): void {
  expect(rig.provider.act({ kind: 'right' })).toEqual({ ok: true });
  rig.step();
  expect(rig.provider.act({ kind: 'move', params: { x: 0.4, y: 0 } })).toEqual({ ok: true });
  rig.step();
  expect(rig.provider.act({ kind: 'jump' })).toEqual({ ok: true });
  if (rig.lookCapable) expect(rig.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
  rig.step();
  rig.step();
}

/* ───────────────── 非法种子表 ───────────────── */

const BAD_SEEDS: ReadonlyArray<readonly [string, unknown]> = [
  ['string', '99'],
  ['null', null],
  ['object', {}],
  ['array', [99]],
  ['boolean', true],
  ['NaN', NaN],
  ['Infinity', Infinity],
  ['-Infinity', -Infinity],
  ['negative integer', -1],
  ['negative fraction', -0.5],
  ['fraction', 1.5],
  ['unsafe integer (MAX_SAFE_INTEGER + 1)', Number.MAX_SAFE_INTEGER + 1],
  ['2^53', 2 ** 53],
  ['1e300', 1e300],
];

/* ═════════════════════════ 矩阵 ═════════════════════════ */

describe.each(RIGS.map((rig) => [rig.id, rig] as const))('W-239 · %s · reset({ seed }) 异种子契约', (_id, factory) => {
  /* ── A. 固定关卡 ── */

  it('A1 固定关卡：reset({seed:99}) 后 snapshot 逐字段等于以 99 全新创建的一局（旧局状态不残留）', () => {
    const rig = factory.make(11);
    const opening11 = snapshotJson(rig.provider);
    playScript(rig);
    expect(snapshotJson(rig.provider)).not.toBe(opening11);

    rig.provider.reset({ seed: 99 });
    const fresh = factory.make(99);
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(fresh.provider));
    expect(stateJson(rig.provider)).toBe(stateJson(fresh.provider));
    expect(rig.engineJson()).toBe(fresh.engineJson());
    expect(rig.checksum()).toBe(fresh.checksum());
    // 真的换了种子：协议投影不含 rng 字段且三家初态布局不随种子变（snapshot 逐字同形），
    // 但引擎快照里的受管随机源（rngSeed／rngState／seed）必须随种子更新为 99。
    expect(rig.engineJson()).not.toBe(factory.make(11).engineJson());
    expect(snapshotJson(factory.make(99).provider)).toBe(snapshotJson(factory.make(11).provider));
    // 对照工厂确定性（同一 seed 两次全新创建逐字一致）
    expect(snapshotJson(factory.make(99).provider)).toBe(snapshotJson(fresh.provider));
  });

  it('A2 换 seed 后旧局输入态不残留：held／move／待消费 look 全部回空态，与新局 input 同形', () => {
    const rig = factory.make(11);
    expect(rig.provider.act({ kind: 'right' })).toEqual({ ok: true });
    expect(rig.provider.act({ kind: 'move', params: { x: 0.6, y: -0.3 } })).toEqual({ ok: true });
    if (rig.lookCapable) expect(rig.provider.act({ kind: 'look', params: { x: 0.5, y: -0.25 } })).toEqual({ ok: true });
    expect(inputOf(rig.provider).held).toEqual(['right']);

    rig.provider.reset({ seed: 99 });
    const empty = { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } };
    expect(inputOf(rig.provider)).toEqual(empty);
    expect(inputOf(rig.provider)).toEqual(inputOf(factory.make(99).provider));
    expect(controlOf(rig.provider)['input']).toEqual(empty);
    // 推进一步后旧 held 不复活（新局 held 为空 → 不快走）
    const fresh99 = factory.make(99);
    rig.step();
    fresh99.step();
    expect(rig.engineJson()).toBe(fresh99.engineJson());
  });

  /* ── B. 程序化种子布局 ── */

  it('B1 程序化种子布局（含构造补丁）：换引擎 seed 保留构造布局、不按目标 seed 重生成、不丢补丁', () => {
    const freshSameLayout99 = factory.make(99, LAYOUT_A);
    const freshOtherLayout99 = factory.make(99, LAYOUT_B);
    // 布局种子确实改变构造关卡（补丁生效）
    expect(stateJson(freshSameLayout99.provider)).not.toBe(stateJson(freshOtherLayout99.provider));

    const rig = factory.make(11, LAYOUT_A);
    playScript(rig);
    rig.provider.reset({ seed: 99 });
    // 与「以 99 + 构造时同一布局全新创建一局」逐字段一致
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(freshSameLayout99.provider));
    expect(rig.engineJson()).toBe(freshSameLayout99.engineJson());
    expect(rig.checksum()).toBe(freshSameLayout99.checksum());
    // 不是按目标 seed 重生成布局（若丢掉构造布局会落到 B 布局）
    expect(snapshotJson(rig.provider)).not.toBe(snapshotJson(freshOtherLayout99.provider));

    // 换回旧 seed 同样保留构造布局
    rig.provider.reset({ seed: 11 });
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(11, LAYOUT_A).provider));
    expect(snapshotJson(rig.provider)).not.toBe(snapshotJson(factory.make(11, LAYOUT_B).provider));
  });

  /* ── C. 当前种子 ── */

  it('C1 当前种子：无参 reset()／reset({}) 回到最近合法 seed 的新开局', () => {
    const rig = factory.make(11);
    playScript(rig);
    rig.provider.reset();
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(11).provider));

    rig.provider.reset({ seed: 21 });
    playScript(rig);
    rig.provider.reset();
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(21).provider));

    playScript(rig);
    rig.provider.reset({});
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(21).provider));
  });

  it('C2 连续两次 reset({seed:S}) 完全一致；换回旧 seed 正确', () => {
    const rig = factory.make(11);
    playScript(rig);
    rig.provider.reset({ seed: 31 });
    const first = snapshotJson(rig.provider);
    playScript(rig);
    rig.provider.reset({ seed: 31 });
    const second = snapshotJson(rig.provider);
    const fresh31 = snapshotJson(factory.make(31).provider);
    expect(first).toBe(fresh31);
    expect(second).toBe(fresh31);

    playScript(rig);
    rig.provider.reset({ seed: 11 });
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(11).provider));
  });

  it('C3 边界合法种子：0、-0（归一为 0）、Number.MAX_SAFE_INTEGER', () => {
    const rig = factory.make(11);
    rig.provider.reset({ seed: 0 });
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(0).provider));
    playScript(rig);
    rig.provider.reset({ seed: -0 });
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(0).provider));
    rig.provider.reset({ seed: Number.MAX_SAFE_INTEGER });
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(factory.make(Number.MAX_SAFE_INTEGER).provider));
  });

  /* ── D. 换 seed 后推进 ── */

  it('D1 换 seed 后推进：与全新 99 一局逐帧一致（引擎快照指纹 + checksum）', () => {
    const rig = factory.make(11);
    playScript(rig);
    rig.provider.reset({ seed: 99 });
    const fresh = factory.make(99);
    const actions: EnsoAction[] = [
      { kind: 'right' },
      { kind: 'move', params: { x: -0.5, y: 0 } },
      { kind: 'jump' },
      { kind: 'attack' },
      { kind: 'up' },
      { kind: 'left' },
      { kind: 'up', params: { pressed: false } },
      { kind: 'move', params: { x: 0, y: 0 } },
    ];
    for (const action of actions) {
      expect(rig.provider.act(action), `动作 ${action.kind} 必须受理`).toEqual({ ok: true });
      expect(fresh.provider.act(action), `对照动作 ${action.kind} 必须受理`).toEqual({ ok: true });
      rig.step();
      fresh.step();
      expect(rig.engineJson()).toBe(fresh.engineJson());
      expect(rig.checksum()).toBe(fresh.checksum());
    }
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(fresh.provider));
  });

  /* ── E. 纯初始化口 ── */

  it('E1 createInitialSnapshot(seed) 纯：不改本引擎状态／不消耗随机源／两次同值／等于全新实例', () => {
    const rig = factory.make(11);
    playScript(rig);
    const before = rig.engineJson();
    const beforeChecksum = rig.checksum();
    const control = factory.make(11);
    playScript(control);

    const a = rig.init(99);
    const b = rig.init(99);
    const c = rig.init(7);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toBe(factory.make(99).engineJson());
    expect(c).toBe(factory.make(7).engineJson());

    // 纯：本引擎快照、checksum 逐字不变
    expect(rig.engineJson()).toBe(before);
    expect(rig.checksum()).toBe(beforeChecksum);
    // 不消耗本引擎随机源：初始化口反复调用后推进，与从未调用过初始化口的对照逐帧一致
    rig.step();
    control.step();
    expect(rig.engineJson()).toBe(control.engineJson());
    expect(rig.checksum()).toBe(control.checksum());
  });

  it('E2 引擎初始化口的非法种子（小数／NaN）：抛 RangeError（同构造口径）且不改本引擎', () => {
    const rig = factory.make(11);
    playScript(rig);
    const before = rig.engineJson();
    expect(() => rig.init(1.5)).toThrow(RangeError);
    expect(() => rig.init(NaN)).toThrow(RangeError);
    expect(rig.engineJson()).toBe(before);
  });

  /* ── F. 正式初始化口取证 ── */

  it('F1 适配器 reset 调用的就是引擎正式初始化口 createInitialSnapshot(seed)（spy 次数与参数）', () => {
    const rig = factory.make(11);
    playScript(rig);
    const spy = rig.spyInit();

    rig.provider.reset({ seed: 99 });
    expect(spy.calls).toEqual([99]);

    rig.step();
    rig.provider.reset();
    expect(spy.calls).toEqual([99, 99]);

    rig.provider.reset({ seed: 7 });
    expect(spy.calls).toEqual([99, 99, 7]);

    // 非法种子在调用初始化口之前就被挡住：不调初始化口、不动任何状态
    const before = snapshotJson(rig.provider);
    const error = captureError(() => rig.provider.reset({ seed: -1 }));
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: unknown }).code).toBe('invalid-seed');
    expect(spy.calls).toEqual([99, 99, 7]);
    expect(snapshotJson(rig.provider)).toBe(before);

    rig.unspyInit();
  });

  it('F2 reset 不向宿主重放 onEntityCreate 钩子（纯初始化口不污染宿主）', () => {
    const rig = factory.make(11);
    const atConstruction = rig.hookCount();
    rig.step();
    rig.provider.reset({ seed: 99 });
    rig.provider.reset({ seed: 11 });
    rig.provider.reset();
    expect(rig.hookCount()).toBe(atConstruction);
  });

  /* ── G. 非法种子矩阵 ── */

  it('G1 非法种子：Error 实例 + code invalid-seed（三家同名同形），快照／控制态／引擎逐字段不变', () => {
    const rig = factory.make(11);
    playScript(rig);
    expect(rig.provider.act({ kind: 'right' })).toEqual({ ok: true });
    expect(rig.provider.act({ kind: 'move', params: { x: 0.4, y: -0.2 } })).toEqual({ ok: true });
    if (rig.lookCapable) expect(rig.provider.act({ kind: 'look', params: { x: 0.5, y: -0.25 } })).toEqual({ ok: true });

    const beforeSnapshot = snapshotJson(rig.provider);
    const beforeInput = JSON.stringify(inputOf(rig.provider));
    const beforeControl = JSON.stringify(controlOf(rig.provider));
    const beforeEngine = rig.engineJson();

    for (const [label, bad] of BAD_SEEDS) {
      const error = captureError(() => rig.provider.reset({ seed: bad as number }));
      expect(error, label).toBeInstanceOf(Error);
      expect((error as { code?: unknown }).code, label).toBe('invalid-seed');
      expect((error as Error).name, label).toBe('EnsoInvalidSeedError');
      expect(snapshotJson(rig.provider), label).toBe(beforeSnapshot);
      expect(JSON.stringify(inputOf(rig.provider)), label).toBe(beforeInput);
      expect(JSON.stringify(controlOf(rig.provider)), label).toBe(beforeControl);
      expect(rig.engineJson(), label).toBe(beforeEngine);
    }
    // 输入态没被「先清后抛」：held 仍按住
    expect(inputOf(rig.provider).held).toEqual(['right']);
  });

  it('G2 多次非法种子不消耗随机源、不改状态：随后推进与对照逐帧一致', () => {
    const a = factory.make(11);
    const b = factory.make(11);
    playScript(a);
    playScript(b);
    for (const [label, bad] of BAD_SEEDS) {
      const error = captureError(() => a.provider.reset({ seed: bad as number }));
      expect(error, label).toBeInstanceOf(Error);
    }
    for (let i = 0; i < 3; i += 1) {
      a.step();
      b.step();
      expect(a.engineJson()).toBe(b.engineJson());
      expect(a.checksum()).toBe(b.checksum());
    }
    expect(snapshotJson(a.provider)).toBe(snapshotJson(b.provider));
  });
});

/* ═════════════════════════ 引擎专属补充 ═════════════════════════ */

describe('W-239 · December 专属：未结算离散 RPG 意图随换种子丢弃（D-003 意图不跨局）', () => {
  it('reset({seed}) 清掉 pendingDiscrete：控制态无 pendingRpgIntents，快照等于全新一局', () => {
    const rig = decemberRig(11);
    expect(rig.provider.act({ kind: 'right' })).toEqual({ ok: true });
    expect(rig.provider.act({ kind: 'equip', params: { itemId: 'charm' } })).toEqual({ ok: true });
    expect(controlOf(rig.provider)['pendingRpgIntents']).toEqual([{ kind: 'equip', itemId: 'charm' }]);

    rig.provider.reset({ seed: 99 });
    expect(controlOf(rig.provider)['pendingRpgIntents']).toBeUndefined();
    expect(snapshotJson(rig.provider)).toBe(snapshotJson(decemberRig(99).provider));
  });
});
