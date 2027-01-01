/**
 * W-301 · K-41 落地单 C：`@mildwinter/playtest` 通用协议重演工具。
 *
 * 唯一权威边界与算法：小月 K-41 裁定书 `116a4cd` §五.2（API 定稿与七步固定顺序）、
 * §六.1 单 C、§六.2、§二 R-2～R-6 与 F-1。只依赖 `@mildwinter/enso` 公开面、
 * `@mildwinter/shared/canonicalize` 的 `stableStringify` 与 Node 内置 `node:crypto`
 * （playtest 是 Node 工具包，`record.ts` 已有先例；不进游戏运行时依赖）。
 *
 * 七步顺序即契约（防各实现顺序不同导致同错不同码）：
 *   1 信封装载 → 2 版本与身份闸 → 3 clock/payload normalizer 结构闸 →
 *   4 起点建立 → 5 逐条重演与中途比对 → 6 停泵锚补齐与终局双校验 → 7 decisionLog 审计旁证。
 *
 * 失败 reason 严格限定 7 个既有码；`format-unsupported` 只由外层 `meta.replayFormatVersion` 返回。
 */
import { createHash } from 'node:crypto';
import {
  unwrapEnsoReplay,
  validateEnsoProtocolReplayPayload,
  validateEnsoReplay,
  type EnsoProtocolReplayChecks,
  type EnsoProtocolReplayPayload,
  type EnsoProvider,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { stableStringify } from '@mildwinter/shared/canonicalize';

/** 重演选项（裁定书 §五.2 定稿签名）。 */
export interface EnsoProtocolReplayOptions {
  /** 终局 checksum；默认 `node:crypto` sha256(stableStringify(s)) 小写 hex。 */
  readonly computeChecksum?: (s: EnsoSnapshot) => string | Promise<string>;
  /** `runtime-tick` 泵推进：每次推进 count 个宿主 tick 后 Provider 快照 frame 同步推进 count。 */
  readonly advanceTicks?: (count: number) => void | Promise<void>;
  /** 非开局 `initialSnapshot` 的非协议恢复钩子（宿主/夹具实现，不往 `EnsoProvider` 加第六方法）。 */
  readonly restoreSnapshot?: (s: EnsoSnapshot) => void | Promise<void>;
  /** 提供则按白名单校验信封 `prngAlgorithmVersion`；未提供只校验其为非空字符串。 */
  readonly allowedPrngAlgorithmVersions?: readonly string[];
}

/** 全部失败码（§六既有 7 码，不新增）。 */
export type EnsoProtocolReplayFailureReason =
  | 'corrupt'
  | 'format-unsupported'
  | 'enso-version-unsupported'
  | 'prng-algorithm-unknown'
  | 'provider-mismatch'
  | 'accepted-mismatch'
  | 'checksum-mismatch';

/** 重演结果（成功带 warnings；失败带 detail 与可选 failedIndex）。 */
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
    };

/** 默认终局 checksum：Node 侧 `sha256(stableStringify(snapshot))` 小写 hex。 */
const defaultEnsoProtocolChecksum = (snapshot: EnsoSnapshot): string =>
  createHash('sha256').update(stableStringify(snapshot)).digest('hex');

function fail(
  reason: EnsoProtocolReplayFailureReason,
  detail: string,
  failedIndex?: number,
): EnsoProtocolReplayOutcome {
  return failedIndex === undefined ? { ok: false, reason, detail } : { ok: false, reason, detail, failedIndex };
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

/** 规范化 `clock`：`runtime-tick` 缺 `mapping` 视同 `identical`；`runtime-tick` 须正有限 `tickRate`。 */
function normalizeClock(raw: unknown): { ok: true; clock: EnsoReplayClock } | { ok: false; detail: string } {
  if (!isPlainObject(raw)) return { ok: false, detail: `clock 应为普通对象，收到 ${raw === null ? 'null' : typeof raw}` };
  const model = raw['model'];
  if (model !== 'runtime-tick' && model !== 'enso-logical') {
    return { ok: false, detail: `clock.model 应为 'runtime-tick' | 'enso-logical'，收到 ${String(model)}` };
  }
  const mappingRaw = raw['mapping'];
  let mapping: { readonly kind: 'identical' };
  if (mappingRaw === undefined && model === 'runtime-tick') {
    // 06 §4.2：mapping 缺失且 runtime-tick 时按 identical 视同，构造规范 clock 后校验。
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

const META_KEYS = ['replayFormatVersion', 'ensoVersion', 'prngAlgorithmVersion', 'providerId'] as const;
const REPLAY_FILE_KEYS = new Set(['meta', 'clock', 'seed', 'initialSnapshot', 'actions', 'decisionLog', 'checks']);

interface NormalizedPayload {
  readonly payload: EnsoProtocolReplayPayload;
  readonly legacyOutcome?: 'won' | 'lost';
}

/** W-296 完整 ReplayFile normalizer：核对内外 meta/clock/seed、剥离 checks.outcome，再送标准校验器。 */
function normalizePayload(
  raw: unknown,
  outerMeta: EnsoReplayMeta,
  outerClock: EnsoReplayClock,
  outerSeed: unknown,
): { ok: true; normalized: NormalizedPayload } | { ok: false; detail: string } {
  const isFullReplayFile = isPlainObject(raw)
    && hasOwn(raw, 'meta') && hasOwn(raw, 'clock') && hasOwn(raw, 'seed');

  if (!isFullReplayFile) {
    const validation = validateEnsoProtocolReplayPayload(raw);
    return validation.ok
      ? { ok: true, normalized: { payload: validation.payload } }
      : { ok: false, detail: validation.detail };
  }

  const file = raw;
  for (const key of Object.keys(file)) {
    if (!REPLAY_FILE_KEYS.has(key)) return { ok: false, detail: `ReplayFile 形状出现未知键「${key}」` };
  }

  // ① 内外 meta / clock / seed 一致性（不一致 → corrupt）。
  const nestedMeta = file['meta'];
  if (!isPlainObject(nestedMeta)) return { ok: false, detail: 'payload.meta 应为普通对象' };
  for (const key of META_KEYS) {
    if (stableStringify(nestedMeta[key]) !== stableStringify(outerMeta[key])) {
      return { ok: false, detail: `payload.meta.${key} 与外层 meta 不一致` };
    }
  }
  const nestedClock = normalizeClock(file['clock']);
  if (!nestedClock.ok) return { ok: false, detail: `payload.clock 非法：${nestedClock.detail}` };
  if (stableStringify(nestedClock.clock) !== stableStringify(outerClock)) {
    return { ok: false, detail: 'payload.clock 与外层 clock 不一致' };
  }
  if (stableStringify(file['seed']) !== stableStringify(outerSeed)) {
    return { ok: false, detail: 'payload.seed 与外层 seed 不一致' };
  }

  // ② 抽取四部分；W-296 可选 checks.outcome 校验后剥离，记 legacyOutcome。
  const nestedChecks = file['checks'];
  if (!isPlainObject(nestedChecks)) return { ok: false, detail: 'payload.checks 应为普通对象' };
  let legacyOutcome: 'won' | 'lost' | undefined;
  if (hasOwn(nestedChecks, 'outcome')) {
    const outcome = nestedChecks['outcome'];
    if (outcome !== 'won' && outcome !== 'lost') {
      return { ok: false, detail: `payload.checks.outcome 只允许 'won' | 'lost'，收到 ${String(outcome)}` };
    }
    legacyOutcome = outcome;
  }
  const checks: Record<string, unknown> = {
    finalSnapshotChecksum: nestedChecks['finalSnapshotChecksum'],
    actionCount: nestedChecks['actionCount'],
  };
  if (hasOwn(nestedChecks, 'finalFrame')) checks['finalFrame'] = nestedChecks['finalFrame'];

  const payload: Record<string, unknown> = { actions: file['actions'], checks };
  if (hasOwn(file, 'initialSnapshot')) payload['initialSnapshot'] = file['initialSnapshot'];
  if (hasOwn(file, 'decisionLog')) payload['decisionLog'] = file['decisionLog'];

  const validation = validateEnsoProtocolReplayPayload(payload);
  if (!validation.ok) return { ok: false, detail: validation.detail };
  return {
    ok: true,
    normalized: legacyOutcome === undefined
      ? { payload: validation.payload }
      : { payload: validation.payload, legacyOutcome },
  };
}

interface PassResult {
  readonly ok: true;
  readonly finalSnapshot: EnsoSnapshot;
}
interface PassFailure {
  readonly ok: false;
  readonly reason: EnsoProtocolReplayFailureReason;
  readonly detail: string;
  readonly failedIndex?: number;
}

/**
 * 第 4–6 步主体：起点建立 → 逐条重演（含中途比对）→ 停泵锚补齐；返回终局快照。
 * 第一遍与「两次独立重演」的第二遍共用本函数，保证两次流程完全一致。
 */
async function executePass(
  payload: EnsoProtocolReplayPayload,
  provider: EnsoProvider,
  options: EnsoProtocolReplayOptions,
  seed: unknown,
  clock: EnsoReplayClock,
  checks: EnsoProtocolReplayChecks,
): Promise<PassResult | PassFailure> {
  const actions = payload.actions;

  // ── 第 4 步：起点建立 ─────────────────────────────────────────
  let startFrame: number;
  const hasInitialSnapshot = hasOwn(payload as unknown as Record<string, unknown>, 'initialSnapshot');
  if (hasInitialSnapshot) {
    const initialSnapshot = payload.initialSnapshot;
    if (initialSnapshot === undefined) {
      return { ok: false, reason: 'corrupt', detail: 'initialSnapshot 键存在但值为 undefined' };
    }
    if (options.restoreSnapshot === undefined) {
      return {
        ok: false,
        reason: 'corrupt',
        detail: '携带非省略 initialSnapshot 但未提供 options.restoreSnapshot 起点恢复钩子',
      };
    }
    try {
      await options.restoreSnapshot(initialSnapshot);
    } catch (error) {
      return { ok: false, reason: 'corrupt', detail: `restoreSnapshot 抛错：${String(error)}` };
    }
    if (stableStringify(provider.snapshot()) !== stableStringify(initialSnapshot)) {
      return { ok: false, reason: 'corrupt', detail: 'restoreSnapshot 后 provider.snapshot() 与 initialSnapshot 不一致' };
    }
    startFrame = Number(initialSnapshot.frame);
  } else {
    if (typeof seed !== 'number' || !Number.isFinite(seed)) {
      return { ok: false, reason: 'corrupt', detail: `省略 initialSnapshot 时信封 seed 须为有限 number，收到 ${String(seed)}` };
    }
    try {
      provider.reset({ seed });
    } catch (error) {
      return { ok: false, reason: 'corrupt', detail: `provider.reset({ seed }) 抛错：${String(error)}` };
    }
    startFrame = Number(provider.snapshot().frame);
  }

  if (!isNonNegativeSafeInteger(startFrame)) {
    return { ok: false, reason: 'corrupt', detail: `起点 frame 须为非负安全整数，收到 ${String(startFrame)}` };
  }
  if (actions.length > 0 && Number(actions[0]!.frame) < startFrame) {
    return {
      ok: false,
      reason: 'corrupt',
      detail: `首条动作 frame=${Number(actions[0]!.frame)} 早于起点 frame=${startFrame}`,
    };
  }
  for (let i = 1; i < actions.length; i += 1) {
    if (Number(actions[i]!.frame) < Number(actions[i - 1]!.frame)) {
      return {
        ok: false,
        reason: 'corrupt',
        detail: `actions[${i}].frame=${Number(actions[i]!.frame)} 小于前一条 ${Number(actions[i - 1]!.frame)}（非单调递减）`,
      };
    }
  }

  // ── 第 5 步：逐条重演与中途比对 ──────────────────────────────
  let currentFrame = Number(provider.snapshot().frame);
  for (let i = 0; i < actions.length; i += 1) {
    const record = actions[i]!;
    if (clock.model === 'runtime-tick') {
      const target = Number(record.frame);
      if (target < currentFrame) {
        return { ok: false, reason: 'corrupt', detail: `actions[${i}].frame=${target} 早于当前帧 ${currentFrame}（时序倒退）` };
      }
      const delta = target - currentFrame;
      if (delta > 0) {
        if (options.advanceTicks === undefined) {
          return {
            ok: false,
            reason: 'corrupt',
            detail: `runtime-tick 需推进 ${delta} tick 但未提供 options.advanceTicks`,
          };
        }
        try {
          await options.advanceTicks(delta);
        } catch (error) {
          return { ok: false, reason: 'corrupt', detail: `advanceTicks(${delta}) 抛错：${String(error)}` };
        }
        currentFrame = Number(provider.snapshot().frame);
      }
    }

    const before = provider.snapshot();
    let result;
    try {
      result = provider.act(record.action);
    } catch (error) {
      return { ok: false, reason: 'corrupt', detail: `provider.act 抛错（actions[${i}]）：${String(error)}`, failedIndex: i };
    }
    const actualKind = result.ok ? 'accepted' : 'rejected';
    if (actualKind !== record.kind) {
      return {
        ok: false,
        reason: 'accepted-mismatch',
        detail: `actions[${i}] kind 期望 ${record.kind}，实际 ${actualKind}`,
        failedIndex: i,
      };
    }
    if (record.kind === 'rejected' && !result.ok && result.rejected !== record.reason) {
      return {
        ok: false,
        reason: 'accepted-mismatch',
        detail: `actions[${i}] reason 期望 ${record.reason}，实际 ${String(result.rejected)}`,
        failedIndex: i,
      };
    }
    if (Number(before.frame) !== Number(record.frame)) {
      return {
        ok: false,
        reason: 'accepted-mismatch',
        detail: `actions[${i}] 决策前实际 frame=${Number(before.frame)} 与记录 frame=${Number(record.frame)} 不符`,
        failedIndex: i,
      };
    }
    currentFrame = Number(provider.snapshot().frame);
  }

  // ── 第 6 步（前半）：停泵锚补齐 ─────────────────────────────
  if (clock.model === 'runtime-tick') {
    const endFrame = checks.finalFrame as number;
    if (endFrame < currentFrame) {
      return { ok: false, reason: 'corrupt', detail: `finalFrame=${endFrame} 早于末动作后实际帧 ${currentFrame}` };
    }
    if (endFrame > currentFrame) {
      const delta = endFrame - currentFrame;
      if (options.advanceTicks === undefined) {
        return { ok: false, reason: 'corrupt', detail: `停泵锚需补推进 ${delta} tick 但未提供 options.advanceTicks` };
      }
      try {
        await options.advanceTicks(delta);
      } catch (error) {
        return { ok: false, reason: 'corrupt', detail: `停泵锚 advanceTicks(${delta}) 抛错：${String(error)}` };
      }
      currentFrame = Number(provider.snapshot().frame);
    }
  } else if (checks.finalFrame !== undefined) {
    const finalFrame = Number(provider.snapshot().frame);
    if (Number(checks.finalFrame) !== finalFrame) {
      return {
        ok: false,
        reason: 'corrupt',
        detail: `enso-logical 下 checks.finalFrame=${Number(checks.finalFrame)} 与终局 frame=${finalFrame} 不等`,
      };
    }
  }

  return { ok: true, finalSnapshot: provider.snapshot() };
}

/**
 * 通用协议重演：七步固定顺序（裁定书 §五.2）。
 *
 * @param envelope `EnsoReplay` 信封（含完整性两键）
 * @param provider 与 `providerId` 对齐的 Provider 实例（重演会 `reset` 或经恢复钩子重建起点）
 * @param options 可选钩子（checksum/泵推进/起点恢复/PRNG 白名单）
 */
export async function replayEnsoProtocolReplay(
  envelope: unknown,
  provider: EnsoProvider,
  options: EnsoProtocolReplayOptions = {},
): Promise<EnsoProtocolReplayOutcome> {
  // ── 第 1 步：信封装载 ────────────────────────────────────────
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
    return fail('corrupt', `信封装载/完整性校验失败：${String(error)}`);
  }

  // ── 第 2 步：版本与身份闸（先于跑状态）─────────────────────
  if (meta.replayFormatVersion !== 1) {
    return fail('format-unsupported', `meta.replayFormatVersion=${String(meta.replayFormatVersion)} 不被本实现支持（只支持 1）`);
  }
  let descriptor: { ok: true; id: string; ensoVersion: string } | { ok: false; detail: string };
  try {
    const described = provider.describe();
    descriptor = { ok: true, id: described.id, ensoVersion: described.ensoVersion };
  } catch (error) {
    descriptor = { ok: false, detail: `provider.describe() 抛错：${String(error)}` };
  }
  if (!descriptor.ok) return fail('corrupt', descriptor.detail);
  if (meta.ensoVersion !== descriptor.ensoVersion) {
    return fail(
      'enso-version-unsupported',
      `meta.ensoVersion=${String(meta.ensoVersion)} 与 Provider 的 ${descriptor.ensoVersion} 不兼容`,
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
    );
  }
  if (meta.providerId !== descriptor.id) {
    return fail('provider-mismatch', `meta.providerId=${String(meta.providerId)} 与 Provider id=${descriptor.id} 不符`);
  }

  // ── 第 3 步：clock 与 payload normalizer 结构闸 ─────────────
  const normalizedClock = normalizeClock(clockRaw);
  if (!normalizedClock.ok) return fail('corrupt', `clock 校验失败：${normalizedClock.detail}`);
  const clock = normalizedClock.clock;
  const normalizedPayload = normalizePayload(payloadRaw, meta, clock, seed);
  if (!normalizedPayload.ok) return fail('corrupt', `payload 校验失败：${normalizedPayload.detail}`);
  const { payload, legacyOutcome } = normalizedPayload.normalized;
  if (clock.model === 'runtime-tick' && payload.checks.finalFrame === undefined) {
    return fail('corrupt', 'clock.model=\'runtime-tick\' 但 payload.checks 缺 finalFrame（停泵锚）');
  }

  const computeChecksum = options.computeChecksum ?? defaultEnsoProtocolChecksum;

  // ── 第 4–6 步（第一遍）：起点 → 逐条重演 → 停泵锚 ──────────
  let first: PassResult | PassFailure;
  try {
    first = await executePass(payload, provider, options, seed, clock, payload.checks);
  } catch (error) {
    return fail('corrupt', `重演过程抛错：${String(error)}`);
  }
  if (!first.ok) return fail(first.reason, first.detail, first.failedIndex);

  // ── 第 6 步（后半）：终局 checksum → 两次独立重演深等 → legacyOutcome ──
  let finalChecksum: string;
  try {
    finalChecksum = await computeChecksum(first.finalSnapshot);
  } catch (error) {
    return fail('checksum-mismatch', `computeChecksum 抛错：${String(error)}`);
  }
  if (finalChecksum !== payload.checks.finalSnapshotChecksum) {
    return fail(
      'checksum-mismatch',
      `终局 checksum 不符：期望 ${payload.checks.finalSnapshotChecksum}，实际 ${finalChecksum}`,
    );
  }

  let second: PassResult | PassFailure;
  try {
    second = await executePass(payload, provider, options, seed, clock, payload.checks);
  } catch (error) {
    return fail('checksum-mismatch', `两次独立重演：第二遍抛错（非确定性）：${String(error)}`);
  }
  if (!second.ok) {
    return fail(
      'checksum-mismatch',
      `两次独立重演：第二遍失败（${second.reason}）：${second.detail}`,
      second.failedIndex,
    );
  }
  if (stableStringify(first.finalSnapshot) !== stableStringify(second.finalSnapshot)) {
    return fail('checksum-mismatch', '两次独立重演终局快照深等不符（非确定性）');
  }
  if (legacyOutcome !== undefined && first.finalSnapshot.status.phase !== legacyOutcome) {
    return fail(
      'checksum-mismatch',
      `checks.outcome=${legacyOutcome} 与终局 phase=${String(first.finalSnapshot.status.phase)} 不符`,
    );
  }

  // ── 第 7 步：decisionLog 审计旁证（不阻断；本实现省略复算 → warnings 为空）──
  return { ok: true, finalSnapshot: first.finalSnapshot, finalChecksum, warnings: [] };
}
