/**
 * ENSO 协议快照分支 · 浏览器安全通用协议回放重演器（W-309 / K-51）。
 *
 * 与 `@mildwinter/playtest` 的 Node 重演器并列：本模块零 `node:*`、零第三方依赖，
 * 默认 checksum 复用 `@mildwinter/shared/sha256` 的纯 TS `sha256Hex`，可进浏览器依赖图。
 *
 * 失败语义只使用 06 §六既有 7 个 reason；结构化首分歧统一标注
 * 「无法复现／首分歧（生产者运行时版本未记录）」——协议信封没有运行时版本，
 * 不得据此宣称「跨版本不兼容」。
 */

import { stableStringify } from '@mildwinter/shared/canonicalize';
import { sha256Hex } from '@mildwinter/shared/sha256';

import { unwrapEnsoReplay, validateEnsoReplay, type EnsoReplayClock, type EnsoReplayMeta } from './replay.js';
import {
  validateEnsoProtocolReplayPayload,
  type EnsoProtocolReplayChecks,
  type EnsoProtocolReplayPayload,
} from './replay-payload.js';
import type { EnsoProvider, EnsoSnapshot } from './types.js';

/** 首分歧诊断统一命名；不得改写为「跨版本不兼容」。 */
export const ENSO_PROTOCOL_REPLAY_DIAGNOSIS = '无法复现／首分歧（生产者运行时版本未记录）' as const;

/** 重演选项（浏览器安全；不新增 Provider 第六方法）。 */
export interface EnsoProtocolReplayOptions {
  /**
   * 终局 checksum；默认 `sha256Hex(stableStringify(snapshot))`（K-50 纯 TS 同构实现）。
   * 调用方仍可注入等价校验函数。
   */
  readonly computeChecksum?: (snapshot: EnsoSnapshot) => string | Promise<string>;
  /** `runtime-tick` 泵推进：每次推进 count 个宿主 tick 后 Provider 快照 frame 同步推进 count。 */
  readonly advanceTicks?: (count: number) => void | Promise<void>;
  /** 非 reset 开局 `initialSnapshot` 的非协议恢复钩子（宿主/夹具实现）。 */
  readonly restoreSnapshot?: (snapshot: EnsoSnapshot) => void | Promise<void>;
  /** 提供则按白名单校验信封 `prngAlgorithmVersion`；未提供只校验其为非空字符串。 */
  readonly allowedPrngAlgorithmVersions?: readonly string[];
  /** 两次重演合计单次上限；默认 1,000,000 tick（防止畸形回放无限推进）。 */
  readonly maxTicks?: number;
  /**
   * 起点真实性策略：
   * - `restore`（默认）：先 reset(seed) 建基准；initialSnapshot 与基准 stableStringify 相等则直接采用
   *   （即便没有 restoreSnapshot 钩子）；不等则必须有 restoreSnapshot，并在恢复后复核与 initialSnapshot 深等。
   * - `seed-baseline`：initialSnapshot 必须等于 reset(seed) 基准，否则拒收（拒绝伪造/非开局起点）。
   */
  readonly initialSnapshotPolicy?: 'restore' | 'seed-baseline';
}

/** 只使用 06 §六既有失败码，不新增协议 reason。 */
export type EnsoProtocolReplayFailureReason =
  | 'corrupt'
  | 'format-unsupported'
  | 'enso-version-unsupported'
  | 'prng-algorithm-unknown'
  | 'provider-mismatch'
  | 'accepted-mismatch'
  | 'checksum-mismatch';

/** 首分歧所在阶段。 */
export type EnsoProtocolReplayFailureStage =
  | 'options'
  | 'envelope'
  | 'version'
  | 'clock'
  | 'payload'
  | 'initial-state'
  | 'frame-order'
  | 'advance'
  | 'act'
  | 'final-frame'
  | 'checksum'
  | 'repeat-replay';

/** 结构化首分歧；未涉及字段不写入。 */
export interface EnsoProtocolReplayDivergence {
  readonly stage: EnsoProtocolReplayFailureStage;
  readonly actionIndex?: number;
  readonly frame?: number;
  readonly expectedFrame?: number;
  readonly actualFrame?: number;
  readonly expectedKind?: string;
  readonly actualKind?: string;
  readonly expectedReason?: string;
  readonly actualReason?: string;
  readonly expectedChecksum?: string;
  readonly actualChecksum?: string;
}

/** 重演结果：成功带终态；失败带结构化首分歧。 */
export type EnsoProtocolReplayOutcome =
  | {
      readonly ok: true;
      readonly finalSnapshot: EnsoSnapshot;
      readonly finalChecksum: string;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: EnsoProtocolReplayFailureReason;
      readonly detail: string;
      readonly failedIndex?: number;
      readonly diagnosis: typeof ENSO_PROTOCOL_REPLAY_DIAGNOSIS;
      readonly divergence: EnsoProtocolReplayDivergence;
    };

const DEFAULT_MAX_TICKS = 1_000_000;

function fail(
  reason: EnsoProtocolReplayFailureReason,
  detail: string,
  divergence: EnsoProtocolReplayDivergence,
): PassFailure {
  return {
    ok: false,
    reason,
    detail,
    ...(divergence.actionIndex === undefined ? {} : { failedIndex: divergence.actionIndex }),
    diagnosis: ENSO_PROTOCOL_REPLAY_DIAGNOSIS,
    divergence,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeClock(raw: unknown): { ok: true; clock: EnsoReplayClock } | { ok: false; detail: string } {
  if (!isPlainObject(raw)) return { ok: false, detail: `clock 应为普通对象，收到 ${raw === null ? 'null' : typeof raw}` };
  const model = raw['model'];
  if (model !== 'runtime-tick' && model !== 'enso-logical') {
    return { ok: false, detail: `clock.model 应为 'runtime-tick' | 'enso-logical'，收到 ${String(model)}` };
  }
  const mappingRaw = raw['mapping'];
  let mapping: { readonly kind: 'identical' };
  if (mappingRaw === undefined && model === 'runtime-tick') {
    mapping = { kind: 'identical' };
  } else if (isPlainObject(mappingRaw) && mappingRaw['kind'] === 'identical') {
    mapping = { kind: 'identical' };
  } else {
    const kind = isPlainObject(mappingRaw) ? mappingRaw['kind'] : mappingRaw;
    return { ok: false, detail: `clock.mapping.kind 应为 'identical'，收到 ${String(kind)}` };
  }
  const tickRate = raw['tickRate'];
  if (model === 'runtime-tick') {
    if (typeof tickRate !== 'number' || !Number.isFinite(tickRate) || tickRate <= 0) {
      return { ok: false, detail: `clock.model='runtime-tick' 时 tickRate 须为正有限数，收到 ${String(tickRate)}` };
    }
    return { ok: true, clock: { model, tickRate, mapping } };
  }
  return { ok: true, clock: typeof tickRate === 'number' ? { model, tickRate, mapping } : { model, mapping } };
}

/** 默认终局 checksum：K-50 纯 TS SHA-256，不触 `node:crypto`。 */
const defaultEnsoProtocolChecksum = (snapshot: EnsoSnapshot): string => sha256Hex(stableStringify(snapshot));

type PassSuccess = { readonly ok: true; readonly finalSnapshot: EnsoSnapshot };
type PassFailure = Extract<EnsoProtocolReplayOutcome, { readonly ok: false }>;

/**
 * 第 4–6 步主体：起点建立 → 逐条重演（含中途比对、先推进后核对）→ 停泵锚。
 * 第一遍与第二遍共用本函数，保证两次流程一致。
 */
async function executePass(
  payload: EnsoProtocolReplayPayload,
  provider: EnsoProvider,
  options: EnsoProtocolReplayOptions,
  seed: number,
  clock: EnsoReplayClock,
  checks: EnsoProtocolReplayChecks,
  maxTicks: number,
  initialSnapshotPolicy: 'restore' | 'seed-baseline',
): Promise<PassSuccess | PassFailure> {
  const actions = payload.actions;
  const hasInitialSnapshot = hasOwn(payload as unknown as Record<string, unknown>, 'initialSnapshot');
  let startFrame: number;

  // ── 第 4 步：reset(seed) 起点基准 + 起点真实性 ─────────────────
  try {
    provider.reset({ seed });
  } catch (error) {
    return fail('corrupt', `provider.reset({ seed }) 抛错：${String(error)}`, { stage: 'initial-state' });
  }
  const baseline = provider.snapshot();
  const baselineText = stableStringify(baseline);

  if (hasInitialSnapshot) {
    const initialSnapshot = payload.initialSnapshot;
    const initialText = initialSnapshot === undefined ? undefined : stableStringify(initialSnapshot);
    const matchesBaseline = initialText !== undefined && initialText === baselineText;
    if (matchesBaseline) {
      startFrame = Number(baseline.frame);
    } else if (initialSnapshotPolicy === 'seed-baseline') {
      return fail(
        'corrupt',
        `initialSnapshot 与 reset(seed) 开局基准不一致（seed-baseline 策略拒绝：记录 frame=${String(initialSnapshot?.frame)}，基准 frame=${String(baseline.frame)}）`,
        {
          stage: 'initial-state',
          frame: Number(initialSnapshot?.frame),
          expectedFrame: Number(initialSnapshot?.frame),
          actualFrame: Number(baseline.frame),
        },
      );
    } else {
      if (options.restoreSnapshot === undefined) {
        return fail(
          'corrupt',
          '携带非 reset 开局 initialSnapshot 但未提供 options.restoreSnapshot 起点恢复钩子',
          { stage: 'initial-state', frame: Number(initialSnapshot?.frame) },
        );
      }
      try {
        await options.restoreSnapshot(initialSnapshot as EnsoSnapshot);
      } catch (error) {
        return fail('corrupt', `restoreSnapshot 抛错：${String(error)}`, {
          stage: 'initial-state',
          frame: Number(initialSnapshot?.frame),
        });
      }
      if (stableStringify(provider.snapshot()) !== initialText) {
        return fail(
          'corrupt',
          'restoreSnapshot 后 provider.snapshot() 与 initialSnapshot 不一致',
          { stage: 'initial-state', frame: Number(initialSnapshot?.frame) },
        );
      }
      startFrame = Number(provider.snapshot().frame);
    }
  } else {
    startFrame = Number(baseline.frame);
  }

  if (!isNonNegativeSafeInteger(startFrame)) {
    return fail('corrupt', `起点 frame 须为非负安全整数，收到 ${String(startFrame)}`, {
      stage: 'initial-state',
      frame: startFrame,
    });
  }
  if (actions.length > 0 && Number(actions[0]!.frame) < startFrame) {
    return fail(
      'corrupt',
      `首条动作 frame=${Number(actions[0]!.frame)} 早于起点 frame=${startFrame}`,
      {
        stage: 'frame-order',
        actionIndex: 0,
        frame: Number(actions[0]!.frame),
        expectedFrame: startFrame,
        actualFrame: Number(actions[0]!.frame),
      },
    );
  }
  for (let i = 1; i < actions.length; i += 1) {
    if (Number(actions[i]!.frame) < Number(actions[i - 1]!.frame)) {
      return fail(
        'corrupt',
        `actions[${i}].frame=${Number(actions[i]!.frame)} 小于前一条 ${Number(actions[i - 1]!.frame)}（非单调递减）`,
        {
          stage: 'frame-order',
          actionIndex: i,
          frame: Number(actions[i]!.frame),
          expectedFrame: Number(actions[i - 1]!.frame),
          actualFrame: Number(actions[i]!.frame),
        },
      );
    }
  }

  let ticksUsed = 0;
  const pumpTo = async (target: number, actionIndex?: number): Promise<PassFailure | null> => {
    const before = provider.snapshot();
    const from = Number(before.frame);
    if (target < from) {
      return fail(
        'corrupt',
        `推进目标 frame=${target} 早于当前帧 ${from}（帧号不可回溯）`,
        {
          stage: 'advance',
          ...(actionIndex === undefined ? {} : { actionIndex }),
          frame: target,
          expectedFrame: target,
          actualFrame: from,
        },
      );
    }
    const delta = target - from;
    if (delta === 0) return null;
    if (before.status.phase === 'won' || before.status.phase === 'lost') {
      return fail(
        'corrupt',
        `终局冻结：当前 phase=${before.status.phase}，禁止再推进 ${delta} tick（目标 frame=${target}）`,
        {
          stage: 'advance',
          ...(actionIndex === undefined ? {} : { actionIndex }),
          frame: target,
          expectedFrame: target,
          actualFrame: from,
        },
      );
    }
    if (ticksUsed + delta > maxTicks) {
      return fail(
        'corrupt',
        `超过 maxTicks 上限：本次需累计 ${ticksUsed + delta} tick，上限 ${maxTicks}`,
        {
          stage: 'advance',
          ...(actionIndex === undefined ? {} : { actionIndex }),
          frame: target,
          expectedFrame: target,
          actualFrame: from,
        },
      );
    }
    if (options.advanceTicks === undefined) {
      return fail(
        'corrupt',
        `runtime-tick 需推进 ${delta} tick 但未提供 options.advanceTicks`,
        {
          stage: 'advance',
          ...(actionIndex === undefined ? {} : { actionIndex }),
          frame: target,
          expectedFrame: target,
          actualFrame: from,
        },
      );
    }
    try {
      await options.advanceTicks(delta);
    } catch (error) {
      return fail('corrupt', `advanceTicks(${delta}) 抛错：${String(error)}`, {
        stage: 'advance',
        ...(actionIndex === undefined ? {} : { actionIndex }),
        frame: target,
        expectedFrame: target,
        actualFrame: from,
      });
    }
    ticksUsed += delta;
    const after = Number(provider.snapshot().frame);
    if (after !== target) {
      return fail(
        'corrupt',
        `advanceTicks(${delta}) 后 Provider frame=${after}，未到达目标 frame=${target}（可能已终局冻结或泵失步）`,
        {
          stage: 'advance',
          ...(actionIndex === undefined ? {} : { actionIndex }),
          frame: target,
          expectedFrame: target,
          actualFrame: after,
        },
      );
    }
    return null;
  };

  // ── 第 5 步：逐条重演；不替 Provider 预判相位，逐条真实调 act ──
  let currentFrame = Number(provider.snapshot().frame);
  for (let i = 0; i < actions.length; i += 1) {
    const record = actions[i]!;
    if (clock.model === 'runtime-tick') {
      const pumpFailure = await pumpTo(Number(record.frame), i);
      if (pumpFailure !== null) return pumpFailure;
      currentFrame = Number(provider.snapshot().frame);
    }

    const before = provider.snapshot();
    const actualBeforeFrame = Number(before.frame);
    if (actualBeforeFrame !== Number(record.frame)) {
      return fail(
        'accepted-mismatch',
        `actions[${i}] 决策前实际 frame=${actualBeforeFrame} 与记录 frame=${Number(record.frame)} 不符`,
        {
          stage: 'act',
          actionIndex: i,
          frame: Number(record.frame),
          expectedFrame: Number(record.frame),
          actualFrame: actualBeforeFrame,
          expectedKind: record.kind,
          ...(record.kind === 'rejected' ? { expectedReason: record.reason } : {}),
        },
      );
    }

    let result;
    try {
      result = provider.act(record.action);
    } catch (error) {
      return fail('corrupt', `provider.act 抛错（actions[${i}]）：${String(error)}`, {
        stage: 'act',
        actionIndex: i,
        frame: Number(record.frame),
        expectedKind: record.kind,
        ...(record.kind === 'rejected' ? { expectedReason: record.reason } : {}),
      });
    }
    const actualKind = result.ok === true ? 'accepted' : 'rejected';
    if (actualKind !== record.kind) {
      return fail(
        'accepted-mismatch',
        `actions[${i}] kind 期望 ${record.kind}，实际 ${actualKind}${result.ok === false ? `（reason=${String(result.rejected)}）` : ''}`,
        {
          stage: 'act',
          actionIndex: i,
          frame: Number(record.frame),
          expectedKind: record.kind,
          actualKind,
          ...(record.kind === 'rejected' ? { expectedReason: record.reason } : {}),
          ...(result.ok === false && typeof result.rejected === 'string' ? { actualReason: result.rejected } : {}),
        },
      );
    }
    if (record.kind === 'rejected' && result.ok === false && result.rejected !== record.reason) {
      return fail(
        'accepted-mismatch',
        `actions[${i}] reason 期望 ${record.reason}，实际 ${String(result.rejected)}`,
        {
          stage: 'act',
          actionIndex: i,
          frame: Number(record.frame),
          expectedKind: 'rejected',
          actualKind: 'rejected',
          expectedReason: record.reason,
          ...(typeof result.rejected === 'string' ? { actualReason: result.rejected } : {}),
        },
      );
    }
    currentFrame = Number(provider.snapshot().frame);
  }

  // ── 第 6 步（前半）：finalFrame 停泵锚补齐 ─────────────────────
  if (clock.model === 'runtime-tick') {
    const endFrame = checks.finalFrame as number;
    if (endFrame < currentFrame) {
      return fail('corrupt', `finalFrame=${endFrame} 早于末动作后实际帧 ${currentFrame}`, {
        stage: 'final-frame',
        frame: endFrame,
        expectedFrame: endFrame,
        actualFrame: currentFrame,
      });
    }
    if (endFrame > currentFrame) {
      const pumpFailure = await pumpTo(endFrame);
      if (pumpFailure !== null) return pumpFailure;
    }
  } else if (checks.finalFrame !== undefined) {
    const finalFrame = Number(provider.snapshot().frame);
    if (Number(checks.finalFrame) !== finalFrame) {
      return fail(
        'corrupt',
        `enso-logical 下 checks.finalFrame=${Number(checks.finalFrame)} 与终局 frame=${finalFrame} 不等`,
        {
          stage: 'final-frame',
          frame: Number(checks.finalFrame),
          expectedFrame: Number(checks.finalFrame),
          actualFrame: finalFrame,
        },
      );
    }
  }

  return { ok: true, finalSnapshot: provider.snapshot() };
}

/**
 * 浏览器安全协议回放重演：七步固定顺序与 `@mildwinter/playtest` Node 版同口径。
 *
 * 成功仍做两次独立重演并深等终局快照；失败返回 06 §六既有 reason + 结构化首分歧
 * `divergence`（含失败阶段、动作索引、帧号、期望/实际 kind/reason、终局 checksum 差异）。
 * 不预判 Provider 相位；逐条真实调用 `provider.act` 并核对返回值。
 */
export async function replayEnsoProtocolReplay(
  envelope: unknown,
  provider: EnsoProvider,
  options: EnsoProtocolReplayOptions = {},
): Promise<EnsoProtocolReplayOutcome> {
  // ── 第 1 步：信封装载 + 完整性 ───────────────────────────────
  let meta: EnsoReplayMeta;
  let clockRaw: unknown;
  let seed: unknown;
  let payloadRaw: unknown;
  try {
    validateEnsoReplay(envelope);
    const unwrapped = unwrapEnsoReplay(envelope);
    meta = unwrapped.meta;
    clockRaw = unwrapped.clock;
    seed = unwrapped.seed;
    payloadRaw = unwrapped.payload;
  } catch (error) {
    return fail('corrupt', `信封装载/完整性校验失败：${String(error)}`, { stage: 'envelope' });
  }

  // ── 第 2 步：版本与身份闸（先于跑状态）─────────────────────────
  if (meta.replayFormatVersion !== 1) {
    return fail(
      'format-unsupported',
      `meta.replayFormatVersion=${String(meta.replayFormatVersion)} 不被本实现支持（只支持 1）`,
      { stage: 'version' },
    );
  }
  let descriptor: { ok: true; id: string; ensoVersion: string } | { ok: false; detail: string };
  try {
    const described = provider.describe();
    descriptor = { ok: true, id: described.id, ensoVersion: described.ensoVersion };
  } catch (error) {
    descriptor = { ok: false, detail: `provider.describe() 抛错：${String(error)}` };
  }
  if (!descriptor.ok) return fail('corrupt', descriptor.detail, { stage: 'version' });
  if (meta.ensoVersion !== descriptor.ensoVersion) {
    return fail(
      'enso-version-unsupported',
      `meta.ensoVersion=${String(meta.ensoVersion)} 与 Provider 的 ${descriptor.ensoVersion} 不兼容`,
      { stage: 'version' },
    );
  }
  if (
    (options.allowedPrngAlgorithmVersions !== undefined
      && !options.allowedPrngAlgorithmVersions.includes(meta.prngAlgorithmVersion))
    || typeof meta.prngAlgorithmVersion !== 'string'
    || meta.prngAlgorithmVersion.length === 0
  ) {
    return fail(
      'prng-algorithm-unknown',
      `meta.prngAlgorithmVersion=${String(meta.prngAlgorithmVersion)} 不在允许集合或为空`,
      { stage: 'version' },
    );
  }
  if (meta.providerId !== descriptor.id) {
    return fail(
      'provider-mismatch',
      `meta.providerId=${String(meta.providerId)} 与 Provider id=${descriptor.id} 不符`,
      { stage: 'version' },
    );
  }

  // ── 第 3 步：clock / seed / payload 结构闸 ────────────────────
  const normalizedClock = normalizeClock(clockRaw);
  if (!normalizedClock.ok) return fail('corrupt', `clock 校验失败：${normalizedClock.detail}`, { stage: 'clock' });
  const clock = normalizedClock.clock;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    return fail('corrupt', `信封 seed 须为有限 number，收到 ${String(seed)}`, { stage: 'initial-state' });
  }
  const validation = validateEnsoProtocolReplayPayload(payloadRaw);
  if (!validation.ok) return fail('corrupt', `payload 校验失败：${validation.detail}`, { stage: 'payload' });
  const payload = validation.payload;
  if (clock.model === 'runtime-tick' && payload.checks.finalFrame === undefined) {
    return fail('corrupt', "clock.model='runtime-tick' 但 payload.checks 缺 finalFrame（停泵锚）", { stage: 'payload' });
  }

  // 选项校验（调用方错误按 corrupt / options 阶段返回，不抛裸异常）。
  const maxTicks = options.maxTicks ?? DEFAULT_MAX_TICKS;
  if (!isNonNegativeSafeInteger(maxTicks)) {
    return fail('corrupt', `options.maxTicks 须为非负安全整数，收到 ${String(options.maxTicks)}`, { stage: 'options' });
  }
  const initialSnapshotPolicy = options.initialSnapshotPolicy ?? 'restore';
  if (initialSnapshotPolicy !== 'restore' && initialSnapshotPolicy !== 'seed-baseline') {
    return fail('corrupt', `options.initialSnapshotPolicy 非法：${String(options.initialSnapshotPolicy)}`, { stage: 'options' });
  }
  const computeChecksum = options.computeChecksum ?? defaultEnsoProtocolChecksum;

  // ── 第 4–6 步（第一遍）──────────────────────────────────────
  let first: PassSuccess | PassFailure;
  try {
    first = await executePass(payload, provider, options, seed, clock, payload.checks, maxTicks, initialSnapshotPolicy);
  } catch (error) {
    return fail('corrupt', `重演过程抛错：${String(error)}`, { stage: 'initial-state' });
  }
  if (!first.ok) return first;

  let finalChecksum: string;
  try {
    finalChecksum = await computeChecksum(first.finalSnapshot);
  } catch (error) {
    return fail('checksum-mismatch', `computeChecksum 抛错：${String(error)}`, {
      stage: 'checksum',
      actualChecksum: String(error),
    });
  }
  if (finalChecksum !== payload.checks.finalSnapshotChecksum) {
    return fail(
      'checksum-mismatch',
      `终局 checksum 不符：期望 ${payload.checks.finalSnapshotChecksum}，实际 ${finalChecksum}`,
      {
        stage: 'checksum',
        expectedChecksum: payload.checks.finalSnapshotChecksum,
        actualChecksum: finalChecksum,
      },
    );
  }

  // ── 第 6 步后：两次独立重演深等（非确定性防护）──────────────
  let second: PassSuccess | PassFailure;
  try {
    second = await executePass(payload, provider, options, seed, clock, payload.checks, maxTicks, initialSnapshotPolicy);
  } catch (error) {
    return fail('checksum-mismatch', `两次独立重演：第二遍抛错（非确定性）：${String(error)}`, {
      stage: 'repeat-replay',
    });
  }
  if (!second.ok) {
    return fail(
      'checksum-mismatch',
      `两次独立重演：第二遍失败（${second.reason}）：${second.detail}`,
      { ...second.divergence, stage: 'repeat-replay' },
    );
  }
  if (stableStringify(first.finalSnapshot) !== stableStringify(second.finalSnapshot)) {
    return fail('checksum-mismatch', '两次独立重演终局快照深等不符（非确定性）', {
      stage: 'repeat-replay',
      expectedChecksum: payload.checks.finalSnapshotChecksum,
    });
  }

  return { ok: true, finalSnapshot: first.finalSnapshot, finalChecksum, warnings: [] };
}
