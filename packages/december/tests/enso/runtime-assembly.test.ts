import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, type EnsoAction, type EnsoSnapshot } from '@mildwinter/enso';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  AiDriver,
  RunLoop,
  RunLoopError,
  SnapshotError,
  assertRestorable,
  captureRuntimeSnapshot,
  checkRuntimeSnapshot,
  type InputSource,
  type RuntimeSnapshot,
  type SamplingPolicy,
} from '../../../runtime/src/index.js';
import { BouncingBallProvider } from '../../../enso/examples/bouncing-ball/src/provider.js';
import { GameEngine } from '../../src/engine/core.js';
import { decemberCampaignCodec } from '../../src/persistence.js';
import { DecemberEnsoProvider } from '../../src/enso/index.js';
import { payloadOf, withPayload } from '../envelope-helpers.js';
import {
  DEC_ENGINE_VERSION,
  vec3,
  type DeterministicSnapshot,
  type ReplayData,
} from '../../src/types.js';
import { testLevel } from '../fixtures.js';

const PRODUCED_BY = 'Qoder <qoder@work.local>';

function terminalLevel() {
  return testLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }],
    triggers: [{
      id: 'finish',
      bounds: { min: vec3(32, 32, 0), max: vec3(96, 96, 64) },
      type: 'once',
      condition: { type: 'press', button: 'interact' },
      actions: [{ type: 'win' }],
      cooldown: 0,
    }],
  });
}

/** 同一份无状态策略：只认协议快照与帧号，不认 Provider 或引擎类型。 */
class ProtocolScriptSource implements InputSource<EnsoAction> {
  sample(frame: number, snapshot: EnsoSnapshot): EnsoAction {
    if (snapshot.status.phase !== 'playing') return { kind: 'wait' };
    if (frame === 0) return { kind: '__w117_probe__' };
    if (frame === 1) return { kind: 'interact' };
    return { kind: 'move-right' };
  }
}

type ActionRecord =
  | { readonly frame: number; readonly sourceId: string; readonly action: EnsoAction; readonly kind: 'accepted' }
  | { readonly frame: number; readonly sourceId: string; readonly action: EnsoAction; readonly kind: 'rejected'; readonly reason: string };

interface ReplayMeta {
  readonly replayFormatVersion: number;
  readonly ensoVersion: string;
  readonly prngAlgorithmVersion: string;
  readonly providerId: string;
  readonly producedBy: string;
}

interface ReplayFile {
  readonly meta: ReplayMeta;
  readonly clock: {
    readonly model: 'runtime-tick';
    readonly tickRate: number;
    readonly mapping: { readonly kind: 'identical' };
  };
  readonly seed: number;
  readonly initialSnapshot: RuntimeSnapshot;
  readonly actions: ActionRecord[];
  readonly checks: {
    readonly finalSnapshotChecksum: string;
    readonly actionCount: number;
  };
}

interface PackedDecemberState {
  readonly engine: DeterministicSnapshot;
  readonly control: ReturnType<DecemberEnsoProvider['captureControl']>;
  readonly ensoFrame: number;
}

interface AssemblyOptions {
  readonly tickRate?: number;
  readonly stepSeconds?: number;
  readonly seed?: number;
  readonly source?: InputSource<EnsoAction>;
  readonly earlySampling?: boolean;
  readonly record?: boolean;
  /** 重放路径：不注册采样 act，act 序列完全由 ActionRecord 决定（W-117 修甲）。 */
  readonly replay?: boolean;
  /** 采样节奏透传给 AiDriver（测试侧 helper 改动，不改生产代码）。 */
  readonly samplingPolicy?: Partial<SamplingPolicy>;
  /**
   * 关卡替换（测试侧 helper 允许覆盖，不动生产关卡）。默认 terminalLevel。
   *
   * **`| undefined` 是必需的**（W-117 P1，TS2379）：`exactOptionalPropertyTypes` 下 `level?: X`
   * 接受「不传这个键」，但**不接受「显式传 undefined」**。而 `replayAssemblyFromFile` 的
   * `level?: X` 形参在函数体内类型就是 `X | undefined`，转发时必须能显式传。
   * 不改变行为：`createAssembly` 里是 `options.level ?? terminalLevel()`，`??` 早兜住 undefined。
   * 先例：`src/types.ts` 的 `look?: Vec2 | undefined`。
   */
  readonly level?: ReturnType<typeof terminalLevel> | undefined;
}

function createAssembly(options: AssemblyOptions = {}) {
  const tickRate = options.tickRate ?? 60;
  const stepSeconds = options.stepSeconds ?? 1 / tickRate;
  const seed = options.seed ?? 7;
  const engine = new GameEngine(options.level ?? terminalLevel(), seed, { fixedDt: stepSeconds });
  const provider = new DecemberEnsoProvider(engine, { stepSeconds, seed });
  const source = options.source ?? new ProtocolScriptSource();
  const driver = new AiDriver(source, options.samplingPolicy);
  const records: ActionRecord[] = [];
  const phaseLog: string[] = [];
  const earlySampling = options.earlySampling ?? false;

  if (options.record) engine.startReplayRecording();

  let loop: RunLoop;
  const sampleAtFrame = (frame: number): void => {
    phaseLog.push(`sample:${frame}`);
    const snapshot = provider.snapshot();
    if (snapshot.status.phase !== 'playing') return;
    const action = driver.sampleAt(frame, snapshot);
    if (action === undefined) return;
    const result = provider.act(action);
    if (result.ok) {
      records.push({ frame, sourceId: 'ai', action, kind: 'accepted' });
    } else {
      records.push({
        frame,
        sourceId: 'ai',
        action,
        kind: 'rejected',
        reason: result.rejected ?? 'x-missing-reason',
      });
    }
  };

  loop = new RunLoop({
    consumeIntents: () => phaseLog.push(`consume:${loop.frame}`),
    step: (_dt: number) => {
      if (earlySampling && !options.replay) sampleAtFrame(loop.frame);
      phaseLog.push(`step:${loop.frame}`);
      engine.step();
    },
    flushFrameEnd: () => phaseLog.push(`flush:${loop.frame}`),
    publishSnapshot: () => phaseLog.push(`publish:${loop.frame}`),
    sampleInput: (frame: number) => {
      if (!earlySampling && !options.replay) sampleAtFrame(frame);
    },
  }, { tickRate, maxCatchUpTicks: 1000 });

  const runUntilTerminal = (maxFrames = 120): number => {
    let steps = 0;
    while (provider.snapshot().status.phase === 'playing' && steps < maxFrames) {
      loop.stepOnce();
      steps += 1;
    }
    if (provider.snapshot().status.phase === 'playing') {
      throw new Error(`局未在 ${maxFrames} 帧内结束`);
    }
    return steps;
  };

  return { engine, provider, source, driver, loop, records, phaseLog, runUntilTerminal, tickRate, stepSeconds, seed };
}

function packRuntime(assembly: ReturnType<typeof createAssembly>): RuntimeSnapshot {
  const state: PackedDecemberState = {
    engine: assembly.engine.createSnapshot(),
    control: assembly.provider.captureControl(),
    ensoFrame: assembly.provider.snapshot().frame,
  };
  return captureRuntimeSnapshot(assembly.loop, state, assembly.engine.state.rngState);
}

function restoreRuntime(assembly: ReturnType<typeof createAssembly>, snapshot: RuntimeSnapshot): void {
  assertRestorable(assembly.loop.config, snapshot);
  const state = snapshot.state as PackedDecemberState;
  assembly.engine.restoreSnapshot(state.engine);
  assembly.provider.restoreControl(state.control);
  assembly.loop.restore({
    frame: snapshot.frame,
    accumulator: snapshot.accumulator,
    pendingIntents: snapshot.pendingIntents,
    consumedIntentCount: snapshot.consumedIntentCount,
    inputCursors: snapshot.inputCursors,
  });
}

function codecRoundTrip<T>(value: T): T {
  const encoded = decemberCampaignCodec.encode(value);
  return decemberCampaignCodec.decode(JSON.parse(JSON.stringify(encoded))) as T;
}

/**
 * W-151：本地 `stableStringify` 已删除，改 import `@mildwinter/shared/canonicalize`（D-026 三口径）。
 * 旧本地实现是 W-136 建 shared 之前的手写遗留（非独立交叉验证）；三处语义差异：
 * - `undefined`：旧实现抛错（原 L205-207）vs shared `['undefined']`（canonicalize L49）；
 * - 非有限数：旧实现 `JSON.stringify` → `'null'`（原 L205）vs shared `['number',String]`（L50）；
 * - `Set`/`Map`：旧实现 `Object.entries` → `{}`（原 L212）vs shared 标记化（L53-61）。
 * 本文件断言全是「两边相等/往返一致」，不含硬编码 checksum 期望值，替换后断言值不变。
 */
function runtimeSnapshotChecksum(snapshot: RuntimeSnapshot): string {
  const stable = {
    frame: snapshot.frame,
    rngState: snapshot.rngState,
    accumulator: snapshot.accumulator,
    state: snapshot.state,
    consumedIntentCount: snapshot.consumedIntentCount ?? 0,
    pendingIntents: snapshot.pendingIntents ?? [],
  };
  return createHash('sha256').update(stableStringify(stable), 'utf8').digest('hex');
}

function undefinedPaths(value: unknown, path = '$'): string[] {
  if (value === undefined) return [path];
  if (value === null || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => undefinedPaths(item, `${path}[${index}]`));
  }
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, child]) => undefinedPaths(child, `${path}.${key}`),
  );
}

function makeReplayFile(
  assembly: ReturnType<typeof createAssembly>,
  initialSnapshot: RuntimeSnapshot,
): ReplayFile {
  return {
    meta: {
      replayFormatVersion: 1,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: 'december-fnv1a32-v1',
      providerId: assembly.provider.describe().id,
      producedBy: PRODUCED_BY,
    },
    clock: {
      model: 'runtime-tick',
      tickRate: assembly.tickRate,
      mapping: { kind: 'identical' },
    },
    seed: assembly.seed,
    initialSnapshot,
    actions: assembly.records,
    checks: {
      finalSnapshotChecksum: runtimeSnapshotChecksum(packRuntime(assembly)),
      actionCount: assembly.records.length,
    },
  };
}

type ReplayResult =
  | { readonly ok: true; readonly checksum: string; readonly engineChecksum: number }
  | { readonly ok: false; readonly reason: 'accepted-mismatch' | 'reason-mismatch' | 'corrupt'; readonly frame: number };

function replayDecember(file: ReplayFile): ReplayResult {
  if (file.checks.actionCount !== file.actions.length) {
    return { ok: false, reason: 'corrupt', frame: -1 };
  }

  // W-117 修甲：重放不注册采样 act——act 序列只由 file.actions 决定。
  const assembly = createAssembly({
    tickRate: file.clock.tickRate,
    stepSeconds: 1 / file.clock.tickRate,
    seed: file.seed,
    replay: true,
  });
  restoreRuntime(assembly, file.initialSnapshot);

  for (const record of file.actions) {
    while (assembly.loop.frame <= record.frame) {
      if (assembly.provider.snapshot().status.phase !== 'playing') {
        return { ok: false, reason: 'corrupt', frame: record.frame };
      }
      assembly.loop.stepOnce();
    }
    const result = assembly.provider.act(record.action);
    if (result.ok !== (record.kind === 'accepted')) {
      return { ok: false, reason: 'accepted-mismatch', frame: record.frame };
    }
    if (record.kind === 'rejected' && result.rejected !== record.reason) {
      return { ok: false, reason: 'reason-mismatch', frame: record.frame };
    }
  }

  assembly.runUntilTerminal();
  return {
    ok: true,
    checksum: runtimeSnapshotChecksum(packRuntime(assembly)),
    engineChecksum: assembly.engine.computeChecksum(),
  };
}

/** 重放整份 ReplayFile，返回跑完后的 assembly（调用方取最终快照做深相等）。 */
function replayAssemblyFromFile(
  file: ReplayFile,
  level?: ReturnType<typeof terminalLevel>,
  targetFrame = file.actions.at(-1)?.frame ?? 0,
): ReturnType<typeof createAssembly> {
  // W-117 修甲：重放不注册采样 act——act 序列只由 file.actions 决定。
  const assembly = createAssembly({
    tickRate: file.clock.tickRate,
    stepSeconds: 1 / file.clock.tickRate,
    seed: file.seed,
    replay: true,
    level,
  });
  restoreRuntime(assembly, file.initialSnapshot);

  for (const record of file.actions) {
    while (assembly.loop.frame <= record.frame) {
      assembly.loop.stepOnce();
    }
    assembly.provider.act(record.action); // 验收层已在 replayDecember 校验过 accepted/rejected，这里只跑
  }

  // 精确对齐到目标帧——testLevel 无 win trigger，不能用 runUntilTerminal
  while (assembly.loop.frame < targetFrame) {
    assembly.loop.stepOnce();
  }
  return assembly;
}

function assertTerminalInvariant(assembly: ReturnType<typeof createAssembly>): void {
  expect(assembly.provider.snapshot().status.phase).toBe('won');
  expect(assembly.loop.frame).toBe(3);
  expect(assembly.provider.snapshot().frame).toBe(3);
}

describe('W-117 断言 1 · RunLoop 两入口与 December 逻辑帧对齐', () => {
  it.each([60, 120])('%i Hz：advance 与 stepOnce 相位、动作流、最终状态一致', (tickRate) => {
    const exact = createAssembly({ tickRate });
    const accumulated = createAssembly({ tickRate });

    expect(exact.stepSeconds).toBe(1 / tickRate);
    expect(exact.engine.createSnapshot().config.fixedDt).toBe(exact.stepSeconds);
    expect(exact.runUntilTerminal()).toBe(3);

    const advanced = accumulated.loop.advance(3 / tickRate);
    expect(advanced.ticks).toBe(3);
    expect(advanced.dropped).toBe(0);
    expect(advanced.accumulator).toBeCloseTo(0, 12);
    expect(accumulated.provider.snapshot().status.phase).toBe('won');
    expect(accumulated.provider.snapshot().frame).toBe(3);

    expect(accumulated.phaseLog).toEqual(exact.phaseLog);
    expect(accumulated.records).toEqual(exact.records);
    expect(accumulated.engine.createSnapshot()).toEqual(exact.engine.createSnapshot());
    expect(accumulated.engine.computeChecksum()).toBe(exact.engine.computeChecksum());
    expect(exact.provider.snapshot().frame).toBe(exact.loop.frame);
    expect(exact.phaseLog.slice(0, 5)).toEqual([
      'consume:0',
      'step:0',
      'flush:0',
      'publish:0',
      'sample:0',
    ]);
  });
});

describe('W-117 断言 2 · AiDriver 零适配', () => {
  it('InputSource<EnsoAction> 只经 frame/snapshot 驱动 December 到终局', () => {
    const source: InputSource<EnsoAction> = new ProtocolScriptSource();
    const assembly = createAssembly({ source });

    expect(assembly.runUntilTerminal()).toBe(3);
    expect(assembly.driver.samplingPolicy).toEqual({ sampleEveryNthTick: 1 });
    expect(assembly.records.map((record) => record.kind)).toEqual(['rejected', 'accepted']);
    expect(assembly.provider.snapshot().status.phase).toBe('won');
  });
});

describe('W-117 断言 3 · 同一 InputSource 跨引擎', () => {
  it('同一个无状态 source 实例不改一行即可驱动 December 与弹跳球', () => {
    const source = new ProtocolScriptSource();
    const december = createAssembly({ source });
    december.runUntilTerminal();

    const ball = new BouncingBallProvider(3);
    const ballRecords: Array<{ readonly ok: boolean; readonly rejected: string | undefined }> = [];
    const ballLoop = new RunLoop({
      step: () => ball.stepFrame(),
      sampleInput: (frame: number) => {
        const snapshot = ball.snapshot();
        if (snapshot.status.phase !== 'playing') return;
        const action = source.sample(frame, snapshot);
        const result = ball.act(action);
        ballRecords.push({ ok: result.ok, rejected: result.rejected });
      },
    });

    const initialPaddleX = (ball.snapshot().state as { paddle: { x: number } }).paddle.x;
    for (let frame = 0; frame < 8; frame += 1) ballLoop.stepOnce();

    expect(december.provider.snapshot().status.phase).toBe('won');
    expect(ball.snapshot().frame).toBe(8);
    expect(ballRecords.some((record) => record.ok)).toBe(true);
    expect(ballRecords.some((record) => !record.ok && record.rejected === 'unknown-kind')).toBe(true);
    expect((ball.snapshot().state as { paddle: { x: number } }).paddle.x).not.toBe(initialPaddleX);
  });
});

describe('W-117 断言 4 · RuntimeSnapshot 与 December 接合', () => {
  it('中途捕获 → 新实例恢复 → 续跑，与不中断局逐字段一致', () => {
    const original = createAssembly();
    original.loop.stepOnce();
    original.loop.stepOnce();
    const snapshot = packRuntime(original);
    expect(snapshot.frame).toBe(2);
    expect(() => assertRestorable(original.loop.config, snapshot)).not.toThrow();

    original.runUntilTerminal();

    const resumed = createAssembly();
    restoreRuntime(resumed, snapshot);
    expect(resumed.loop.frame).toBe(2);
    resumed.runUntilTerminal();

    expect(resumed.engine.createSnapshot()).toEqual(original.engine.createSnapshot());
    expect(resumed.engine.computeChecksum()).toBe(original.engine.computeChecksum());
    expect(resumed.provider.snapshot()).toEqual(original.provider.snapshot());
  });

  it('形状非法：checkRuntimeSnapshot 返回 invalid-snapshot，assertRestorable 抛 SnapshotError', () => {
    const assembly = createAssembly();
    const snapshot = packRuntime(assembly);
    const malformed = { ...snapshot, frame: -1 } as RuntimeSnapshot;

    expect(checkRuntimeSnapshot(assembly.loop.config, malformed)).toMatchObject({
      ok: false,
      reason: 'invalid-snapshot',
    });
    expect(() => assertRestorable(assembly.loop.config, malformed)).toThrow(SnapshotError);
  });

  it('版本不符：配置版本不一致返回 config-mismatch，assertRestorable 抛 SnapshotError', () => {
    const assembly = createAssembly();
    const snapshot = packRuntime(assembly);
    const otherConfig = { ...assembly.loop.config, tickRate: assembly.tickRate + 1 };

    expect(checkRuntimeSnapshot(otherConfig, snapshot)).toMatchObject({
      ok: false,
      reason: 'config-mismatch',
    });
    expect(() => assertRestorable(otherConfig, snapshot)).toThrow(SnapshotError);
  });

  it('来源不可信：外层 opaque state 不冒充 December 校验，篡改引擎版本由恢复层拒绝', () => {
    const assembly = createAssembly();
    const untrusted = codecRoundTrip(packRuntime(assembly));
    const packed = untrusted.state as PackedDecemberState;
    packed.engine.version = '99.0.0';

    expect(() => assertRestorable(assembly.loop.config, untrusted)).not.toThrow();
    const target = createAssembly();
    expect(() => target.engine.restoreSnapshot(packed.engine)).toThrow(/版本/);
  });

  it('D-022 调用方传参非法：RunLoop.restore 抛 RunLoopError', () => {
    const assembly = createAssembly();
    const snapshot = packRuntime(assembly);
    expect(() => assembly.loop.restore({ ...snapshot, frame: 0.5 })).toThrow(RunLoopError);
  });
});

describe('W-117 断言 6 · 最小可玩一局', () => {
  it('只经 ENSO + RunLoop 从 playing 到 won，测试侧不直接调用 engine.step', () => {
    const assembly = createAssembly();
    expect(assembly.provider.snapshot().status.phase).toBe('playing');
    expect(assembly.runUntilTerminal()).toBe(3);
    expect(assembly.provider.snapshot().status).toEqual({ phase: 'won' });
    expect(assembly.records).toHaveLength(2);
  });
});

describe('W-117 断言 7 · 构造变体红', () => {
  it('把 sampleInput 提前到 step 前，同一终局 oracle 必红', () => {
    const normal = createAssembly();
    normal.runUntilTerminal();
    assertTerminalInvariant(normal);

    const mutated = createAssembly({ earlySampling: true });
    mutated.runUntilTerminal();
    expect(mutated.loop.frame).toBe(2);
    expect(() => assertTerminalInvariant(mutated)).toThrow();
  });
});

describe('W-117 断言 5 · 回放对齐 06 号格式', () => {
  it('ReplayMeta 五字段齐、动作双分支、标准 codec 往返后重放指纹一致且能拦 kind 篡改', () => {
    const original = createAssembly({ record: true });
    const initialSnapshot = packRuntime(original);
    original.runUntilTerminal();
    const replay = makeReplayFile(original, initialSnapshot);

    expect(Object.keys(replay.meta).sort()).toEqual([
      'ensoVersion',
      'prngAlgorithmVersion',
      'producedBy',
      'providerId',
      'replayFormatVersion',
    ]);
    expect(new Set(replay.actions.map((record) => record.kind))).toEqual(
      new Set(['accepted', 'rejected']),
    );

    const decoded = codecRoundTrip(replay);
    const result = replayDecember(decoded);
    expect(result).toEqual({
      ok: true,
      checksum: decoded.checks.finalSnapshotChecksum,
      engineChecksum: original.engine.computeChecksum(),
    });
    if (!result.ok) throw new Error('回放应在指纹比较前通过动作分支校验');
    expect(result.checksum).toBe(runtimeSnapshotChecksum(packRuntime(original)));

    const tampered = codecRoundTrip(replay);
    const first = tampered.actions[0]!;
    tampered.actions[0] = {
      frame: first.frame,
      sourceId: first.sourceId,
      action: first.action,
      kind: 'accepted',
    };
    expect(replayDecember(tampered)).toEqual({
      ok: false,
      reason: 'accepted-mismatch',
      frame: 0,
    });
  });
});

describe('W-117 断言 9 · 存档实测往返', () => {
  it('ENSO/runtime 跑局后的真实 ReplayData 无 undefined，标准 codec 往返重放指纹一致', () => {
    const assembly = createAssembly({ record: true });
    assembly.runUntilTerminal();
    const envelope = assembly.engine.stopRecording();
    const replay = payloadOf(envelope);

    expect(replay.version).toBe(DEC_ENGINE_VERSION);
    expect(replay.inputs).toHaveLength(3);
    expect(replay.finalAigameInput).not.toBeNull();
    expect(undefinedPaths(replay.inputs)).toEqual([]);
    expect(undefinedPaths(replay.finalAigameInput)).toEqual([]);

    const decoded = codecRoundTrip(replay);
    expect(undefinedPaths(decoded.inputs)).toEqual([]);
    expect(undefinedPaths(decoded.finalAigameInput)).toEqual([]);

    const restored = new GameEngine(terminalLevel(), assembly.seed, { fixedDt: assembly.stepSeconds });
    restored.replay(withPayload(envelope, decoded));
    expect(restored.computeChecksum()).toBe(assembly.engine.computeChecksum());
    expect(restored.createSnapshot()).toEqual(assembly.engine.createSnapshot());
  });
});

describe('W-117 断言 5 · 隔帧采样补充（sampleEveryNthTick=2）', () => {
  /**
   * 隔帧采样专用 source：偶数帧才返回动作（frame 0 probe 拒绝，frame 2 interact，frame 4+ right）。
   * 不返回 wait——重放里若额外注入 wait 且关卡允许持续 playing，wait 痕迹必挂 aigameInput。
   *
   * 关卡：用普通 testLevel（无 win trigger），让 phase 全程 playing、跑满 120 帧——
   * 小美裁定的修法："让终局晚于最后一条记录"，testLevel 无终局天然满足。
   */
  const TOTAL_STEPS = 120;
  const NO_TRIGGER_LEVEL = testLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }],
    // 不设 triggers：没有 win 条件，phase 永远 playing
  });

  class EvenFrameSource implements InputSource<EnsoAction> {
    sample(frame: number, snapshot: EnsoSnapshot): EnsoAction {
      if (snapshot.status.phase !== 'playing') return { kind: 'wait' };
      if (frame === 0) return { kind: '__w117_probe__' }; // 非法 kind → rejected
      if (frame === 2) return { kind: 'interact' };       // 合法但 testLevel 无 trigger
      return { kind: 'right' };                            // 有效 held 动作
    }
  }

  it('隔帧重放：records 全干净（无 wait） + checksum 一致 + RuntimeSnapshot 深相等', () => {
    const source = new EvenFrameSource();
    const original = createAssembly({
      source,
      record: true,
      samplingPolicy: { sampleEveryNthTick: 2 },
      level: NO_TRIGGER_LEVEL,
    });
    const initialSnapshot = packRuntime(original);

    // testLevel 无 win trigger，runUntilTerminal 会在 120 超时抛——手动循环
    let steps = 0;
    while (original.provider.snapshot().status.phase === 'playing' && steps < TOTAL_STEPS) {
      original.loop.stepOnce();
      steps += 1;
    }
    expect(steps).toBe(TOTAL_STEPS);
    expect(original.loop.frame).toBe(TOTAL_STEPS);

    // —— 路径 3：重放侧 records 干净，无 wait（直接证据，A2 辅助防线）——
    //        ★ 必须断言 **replayAssembly** 侧：原局本就不记 wait，断言 original.records 证不了
    //          「重放没注入 wait」（小浣熊审计 A 级观察 1，小美 2026-12-13 01:33 认）。
    expect(original.records.length).toBeGreaterThan(0);
    expect(original.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ frame: 0, kind: 'rejected', reason: 'unknown-kind' }),
      expect.objectContaining({ frame: 2, kind: 'accepted', action: { kind: 'interact' } }),
    ]));

    const originalFinal = packRuntime(original);
    const originalChecksum = runtimeSnapshotChecksum(originalFinal);

    // —— 深相等路径：关卡、帧数、采样策略都对齐——
    const replayFile = makeReplayFile(original, initialSnapshot);
    // replayAssemblyFromFile 用同一个 testLevel + 精确对齐到原局最终帧 120
    const replayAssembly = replayAssemblyFromFile(replayFile, NO_TRIGGER_LEVEL, TOTAL_STEPS);
    const replayedFinal = packRuntime(replayAssembly);

    // ★ 重放侧 records 必须**为空**——「重放不注册采样 act」的直接证据。
    //   用 toEqual([]) 而不是 every(...)：空数组上 every 恒为 true，是**空转断言**
    //   （小浣熊审计 A 级观察 1 的同一教训——看起来在守、实际证明不了任何事）。
    //   变异（去掉 replay:true）后重放会采样并记入 wait，此条必红。
    expect(replayAssembly.records).toEqual([]);

    // 引擎快照 + RuntimeSnapshot 必须逐字段一致（小美加判据）
    expect(replayAssembly.engine.computeChecksum()).toBe(original.engine.computeChecksum());
    expect(runtimeSnapshotChecksum(replayedFinal)).toBe(originalChecksum);
    expect(replayedFinal).toEqual(originalFinal);

    // 协议层也对齐
    expect(replayAssembly.provider.snapshot()).toEqual(original.provider.snapshot());
  });
});
