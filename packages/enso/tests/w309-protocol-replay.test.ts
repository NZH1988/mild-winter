/**
 * W-309（K-51）· `@mildwinter/enso` 浏览器安全协议回放重演器与录制器非拦截读取。
 *
 * 覆盖：录制器 getRecords 实时只读/默认终局抛错/可选透传/显式畸形策略；
 * runtime-tick 先推进后 act、finalFrame 补泵、maxTicks/终局冻结/帧序保护；
 * 起点真实性（reset(seed) 基准比对、seed-baseline 策略、restore 中途起点）；
 * 不预判 Provider 相位（菜单合规投影与 paused/won 真实拒绝）；
 * 结构化首分歧（accepted/rejected 差异、checksum 差异、信封头/载荷/完整性失败）；
 * enso-logical 无泵路径；浏览器安全源码断言。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { stableStringify } from '@mildwinter/shared/canonicalize';
import { sha256Hex } from '@mildwinter/shared/sha256';
import {
  ENSO_PROTOCOL_REPLAY_DIAGNOSIS,
  EnsoReplayShapeError,
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  replayEnsoProtocolReplay,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoProvider,
  type EnsoProtocolActionRecord,
  type EnsoProtocolReplayOptions,
  type EnsoProtocolReplayPayload,
  type EnsoReplay,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';

const PROVIDER_ID = 'w309-browser-stub';
const SEED = 7;
const HASH = (snapshot: EnsoSnapshot): string => sha256Hex(stableStringify(snapshot));
const NODE_HASH = (snapshot: EnsoSnapshot): string =>
  createHash('sha256').update(stableStringify(snapshot)).digest('hex');

const META: EnsoReplayMeta = {
  replayFormatVersion: 1,
  ensoVersion: '1.0',
  prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2',
  providerId: PROVIDER_ID,
};
const RUNTIME_CLOCK: EnsoReplayClock = {
  model: 'runtime-tick',
  tickRate: 60,
  mapping: { kind: 'identical' },
};
const LOGICAL_CLOCK: EnsoReplayClock = {
  model: 'enso-logical',
  mapping: { kind: 'identical' },
};

type InnerPhase = 'menu' | 'playing' | 'level-clear' | 'paused' | 'won' | 'lost';

interface HarnessOptions {
  readonly startPhase?: InnerPhase;
  readonly logicalFrames?: boolean;
}

interface Harness {
  readonly provider: EnsoProvider;
  readonly advance: (n: number) => void;
  readonly restore: (snapshot: EnsoSnapshot) => void;
  readonly actCalls: () => number;
}

const move = (dx: number): EnsoAction => ({ kind: 'move', params: { dx } });
const act = (kind: string, params?: Record<string, unknown>): EnsoAction =>
  params === undefined ? { kind } : { kind, params };

/** 合成 Provider：菜单/playing/level-clear 投影 status.phase='playing'+state.phase；paused/won/lost 真实拒绝 act。 */
function makeHarness(options: HarnessOptions = {}): Harness {
  let frame = 0;
  let x = 0;
  let level = 1;
  let seed = SEED;
  let phase: InnerPhase = options.startPhase ?? 'playing';
  let actCalls = 0;

  const statusPhase = (): EnsoSnapshot['status']['phase'] => {
    if (phase === 'menu' || phase === 'playing' || phase === 'level-clear') return 'playing';
    return phase;
  };

  const snapshot = (): EnsoSnapshot => ({
    frame: frame as EnsoSnapshot['frame'],
    status: { phase: statusPhase() },
    state: { phase, x, level, seed },
  });

  const provider: EnsoProvider = {
    describe: () => ({
      id: PROVIDER_ID,
      ensoVersion: '1.0',
      timeModel: options.logicalFrames === true ? 'turn-based' : 'realtime',
      actionKinds: ['start', 'start-level', 'move', 'finish', 'next', 'win', 'lose', 'pause'],
      deterministic: true,
      summary: 'W-309 合成协议 Provider（runtime-tick / enso-logical 共用；真实 act 结果为准）。',
    }),
    snapshot,
    actions: () => {
      if (statusPhase() !== 'playing') return [];
      if (phase === 'menu') return [act('start'), act('start-level')];
      if (phase === 'level-clear') return [act('next')];
      if (phase === 'playing') return [move(1), act('finish'), act('win'), act('lose'), act('pause')];
      return [];
    },
    act: (action: EnsoAction): EnsoResult => {
      actCalls += 1;
      if (statusPhase() !== 'playing') return { ok: false, rejected: 'not-playing' };
      let result: EnsoResult;
      let accepted = false;
      if (action.kind === 'start' || action.kind === 'start-level') {
        if (phase === 'menu') {
          phase = 'playing';
          result = { ok: true };
          accepted = true;
        } else {
          result = { ok: false, rejected: 'not-available' };
        }
      } else if (action.kind === 'move') {
        if (phase !== 'playing') {
          result = { ok: false, rejected: 'not-available' };
        } else {
          const dx = (action.params as { readonly dx?: unknown } | undefined)?.dx;
          if (typeof dx !== 'number' || !Number.isInteger(dx)) {
            result = { ok: false, rejected: 'invalid-params' };
          } else {
            x += dx;
            result = { ok: true };
            accepted = true;
          }
        }
      } else if (action.kind === 'finish') {
        if (phase === 'playing') {
          phase = 'level-clear';
          result = { ok: true };
          accepted = true;
        } else {
          result = { ok: false, rejected: 'not-available' };
        }
      } else if (action.kind === 'next') {
        if (phase === 'level-clear') {
          phase = 'playing';
          level += 1;
          result = { ok: true };
          accepted = true;
        } else {
          result = { ok: false, rejected: 'not-available' };
        }
      } else if (action.kind === 'win' || action.kind === 'lose') {
        if (phase === 'playing') {
          phase = action.kind === 'win' ? 'won' : 'lost';
          result = { ok: true };
          accepted = true;
        } else {
          result = { ok: false, rejected: 'not-available' };
        }
      } else if (action.kind === 'pause') {
        if (phase === 'playing') {
          phase = 'paused';
          result = { ok: true };
          accepted = true;
        } else {
          result = { ok: false, rejected: 'not-available' };
        }
      } else {
        result = { ok: false, rejected: 'unknown-kind' };
      }
      if (accepted && options.logicalFrames === true) frame += 1;
      return result;
    },
    reset: (resetOptions?: { readonly seed?: number }) => {
      seed = resetOptions?.seed ?? seed;
      frame = 0;
      x = 0;
      level = 1;
      phase = options.startPhase ?? 'playing';
    },
  };

  return {
    provider,
    advance: (n: number) => {
      for (let i = 0; i < n; i += 1) frame += 1;
    },
    restore: (restored: EnsoSnapshot) => {
      const state = restored.state as { readonly phase?: unknown; readonly x?: unknown; readonly level?: unknown; readonly seed?: unknown };
      frame = Number(restored.frame);
      x = Number(state.x ?? 0);
      level = Number(state.level ?? 1);
      seed = Number(state.seed ?? seed);
      if (restored.status.phase === 'playing') {
        phase = state.phase === 'menu' || state.phase === 'level-clear' || state.phase === 'paused' || state.phase === 'won' || state.phase === 'lost'
          ? state.phase
          : 'playing';
      } else {
        phase = restored.status.phase;
      }
    },
    actCalls: () => actCalls,
  };
}

interface Step {
  readonly advance?: number;
  readonly action?: EnsoAction;
}

interface RecordedSession {
  readonly harness: Harness;
  readonly records: readonly EnsoProtocolActionRecord[];
  readonly finalSnapshot: EnsoSnapshot;
}

function runRecorded(
  steps: readonly Step[],
  options: { readonly startPhase?: InnerPhase; readonly logicalFrames?: boolean; readonly seed?: number } = {},
): RecordedSession {
  const harness = makeHarness({
    ...(options.startPhase === undefined ? {} : { startPhase: options.startPhase }),
    ...(options.logicalFrames === undefined ? {} : { logicalFrames: options.logicalFrames }),
  });
  harness.provider.reset({ seed: options.seed ?? SEED });
  const recorder = createEnsoReplayActionRecorder(harness.provider, { sourceId: 'w309' });
  for (const step of steps) {
    if (step.advance !== undefined) harness.advance(step.advance);
    if (step.action !== undefined) recorder.act(step.action);
  }
  const finalSnapshot = harness.provider.snapshot();
  const records = recorder.finalize();
  return { harness, records, finalSnapshot };
}

interface EnvelopeSpec {
  readonly records: readonly EnsoProtocolActionRecord[];
  readonly finalSnapshot: EnsoSnapshot;
  readonly seed?: number;
  readonly initialSnapshot?: EnsoSnapshot;
  readonly finalFrame?: number;
  readonly meta?: EnsoReplayMeta;
  readonly clock?: EnsoReplayClock;
}

function makePayload(spec: {
  readonly records: readonly EnsoProtocolActionRecord[];
  readonly finalSnapshot: EnsoSnapshot;
  readonly initialSnapshot?: EnsoSnapshot;
  readonly finalFrame?: number;
}): EnsoProtocolReplayPayload {
  return createEnsoProtocolReplayPayload({
    actions: spec.records,
    finalSnapshot: spec.finalSnapshot,
    computeChecksum: HASH,
    ...(spec.initialSnapshot === undefined ? {} : { initialSnapshot: spec.initialSnapshot }),
    ...(spec.finalFrame === undefined ? {} : { finalFrame: spec.finalFrame }),
  });
}

function wrapPayload(payload: unknown, spec: Omit<EnvelopeSpec, 'records' | 'finalSnapshot' | 'initialSnapshot' | 'finalFrame'> = {}): EnsoReplay {
  return wrapEnsoReplay({
    meta: spec.meta ?? { ...META },
    clock: spec.clock ?? { ...RUNTIME_CLOCK },
    seed: spec.seed ?? SEED,
    payload,
  });
}

function makeEnvelope(spec: EnvelopeSpec): EnsoReplay {
  const payload = makePayload({
    records: spec.records,
    finalSnapshot: spec.finalSnapshot,
    ...(spec.initialSnapshot === undefined ? {} : { initialSnapshot: spec.initialSnapshot }),
    ...(spec.finalFrame === undefined ? {} : { finalFrame: spec.finalFrame }),
  });
  return wrapPayload(payload, {
    ...(spec.meta === undefined ? {} : { meta: spec.meta }),
    ...(spec.clock === undefined ? {} : { clock: spec.clock }),
    ...(spec.seed === undefined ? {} : { seed: spec.seed }),
  });
}

function expectFail(
  outcome: Awaited<ReturnType<typeof replayEnsoProtocolReplay>>,
  reason: string,
): asserts outcome is Extract<Awaited<ReturnType<typeof replayEnsoProtocolReplay>>, { readonly ok: false }> {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return;
  expect(outcome.reason).toBe(reason);
  expect(outcome.diagnosis).toBe(ENSO_PROTOCOL_REPLAY_DIAGNOSIS);
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('W-309 录制器 · getRecords 非拦截读取／终局透传／畸形策略', () => {
  it('getRecords 中途可读、只读、不 finalize；finalize 后默认 act 仍抛且不触 Provider', () => {
    const harness = makeHarness({ startPhase: 'playing' });
    harness.provider.reset({ seed: SEED });
    const recorder = createEnsoReplayActionRecorder(harness.provider, { sourceId: 'w309-read' });
    expect(recorder.act(move(1))).toEqual({ ok: true });
    const first = recorder.getRecords();
    expect(first).toHaveLength(1);
    expect(recorder.isFinalized()).toBe(false);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
    expect(Object.isFrozen(first[0]!.action)).toBe(true);
    expect(() => (first as EnsoProtocolActionRecord[]).push(first[0]!)).toThrow(TypeError);
    const second = recorder.getRecords();
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
    expect(recorder.act(move(2))).toEqual({ ok: true });
    expect(recorder.getRecords()).toHaveLength(2);
    expect(recorder.isFinalized()).toBe(false);
    const final = recorder.finalize();
    expect(final).toHaveLength(2);
    expect(recorder.getRecords()).toEqual(final);
    expect(recorder.isFinalized()).toBe(true);
    const before = harness.actCalls();
    expect(() => recorder.act(move(3))).toThrow(EnsoReplayShapeError);
    expect(harness.actCalls()).toBe(before);
  });

  it('默认终局抛错保持 W-300；terminalActPolicy=passthrough 仅在终局自动封闭后透传且不入史', () => {
    const base = makeHarness({ startPhase: 'playing' });
    base.provider.reset({ seed: SEED });
    const throwRecorder = createEnsoReplayActionRecorder(base.provider, {
      sourceId: 'w309-terminal-throw',
      autoFinalizeOnTerminal: true,
    });
    expect(throwRecorder.act(act('win'))).toEqual({ ok: true });
    expect(throwRecorder.isFinalized()).toBe(true);
    const beforeThrow = base.actCalls();
    expect(() => throwRecorder.act(move(1))).toThrow(EnsoReplayShapeError);
    expect(base.actCalls()).toBe(beforeThrow);

    const pass = makeHarness({ startPhase: 'playing' });
    pass.provider.reset({ seed: SEED });
    const passRecorder = createEnsoReplayActionRecorder(pass.provider, {
      sourceId: 'w309-terminal-pass',
      autoFinalizeOnTerminal: true,
      terminalActPolicy: 'passthrough',
    });
    expect(passRecorder.act(act('win'))).toEqual({ ok: true });
    expect(passRecorder.isFinalized()).toBe(true);
    const beforePass = pass.actCalls();
    expect(passRecorder.act(move(1))).toEqual({ ok: false, rejected: 'not-playing' });
    expect(pass.actCalls()).toBe(beforePass + 1);
    expect(passRecorder.getRecords()).toHaveLength(1);
    expect(passRecorder.getWarnings()).toEqual([]);
  });

  it('malformedPolicy=omit-shape-invalid 显式省略畸形动作，返回 invalid-params 并产出摘要旁路', () => {
    const harness = makeHarness({ startPhase: 'playing' });
    harness.provider.reset({ seed: SEED });
    const events: Array<{ readonly frame: number; readonly policy: string; readonly actionDigest: string; readonly reason: string }> = [];
    const recorder = createEnsoReplayActionRecorder(harness.provider, {
      sourceId: 'w309-malformed',
      malformedPolicy: 'omit-shape-invalid',
      onRawActionDigest: (event) => events.push(event),
    });
    const malformed = { kind: 'move', params: 'not-an-object' } as unknown as EnsoAction;
    expect(recorder.act(malformed)).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(harness.actCalls()).toBe(0);
    expect(recorder.getRecords()).toHaveLength(0);
    expect(recorder.getWarnings()).toHaveLength(1);
    expect(recorder.getWarnings()[0]).toContain('omit-shape-invalid');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      frame: 0,
      policy: 'omit-shape-invalid',
      actionDigest: sha256Hex(stableStringify(malformed)),
    });
    expect(recorder.act(move(1))).toEqual({ ok: true });
    expect(recorder.getRecords()).toHaveLength(1);
    expect(recorder.getWarnings()).toHaveLength(1);
  });
});

describe('W-309 浏览器安全重演器 · 正常路径与五条硬需求', () => {
  it('菜单 start／level-clear next 真实受理；录制→getRecords→finalize→默认纯 TS sha256Hex 重演成功', async () => {
    const harness = makeHarness({ startPhase: 'menu' });
    harness.provider.reset({ seed: SEED });
    const recorder = createEnsoReplayActionRecorder(harness.provider, { sourceId: 'w309-menu' });
    expect(recorder.act(act('start'))).toEqual({ ok: true });
    harness.advance(2);
    expect(recorder.act(move(3))).toEqual({ ok: true });
    expect(recorder.act(act('finish'))).toEqual({ ok: true });
    const mid = recorder.getRecords();
    expect(mid).toHaveLength(3);
    expect(recorder.isFinalized()).toBe(false);
    expect(recorder.act(act('next'))).toEqual({ ok: true });
    expect(recorder.isFinalized()).toBe(false);
    harness.advance(1);
    const finalSnapshot = harness.provider.snapshot();
    const records = recorder.finalize();
    expect(records).toHaveLength(4);
    expect(records.map((item) => item.kind)).toEqual(['accepted', 'accepted', 'accepted', 'accepted']);
    const envelope = makeEnvelope({ records, finalSnapshot, finalFrame: 3 });
    const fresh = makeHarness({ startPhase: 'menu' });
    const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider, { advanceTicks: fresh.advance });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.finalSnapshot).toEqual(finalSnapshot);
    expect(outcome.finalChecksum).toBe(NODE_HASH(finalSnapshot));
    expect(outcome.finalChecksum).toBe(HASH(finalSnapshot));
    expect(outcome.warnings).toEqual([]);
  });

  it('不预判相位：paused／won 的 act 真实调用 Provider、比对 not-playing 且不写状态', async () => {
    const paused = makeHarness({ startPhase: 'playing' });
    paused.provider.reset({ seed: SEED });
    const pausedRecorder = createEnsoReplayActionRecorder(paused.provider, { sourceId: 'w309-paused' });
    expect(pausedRecorder.act(act('pause'))).toEqual({ ok: true });
    const pausedBefore = paused.provider.snapshot();
    expect(pausedRecorder.act(move(1))).toEqual({ ok: false, rejected: 'not-playing' });
    expect(paused.provider.snapshot()).toEqual(pausedBefore);
    const pausedRecords = pausedRecorder.finalize();
    const pausedFinal = paused.provider.snapshot();
    expect(pausedFinal.status.phase).toBe('paused');
    const pausedEnvelope = makeEnvelope({ records: pausedRecords, finalSnapshot: pausedFinal, finalFrame: 0 });
    const pausedFresh = makeHarness({ startPhase: 'playing' });
    const pausedOutcome = await replayEnsoProtocolReplay(pausedEnvelope, pausedFresh.provider, {
      advanceTicks: pausedFresh.advance,
    });
    expect(pausedOutcome.ok).toBe(true);
    expect(pausedFresh.actCalls()).toBe(4);

    const won = makeHarness({ startPhase: 'playing' });
    won.provider.reset({ seed: SEED });
    const wonRecorder = createEnsoReplayActionRecorder(won.provider, { sourceId: 'w309-won' });
    expect(wonRecorder.act(act('win'))).toEqual({ ok: true });
    const wonBefore = won.provider.snapshot();
    expect(wonRecorder.act(move(1))).toEqual({ ok: false, rejected: 'not-playing' });
    expect(won.provider.snapshot()).toEqual(wonBefore);
    const wonRecords = wonRecorder.finalize();
    const wonFinal = won.provider.snapshot();
    expect(wonFinal.status.phase).toBe('won');
    const wonEnvelope = makeEnvelope({ records: wonRecords, finalSnapshot: wonFinal, finalFrame: 0 });
    const wonFresh = makeHarness({ startPhase: 'playing' });
    const wonOutcome = await replayEnsoProtocolReplay(wonEnvelope, wonFresh.provider, {
      advanceTicks: wonFresh.advance,
    });
    expect(wonOutcome.ok).toBe(true);
    expect(wonFresh.actCalls()).toBe(4);
  });

  it('runtime-tick 先推进到 record.frame 再 act，末动作后补推 finalFrame（双遍顺序一致）', async () => {
    const session = runRecorded([
      { advance: 2, action: move(1) },
      { advance: 1, action: act('finish') },
      { advance: 2 },
    ], { startPhase: 'playing' });
    expect(session.records.map((item) => item.frame)).toEqual([2, 3]);
    const envelope = makeEnvelope({ records: session.records, finalSnapshot: session.finalSnapshot, finalFrame: 5 });
    const fresh = makeHarness({ startPhase: 'playing' });
    const events: string[] = [];
    const provider: EnsoProvider = {
      ...fresh.provider,
      act: (action) => {
        events.push(`act@${Number(fresh.provider.snapshot().frame)}:${action.kind}`);
        return fresh.provider.act(action);
      },
    };
    const outcome = await replayEnsoProtocolReplay(envelope, provider, {
      advanceTicks: (n) => {
        events.push(`advance:${n}`);
        fresh.advance(n);
      },
    });
    expect(outcome.ok).toBe(true);
    const pass = ['advance:2', 'act@2:move', 'advance:1', 'act@3:finish', 'advance:2'];
    expect(events).toEqual([...pass, ...pass]);
  });

  it('enso-logical 无泵路径：合法菜单 start→move→finish→next，省略 finalFrame 仍成功', async () => {
    const session = runRecorded([
      { action: act('start') },
      { action: move(1) },
      { action: act('finish') },
      { action: act('next') },
    ], { startPhase: 'menu', logicalFrames: true });
    expect(session.records.map((item) => item.frame)).toEqual([0, 1, 2, 3]);
    const payload = makePayload({ records: session.records, finalSnapshot: session.finalSnapshot });
    const checksWithoutFinalFrame = {
      finalSnapshotChecksum: payload.checks.finalSnapshotChecksum,
      actionCount: payload.checks.actionCount,
    };
    const logicalPayload = { ...payload, checks: checksWithoutFinalFrame };
    const envelope = wrapPayload(logicalPayload, { clock: LOGICAL_CLOCK });
    const fresh = makeHarness({ startPhase: 'menu', logicalFrames: true });
    const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.finalSnapshot).toEqual(session.finalSnapshot);
  });

  it('起点真实性：reset(seed) 基准可比对；伪造 initialSnapshot 被拒；seed-baseline 严格策略先拒后不调 restore', async () => {
    const baselineHarness = makeHarness({ startPhase: 'playing' });
    baselineHarness.provider.reset({ seed: SEED });
    const baseline = baselineHarness.provider.snapshot();
    const session = runRecorded([{ action: move(1) }, { advance: 1 }], { startPhase: 'playing' });
    const goodEnvelope = makeEnvelope({
      records: session.records,
      finalSnapshot: session.finalSnapshot,
      initialSnapshot: baseline,
      finalFrame: 1,
    });
    const freshGood = makeHarness({ startPhase: 'playing' });
    const good = await replayEnsoProtocolReplay(goodEnvelope, freshGood.provider, { advanceTicks: freshGood.advance });
    expect(good.ok).toBe(true);

    const forged = clone(baseline);
    (forged.state as { x: number }).x = 999;
    const forgedEnvelope = makeEnvelope({
      records: session.records,
      finalSnapshot: session.finalSnapshot,
      initialSnapshot: forged,
      finalFrame: 1,
    });
    const freshForge = makeHarness({ startPhase: 'playing' });
    const forgedOutcome = await replayEnsoProtocolReplay(forgedEnvelope, freshForge.provider, {
      advanceTicks: freshForge.advance,
    });
    expectFail(forgedOutcome, 'corrupt');
    expect(forgedOutcome.divergence.stage).toBe('initial-state');
    expect(freshForge.actCalls()).toBe(0);

    let restoreCalled = false;
    const freshStrict = makeHarness({ startPhase: 'playing' });
    const strictOutcome = await replayEnsoProtocolReplay(forgedEnvelope, freshStrict.provider, {
      advanceTicks: freshStrict.advance,
      initialSnapshotPolicy: 'seed-baseline',
      restoreSnapshot: (snapshot) => {
        restoreCalled = true;
        freshStrict.restore(snapshot);
      },
    });
    expectFail(strictOutcome, 'corrupt');
    expect(strictOutcome.divergence.stage).toBe('initial-state');
    expect(restoreCalled).toBe(false);

    const midHarness = makeHarness({ startPhase: 'playing' });
    midHarness.provider.reset({ seed: SEED });
    midHarness.advance(2);
    const midSnapshot = midHarness.provider.snapshot();
    const midRecorder = createEnsoReplayActionRecorder(midHarness.provider, { sourceId: 'w309-mid' });
    expect(midRecorder.act(move(2))).toEqual({ ok: true });
    midHarness.advance(1);
    expect(midRecorder.act(act('finish'))).toEqual({ ok: true });
    const midFinal = midHarness.provider.snapshot();
    const midRecords = midRecorder.finalize();
    const midEnvelope = makeEnvelope({
      records: midRecords,
      finalSnapshot: midFinal,
      initialSnapshot: midSnapshot,
      finalFrame: 3,
    });
    const freshMid = makeHarness({ startPhase: 'playing' });
    const midOutcome = await replayEnsoProtocolReplay(midEnvelope, freshMid.provider, {
      advanceTicks: freshMid.advance,
      restoreSnapshot: freshMid.restore,
    });
    expect(midOutcome.ok).toBe(true);
    if (midOutcome.ok) expect(midOutcome.finalSnapshot).toEqual(midFinal);
  });
});

describe('W-309 浏览器安全重演器 · 边界拒绝与结构化首分歧', () => {
  it('maxTicks 上限：在推进前拒绝 corrupt/advance，不调用 Provider.act', async () => {
    const session = runRecorded([{ advance: 5, action: move(1) }], { startPhase: 'playing' });
    const envelope = makeEnvelope({ records: session.records, finalSnapshot: session.finalSnapshot, finalFrame: 5 });
    const fresh = makeHarness({ startPhase: 'playing' });
    const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider, {
      advanceTicks: fresh.advance,
      maxTicks: 3,
    });
    expectFail(outcome, 'corrupt');
    expect(outcome.divergence).toMatchObject({
      stage: 'advance',
      actionIndex: 0,
      expectedFrame: 5,
      actualFrame: 0,
      frame: 5,
    });
    expect(fresh.actCalls()).toBe(0);
  });

  it('帧号不可回溯、终局冻结、缺 advanceTicks、泵失步均为结构化 corrupt 首分歧', async () => {
    const session = runRecorded([
      { advance: 2, action: move(1) },
      { advance: 1, action: move(2) },
    ], { startPhase: 'playing' });
    const reversed = session.records.map((record, index) => (index === 1 ? { ...record, frame: 1 } : record));
    const badOrder = makeEnvelope({ records: reversed, finalSnapshot: session.finalSnapshot, finalFrame: 3 });
    const freshOrder = makeHarness({ startPhase: 'playing' });
    const orderOutcome = await replayEnsoProtocolReplay(badOrder, freshOrder.provider, { advanceTicks: freshOrder.advance });
    expectFail(orderOutcome, 'corrupt');
    expect(orderOutcome.divergence).toMatchObject({ stage: 'frame-order', actionIndex: 1, expectedFrame: 2, actualFrame: 1 });

    const freeze = makeHarness({ startPhase: 'playing' });
    freeze.provider.reset({ seed: SEED });
    const freezeRecorder = createEnsoReplayActionRecorder(freeze.provider, { sourceId: 'w309-freeze' });
    expect(freezeRecorder.act(act('win'))).toEqual({ ok: true });
    freeze.advance(2);
    const freezeRecords = freezeRecorder.finalize();
    const freezeFinal = freeze.provider.snapshot();
    const freezeEnvelope = makeEnvelope({ records: freezeRecords, finalSnapshot: freezeFinal, finalFrame: 2 });
    const freshFreeze = makeHarness({ startPhase: 'playing' });
    const freezeOutcome = await replayEnsoProtocolReplay(freezeEnvelope, freshFreeze.provider, {
      advanceTicks: freshFreeze.advance,
    });
    expectFail(freezeOutcome, 'corrupt');
    expect(freezeOutcome.divergence).toMatchObject({ stage: 'advance', expectedFrame: 2, actualFrame: 0 });

    const needPump = makeEnvelope({ records: session.records, finalSnapshot: session.finalSnapshot, finalFrame: 3 });
    const freshNoPump = makeHarness({ startPhase: 'playing' });
    const noPumpOutcome = await replayEnsoProtocolReplay(needPump, freshNoPump.provider);
    expectFail(noPumpOutcome, 'corrupt');
    expect(noPumpOutcome.divergence).toMatchObject({ stage: 'advance', actionIndex: 0, expectedFrame: 2, actualFrame: 0 });
    expect(freshNoPump.actCalls()).toBe(0);

    const freshStall = makeHarness({ startPhase: 'playing' });
    const stallOutcome = await replayEnsoProtocolReplay(needPump, freshStall.provider, { advanceTicks: () => {} });
    expectFail(stallOutcome, 'corrupt');
    expect(stallOutcome.divergence).toMatchObject({ stage: 'advance', actionIndex: 0, expectedFrame: 2, actualFrame: 0 });
  });

  it('accepted/rejected 首分歧给出动作索引、帧、期望/实际 kind 与 reason', async () => {
    const session = runRecorded([
      { action: move(1) },
      { action: move(Number.NaN) },
    ], { startPhase: 'playing' });
    expect(session.records.map((item) => item.kind)).toEqual(['accepted', 'rejected']);
    const kindTampered = session.records.map((record, index) =>
      index === 0 ? { ...record, kind: 'rejected' as const, reason: 'not-available' } : record);
    const kindEnvelope = makeEnvelope({ records: kindTampered, finalSnapshot: session.finalSnapshot, finalFrame: 0 });
    const freshKind = makeHarness({ startPhase: 'playing' });
    const kindOutcome = await replayEnsoProtocolReplay(kindEnvelope, freshKind.provider, { advanceTicks: freshKind.advance });
    expectFail(kindOutcome, 'accepted-mismatch');
    expect(kindOutcome.failedIndex).toBe(0);
    expect(kindOutcome.diagnosis).toBe(ENSO_PROTOCOL_REPLAY_DIAGNOSIS);
    expect(kindOutcome.divergence).toMatchObject({
      stage: 'act',
      actionIndex: 0,
      frame: 0,
      expectedKind: 'rejected',
      actualKind: 'accepted',
      expectedReason: 'not-available',
    });

    const reasonTampered = session.records.map((record, index) =>
      index === 1 ? { ...record, kind: 'rejected' as const, reason: 'not-available' } : record);
    const reasonEnvelope = makeEnvelope({ records: reasonTampered, finalSnapshot: session.finalSnapshot, finalFrame: 0 });
    const freshReason = makeHarness({ startPhase: 'playing' });
    const reasonOutcome = await replayEnsoProtocolReplay(reasonEnvelope, freshReason.provider, {
      advanceTicks: freshReason.advance,
    });
    expectFail(reasonOutcome, 'accepted-mismatch');
    expect(reasonOutcome.failedIndex).toBe(1);
    expect(reasonOutcome.divergence).toMatchObject({
      stage: 'act',
      actionIndex: 1,
      frame: 0,
      expectedKind: 'rejected',
      actualKind: 'rejected',
      expectedReason: 'not-available',
      actualReason: 'invalid-params',
    });
  });

  it('终局 checksum 不符给出 expectedChecksum/actualChecksum 结构化首分歧', async () => {
    const session = runRecorded([{ action: move(1) }], { startPhase: 'playing' });
    const basePayload = makePayload({ records: session.records, finalSnapshot: session.finalSnapshot, finalFrame: 0 });
    const zeros = '0'.repeat(64);
    const tamperedPayload = {
      ...basePayload,
      checks: { ...basePayload.checks, finalSnapshotChecksum: zeros },
    };
    const envelope = wrapPayload(tamperedPayload);
    const fresh = makeHarness({ startPhase: 'playing' });
    const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider, { advanceTicks: fresh.advance });
    expectFail(outcome, 'checksum-mismatch');
    expect(outcome.divergence).toEqual({
      stage: 'checksum',
      expectedChecksum: zeros,
      actualChecksum: NODE_HASH(session.finalSnapshot),
    });
  });

  it('信封版本/身份/PRNG/完整性/载荷 actionCount 均在正确阶段拒绝', async () => {
    const session = runRecorded([{ action: move(1) }], { startPhase: 'playing' });
    const basePayload = makePayload({ records: session.records, finalSnapshot: session.finalSnapshot, finalFrame: 0 });

    const caseCheck = async (
      envelope: EnsoReplay,
      reason: string,
      stage: string,
      tailOptions: Partial<EnsoProtocolReplayOptions> = {},
    ): Promise<void> => {
      const fresh = makeHarness({ startPhase: 'playing' });
      const outcome = await replayEnsoProtocolReplay(envelope, fresh.provider, {
        advanceTicks: fresh.advance,
        ...tailOptions,
      });
      expectFail(outcome, reason);
      expect(outcome.divergence.stage).toBe(stage);
    };

    await caseCheck(wrapPayload(basePayload, { meta: { ...META, providerId: 'other-provider' } }), 'provider-mismatch', 'version');
    await caseCheck(wrapPayload(basePayload, { meta: { ...META, ensoVersion: '2.0' } }), 'enso-version-unsupported', 'version');
    await caseCheck(
      wrapPayload(basePayload, { meta: { ...META, prngAlgorithmVersion: 'unknown-v0' } }),
      'prng-algorithm-unknown',
      'version',
      { allowedPrngAlgorithmVersions: ['shared-mulberry32-lemitre-v2'] },
    );
    await caseCheck(wrapPayload(basePayload, { meta: { ...META, replayFormatVersion: 2 } }), 'format-unsupported', 'version');
    const badCount = { ...basePayload, checks: { ...basePayload.checks, actionCount: 2 } };
    await caseCheck(wrapPayload(badCount), 'corrupt', 'payload');
    const goodEnvelope = wrapPayload(basePayload);
    const tamperedIntegrity = { ...goodEnvelope, seed: SEED + 1 } as EnsoReplay;
    await caseCheck(tamperedIntegrity, 'corrupt', 'envelope');
  });

  it('浏览器安全源码：新重演器与录制器生产源无 node:* 引用，默认复用 shared/sha256', () => {
    const stripComments = (source: string): string =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const protocol = stripComments(readFileSync(new URL('../src/protocol-replay.ts', import.meta.url), 'utf8'));
    const payload = stripComments(readFileSync(new URL('../src/replay-payload.ts', import.meta.url), 'utf8'));
    for (const source of [protocol, payload]) {
      expect(source).not.toMatch(/from\s+['"]node:/);
      expect(source).not.toMatch(/\brequire\s*\(/);
      expect(source).not.toMatch(/\bBuffer\b/);
      expect(source).not.toMatch(/\bcreateHash\b/);
    }
    expect(protocol).toContain("from '@mildwinter/shared/sha256'");
    expect(protocol).toContain('sha256Hex');
  });
});
