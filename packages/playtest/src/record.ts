/**
 * W-170 · 运行记录 schema 与哈希。
 *
 * 06 口径说明：完整 `ReplayFile` 需要 runtime 快照口径的 `prngAlgorithmVersion` /
 * `finalSnapshotChecksum`（`06` §三/§二.1），而 ENSO 公开 Provider 五方法不暴露这些。
 * 本包按 W-170 §一.4「06 无法覆盖的评测元数据放旁侧记录、不改 06」：
 * - 动作日志复用 `06` §五 的 ActionRecord 形状（frame/sourceId/action/kind/reason）；
 * - `replay` 是**旁侧记录**，不冒充完整 06 ReplayFile；缺失项显式列在 `missing`。
 * 哈希用 `@mildwinter/shared/canonicalize` 的稳定序列化，便于同配置复跑比对。
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import type {
  EnsoAction,
  EnsoDescriptor,
  EnsoSnapshot,
} from '@mildwinter/enso';

/** 一次 run 的配置（W-170 §一.2）。 */
export interface PlaytestRunConfig {
  readonly game: string;
  readonly seed: number;
  readonly policy: string;
  /** 决策轮次上限（含策略返回 null 的弃权轮次）；必须 ≥1。 */
  readonly maxSteps: number;
}

/** 一次 run 的结局；不新增第四种（草案 §3.4）。 */
export type PlaytestOutcome = 'won' | 'lost' | 'budget-exhausted';

/** 06 §五 ActionRecord 形状（accepted/rejected 联合；rejected 必须带 reason）。 */
export interface PlaytestActionRecord {
  readonly frame: number;
  readonly sourceId: string;
  readonly action: EnsoAction;
  readonly kind: 'accepted' | 'rejected';
  readonly reason?: string;
}

/**
 * 06 旁侧记录：只复用 06 §五 的动作记录形状；不是完整 ReplayFile。
 * `protocolInitialSnapshot` 是 ENSO 协议快照（`EnsoSnapshot`），不是 06 要求的
 * runtime 快照（`02` §7.1）；缺失项（`missing`）如实列明。
 */
export interface PlaytestReplaySidecar {
  readonly kind: '06-action-record-log';
  readonly seed: number;
  /** 协议快照（reset 后、策略 reset 前）；不是 06 ReplayFile 的 runtime initialSnapshot。 */
  readonly protocolInitialSnapshot: EnsoSnapshot;
  readonly actionRecords: readonly PlaytestActionRecord[];
  readonly missing: readonly string[];
}

/** 一次 run 的完整记录（可保存、可序列化、可哈希复跑比对）。 */
export interface PlaytestRunRecord {
  readonly schemaVersion: 1;
  readonly config: PlaytestRunConfig;
  readonly descriptor: EnsoDescriptor;
  readonly outcome: PlaytestOutcome;
  readonly reason?: string;
  /** 决策轮次（含弃权）；= runner 循环次数。 */
  readonly decisions: number;
  /** 终局快照的协议 frame（步数口径；与决策轮次可能不同，分开记录）。 */
  readonly finalFrame: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly abstains: number;
  readonly rejectedReasons: Readonly<Record<string, number>>;
  /** 协议公开 state 若含数值 `score` 则记录，否则 null。 */
  readonly score: number | null;
  /** reset 后的协议快照（`EnsoSnapshot`；不是 06 要求的 runtime 快照）。 */
  readonly initialSnapshot: EnsoSnapshot;
  /** 终局/预算耗尽时的协议快照。 */
  readonly terminalSnapshot: EnsoSnapshot;
  readonly actions: readonly PlaytestActionRecord[];
  readonly replay: PlaytestReplaySidecar;
  readonly limitations: readonly string[];
  /** `sha256(stableStringify(record without recordHash))`；复跑比对锚。 */
  readonly recordHash: string;
}

/** 稳定序列化（键排序；用于保存与比对）。 */
export function serializeRunRecord(record: PlaytestRunRecord): string {
  return stableStringify(record);
}

/** 记录哈希：对不含 `recordHash` 的本体做 sha256。 */
export function hashRunRecord(record: Omit<PlaytestRunRecord, 'recordHash'>): string {
  return createHash('sha256').update(stableStringify(record)).digest('hex');
}
