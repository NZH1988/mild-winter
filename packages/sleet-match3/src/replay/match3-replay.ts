/**
 * W-296 · K-23 Sleet 首成员 match3：`06` 纯协议回放辅助（完整 ReplayFile，非 sidecar）。
 *
 * 只走公开 ENSO 五方法与 `@mildwinter/enso` 信封三函数（`wrapEnsoReplay` /
 * `validateEnsoReplay` / `unwrapEnsoReplay`），不扩 Provider 第五方法、不改内核/Provider，
 * 不伪造 `runtimeSnapshot`，`src/**` 零 Node 加密模块调用（终局 checksum 由测试/工具侧注入）。
 *
 * 契约：`06` §2.1/§2.2/§2.5/§六、K-37 设计 §3.7、小月裁定 `d929729` §二第 5 项。
 */
import {
  ENSO_VERSION,
  unwrapEnsoReplay,
  validateEnsoReplay,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoProvider,
  type EnsoReplay,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import { MATCH3_PROVIDER_ID } from '../provider/match3-provider.js';

/** `06` 回放握手使用的 PRNG 算法正式标识（W-258 收口）。 */
export const MATCH3_PRNG_ALGORITHM_VERSION = 'shared-mulberry32-lemitre-v2';

/** `ActionRecord`：决策前 frame、来源、协议动作、受理/拒绝与拒绝原因；无 accepted 布尔字段。 */
export interface Match3ReplayActionRecord {
  readonly frame: number;
  readonly sourceId: 'policy' | 'human';
  readonly action: EnsoAction;
  readonly kind: 'accepted' | 'rejected';
  readonly reason?: string;
}

export interface Match3ReplayChecks {
  /** `sha256(stableStringify(终局 EnsoSnapshot))` 小写 hex，由测试/工具侧计算并传入，不与三物理 checksum 混比。 */
  readonly finalSnapshotChecksum: string;
  /** 必须严格等于 `actions.length`。 */
  readonly actionCount: number;
  readonly finalFrame?: number;
  readonly outcome?: 'won' | 'lost';
}

/** `06` 完整 ReplayFile（省略 initialSnapshot、不伪造 runtimeSnapshot、clock 省略 tickRate）。 */
export interface Match3ReplayFile {
  readonly meta: EnsoReplayMeta;
  readonly clock: EnsoReplayClock;
  readonly seed: number;
  readonly actions: readonly Match3ReplayActionRecord[];
  readonly checks: Match3ReplayChecks;
}

/** 终局 checksum 计算函数（由测试/独立工具侧注入，禁止在 src 内 import Node 加密模块）。 */
export type Match3ChecksumFn = (finalSnapshot: EnsoSnapshot) => string;

export interface Match3RecordOptions {
  readonly sourceId?: 'policy' | 'human';
  /** 首版仅支持 `reset({seed})` 后的开局起点；按 `06` §2.5 省略 initialSnapshot。 */
}

export interface Match3RecordResult {
  readonly file: Match3ReplayFile;
  readonly finalSnapshot: EnsoSnapshot;
}

/** 产 `06` meta，providerId 对齐 `describe().id`。 */
export function createMatch3ReplayMeta(descriptor?: EnsoDescriptor): EnsoReplayMeta {
  return {
    replayFormatVersion: 1,
    ensoVersion: ENSO_VERSION,
    prngAlgorithmVersion: MATCH3_PRNG_ALGORITHM_VERSION,
    providerId: descriptor?.id ?? MATCH3_PROVIDER_ID,
  };
}

/** 产纯协议 clock 声明：`enso-logical` + `identical`，省略 tickRate。 */
export function createMatch3ReplayClock(): EnsoReplayClock {
  return { model: 'enso-logical', mapping: { kind: 'identical' } };
}

function assertChecksum(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`Match3Replay：finalSnapshotChecksum 应为 64 位小写 hex sha256，收到 ${String(value)}`);
  }
}

/**
 * 录制真实发生史：从 `reset({seed})` 未消费任何动作的开局出发，逐动作投递并记录
 * `{frame(决策前), sourceId, action, kind, reason?}`；**终局后计划动作不进入流**（K-41）。
 * 终局由调用方注入的 `computeChecksum` 计算 `sha256(stableStringify(终局快照))`。
 */
export function recordMatch3Replay(
  provider: EnsoProvider,
  seed: number,
  plannedActions: readonly EnsoAction[],
  computeChecksum: Match3ChecksumFn,
  options: Match3RecordOptions = {},
): Match3RecordResult {
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`recordMatch3Replay：seed 须为安全整数，收到 ${String(seed)}`);
  }
  const sourceId = options.sourceId ?? 'policy';
  provider.reset({ seed });
  const actions: Match3ReplayActionRecord[] = [];
  for (const action of plannedActions) {
    const before = provider.snapshot();
    if (before.status.phase !== 'playing') break; // K-41：终局后计划输入不入流
    const result = provider.act(action);
    actions.push({
      frame: before.frame,
      sourceId,
      action,
      kind: result.ok ? 'accepted' : 'rejected',
      ...(result.ok ? {} : { reason: result.rejected }),
    });
  }
  const finalSnapshot = provider.snapshot();
  const checksum = computeChecksum(finalSnapshot);
  assertChecksum(checksum);
  const file: Match3ReplayFile = {
    meta: createMatch3ReplayMeta(provider.describe()),
    clock: createMatch3ReplayClock(),
    seed,
    actions,
    checks: {
      finalSnapshotChecksum: checksum,
      actionCount: actions.length,
      finalFrame: finalSnapshot.frame,
      ...(finalSnapshot.status.phase === 'lost' || finalSnapshot.status.phase === 'won'
        ? { outcome: finalSnapshot.status.phase }
        : {}),
    },
  };
  return { file, finalSnapshot };
}

/** 把完整 ReplayFile 装入 `@mildwinter/enso` 信封（payload 原样携带 ReplayFile）。 */
export function wrapMatch3Replay(file: Match3ReplayFile): EnsoReplay {
  return wrapEnsoReplay({
    meta: file.meta,
    clock: file.clock,
    seed: file.seed,
    payload: file,
  });
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Match3Replay：${label} 应为对象，收到 ${value === null ? 'null' : typeof value}`);
  }
  return value as Record<string, unknown>;
}

/** 校验完整 ReplayFile 字段形状（含 06 禁项与 actionCount/frame 约束），返回只读文件。 */
export function assertMatch3ReplayFile(value: unknown): Match3ReplayFile {
  const file = asRecord(value, 'ReplayFile');
  const meta = asRecord(file['meta'], 'meta');
  if (meta['replayFormatVersion'] !== 1 || meta['prngAlgorithmVersion'] !== MATCH3_PRNG_ALGORITHM_VERSION
    || meta['providerId'] !== MATCH3_PROVIDER_ID || typeof meta['ensoVersion'] !== 'string' || meta['ensoVersion'].length === 0) {
    throw new Error('Match3Replay：meta 与 06 / Provider 正式标识不符');
  }
  const clock = asRecord(file['clock'], 'clock');
  if (clock['model'] !== 'enso-logical' || (clock['mapping'] as Record<string, unknown>)?.['kind'] !== 'identical'
    || clock['tickRate'] !== undefined) {
    throw new Error('Match3Replay：clock 应为 enso-logical/identical 且省略 tickRate');
  }
  if (!Number.isSafeInteger(file['seed'])) throw new Error('Match3Replay：seed 应为安全整数');
  if ('initialSnapshot' in file || 'runtimeSnapshot' in file) {
    throw new Error('Match3Replay：开局省略 initialSnapshot、纯协议不伪造 runtimeSnapshot');
  }
  if (!Array.isArray(file['actions'])) throw new Error('Match3Replay：actions 应为数组');
  const checks = asRecord(file['checks'], 'checks');
  assertChecksum(checks['finalSnapshotChecksum']);
  if (checks['actionCount'] !== file['actions'].length) {
    throw new Error(`Match3Replay：actionCount=${String(checks['actionCount'])} 与 actions.length=${file['actions'].length} 不符`);
  }
  const finalFrame = checks['finalFrame'];
  if (finalFrame !== undefined && (typeof finalFrame !== 'number' || !Number.isSafeInteger(finalFrame) || finalFrame < 0)) {
    throw new Error('Match3Replay：checks.finalFrame 若提供须为非负安全整数');
  }
  const outcome = checks['outcome'];
  if (outcome !== undefined && outcome !== 'won' && outcome !== 'lost') {
    throw new Error('Match3Replay：checks.outcome 若提供只能是 won 或 lost');
  }
  let lastFrame = -1;
  for (let i = 0; i < file['actions'].length; i += 1) {
    const rec = asRecord(file['actions'][i], `actions[${i}]`);
    if (!Number.isSafeInteger(rec['frame']) || (rec['frame'] as number) < lastFrame) {
      throw new Error(`Match3Replay：actions[${i}].frame 非决策前非递减帧号`);
    }
    lastFrame = rec['frame'] as number;
    if (rec['sourceId'] !== 'policy' && rec['sourceId'] !== 'human') {
      throw new Error(`Match3Replay：actions[${i}].sourceId 非法`);
    }
    if ('accepted' in rec) throw new Error(`Match3Replay：actions[${i}] 禁止 accepted 布尔字段`);
    if (rec['kind'] !== 'accepted' && rec['kind'] !== 'rejected') {
      throw new Error(`Match3Replay：actions[${i}].kind 非法`);
    }
    if (rec['kind'] === 'rejected' && (typeof rec['reason'] !== 'string' || rec['reason'].length === 0)) {
      throw new Error(`Match3Replay：actions[${i}] 被拒动作必有 reason`);
    }
    asRecord(rec['action'], `actions[${i}].action`);
  }
  return file as unknown as Match3ReplayFile;
}

/** 信封校验 + 完整 ReplayFile 字段校验；返回解包后的 ReplayFile。 */
export function validateMatch3Replay(replay: unknown): Match3ReplayFile {
  const status = validateEnsoReplay(replay);
  if (status !== 'verified') throw new Error(`Match3Replay：信封完整性需 verified，收到 ${status}`);
  const unwrapped = unwrapEnsoReplay(replay);
  return assertMatch3ReplayFile(unwrapped.payload);
}

/** 解包信封并校验（同 `validateMatch3Replay`）。 */
export function unwrapMatch3Replay(replay: unknown): Match3ReplayFile {
  return validateMatch3Replay(replay);
}

export interface Match3ReplayVerification {
  readonly ok: boolean;
  readonly finalSnapshot: EnsoSnapshot;
  readonly finalChecksum: string;
  readonly comparedActions: number;
}

/**
 * 重演自证：`reset({seed})` 重建开局 → 逐动作重投（比对 kind/reason 与决策前 frame）
 * → 终局 checksum 一致且 `stableStringify` 快照深等；不改信封、不改 Provider。
 */
export function replayMatch3(
  file: Match3ReplayFile,
  provider: EnsoProvider,
  computeChecksum: Match3ChecksumFn,
): Match3ReplayVerification {
  assertMatch3ReplayFile(file);
  provider.reset({ seed: file.seed });
  for (let i = 0; i < file.actions.length; i += 1) {
    const rec = file.actions[i]!;
    const before = provider.snapshot();
    if (before.frame !== rec.frame) {
      throw new Error(`Match3Replay 重演：actions[${i}].frame 决策前应为 ${before.frame}，记录 ${rec.frame}`);
    }
    if (before.status.phase !== 'playing') {
      throw new Error(`Match3Replay 重演：actions[${i}] 出现在终局之后（K-41 禁）`);
    }
    const result = provider.act(rec.action);
    const actualKind = result.ok ? 'accepted' : 'rejected';
    if (actualKind !== rec.kind) {
      throw new Error(`Match3Replay 重演：actions[${i}] kind 期望 ${rec.kind}，实际 ${actualKind}`);
    }
    if (!result.ok && result.rejected !== rec.reason) {
      throw new Error(`Match3Replay 重演：actions[${i}] reason 期望 ${String(rec.reason)}，实际 ${result.rejected}`);
    }
  }
  const finalSnapshot = provider.snapshot();
  const finalChecksum = computeChecksum(finalSnapshot);
  if (finalChecksum !== file.checks.finalSnapshotChecksum) {
    throw new Error(`Match3Replay 重演：终局 checksum 期望 ${file.checks.finalSnapshotChecksum}，实际 ${finalChecksum}`);
  }
  if (file.checks.finalFrame !== undefined && file.checks.finalFrame !== finalSnapshot.frame) {
    throw new Error(`Match3Replay 重演：checks.finalFrame 期望 ${file.checks.finalFrame}，实际 ${finalSnapshot.frame}`);
  }
  if (file.checks.outcome !== undefined && file.checks.outcome !== finalSnapshot.status.phase) {
    throw new Error(`Match3Replay 重演：checks.outcome 期望 ${file.checks.outcome}，实际 ${finalSnapshot.status.phase}`);
  }
  return { ok: true, finalSnapshot, finalChecksum, comparedActions: file.actions.length };
}

/** 同 seed 双跑逐字节 / 跨 seed 不同用的稳定序列化（不调用引擎/Provider）。 */
export function stableStringifyReplayFile(file: Match3ReplayFile): string {
  return stableStringify(file);
}
