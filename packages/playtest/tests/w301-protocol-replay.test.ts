/**
 * W-301 · `@mildwinter/playtest` 通用协议重演工具回归（K-41 单 C · 裁定书 `116a4cd` §六.1 ①–⑦）。
 *
 * 覆盖：合成混合 realtime 双路径（reset 省略起点 / 中途 initialSnapshot 恢复）、
 * finalFrame 停泵锚、W-296 真互操作、7 个失败 reason 各 ≥2 例（含顺序优先级）、
 * 篡改假不红防护、两次独立重演深等造红、decisionLog 旁证不阻断。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  validateEnsoReplay,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoProvider,
  type EnsoReplay,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import {
  replayEnsoProtocolReplay,
  type EnsoProtocolReplayOutcome,
} from '../src/index.js';
import * as match3 from '../../sleet-match3/src/index.js';

const checksum = (snapshot: EnsoSnapshot): string =>
  createHash('sha256').update(stableStringify(snapshot)).digest('hex');
const bytes = (value: unknown): string => stableStringify(value);

const MIXED_ID = 'w301-mixed';
const MIXED_META: EnsoReplayMeta = {
  replayFormatVersion: 1,
  ensoVersion: '1.0',
  prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2',
  providerId: MIXED_ID,
};
const MIXED_CLOCK: EnsoReplayClock = { model: 'runtime-tick', tickRate: 60, mapping: { kind: 'identical' } };

const MOVE = (dx: number): EnsoAction => ({ kind: 'move', params: { dx } });

interface MixedHarness {
  readonly provider: EnsoProvider;
  readonly advance: (n: number) => void;
  readonly restore: (snapshot: EnsoSnapshot) => void;
}

/** 合成混合 realtime Provider：自定义 world 真值 + pending 队列 + 受管 rng + 外部 advanceTicks 泵。 */
function makeMixedHarness(options: { readonly resetCounter?: boolean } = {}): MixedHarness {
  let frame = 0;
  let worldX = 0;
  let pending: number[] = [];
  let rng = 1;
  let phase: EnsoSnapshot['status']['phase'] = 'playing';
  let seed = 5;
  let resetCount = 0;

  const provider: EnsoProvider = {
    describe: () => ({
      id: MIXED_ID,
      ensoVersion: '1.0',
      timeModel: 'realtime',
      actionKinds: ['move'],
      deterministic: true,
      summary: 'W-301 合成混合 realtime 测试 Provider（world 真值 + pending + rng，外部泵推进）。',
    }),
    snapshot: () => ({
      frame: frame as EnsoSnapshot['frame'],
      status: { phase },
      state: {
        world: { x: worldX },
        pending: [...pending],
        rng,
        frame,
        ...(options.resetCounter === true ? { resetCount } : {}),
      },
    }),
    actions: () => (phase === 'playing' ? [MOVE(1)] : []),
    act: (action: EnsoAction) => {
      if (phase !== 'playing') return { ok: false, rejected: 'not-playing' };
      if (action.kind !== 'move') return { ok: false, rejected: 'unknown-kind' };
      const dx = (action.params as { readonly dx?: unknown } | undefined)?.dx;
      if (typeof dx !== 'number' || !Number.isInteger(dx)) return { ok: false, rejected: 'invalid-params' };
      pending.push(dx);
      return { ok: true };
    },
    reset: (resetOptions?: { readonly seed?: number }) => {
      seed = resetOptions?.seed ?? seed;
      frame = 0;
      worldX = 0;
      pending = [];
      rng = seed >>> 0;
      phase = 'playing';
      resetCount += 1;
    },
  };

  const advance = (n: number): void => {
    for (let i = 0; i < n; i += 1) {
      frame += 1;
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      worldX += (pending.shift() ?? 0) + (rng % 3);
      if (worldX > 60) phase = 'won';
    }
  };

  const restore = (snapshot: EnsoSnapshot): void => {
    const state = snapshot.state as { world: { x: number }; pending: number[]; rng: number; resetCount?: number };
    frame = Number(snapshot.frame);
    worldX = state.world.x;
    pending = [...state.pending];
    rng = state.rng;
    phase = snapshot.status.phase;
    if (typeof state.resetCount === 'number') resetCount = state.resetCount;
  };

  return { provider, advance, restore };
}

interface MixedSession {
  readonly seed: number;
  readonly records: readonly unknown[];
  readonly finalSnapshot: EnsoSnapshot;
  readonly initialSnapshot?: EnsoSnapshot;
}

/** 按计划（每步先泵 n tick 再投递一个动作）录一段混合 realtime 真发生史。 */
function runMixedSession(plan: readonly { readonly pump: number; readonly act?: EnsoAction }[], seed = 5): MixedSession {
  const harness = makeMixedHarness();
  harness.provider.reset({ seed });
  const records: unknown[] = [];
  for (const step of plan) {
    harness.advance(step.pump);
    if (step.act !== undefined) {
      const before = harness.provider.snapshot();
      const result = harness.provider.act(step.act);
      records.push({
        frame: Number(before.frame),
        sourceId: 'policy',
        action: step.act,
        ...(result.ok ? { kind: 'accepted' } : { kind: 'rejected', reason: result.rejected }),
      });
    }
  }
  return { seed, records, finalSnapshot: harness.provider.snapshot() };
}

function wrapMixed(session: MixedSession, overrides: Partial<{ checks: Record<string, unknown>; payloadExtra: Record<string, unknown> }> = {}): EnsoReplay {
  const checks: Record<string, unknown> = {
    finalSnapshotChecksum: checksum(session.finalSnapshot),
    actionCount: session.records.length,
    finalFrame: Number(session.finalSnapshot.frame),
  };
  const payload: Record<string, unknown> = {
    actions: session.records,
    checks,
    ...(session.initialSnapshot === undefined ? {} : { initialSnapshot: session.initialSnapshot }),
    ...(overrides.payloadExtra ?? {}),
  };
  if (overrides.checks !== undefined) payload['checks'] = { ...checks, ...overrides.checks };
  return wrapEnsoReplay({
    meta: { ...MIXED_META },
    clock: { ...MIXED_CLOCK },
    seed: session.seed,
    payload,
  });
}

async function replayMixed(
  envelope: unknown,
  options: { readonly restoreSnapshot?: (s: EnsoSnapshot) => void } = {},
): Promise<EnsoProtocolReplayOutcome> {
  const harness = makeMixedHarness();
  return replayEnsoProtocolReplay(envelope, harness.provider, {
    advanceTicks: harness.advance,
    computeChecksum: checksum,
    ...(options.restoreSnapshot === undefined ? {} : { restoreSnapshot: options.restoreSnapshot }),
  });
}

const expectFail = (outcome: EnsoProtocolReplayOutcome, reason: string): void => {
  expect(outcome.ok, `期望失败 ${reason}，实际 ok`).toBe(false);
  if (!outcome.ok) {
    expect(outcome.reason).toBe(reason);
    expect(outcome.detail.length).toBeGreaterThan(0);
  }
};

describe('W-301 协议重演 · §六.1① 合成混合 realtime 双路径', () => {
  it('reset 省略 initialSnapshot：逐条重演 + 终局 checksum 全通', async () => {
    const session = runMixedSession([
      { pump: 0, act: MOVE(2) },
      { pump: 1, act: MOVE(1) },
      { pump: 1, act: MOVE(3) },
      { pump: 2 },
    ]);
    const envelope = wrapMixed(session);
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const outcome = await replayMixed(envelope);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.finalChecksum).toBe(checksum(session.finalSnapshot));
      expect(bytes(outcome.finalSnapshot)).toBe(bytes(session.finalSnapshot));
      expect(outcome.warnings).toEqual([]);
    }
  });

  it('中途非开局携带 initialSnapshot：restoreSnapshot 恢复后终局与不间断原局逐字节一致', async () => {
    // 中途起点：先泵 3 tick，再投递动作并继续推进到终局。
    const pre = makeMixedHarness();
    pre.provider.reset({ seed: 9 });
    pre.advance(3);
    const midStart = pre.provider.snapshot();
    const records: unknown[] = [];
    for (const step of [{ pump: 1, act: MOVE(4) }, { pump: 1, act: MOVE(2) }, { pump: 3 }] as const) {
      pre.advance(step.pump);
      if (step.act !== undefined) {
        const before = pre.provider.snapshot();
        const result = pre.provider.act(step.act);
        records.push({
          frame: Number(before.frame),
          sourceId: 'policy',
          action: step.act,
          ...(result.ok ? { kind: 'accepted' } : { kind: 'rejected', reason: result.rejected }),
        });
      }
    }
    const uninterruptedFinal = pre.provider.snapshot();
    const session: MixedSession = { seed: 9, records, finalSnapshot: uninterruptedFinal, initialSnapshot: midStart };

    // 缺恢复钩子 → corrupt；有钩子 → 重演成功且终局与不间断局逐字节一致。
    expectFail(await replayMixed(wrapMixed(session)), 'corrupt');
    const fresh = makeMixedHarness();
    const outcome = await replayEnsoProtocolReplay(wrapMixed(session), fresh.provider, {
      advanceTicks: fresh.advance,
      restoreSnapshot: fresh.restore,
      computeChecksum: checksum,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(bytes(outcome.finalSnapshot)).toBe(bytes(uninterruptedFinal));
  });
});

describe('W-301 协议重演 · §六.1② finalFrame 停泵锚', () => {
  const session = runMixedSession([
    { pump: 0, act: MOVE(2) },
    { pump: 1, act: MOVE(1) },
    { pump: 4 },
  ]);

  it('用了 finalFrame：末动作后额外泵 tick 被补齐 → ok', async () => {
    const outcome = await replayMixed(wrapMixed(session));
    expect(outcome.ok).toBe(true);
  });

  it('不用 finalFrame（runtime-tick 缺锚）→ corrupt；finalFrame 指到末动作后但未补泵 → checksum-mismatch', async () => {
    const noAnchor = wrapEnsoReplay({
      meta: { ...MIXED_META },
      clock: { ...MIXED_CLOCK },
      seed: session.seed,
      payload: {
        actions: session.records,
        checks: { finalSnapshotChecksum: checksum(session.finalSnapshot), actionCount: session.records.length },
      },
    });
    expectFail(await replayMixed(noAnchor), 'corrupt');

    const lastActionFrame = Number((session.records.at(-1) as { frame: number }).frame);
    const truncated = wrapEnsoReplay({
      meta: { ...MIXED_META },
      clock: { ...MIXED_CLOCK },
      seed: session.seed,
      payload: {
        actions: session.records,
        checks: {
          finalSnapshotChecksum: checksum(session.finalSnapshot),
          actionCount: session.records.length,
          finalFrame: lastActionFrame,
        },
      },
    });
    expectFail(await replayMixed(truncated), 'checksum-mismatch');
  });
});

describe('W-301 协议重演 · §六.1③ W-296 真互操作', () => {
  const buildMatch3Envelope = (): { envelope: EnsoReplay; provider: EnsoProvider; file: match3.Match3ReplayFile } => {
    const level = match3.getLevel(3, 20261231);
    let state = match3.createInitialState(level);
    const greedy: EnsoAction[] = [];
    let guard = 0;
    while (state.phase === 'playing' && guard < 40) {
      guard += 1;
      const hint = match3.computeHint(state);
      if (hint === null) break;
      greedy.push(hint);
      const result = match3.applyAction(state, hint);
      if (!result.ok) break;
      state = result.state;
    }
    const plan = [
      greedy[0]!,
      { kind: 'hint' } as EnsoAction,
      greedy[1]!,
      ...greedy.slice(2),
    ];
    const provider = match3.createMatch3Provider(level, level.seed);
    const { file } = match3.recordMatch3Replay(provider, level.seed, plan, checksum);
    return { envelope: match3.wrapMatch3Replay(file), provider: match3.createMatch3Provider(level, level.seed), file };
  };

  it('normalizer 兼容路径：真实 Match3 回放重演 ok 且 checksum 一致', async () => {
    const { envelope, provider, file } = buildMatch3Envelope();
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const outcome = await replayEnsoProtocolReplay(envelope, provider, { computeChecksum: checksum });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.finalChecksum).toBe(file.checks.finalSnapshotChecksum);
      expect(outcome.finalSnapshot.status.phase).toBe('won');
    }
  });

  it('内外 meta/clock/seed 不一致 → corrupt', async () => {
    const { file } = buildMatch3Envelope();
    const env = (payload: unknown) => wrapEnsoReplay({ meta: { ...file.meta }, clock: { ...file.clock }, seed: file.seed, payload });
    const metaMismatch = env({ ...file, meta: { ...file.meta, providerId: 'sleet-match3-x' } });
    expectFail(await replayEnsoProtocolReplay(metaMismatch, match3.createMatch3Provider(match3.getLevel(3, 20261231), match3.getLevel(3, 20261231).seed), { computeChecksum: checksum }), 'corrupt');
    const seedMismatch = env({ ...file, seed: file.seed + 1 });
    expectFail(await replayEnsoProtocolReplay(seedMismatch, match3.createMatch3Provider(match3.getLevel(3, 20261231), match3.getLevel(3, 20261231).seed), { computeChecksum: checksum }), 'corrupt');
  });

  it('W-296 终局 outcome 被篡改为相反值（重签信封）→ checksum-mismatch', async () => {
    const { file } = buildMatch3Envelope();
    expect(file.checks.outcome).toBe('won');
    const tampered = {
      ...file,
      checks: { ...file.checks, outcome: 'lost' as const },
    };
    const envelope = wrapEnsoReplay({ meta: { ...file.meta }, clock: { ...file.clock }, seed: file.seed, payload: tampered });
    const level = match3.getLevel(3, 20261231);
    const outcome = await replayEnsoProtocolReplay(envelope, match3.createMatch3Provider(level, level.seed), { computeChecksum: checksum });
    expectFail(outcome, 'checksum-mismatch');
    if (!outcome.ok) expect(outcome.detail).toContain('outcome');
  });

  it('enso-logical 带 finalFrame：相等接受、不等 corrupt', async () => {
    const { file } = buildMatch3Envelope();
    const make = (finalFrame: number) => wrapEnsoReplay({
      meta: { ...file.meta },
      clock: { ...file.clock },
      seed: file.seed,
      payload: { ...file, checks: { ...file.checks, finalFrame } },
    });
    const level = match3.getLevel(3, 20261231);
    expect((await replayEnsoProtocolReplay(make(file.checks.finalFrame!), match3.createMatch3Provider(level, level.seed), { computeChecksum: checksum })).ok).toBe(true);
    expectFail(
      await replayEnsoProtocolReplay(make(file.checks.finalFrame! + 1), match3.createMatch3Provider(level, level.seed), { computeChecksum: checksum }),
      'corrupt',
    );
  });

  it('accepted-mismatch：仅篡改最后一条 ActionRecord.frame（其余合法、重签外层）→ 决策前 frame 比对命中', async () => {
    const { file } = buildMatch3Envelope();
    const lastIndex = file.actions.length - 1;
    const tamperedActions = file.actions.map((record, index) => (
      index === lastIndex ? { ...record, frame: record.frame + 1 } : record
    ));
    const tamperedFile: match3.Match3ReplayFile = { ...file, actions: tamperedActions };
    const envelope = wrapEnsoReplay({
      meta: { ...file.meta },
      clock: { ...file.clock },
      seed: file.seed,
      payload: tamperedFile,
    });
    const level = match3.getLevel(3, 20261231);
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const outcome = await replayEnsoProtocolReplay(
      envelope,
      match3.createMatch3Provider(level, level.seed),
      { computeChecksum: checksum },
    );
    expectFail(outcome, 'accepted-mismatch');
    if (!outcome.ok) {
      expect(outcome.failedIndex).toBe(lastIndex);
      expect(outcome.detail).toContain('frame');
    }
  });
});

describe('W-301 协议重演 · §六.1④ 7 个失败 reason 各 ≥2 例（含顺序优先级）', () => {
  const session = runMixedSession([
    { pump: 0, act: MOVE(2) },
    { pump: 0, act: { kind: 'teleport' } },
    { pump: 1, act: MOVE(1) },
    { pump: 2 },
  ]);
  const good = wrapMixed(session);
  const rewrap = (payload: unknown, meta = MIXED_META, clock: EnsoReplay['clock'] = { ...MIXED_CLOCK }) =>
    wrapEnsoReplay({ meta: { ...meta }, clock: { ...clock }, seed: session.seed, payload });

  it('corrupt ×2：信封形状坏 / payload 未知键', async () => {
    expectFail(await replayMixed({ not: 'an envelope' }), 'corrupt');
    const unknownKey = rewrap({ actions: session.records, checks: (good.payload as { checks: unknown }).checks, extra: 1 });
    expectFail(await replayMixed(unknownKey), 'corrupt');
  });

  it('format-unsupported ×2：版本 2 / 99；且与坏 payload 同时出现先报版本', async () => {
    const brokenPayload = { actions: 'nope', checks: {} };
    expectFail(await replayMixed(rewrap(session.records, { ...MIXED_META, replayFormatVersion: 2 }, MIXED_CLOCK)), 'format-unsupported');
    expectFail(await replayMixed(rewrap(brokenPayload, { ...MIXED_META, replayFormatVersion: 99 }, MIXED_CLOCK)), 'format-unsupported');
  });

  it('enso-version-unsupported ×2：0.9 / 2.0', async () => {
    expectFail(await replayMixed(rewrap(session.records, { ...MIXED_META, ensoVersion: '0.9' }, MIXED_CLOCK)), 'enso-version-unsupported');
    expectFail(await replayMixed(rewrap(session.records, { ...MIXED_META, ensoVersion: '2.0' }, MIXED_CLOCK)), 'enso-version-unsupported');
  });

  it('prng-algorithm-unknown ×2：白名单不含 / 白名单为空', async () => {
    const harness = makeMixedHarness();
    const run = (allowed: readonly string[]) => replayEnsoProtocolReplay(good, harness.provider, {
      advanceTicks: harness.advance,
      computeChecksum: checksum,
      allowedPrngAlgorithmVersions: allowed,
    });
    expectFail(await run(['other-v1']), 'prng-algorithm-unknown');
    expectFail(await run([]), 'prng-algorithm-unknown');
    expect((await run(['shared-mulberry32-lemitre-v2'])).ok).toBe(true);
  });

  it('provider-mismatch ×2：id 不符；且与坏 payload 同时出现先报 provider-mismatch', async () => {
    expectFail(await replayMixed(rewrap(session.records, { ...MIXED_META, providerId: 'other-game' }, MIXED_CLOCK)), 'provider-mismatch');
    expectFail(await replayMixed(rewrap({ junk: true }, { ...MIXED_META, providerId: 'other-game' }, MIXED_CLOCK)), 'provider-mismatch');
  });

  it('accepted-mismatch ×2：kind 不符 / 被拒 reason 被改', async () => {
    const flipped = session.records.map((record, index) => (index === 0
      ? { ...(record as Record<string, unknown>), kind: 'rejected', reason: 'not-playing' }
      : record));
    expectFail(await replayMixed(rewrap({ actions: flipped, checks: (good.payload as { checks: unknown }).checks })), 'accepted-mismatch');

    const rejectedIndex = session.records.findIndex((record) => (record as { kind: string }).kind === 'rejected');
    expect(rejectedIndex).toBeGreaterThanOrEqual(0);
    const reasonTampered = session.records.map((record, index) => (index === rejectedIndex
      ? { ...(record as Record<string, unknown>), reason: 'invalid-params' }
      : record));
    expectFail(await replayMixed(rewrap({ actions: reasonTampered, checks: (good.payload as { checks: unknown }).checks })), 'accepted-mismatch');
  });

  it('checksum-mismatch ×2：checksum 被改 / 动作参数被改导致终局不同', async () => {
    const checks = (good.payload as { checks: Record<string, unknown> }).checks;
    expectFail(await replayMixed(rewrap({ actions: session.records, checks: { ...checks, finalSnapshotChecksum: 'a'.repeat(64) } })), 'checksum-mismatch');
    const changedActions = session.records.map((record, index) => (index === 0
      ? { ...(record as Record<string, unknown>), action: MOVE(5) }
      : record));
    expectFail(await replayMixed(rewrap({ actions: changedActions, checks })), 'checksum-mismatch');
  });
});

describe('W-301 协议重演 · §六.1⑤ 篡改假不红防护（非等价轨迹对照）', () => {
  it('被篡改动作确能改变状态轨迹（对照断言），不是被等价吸收的假篡改', async () => {
    const plan = [{ pump: 0, act: MOVE(2) }, { pump: 1, act: MOVE(1) }, { pump: 2 }] as const;
    const original = runMixedSession(plan);
    const tampered = runMixedSession([{ pump: 0, act: MOVE(5) }, { pump: 1, act: MOVE(1) }, { pump: 2 }] as const);
    expect(bytes(tampered.finalSnapshot)).not.toBe(bytes(original.finalSnapshot));

    const checks = { finalSnapshotChecksum: checksum(original.finalSnapshot), actionCount: original.records.length, finalFrame: Number(original.finalSnapshot.frame) };
    const tamperedRecords = original.records.map((record, index) => (index === 0
      ? { ...(record as Record<string, unknown>), action: MOVE(5) }
      : record));
    const envelope = wrapEnsoReplay({
      meta: { ...MIXED_META }, clock: { ...MIXED_CLOCK }, seed: original.seed,
      payload: { actions: tamperedRecords, checks },
    });
    expectFail(await replayMixed(envelope), 'checksum-mismatch');
  });
});

describe('W-301 协议重演 · §六.1⑥ 两次独立重演深等造红', () => {
  it('reset 计数进入快照：第一遍 checksum 匹配、第二遍状态漂移 → checksum-mismatch（非确定性）', async () => {
    const harness = makeMixedHarness({ resetCounter: true });
    harness.provider.reset({ seed: 4 });
    harness.advance(0);
    const before = harness.provider.snapshot();
    expect(harness.provider.act(MOVE(3)).ok).toBe(true);
    const records = [{ frame: Number(before.frame), sourceId: 'policy', action: MOVE(3), kind: 'accepted' as const }];
    harness.advance(3);
    const finalSnapshot = harness.provider.snapshot();
    expect((finalSnapshot.state as { resetCount: number }).resetCount).toBe(1);

    const envelope = wrapEnsoReplay({
      meta: { ...MIXED_META }, clock: { ...MIXED_CLOCK }, seed: 4,
      payload: {
        actions: records,
        checks: { finalSnapshotChecksum: checksum(finalSnapshot), actionCount: records.length, finalFrame: Number(finalSnapshot.frame) },
      },
    });
    const replayHarness = makeMixedHarness({ resetCounter: true });
    const outcome = await replayEnsoProtocolReplay(envelope, replayHarness.provider, {
      advanceTicks: replayHarness.advance,
      computeChecksum: checksum,
    });
    expectFail(outcome, 'checksum-mismatch');
    if (!outcome.ok) expect(outcome.detail).toContain('两次');
  });
});

describe('W-301 协议重演 · §六.1⑦ decisionLog 旁证与边界', () => {
  it('decisionLog 存在不阻断重演；省略复算时 warnings 为空', async () => {
    const session = runMixedSession([{ pump: 0, act: MOVE(2) }, { pump: 1 }]);
    const envelope = wrapMixed(session, { payloadExtra: { decisionLog: [{ frame: 0, snapshotChecksum: 'b'.repeat(64), actionIndexes: [0] }] } });
    const outcome = await replayMixed(envelope);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.warnings).toEqual([]);
  });

  it('信封完整性被篡改 → corrupt（不向外抛裸异常）', async () => {
    const session = runMixedSession([{ pump: 0, act: MOVE(2) }, { pump: 1 }]);
    const envelope = wrapMixed(session);
    const tampered = { ...envelope, payload: { ...(envelope.payload as Record<string, unknown>), extra: 1 } };
    const outcome = await replayMixed(tampered);
    expectFail(outcome, 'corrupt');
    if (!outcome.ok) expect(outcome.detail).toContain('信封装载');
  });
});
