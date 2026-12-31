/**
 * W-274 · 阶段十八 Wave A · K-13 · 回放首分歧字段定位与外部相机解耦（验收测试）
 *
 * 覆盖：
 * - 正常重放 identical:true / firstDivergentTick:null / fields:[] / comparedTicks；
 * - sampleEvery=1 与 sampleEvery=10（默认 10）：137 非网格扰动精确返回 137，不误报 130/140；
 * - 字段路径/old/new 精确，默认 epsilon=0 抓 1e-6，显式 epsilon 选项另测；
 * - 边界：无 tick、首 tick、末 tick（网格倍数）、sampleEvery>总 tick、网格间短暂分歧；
 * - 哈希只筛 tick + 碰撞哈希（同 hash）策略；超时保护与采样预算保护；
 * - 同 seed 前缀重放确定性前提；只读不污染原对象/冻结快照；
 * - 真实 January 引擎＋EnsoReplay：同 seed/同回放、137 注入、相机切换不改快照/checksum/回放结果。
 */
import { describe, expect, it } from 'vitest';
import { validateEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { checksumOf, stableStringify } from '@mildwinter/shared/canonicalize';
import { createArenaLevel, GameEngine } from '../../january/src/engine/core.js';
import { emptyInput, vec3 } from '../../january/src/types.js';
import {
  DEFAULT_EPSILON,
  DEFAULT_SAMPLE_EVERY,
  ReplayDivergenceSampleLimitError,
  ReplayDivergenceTimeoutError,
  createSamplerSource,
  createSequenceSource,
  diffReplayFields,
  locateReplayDivergence,
  observeWithExternalCamera,
  type ExternalCameraParams,
  type ReplayStateSource,
} from './helpers/replay-divergence.js';

interface SyntheticState {
  tick: number;
  entities: Array<{
    vel: { x: number; y: number; z: number };
    active: boolean;
  }>;
  meta: { label: string; score: number };
}

function makeSyntheticState(tick: number): SyntheticState {
  return {
    tick,
    entities: [{
      vel: { x: tick * 0.5, y: -tick * 0.25, z: 0 },
      active: tick % 2 === 0,
    }],
    meta: { label: `tick-${tick}`, score: tick * 2 },
  };
}

function makeSyntheticStates(totalTicks: number): SyntheticState[] {
  return Array.from({ length: totalTicks }, (_, tick) => makeSyntheticState(tick));
}

function mutateAt<T>(states: readonly T[], tick: number, mutate: (clone: T) => void): T[] {
  return states.map((state, index) => {
    const clone = structuredClone(state);
    if (index === tick) mutate(clone);
    return clone;
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** 同 seed 的合成确定性状态序列。 */
function seededStates(seed: number, totalTicks: number): SyntheticState[] {
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
  return Array.from({ length: totalTicks }, (_, tick) => ({
    tick,
    entities: [{
      vel: { x: next(), y: next(), z: next() },
      active: tick % 2 === 0,
    }],
    meta: { label: `seed-${String(seed)}`, score: Math.floor(next() * 1000) },
  }));
}

const JANUARY_SEED = 42;
const JANUARY_STEPS = 150;
type JanuarySnapshot = ReturnType<GameEngine['getSnapshot']>;

function createJanuaryEngine(seed: number): GameEngine {
  return new GameEngine(
    createArenaLevel({
      spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
    }),
    { seed, aiBehaviors: [], winWhenEnemiesDefeated: false },
  );
}

function januaryInput(tick: number) {
  return {
    ...emptyInput(),
    move: { x: ((tick % 7) - 3) / 4, y: ((tick % 5) - 2) / 4 },
    jump: tick % 13 === 0,
  };
}

function simulateJanuarySnapshots(seed: number, steps: number): JanuarySnapshot[] {
  const engine = createJanuaryEngine(seed);
  const snapshots: JanuarySnapshot[] = [engine.getSnapshot()];
  for (let tick = 0; tick < steps; tick += 1) {
    engine.step(januaryInput(tick));
    snapshots.push(engine.getSnapshot());
  }
  return snapshots;
}

function recordJanuaryReplay(seed: number, steps: number): {
  readonly snapshots: JanuarySnapshot[];
  readonly envelope: EnsoReplay;
} {
  const engine = createJanuaryEngine(seed);
  engine.startRecording();
  const snapshots: JanuarySnapshot[] = [engine.getSnapshot()];
  for (let tick = 0; tick < steps; tick += 1) {
    engine.step(januaryInput(tick));
    snapshots.push(engine.getSnapshot());
  }
  return { snapshots, envelope: engine.stopRecording() };
}

describe('W-274 · K-13 回放首分歧字段定位（dev-only）', () => {
  it('正常重放 identical:true，firstDivergentTick:null，fields:[]，comparedTicks 覆盖全 tick 且可重复调用', () => {
    const baseline = makeSyntheticStates(200);
    const candidate = makeSyntheticStates(200);
    const report = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });

    expect(report.identical).toBe(true);
    expect(report.firstDivergentTick).toBeNull();
    expect(report.fields).toEqual([]);
    expect(report.sampleEvery).toBe(10);
    expect(report.epsilon).toBe(0);
    expect(report.mode).toBe('hash-screen-then-linear');
    expect(report.comparedTicks).toEqual(Array.from({ length: 200 }, (_, tick) => tick));

    const repeat = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });
    expect(repeat).toEqual(report);

    const singleStep = locateReplayDivergence(baseline.slice(0, 5), candidate.slice(0, 5), { sampleEvery: 1 });
    expect(singleStep.identical).toBe(true);
    expect(singleStep.mode).toBe('exact-linear');
    expect(singleStep.comparedTicks).toEqual([0, 1, 2, 3, 4]);
  });

  it('sampleEvery=1 与 sampleEvery=10：137（非网格倍数）注入 1e-6 精确返回 137，字段路径 old/new 精确', () => {
    const baseline = makeSyntheticStates(200);
    const candidate = mutateAt(baseline, 137, (state) => {
      state.entities[0]!.vel.x += 1e-6;
    });
    const expectedOld = baseline[137]!.entities[0]!.vel.x;
    const expectedNew = candidate[137]!.entities[0]!.vel.x;

    const singleStep = locateReplayDivergence(baseline, candidate, { sampleEvery: 1 });
    expect(singleStep.identical).toBe(false);
    expect(singleStep.firstDivergentTick).toBe(137);
    expect(singleStep.mode).toBe('exact-linear');
    expect(singleStep.fields).toEqual([
      { path: 'state.entities[0].vel.x', old: expectedOld, new: expectedNew },
    ]);
    expect(singleStep.comparedTicks).toEqual(Array.from({ length: 138 }, (_, tick) => tick));

    const coarseThenFine = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });
    expect(coarseThenFine.identical).toBe(false);
    expect(coarseThenFine.firstDivergentTick).toBe(137);
    expect(coarseThenFine.firstDivergentTick).not.toBe(130);
    expect(coarseThenFine.firstDivergentTick).not.toBe(140);
    expect(coarseThenFine.mode).toBe('hash-screen-then-linear');
    expect(coarseThenFine.fields).toEqual([
      { path: 'state.entities[0].vel.x', old: expectedOld, new: expectedNew },
    ]);
    // 单 tick 注入：粗网格 0,10,...,190,199 全与基线相同 → 逐 tick 精扫从 0 开始命中 137；
    // comparedTicks 为粗网格全集 ∪ 精扫 0..137（升序去重），138/139 从未比较。
    expect(coarseThenFine.comparedTicks).toEqual([
      ...Array.from({ length: 138 }, (_, tick) => tick),
      140, 150, 160, 170, 180, 190, 199,
    ]);
    expect(coarseThenFine.comparedTicks).not.toContain(138);
    expect(coarseThenFine.comparedTicks).not.toContain(139);
    expect(new Set(coarseThenFine.comparedTicks).size).toBe(coarseThenFine.comparedTicks.length);
  });

  it('sampleEvery=10 粗筛锁定可疑网格 140 后逐 tick 精扫：仍精确返回 137 而不是 130/140', () => {
    const baseline = makeSyntheticStates(200);
    // 模拟持续分歧：137 及之后的 tick 均偏离基线；粗网格 130 相等、140 首次出现哈希差。
    const candidate = baseline.map((state, tick) => {
      const clone = structuredClone(state);
      if (tick >= 137) clone.entities[0]!.vel.x += 1e-6;
      return clone;
    });
    const report = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });
    expect(report.identical).toBe(false);
    expect(report.firstDivergentTick).toBe(137);
    expect(report.fields).toEqual([{
      path: 'state.entities[0].vel.x',
      old: baseline[137]!.entities[0]!.vel.x,
      new: candidate[137]!.entities[0]!.vel.x,
    }]);
    // 粗筛在 140 锁定上界（网格 0..140），精扫从 0 逐 tick 到 137 即停；138/139/141+ 未比较。
    expect(report.comparedTicks).toEqual([
      ...Array.from({ length: 138 }, (_, tick) => tick),
      140,
    ]);
  });

  it('默认 sampleEvery 与默认 epsilon=0：不传参数也抓 1e-6；显式 epsilon 选项另测', () => {
    const baseline = makeSyntheticStates(200);
    const candidate = mutateAt(baseline, 137, (state) => {
      state.entities[0]!.vel.x += 1e-6;
    });
    const defaultReport = locateReplayDivergence(baseline, candidate);
    expect(defaultReport.sampleEvery).toBe(DEFAULT_SAMPLE_EVERY);
    expect(defaultReport.epsilon).toBe(DEFAULT_EPSILON);
    expect(defaultReport.epsilon).toBe(0);
    expect(defaultReport.identical).toBe(false);
    expect(defaultReport.firstDivergentTick).toBe(137);
    expect(defaultReport.fields).toEqual([{
      path: 'state.entities[0].vel.x',
      old: baseline[137]!.entities[0]!.vel.x,
      new: candidate[137]!.entities[0]!.vel.x,
    }]);

    const singleBaseline = { value: 1, nested: { x: 1 } };
    const singleCandidate = { value: 1 + 1e-6, nested: { x: 1 } };
    expect(diffReplayFields(singleBaseline, singleCandidate)).toEqual([
      { path: 'state.value', old: 1, new: 1 + 1e-6 },
    ]);
    expect(diffReplayFields(singleBaseline, singleCandidate, { epsilon: 0 })).toEqual([
      { path: 'state.value', old: 1, new: 1 + 1e-6 },
    ]);

    // 显式 epsilon=1e-6：1e-6 量级内视为相等；2e-6 仍判分歧。
    expect(diffReplayFields(singleBaseline, singleCandidate, { epsilon: 1e-6 })).toEqual([]);
    expect(diffReplayFields(singleBaseline, { ...singleBaseline, value: 1 + 2e-6 }, { epsilon: 1e-6 })).toEqual([
      { path: 'state.value', old: 1, new: 1 + 2e-6 },
    ]);
    const tolerantReport = locateReplayDivergence([singleBaseline], [singleCandidate], {
      sampleEvery: 1,
      epsilon: 1e-6,
    });
    expect(tolerantReport.identical).toBe(true);
    expect(tolerantReport.firstDivergentTick).toBeNull();
    expect(tolerantReport.fields).toEqual([]);
    expect(tolerantReport.epsilon).toBe(1e-6);
  });

  it('字段路径与 old/new：嵌套对象、数组元素、缺键/增键、非标识符键均精确', () => {
    const baseline: {
      entities: Array<{ vel: { x: number; y: number; z: number }; active: boolean; tags: string[] }>;
      meta: Record<string, number | string>;
      extra?: { added: boolean };
    } = {
      entities: [{
        vel: { x: 1, y: 2, z: 3 },
        active: true,
        tags: ['a', 'b'],
      }],
      meta: { keep: 'same', 'weird-key': 3 },
    };
    const candidate: typeof baseline = {
      entities: [{
        vel: { x: 1.000001, y: 2, z: 3 },
        active: false,
        tags: ['a', 'z'],
      }],
      meta: { 'weird-key': 4 },
      extra: { added: true },
    };
    const report = locateReplayDivergence([baseline], [candidate], { sampleEvery: 1 });
    expect(report.firstDivergentTick).toBe(0);
    expect(report.fields).toEqual([
      { path: 'state.entities[0].active', old: true, new: false },
      { path: 'state.entities[0].tags[1]', old: 'b', new: 'z' },
      { path: 'state.entities[0].vel.x', old: 1, new: 1.000001 },
      { path: 'state.extra', old: undefined, new: { added: true } },
      { path: 'state.meta.keep', old: 'same', new: undefined },
      { path: 'state.meta["weird-key"]', old: 3, new: 4 },
    ]);
  });

  it('边界：无 tick、首 tick、末 tick（网格倍数）、sampleEvery>总 tick、网格间短暂分歧', () => {
    let sampleCalls = 0;
    const emptySampler = createSamplerSource(0, () => {
      sampleCalls += 1;
      throw new Error('无 tick 不应调用采样器');
    });
    const emptyReport = locateReplayDivergence(emptySampler, createSequenceSource([]), { sampleEvery: 10 });
    expect(emptyReport).toEqual({
      identical: true,
      firstDivergentTick: null,
      fields: [],
      comparedTicks: [],
      sampleEvery: 10,
      epsilon: 0,
      mode: 'hash-screen-then-linear',
    });
    expect(sampleCalls).toBe(0);

    const firstBase = makeSyntheticStates(12);
    const firstCandidate = mutateAt(firstBase, 0, (state) => {
      state.meta.score += 1;
    });
    const firstReport = locateReplayDivergence(firstBase, firstCandidate, { sampleEvery: 10 });
    expect(firstReport.identical).toBe(false);
    expect(firstReport.firstDivergentTick).toBe(0);
    expect(firstReport.fields).toEqual([{
      path: 'state.meta.score',
      old: firstBase[0]!.meta.score,
      new: firstCandidate[0]!.meta.score,
    }]);
    expect(firstReport.comparedTicks).toEqual([0]);

    const lastBase = makeSyntheticStates(141);
    const lastCandidate = mutateAt(lastBase, 140, (state) => {
      state.entities[0]!.vel.y += 1e-6;
    });
    const lastReport = locateReplayDivergence(lastBase, lastCandidate, { sampleEvery: 10 });
    expect(lastReport.firstDivergentTick).toBe(140);
    expect(lastReport.comparedTicks).toEqual(Array.from({ length: 141 }, (_, tick) => tick));
    expect(new Set(lastReport.comparedTicks).size).toBe(141);

    const shortBase = makeSyntheticStates(5);
    const shortCandidate = mutateAt(shortBase, 4, (state) => {
      state.meta.score += 1;
    });
    const shortReport = locateReplayDivergence(shortBase, shortCandidate, { sampleEvery: 10 });
    expect(shortReport.firstDivergentTick).toBe(4);
    expect(shortReport.comparedTicks).toEqual([0, 1, 2, 3, 4]);

    // 短暂分歧：只在 tick 5 偏离，tick 6 起与基线相同（网格 0/10/20/24 全相等）。
    const transientBase = makeSyntheticStates(25);
    const transientCandidate = mutateAt(transientBase, 5, (state) => {
      state.meta.score += 7;
    });
    const transientReport = locateReplayDivergence(transientBase, transientCandidate, { sampleEvery: 10 });
    expect(transientReport.identical).toBe(false);
    expect(transientReport.firstDivergentTick).toBe(5);
    expect(transientReport.fields).toEqual([{
      path: 'state.meta.score',
      old: transientBase[5]!.meta.score,
      new: transientCandidate[5]!.meta.score,
    }]);
  });

  it('参数校验：tickCount 不一致或非法选项响亮报错', () => {
    expect(() => locateReplayDivergence([], [makeSyntheticState(0)])).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { sampleEvery: 0 })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { sampleEvery: 1.5 })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { epsilon: -1 })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { epsilon: Number.NaN })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { timeoutMs: 0 })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { maxSamples: 0 })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], [], { rootPath: '' })).toThrow(RangeError);
    expect(() => locateReplayDivergence([], null as unknown as readonly unknown[])).toThrow(TypeError);
  });

  it('哈希只筛 tick：碰撞哈希下仍精确命中；哈希不在线性精扫/字段 diff 中决定结果', () => {
    const baseline = makeSyntheticStates(200);

    // 恒定碰撞哈希：粗筛所有网格哈希都相等，但 130（网格）/137（非网格）/140（网格）都精确命中。
    for (const injectedTick of [130, 137, 140]) {
      const candidate = mutateAt(baseline, injectedTick, (state) => {
        state.entities[0]!.vel.x += 1e-6;
      });
      let collidingHashCalls = 0;
      const report = locateReplayDivergence(baseline, candidate, {
        sampleEvery: 10,
        hash: () => {
          collidingHashCalls += 1;
          return 42;
        },
      });
      expect(report.identical).toBe(false);
      expect(report.firstDivergentTick).toBe(injectedTick);
      expect(report.fields).toEqual([{
        path: 'state.entities[0].vel.x',
        old: baseline[injectedTick]!.entities[0]!.vel.x,
        new: candidate[injectedTick]!.entities[0]!.vel.x,
      }]);
      // 恒定碰撞哈希：粗筛所有网格哈希都相等 → 无上界，逐 tick 精扫全序列命中首分歧；
      // 200 tick 的粗网格为 0,10,...,190,199 共 21 个 × 每格 2 次 = 42；精扫与字段 diff 不再调哈希。
      expect(collidingHashCalls).toBe(42);
    }

    // 正常哈希：持续分歧时粗筛在 140 锁定上界即停止（0..140 共 15 个网格 × 2 = 30 次），精扫 0..137 不调哈希。
    const persistentCandidate = baseline.map((state, tick) => {
      const clone = structuredClone(state);
      if (tick >= 137) clone.entities[0]!.vel.x += 1e-6;
      return clone;
    });
    let normalHashCalls = 0;
    const normalReport = locateReplayDivergence(baseline, persistentCandidate, {
      sampleEvery: 10,
      hash: (state) => {
        normalHashCalls += 1;
        return checksumOf(state);
      },
    });
    expect(normalReport.firstDivergentTick).toBe(137);
    expect(normalHashCalls).toBe(30);
  });

  it('comparedTicks 语义：升序去重、实际比较过的 tick 列表；重复调用无状态累积', () => {
    const baseline = makeSyntheticStates(6);
    const candidate = mutateAt(baseline, 3, (state) => {
      state.meta.score += 1;
    });
    const first = locateReplayDivergence(baseline, candidate, { sampleEvery: 1 });
    expect(Array.isArray(first.comparedTicks)).toBe(true);
    expect(first.comparedTicks).toEqual([0, 1, 2, 3]);
    const second = locateReplayDivergence(baseline, candidate, { sampleEvery: 1 });
    expect(second.comparedTicks).toEqual([0, 1, 2, 3]);

    const identical = locateReplayDivergence(baseline, baseline, { sampleEvery: 1 });
    expect(identical.comparedTicks).toEqual([0, 1, 2, 3, 4, 5]);
    expect(identical.comparedTicks.every((tick) => Number.isInteger(tick) && tick >= 0)).toBe(true);

    const coarse = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });
    // 粗网格 [0,5] 都相等 → 精扫 0..5 命中 3 即停；comparedTicks 为粗网格 ∪ 精扫 0..3 = [0,1,2,3,5]。
    expect(coarse.comparedTicks).toEqual([0, 1, 2, 3, 5]);
  });

  it('超时保护（默认 5000ms，可注入时钟）与采样预算保护', () => {
    let clock = 0;
    const slowSource: ReplayStateSource<SyntheticState> = {
      tickCount: 10,
      sample: () => {
        clock += 10;
        return makeSyntheticState(0);
      },
    };
    let timeoutError: unknown;
    try {
      locateReplayDivergence(slowSource, slowSource, {
        sampleEvery: 1,
        timeoutMs: 5,
        now: () => clock,
      });
    } catch (error) {
      timeoutError = error;
    }
    expect(timeoutError).toBeInstanceOf(ReplayDivergenceTimeoutError);
    expect((timeoutError as ReplayDivergenceTimeoutError).code).toBe('replay-divergence-timeout');
    expect((timeoutError as Error).message).toContain('超时');

    const baseline = makeSyntheticStates(6);
    let limitError: unknown;
    try {
      locateReplayDivergence(baseline, baseline, { sampleEvery: 1, maxSamples: 2 });
    } catch (error) {
      limitError = error;
    }
    expect(limitError).toBeInstanceOf(ReplayDivergenceSampleLimitError);
    expect((limitError as ReplayDivergenceSampleLimitError).code).toBe('replay-divergence-sample-limit');
    expect((limitError as Error).message).toContain('maxSamples=2');
  });

  it('只读不污染：冻结快照可诊断，原状态对象逐字节不变', () => {
    const baseline = deepFreeze(makeSyntheticStates(20));
    const candidate = deepFreeze(mutateAt(baseline, 7, (state) => {
      state.entities[0]!.vel.y += 1e-6;
    }));
    const baselineBefore = stableStringify(baseline);
    const candidateBefore = stableStringify(candidate);

    const report = locateReplayDivergence(baseline, candidate, { sampleEvery: 10 });
    expect(report.firstDivergentTick).toBe(7);
    expect(report.fields).toEqual([{
      path: 'state.entities[0].vel.y',
      old: baseline[7]!.entities[0]!.vel.y,
      new: candidate[7]!.entities[0]!.vel.y,
    }]);
    expect(stableStringify(baseline)).toBe(baselineBefore);
    expect(stableStringify(candidate)).toBe(candidateBefore);
  });

  it('同 seed 前缀重放确定性前提自测（合成确定性重放）', () => {
    const runA = seededStates(20261227, 200);
    const runB = seededStates(20261227, 200);
    for (let tick = 0; tick < runA.length; tick += 1) {
      expect(stableStringify(runA[tick])).toBe(stableStringify(runB[tick]));
    }
    const report = locateReplayDivergence(runA, runB, { sampleEvery: 10 });
    expect(report.identical).toBe(true);
    expect(report.firstDivergentTick).toBeNull();
    expect(report.fields).toEqual([]);
  });

  it('真实 January 同 seed＋同 EnsoReplay：前缀确定性、正常 identical、137 字段定位、只读不改 replay', () => {
    const recorded = recordJanuaryReplay(JANUARY_SEED, JANUARY_STEPS);
    const replayBefore = stableStringify(recorded.envelope);
    expect(validateEnsoReplay(recorded.envelope)).toBe('verified');

    // 同 seed 前缀重放确定性：另一局同 seed 同输入，逐 tick 前缀完全一致。
    const independentRun = simulateJanuarySnapshots(JANUARY_SEED, JANUARY_STEPS);
    expect(independentRun.length).toBe(recorded.snapshots.length);
    for (let tick = 0; tick < recorded.snapshots.length; tick += 1) {
      expect(stableStringify(independentRun[tick])).toBe(stableStringify(recorded.snapshots[tick]));
    }

    // 同 EnsoReplay 重放到新引擎：终态快照与 checksum 一致。
    const restored = createJanuaryEngine(JANUARY_SEED);
    restored.replay(recorded.envelope);
    const finalRecorded = recorded.snapshots[recorded.snapshots.length - 1]!;
    expect(stableStringify(restored.getSnapshot())).toBe(stableStringify(finalRecorded));
    expect(checksumOf(restored.getSnapshot())).toBe(checksumOf(finalRecorded));

    const baselineSource = createSequenceSource(recorded.snapshots);
    const normalReport = locateReplayDivergence(
      baselineSource,
      createSequenceSource(independentRun),
      { sampleEvery: 10, rootPath: 'snapshot' },
    );
    expect(normalReport.identical).toBe(true);
    expect(normalReport.firstDivergentTick).toBeNull();
    expect(normalReport.fields).toEqual([]);
    expect(normalReport.comparedTicks).toEqual(
      Array.from({ length: recorded.snapshots.length }, (_, tick) => tick),
    );

    // 包装采样器：对克隆快照在 tick 137 给 player 的 pos.x 注入 +1e-6（不改引擎/原快照）。
    const tick137 = recorded.snapshots[137]!;
    const playerIndex = tick137.state.entities.findIndex((entity) => entity.type === 'player');
    expect(playerIndex).toBeGreaterThanOrEqual(0);
    const oldValue = tick137.state.entities[playerIndex]!.pos.x;
    const injectedSource = createSamplerSource(recorded.snapshots.length, (tick) => {
      const clone = structuredClone(recorded.snapshots[tick]!);
      if (tick === 137) clone.state.entities[playerIndex]!.pos.x = oldValue + 1e-6;
      return clone;
    });
    const injectedReport = locateReplayDivergence(baselineSource, injectedSource, {
      sampleEvery: 10,
      rootPath: 'snapshot',
    });
    expect(injectedReport.identical).toBe(false);
    expect(injectedReport.firstDivergentTick).toBe(137);
    expect(injectedReport.fields).toEqual([{
      path: `snapshot.state.entities[${String(playerIndex)}].pos.x`,
      old: oldValue,
      new: oldValue + 1e-6,
    }]);

    // 诊断/采样不改原 replay 输入或引擎终态。
    expect(stableStringify(recorded.envelope)).toBe(replayBefore);
    expect(validateEnsoReplay(recorded.envelope)).toBe('verified');
    expect(stableStringify(restored.getSnapshot())).toBe(stableStringify(finalRecorded));
  });

  it('相机解耦硬测试：切换外部相机参数前后仿真快照与 checksum 完全一致、回放结果不变', () => {
    const recorded = recordJanuaryReplay(JANUARY_SEED, JANUARY_STEPS);
    const replayBefore = stableStringify(recorded.envelope);

    const engineA = createJanuaryEngine(JANUARY_SEED);
    const returnedBefore = engineA.replay(recorded.envelope);
    const snapshotBefore = engineA.getSnapshot();
    const snapshotCanonicalBefore = stableStringify(snapshotBefore);
    const checksumBefore = checksumOf(snapshotBefore);
    const returnedCanonicalBefore = stableStringify(returnedBefore);

    const cameraAlpha: ExternalCameraParams = {
      position: { x: 1, y: 2, z: 3 },
      target: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      fov: 60,
      frameTag: 'external-camera-ALPHA',
    };
    const cameraBeta: ExternalCameraParams = {
      position: { x: -4, y: 5, z: 8 },
      target: { x: 1, y: 0, z: -2 },
      fov: 75,
      frameTag: 'external-camera-BETA',
    };
    const alphaOriginal = structuredClone(cameraAlpha);
    const betaOriginal = structuredClone(cameraBeta);

    const adapter = {
      capture(state: JanuarySnapshot, camera: Readonly<ExternalCameraParams>) {
        return {
          frameTag: camera.frameTag ?? null,
          cameraPositionX: camera.position.x,
          cameraFrozen: Object.isFrozen(camera),
          stateChecksum: checksumOf(state),
          stateSnapshot: stableStringify(state),
        };
      },
    };

    const frameAlpha = observeWithExternalCamera(snapshotBefore, cameraAlpha, adapter);
    const frameBeta = observeWithExternalCamera(snapshotBefore, cameraBeta, adapter);
    expect(frameAlpha.frameTag).toBe('external-camera-ALPHA');
    expect(frameBeta.frameTag).toBe('external-camera-BETA');
    expect(frameAlpha.cameraPositionX).toBe(1);
    expect(frameBeta.cameraPositionX).toBe(-4);
    expect(frameAlpha.cameraFrozen).toBe(true);
    expect(frameBeta.cameraFrozen).toBe(true);
    expect(frameAlpha.stateChecksum).toBe(checksumBefore);
    expect(frameBeta.stateChecksum).toBe(checksumBefore);
    expect(frameAlpha.stateSnapshot).toBe(snapshotCanonicalBefore);
    expect(frameBeta.stateSnapshot).toBe(snapshotCanonicalBefore);

    // 相机参数仅是观察入参：原相机对象不被冻结/修改，仿真快照不含外部相机标签。
    expect(cameraAlpha).toEqual(alphaOriginal);
    expect(cameraBeta).toEqual(betaOriginal);
    expect(Object.isFrozen(cameraAlpha)).toBe(false);
    expect(Object.isFrozen(cameraBeta)).toBe(false);
    expect(stableStringify(snapshotBefore)).toBe(snapshotCanonicalBefore);
    expect(snapshotCanonicalBefore).not.toContain('external-camera-ALPHA');
    expect(snapshotCanonicalBefore).not.toContain('external-camera-BETA');

    // 切换相机后：engineA 快照/checksum/返回回放不变。
    expect(stableStringify(engineA.getSnapshot())).toBe(snapshotCanonicalBefore);
    expect(checksumOf(engineA.getSnapshot())).toBe(checksumBefore);
    expect(stableStringify(returnedBefore)).toBe(returnedCanonicalBefore);

    // 同 seed＋同 EnsoReplay 重开一局：快照/checksum/回放结果与相机切换前完全一致。
    const engineB = createJanuaryEngine(JANUARY_SEED);
    const returnedAfter = engineB.replay(recorded.envelope);
    const snapshotAfter = engineB.getSnapshot();
    expect(stableStringify(snapshotAfter)).toBe(snapshotCanonicalBefore);
    expect(checksumOf(snapshotAfter)).toBe(checksumBefore);
    expect(stableStringify(returnedAfter)).toBe(returnedCanonicalBefore);

    // 反过来切换相机顺序再观察，快照/checksum 仍不变。
    const frameBetaOnB = observeWithExternalCamera(snapshotAfter, cameraBeta, adapter);
    const frameAlphaOnB = observeWithExternalCamera(snapshotAfter, cameraAlpha, adapter);
    expect(frameBetaOnB.stateChecksum).toBe(checksumBefore);
    expect(frameAlphaOnB.stateChecksum).toBe(checksumBefore);
    expect(stableStringify(engineB.getSnapshot())).toBe(snapshotCanonicalBefore);
    expect(checksumOf(engineB.getSnapshot())).toBe(checksumBefore);

    // 两局回放快照交给诊断器：identical:true；replay 输入保持不变。
    const report = locateReplayDivergence([snapshotBefore], [snapshotAfter], {
      sampleEvery: 10,
      rootPath: 'snapshot',
    });
    expect(report.identical).toBe(true);
    expect(report.firstDivergentTick).toBeNull();
    expect(report.fields).toEqual([]);
    expect(stableStringify(recorded.envelope)).toBe(replayBefore);
    expect(validateEnsoReplay(recorded.envelope)).toBe('verified');
  });
});