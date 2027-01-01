/**
 * W-296 · `06` 纯协议回放回归：完整 ReplayFile、录制/重演双校验、4 形篡改、K-41 反例。
 * 终局 checksum 在测试侧用 `node:crypto` 计算并注入，包 `src/**` 零 `node:crypto`。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { stableStringify, ReplayIntegrityMismatchError } from '@mildwinter/shared/canonicalize';
import { validateEnsoReplay, wrapEnsoReplay } from '@mildwinter/enso';
import {
  applyAction, assertMatch3ReplayFile, computeHint, createInitialState, createMatch3Provider, getLevel,
  recordMatch3Replay, replayMatch3, stableStringifyReplayFile, unwrapMatch3Replay, validateMatch3Replay,
  wrapMatch3Replay, type Match3ReplayFile,
} from '../src/index.js';

const checksum = (snapshot: ReturnType<ReturnType<typeof createMatch3Provider>['snapshot']>): string =>
  createHash('sha256').update(stableStringify(snapshot)).digest('hex');

const LEVEL = getLevel(3, 20261231);

/** 构造一段含 accepted + rejected 的真实计划动作序列（含终局后计划动作，K-41）。 */
function buildPlan(): readonly { kind: string; params?: Record<string, unknown> }[] {
  const greedy: { kind: string; params?: Record<string, unknown> }[] = [];
  let state = createInitialState(LEVEL);
  let guard = 0;
  while (state.phase === 'playing' && guard < 40) {
    guard += 1;
    const hint = computeHint(state);
    if (hint === null) break;
    greedy.push(hint);
    const result = applyAction(state, hint);
    if (!result.ok) break;
    state = result.state;
  }
  if (state.phase === 'playing') throw new Error('fixture: 贪心未达终局');
  // 在真实贪心序列中插入两个被拒动作（unknown-kind / invalid-params），不改变后续状态
  const plan = [...greedy.slice(0, 2),
    { kind: 'hint' },
    { kind: 'swap', params: { fromX: -1, fromY: 0, toX: 0, toY: 0 } },
    ...greedy.slice(2)];
  // 终局后计划动作（K-41：录制侧不收进流）
  plan.push({ kind: 'swap', params: { fromX: 0, fromY: 0, toX: 1, toY: 0 } });
  return plan;
}

function baselineFile(): Match3ReplayFile {
  const provider = createMatch3Provider(LEVEL, LEVEL.seed);
  return recordMatch3Replay(provider, LEVEL.seed, buildPlan(), checksum).file;
}

/** 篡改后重新包装信封（模拟「重算 integrity」攻击）。 */
function rewrap(file: Match3ReplayFile): ReturnType<typeof wrapMatch3Replay> {
  return wrapEnsoReplay({ meta: file.meta, clock: file.clock, seed: file.seed, payload: file });
}

describe('W-296 · 06 纯协议回放', () => {
  it('① 录制→信封→校验→解包→重演：终局 checksum + 快照深相等双校验', () => {
    const provider = createMatch3Provider(LEVEL, LEVEL.seed);
    const { file, finalSnapshot } = recordMatch3Replay(provider, LEVEL.seed, buildPlan(), checksum);
    expect(file.meta.providerId).toBe(provider.describe().id);
    expect(file.meta.prngAlgorithmVersion).toBe('shared-mulberry32-lemitre-v2');
    expect(file.clock).toEqual({ model: 'enso-logical', mapping: { kind: 'identical' } });
    expect('tickRate' in file.clock).toBe(false);
    expect('initialSnapshot' in file).toBe(false);
    expect('runtimeSnapshot' in file).toBe(false);
    expect(file.checks.actionCount).toBe(file.actions.length);
    expect(file.checks.finalSnapshotChecksum).toBe(checksum(finalSnapshot));
    expect(file.actions.some((a) => a.kind === 'accepted')).toBe(true);
    expect(file.actions.some((a) => a.kind === 'rejected')).toBe(true);

    const envelope = wrapMatch3Replay(file);
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const unpacked = unwrapMatch3Replay(envelope);
    expect(stableStringify(unpacked)).toBe(stableStringify(file));
    expect(validateMatch3Replay(envelope)).toEqual(file);

    // 重演自证：kind/reason/终局 checksum + stableStringify 快照深等
    const fresh = createMatch3Provider(LEVEL, LEVEL.seed);
    const verification = replayMatch3(unpacked, fresh, checksum);
    expect(verification.ok).toBe(true);
    expect(verification.finalChecksum).toBe(file.checks.finalSnapshotChecksum);
    expect(stableStringify(verification.finalSnapshot)).toBe(stableStringify(finalSnapshot));
  });

  it('② ActionRecord 字段口径与 K-41：frame 决策前、无 accepted 布尔、终局后计划动作不入流', () => {
    const file = baselineFile();
    const provider = createMatch3Provider(LEVEL, LEVEL.seed);
    provider.reset({ seed: LEVEL.seed });
    for (const rec of file.actions) {
      expect(rec.frame).toBe(provider.snapshot().frame); // 决策前帧
      expect(rec.sourceId).toBe('policy');
      expect('accepted' in rec).toBe(false);
      if (rec.kind === 'rejected') expect(rec.reason).toBeTruthy();
      const result = provider.act(rec.action);
      expect(result.ok ? 'accepted' : 'rejected').toBe(rec.kind);
      if (!result.ok) expect(result.rejected).toBe(rec.reason);
    }
    expect(provider.snapshot().status.phase).not.toBe('playing'); // 已终局
    expect(file.actions.length).toBeLessThan(buildPlan().length); // 终局后计划动作未入流
  });

  it('③ 篡改 ≥4 形各自被信封或重演抓住', () => {
    const file = baselineFile();
    const envelope = wrapMatch3Replay(file);

    // 形 1：信封 payload 改动作参数、不重算 integrity → 信封 mismatch
    const idx = file.actions.findIndex((a) => a.kind === 'accepted');
    const payload1: Match3ReplayFile = {
      ...file,
      actions: file.actions.map((rec, i) => i === idx
        ? { ...rec, action: { kind: 'swap', params: { fromX: 99, fromY: 99, toX: 0, toY: 0 } } }
        : rec),
    };
    const tamper1 = { ...envelope, payload: payload1 };
    expect(() => validateMatch3Replay(tamper1)).toThrow(ReplayIntegrityMismatchError);

    // 形 2：重算信封后改合法动作参数 → 重演 kind/reason 与终局 checksum 不一致
    const tamper2: Match3ReplayFile = {
      ...file,
      actions: file.actions.map((rec, i) => i === idx
        ? { ...rec, action: { kind: 'swap', params: { fromX: 0, fromY: 0, toX: 1, toY: 0 } } }
        : rec),
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(tamper2)), createMatch3Provider(LEVEL, LEVEL.seed), checksum)).toThrow();

    // 形 3：重算信封后改终局 checksum → 重演 checksum 不一致
    const tamper3: Match3ReplayFile = {
      ...file,
      checks: { ...file.checks, finalSnapshotChecksum: '0'.repeat(64) },
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(tamper3)), createMatch3Provider(LEVEL, LEVEL.seed), checksum)).toThrow(/checksum/);

    // 形 4：重算信封后改 seed / actionCount → 字段校验或重演抓住
    const tamper4a: Match3ReplayFile = { ...file, seed: file.seed + 1 };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(tamper4a)), createMatch3Provider(LEVEL, LEVEL.seed), checksum)).toThrow();
    const tamper4b: Match3ReplayFile = {
      ...file,
      checks: { ...file.checks, actionCount: file.actions.length + 1 },
    };
    expect(() => validateMatch3Replay(rewrap(tamper4b))).toThrow(/actionCount/);

    // 形 5：重算信封后改被拒动作 reason → 重演 reason 比对抓住
    const rejIdx = file.actions.findIndex((a) => a.kind === 'rejected');
    expect(rejIdx).toBeGreaterThanOrEqual(0);
    const tamper5: Match3ReplayFile = {
      ...file,
      actions: file.actions.map((rec, i) => i === rejIdx ? { ...rec, reason: rec.reason === 'hint-x' ? 'unknown-kind' : 'hint-x' } : rec),
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(tamper5)), createMatch3Provider(LEVEL, LEVEL.seed), checksum))
      .toThrow(/reason/);
  });

  it('④ K-41 反例：篡改加入终局后动作的文件被重演拒绝；同 seed 双跑逐字节、跨 seed 不同', () => {
    const file = baselineFile();
    const afterTerminal: Match3ReplayFile = {
      ...file,
      actions: [...file.actions, {
        frame: file.checks.finalFrame ?? 0,
        sourceId: 'policy',
        action: { kind: 'swap', params: { fromX: 0, fromY: 0, toX: 1, toY: 0 } },
        kind: 'accepted',
      }],
      checks: { ...file.checks, actionCount: file.actions.length + 1 },
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(afterTerminal)), createMatch3Provider(LEVEL, LEVEL.seed), checksum))
      .toThrow(/终局之后/);

    const providerA = createMatch3Provider(LEVEL, LEVEL.seed);
    const providerB = createMatch3Provider(LEVEL, LEVEL.seed);
    const providerC = createMatch3Provider(LEVEL, LEVEL.seed + 1);
    const a = recordMatch3Replay(providerA, LEVEL.seed, buildPlan(), checksum).file;
    const b = recordMatch3Replay(providerB, LEVEL.seed, buildPlan(), checksum).file;
    const c = recordMatch3Replay(providerC, LEVEL.seed + 1, buildPlan(), checksum).file;
    expect(stableStringifyReplayFile(a)).toBe(stableStringifyReplayFile(b));
    expect(stableStringifyReplayFile(a)).not.toBe(stableStringifyReplayFile(c));
  });

  it('⑤ S-1：首版只录 reset 开局，Match3RecordOptions 不再提供 initialSnapshot 死选项', () => {
    const provider = createMatch3Provider(LEVEL, LEVEL.seed);
    // @ts-expect-error S-1：initialSnapshot 已从 Match3RecordOptions 移除，首版仅支持开局起点
    expect(() => recordMatch3Replay(provider, LEVEL.seed, [], checksum, { initialSnapshot: {} })).not.toThrow();
    expect('initialSnapshot' in recordMatch3Replay(provider, LEVEL.seed, [], checksum).file).toBe(false);
  });

  it('⑥ S-2：checks.finalFrame/outcome 若提供，必须与重演终局一致', () => {
    const file = baselineFile();
    const badFrame: Match3ReplayFile = {
      ...file,
      checks: { ...file.checks, finalFrame: (file.checks.finalFrame ?? 0) + 1 },
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(badFrame)), createMatch3Provider(LEVEL, LEVEL.seed), checksum))
      .toThrow(/finalFrame/);
    const badOutcome: Match3ReplayFile = {
      ...file,
      checks: { ...file.checks, outcome: file.checks.outcome === 'won' ? 'lost' : 'won' },
    };
    expect(() => replayMatch3(validateMatch3Replay(rewrap(badOutcome)), createMatch3Provider(LEVEL, LEVEL.seed), checksum))
      .toThrow(/outcome/);
    expect(replayMatch3(file, createMatch3Provider(LEVEL, LEVEL.seed), checksum).ok).toBe(true);
  });
});
