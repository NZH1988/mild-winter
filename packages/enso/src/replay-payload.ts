/**
 * ENSO 协议快照分支 · 标准四键回放载荷纯 helper（W-300 / K-41 单 B）
 *
 * 依据：小月 K-41 正式裁定书 §二 R-2～R-6、§五.1、§六.1 单 B。
 * 职责边界：只提供标准四键 `EnsoProtocolReplayPayload` 的构造、形状校验与真实发生史录制器；
 * 不解读外层 `meta`/`clock`/`seed`（由信封层与通用重演器分层负责，见 R-4），
 * 不对 `EnsoProvider` 增第六方法，不改 `EnsoReplay` 外层与信封三函数（R-6）。
 *
 * 浏览器安全：纯同步路径，仅依赖 `@mildwinter/shared/canonicalize` 的 `stableStringify`
 * 与本包 `./replay.js` 的 `EnsoReplayShapeError`、类型；不引入 Node 加密与文件系统模块，
 * 不使用墙钟时间与裸随机数；终局 checksum 由调用方注入 `computeChecksum`。
 */

import { stableStringify } from '@mildwinter/shared/canonicalize';
import { sha256Hex } from '@mildwinter/shared/sha256';

import { EnsoReplayShapeError } from './replay.js';
import type { EnsoAction, EnsoProvider, EnsoResult, EnsoSnapshot } from './types.js';

/** 标准动作记录：accepted 无 `reason` 键；rejected 必有非空 `reason`（严格联合，R-5）。 */
export type EnsoProtocolActionRecord = {
  readonly frame: number;
  readonly sourceId: string;
  readonly action: EnsoAction;
} & (
  | { readonly kind: 'accepted' }
  | { readonly kind: 'rejected'; readonly reason: string }
);

/** 可选决策旁证日志（不参与重演判定）。 */
export interface EnsoProtocolDecisionLogEntry {
  readonly frame: number;
  readonly snapshotChecksum: string;
  readonly actionIndexes: readonly number[];
  readonly note?: unknown;
}

/** 标准四载荷中的 `checks`：`finalFrame` 可选，不参与 `finalSnapshotChecksum` 计算输入。 */
export interface EnsoProtocolReplayChecks {
  readonly finalSnapshotChecksum: string;
  readonly actionCount: number;
  readonly finalFrame?: number;
}

/** 标准四键协议回放 payload（直接作为 `EnsoReplay.payload`，不嵌套 `meta`/`clock`/`seed`）。 */
export interface EnsoProtocolReplayPayload {
  readonly initialSnapshot?: EnsoSnapshot;
  readonly actions: readonly EnsoProtocolActionRecord[];
  readonly decisionLog?: readonly EnsoProtocolDecisionLogEntry[];
  readonly checks: EnsoProtocolReplayChecks;
}

/** 畸形动作入流策略（W-309 / K-51）：显式开启时才生效，默认不改变 W-300 行为。 */
export type EnsoMalformedActionPolicy = 'omit-shape-invalid';

/** 终局后的 act 策略：默认抛 EnsoReplayShapeError；passthrough 只在终局自动封闭后透传 Provider。 */
export type EnsoTerminalActPolicy = 'throw' | 'passthrough';

/** 畸形动作原始入参摘要事件（可选旁路，不进协议动作史）。 */
export interface EnsoRawActionDigest {
  readonly frame: number;
  readonly sourceId: string;
  readonly policy: EnsoMalformedActionPolicy;
  readonly actionDigest: string;
  readonly reason: string;
}

export interface EnsoReplayActionRecorderOptions {
  readonly sourceId: string;
  readonly autoFinalizeOnTerminal?: boolean;
  /** 默认 'throw'（W-300 原语义）；'passthrough' 仅在 autoFinalizeOnTerminal 终局封闭后透传 Provider。 */
  readonly terminalActPolicy?: EnsoTerminalActPolicy;
  /** 显式畸形动作策略；不提供则保持既有转发行为（不暗中改写/丢弃）。 */
  readonly malformedPolicy?: EnsoMalformedActionPolicy;
  /** 可选原始入参摘要旁路；畸形动作被 omit 时收到事件（含 sha256Hex 摘要）。 */
  readonly onRawActionDigest?: (event: EnsoRawActionDigest) => void;
}

/** 纯 payload 形状校验结果：失败 reason 收敛为单值 `'corrupt'`（R-2）。 */
export type EnsoProtocolPayloadValidation =
  | { ok: true; payload: EnsoProtocolReplayPayload }
  | { ok: false; reason: 'corrupt'; detail: string };

/**
 * 真实发生史录制器接口（W-300；W-309 增只读实时快照与非拦截读取）：
 * 只暴露单条 `act(action)` 转发记录，无批量计划入口（R-3）。
 */
export interface EnsoReplayActionRecorder {
  act(action: EnsoAction): EnsoResult;
  /** 当前已记录动作的只读快照；不 finalize、不改内部历史，调用方改返回值不污染内部记录。 */
  getRecords(): readonly EnsoProtocolActionRecord[];
  /** 畸形策略/旁路产生的警告只读快照（不含协议动作史）。 */
  getWarnings(): readonly string[];
  finalize(): readonly EnsoProtocolActionRecord[];
  isFinalized(): boolean;
}

const PAYLOAD_KEYS = new Set(['initialSnapshot', 'actions', 'decisionLog', 'checks']);
const ACTION_RECORD_KEYS = new Set(['frame', 'sourceId', 'action', 'kind', 'reason']);
const ACTION_KEYS = new Set(['kind', 'params', 'label']);
const CHECKS_KEYS = new Set(['finalSnapshotChecksum', 'actionCount', 'finalFrame']);
const PHASES = new Set(['playing', 'won', 'lost', 'paused']);
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function corrupt(detail: string): EnsoProtocolPayloadValidation {
  return { ok: false, reason: 'corrupt', detail };
}

function checkKeyWhitelist(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return `${path}.${key} 不是允许键（允许集合：${[...allowed].join(' / ')}）`;
    }
  }
  return null;
}

function validateAction(action: unknown, path: string): string | null {
  if (!isPlainObject(action)) return `${path} 应为普通对象（非 null、非数组）`;
  const badKey = checkKeyWhitelist(action, ACTION_KEYS, path);
  if (badKey !== null) return badKey;
  if (typeof action['kind'] !== 'string' || action['kind'].length === 0) {
    return `${path}.kind 应为非空字符串，收到 ${String(action['kind'])}`;
  }
  if (hasOwn(action, 'params') && !isPlainObject(action['params'])) {
    return `${path}.params 若存在应为非 null、非数组普通对象`;
  }
  if (hasOwn(action, 'label') && typeof action['label'] !== 'string') {
    return `${path}.label 若存在应为字符串，收到 ${String(action['label'])}`;
  }
  return null;
}

function validateActionRecord(record: unknown, index: number, path: string): string | null {
  const at = `${path}[${index}]`;
  if (!isPlainObject(record)) return `${at} 应为普通对象（非 null、非数组）`;
  const badKey = checkKeyWhitelist(record, ACTION_RECORD_KEYS, at);
  if (badKey !== null) return badKey;

  if (!isNonNegativeSafeInteger(record['frame'])) {
    return `${at}.frame 应为非负安全整数，收到 ${String(record['frame'])}`;
  }
  if (typeof record['sourceId'] !== 'string' || record['sourceId'].length === 0) {
    return `${at}.sourceId 应为非空字符串，收到 ${String(record['sourceId'])}`;
  }
  const actionError = validateAction(record['action'], `${at}.action`);
  if (actionError !== null) return actionError;

  const kind = record['kind'];
  if (kind === 'accepted') {
    if (hasOwn(record, 'reason')) {
      return `${at} 为 accepted 时不得含 reason 键，收到 ${String(record['reason'])}`;
    }
    return null;
  }
  if (kind === 'rejected') {
    const reason = record['reason'];
    if (typeof reason !== 'string' || reason.length === 0) {
      return `${at} 为 rejected 时 reason 应为非空字符串，收到 ${String(reason)}`;
    }
    return null;
  }
  return `${at}.kind 应为 'accepted' | 'rejected'，收到 ${String(kind)}`;
}

function validateInitialSnapshot(value: unknown, path: string): string | null {
  if (!isPlainObject(value)) return `${path} 应为普通对象（非 null、非数组）`;
  const frame = value['frame'];
  if (typeof frame !== 'number' || !Number.isFinite(frame)) {
    return `${path}.frame 应为有限数字（兼容 EnsoFrame brand），收到 ${String(frame)}`;
  }
  const status = value['status'];
  if (!isPlainObject(status) || typeof status['phase'] !== 'string' || !PHASES.has(status['phase'])) {
    return `${path}.status.phase 应为 'playing' | 'won' | 'lost' | 'paused'，收到 ${String(isPlainObject(status) ? status['phase'] : status)}`;
  }
  if (!isPlainObject(value['state'])) return `${path}.state 应为非 null、非数组对象`;
  return null;
}

function validateDecisionLog(log: unknown, actionCount: number, path: string): string | null {
  if (!Array.isArray(log)) return `${path} 应为数组`;
  for (let i = 0; i < log.length; i++) {
    const at = `${path}[${i}]`;
    const entry = log[i];
    if (!isPlainObject(entry)) return `${at} 应为普通对象（非 null、非数组）`;
    if (!isNonNegativeSafeInteger(entry['frame'])) {
      return `${at}.frame 应为非负安全整数，收到 ${String(entry['frame'])}`;
    }
    if (typeof entry['snapshotChecksum'] !== 'string' || entry['snapshotChecksum'].length === 0) {
      return `${at}.snapshotChecksum 应为非空字符串，收到 ${String(entry['snapshotChecksum'])}`;
    }
    const indexes = entry['actionIndexes'];
    if (!Array.isArray(indexes)) return `${at}.actionIndexes 应为数组`;
    for (let j = 0; j < indexes.length; j++) {
      const idx = indexes[j];
      if (!isNonNegativeSafeInteger(idx)) {
        return `${at}.actionIndexes[${j}] 应为非负安全整数，收到 ${String(idx)}`;
      }
      if (idx >= actionCount) {
        return `${at}.actionIndexes[${j}] = ${idx} 越界（actions.length = ${actionCount}）`;
      }
    }
    if (hasOwn(entry, 'note')) {
      let serialized: string | undefined;
      try {
        serialized = stableStringify(entry['note']);
      } catch (error) {
        return `${at}.note 不可被 stableStringify 处理：${String(error)}`;
      }
      if (serialized === undefined) {
        return `${at}.note 应为可被 stableStringify 处理的纯 JSON 值`;
      }
    }
  }
  return null;
}

/**
 * 校验标准四键 payload 自身形状（纯函数、不抛异常）。
 *
 * 只校验 payload 内部字段，不校验外层 `clock`/`meta`/`seed` 与起点省略条件（R-4），
 * 也不把 `format-unsupported` 混入失败分支（该码只属于外层版本检查，R-2）。
 */
export function validateEnsoProtocolReplayPayload(value: unknown): EnsoProtocolPayloadValidation {
  if (!isPlainObject(value)) return corrupt(`payload 应为普通对象（非 null、非数组），收到 ${value === null ? 'null' : typeof value}`);

  const badTopKey = checkKeyWhitelist(value, PAYLOAD_KEYS, 'payload');
  if (badTopKey !== null) return corrupt(badTopKey);

  if (!Array.isArray(value['actions'])) {
    return corrupt(`payload.actions 应为数组，收到 ${String(value['actions'])}`);
  }
  const actions = value['actions'];
  for (let i = 0; i < actions.length; i++) {
    const err = validateActionRecord(actions[i], i, 'payload.actions');
    if (err !== null) return corrupt(err);
  }

  const checks = value['checks'];
  if (!isPlainObject(checks)) return corrupt(`payload.checks 应为普通对象，收到 ${String(checks)}`);
  const badChecksKey = checkKeyWhitelist(checks, CHECKS_KEYS, 'payload.checks');
  if (badChecksKey !== null) return corrupt(badChecksKey);

  const checksum = checks['finalSnapshotChecksum'];
  if (typeof checksum !== 'string' || !CHECKSUM_PATTERN.test(checksum)) {
    return corrupt(`payload.checks.finalSnapshotChecksum 应为 64 位小写 hex，收到 ${String(checksum)}`);
  }
  const actionCount = checks['actionCount'];
  if (!isNonNegativeSafeInteger(actionCount)) {
    return corrupt(`payload.checks.actionCount 应为非负安全整数，收到 ${String(actionCount)}`);
  }
  if (actionCount !== actions.length) {
    return corrupt(`payload.checks.actionCount = ${actionCount} 与 actions.length = ${actions.length} 不等`);
  }
  if (hasOwn(checks, 'finalFrame') && !isNonNegativeSafeInteger(checks['finalFrame'])) {
    return corrupt(`payload.checks.finalFrame 应为非负安全整数，收到 ${String(checks['finalFrame'])}`);
  }

  if (hasOwn(value, 'initialSnapshot')) {
    const err = validateInitialSnapshot(value['initialSnapshot'], 'payload.initialSnapshot');
    if (err !== null) return corrupt(err);
  }
  if (hasOwn(value, 'decisionLog')) {
    const err = validateDecisionLog(value['decisionLog'], actions.length, 'payload.decisionLog');
    if (err !== null) return corrupt(err);
  }

  return { ok: true, payload: value as unknown as EnsoProtocolReplayPayload };
}

/** 构造标准四键 payload 的入参；`computeChecksum` 由调用方注入（浏览器安全）。 */
interface CreateEnsoProtocolReplayPayloadInput {
  readonly actions: readonly EnsoProtocolActionRecord[];
  readonly finalSnapshot: EnsoSnapshot;
  readonly computeChecksum: (s: EnsoSnapshot) => string;
  readonly initialSnapshot?: EnsoSnapshot;
  readonly decisionLog?: readonly EnsoProtocolDecisionLogEntry[];
  readonly finalFrame?: number;
}

/** 同步纯构造：产出 checksum / actionCount / finalFrame 后自检，失败抛 `EnsoReplayShapeError`。 */
export function createEnsoProtocolReplayPayload(input: CreateEnsoProtocolReplayPayloadInput): EnsoProtocolReplayPayload {
  const checksum = input.computeChecksum(input.finalSnapshot);
  if (typeof checksum !== 'string' || !CHECKSUM_PATTERN.test(checksum)) {
    throw new EnsoReplayShapeError(
      `computeChecksum(finalSnapshot) 须返回 64 位小写 hex，收到 ${String(checksum)}`,
    );
  }
  const finalFrame = input.finalFrame ?? Number(input.finalSnapshot.frame);
  const payload: EnsoProtocolReplayPayload = {
    ...(input.initialSnapshot === undefined ? {} : { initialSnapshot: input.initialSnapshot }),
    actions: input.actions,
    ...(input.decisionLog === undefined ? {} : { decisionLog: input.decisionLog }),
    checks: {
      finalSnapshotChecksum: checksum,
      actionCount: input.actions.length,
      finalFrame,
    },
  };
  const validation = validateEnsoProtocolReplayPayload(payload);
  if (!validation.ok) throw new EnsoReplayShapeError(validation.detail);
  return payload;
}

function freezeRecord(record: EnsoProtocolActionRecord): void {
  const action = record.action as { kind?: unknown; params?: unknown };
  if (isPlainObject(action.params)) Object.freeze(action.params);
  Object.freeze(action);
  Object.freeze(record);
}

/**
 * 真实发生史录制器（R-3）：
 * - 只转发单条 `provider.act(action)`，不按 `phase` 吞真实调用、不提供批量计划入口；
 * - `finalize()` 后 `act()` 抛 `EnsoReplayShapeError` 且绝不触底层 `provider.act()`；
 * - `ok:false` 缺合法非空 `rejected` 抛错，严禁 `'unknown'` 兜底；
 * - 返回值与记录对象深冻结。
 */
export function createEnsoReplayActionRecorder(
  provider: EnsoProvider,
  options: EnsoReplayActionRecorderOptions,
): EnsoReplayActionRecorder {
  if (typeof options.sourceId !== 'string' || options.sourceId.length === 0) {
    throw new EnsoReplayShapeError(`options.sourceId 应为非空字符串，收到 ${String(options.sourceId)}`);
  }
  if (options.malformedPolicy !== undefined && options.malformedPolicy !== 'omit-shape-invalid') {
    throw new EnsoReplayShapeError(`options.malformedPolicy 非法：${String(options.malformedPolicy)}`);
  }
  const terminalActPolicy = options.terminalActPolicy ?? 'throw';
  if (terminalActPolicy !== 'throw' && terminalActPolicy !== 'passthrough') {
    throw new EnsoReplayShapeError(`options.terminalActPolicy 非法：${String(options.terminalActPolicy)}`);
  }
  if (options.onRawActionDigest !== undefined && typeof options.onRawActionDigest !== 'function') {
    throw new EnsoReplayShapeError('options.onRawActionDigest 若提供须为函数');
  }
  const sourceId = options.sourceId;
  const autoFinalizeOnTerminal = options.autoFinalizeOnTerminal ?? false;
  const malformedPolicy = options.malformedPolicy;
  const records: EnsoProtocolActionRecord[] = [];
  const warnings: string[] = [];
  let finalized = false;
  let terminalFinalized = false;

  const digestRawAction = (raw: unknown): string => {
    let canonical: string;
    try {
      const serialized = stableStringify(raw);
      canonical = typeof serialized === 'string' ? serialized : String(raw);
    } catch {
      canonical = String(raw);
    }
    return sha256Hex(canonical);
  };

  return {
    act(action: EnsoAction): EnsoResult {
      if (finalized) {
        if (terminalFinalized && terminalActPolicy === 'passthrough') {
          return provider.act(action);
        }
        throw new EnsoReplayShapeError('录制已 finalize，禁止再写入动作记录（底层 provider.act 未被调用）');
      }
      const beforeFrame = Number(provider.snapshot().frame);
      if (malformedPolicy !== undefined) {
        const actionError = validateAction(action as unknown, 'action');
        if (actionError !== null) {
          warnings.push(`畸形动作（${malformedPolicy}）：${actionError}`);
          const event: EnsoRawActionDigest = {
            frame: beforeFrame,
            sourceId,
            policy: malformedPolicy,
            actionDigest: digestRawAction(action),
            reason: actionError,
          };
          if (options.onRawActionDigest !== undefined) {
            try {
              options.onRawActionDigest(event);
            } catch (error) {
              warnings.push(`onRawActionDigest 抛错：${String(error)}`);
            }
          }
          return { ok: false, rejected: 'invalid-params' };
        }
      }
      const res = provider.act(action);
      let record: EnsoProtocolActionRecord;
      if (res.ok === true) {
        record = { frame: beforeFrame, sourceId, action, kind: 'accepted' };
      } else if (res.ok === false && typeof res.rejected === 'string' && res.rejected.length > 0) {
        record = { frame: beforeFrame, sourceId, action, kind: 'rejected', reason: res.rejected };
      } else {
        throw new EnsoReplayShapeError(
          `provider.act 返回 ok:false 却无合法非空 rejected（禁止 'unknown' 兜底）：${JSON.stringify(res)}`,
        );
      }
      freezeRecord(record);
      records.push(record);
      if (autoFinalizeOnTerminal) {
        const phase: unknown = provider.snapshot().status.phase;
        if (phase === 'won' || phase === 'lost') {
          finalized = true;
          terminalFinalized = true;
        }
      }
      return res;
    },
    getRecords(): readonly EnsoProtocolActionRecord[] {
      return Object.freeze(records.slice());
    },
    getWarnings(): readonly string[] {
      return Object.freeze(warnings.slice());
    },
    finalize(): readonly EnsoProtocolActionRecord[] {
      finalized = true;
      return Object.freeze(records.slice());
    },
    isFinalized(): boolean {
      return finalized;
    },
  };
}
