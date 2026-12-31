/**
 * December · ENSO 适配器（W-116）
 *
 * 这是 December 对外的**唯一 AI 入口**。旧 `aigame.ts` 的透传契约已从包根导出中摘除，
 * 它的残留理由与后续处置见 `docs/工单/W-116-自检报告-小美-20261212.md`。
 *
 * 分层：
 *   projection.ts  —— 语义投影（六规则在此实现，是唯一读引擎内部结构的地方）
 *   provider.ts    —— 协议接线（describe / snapshot / actions / act / reset）
 *
 * 三条终极判据见 `provider.ts` 文件头。
 */

export {
  DecProjectionError,
  asRecord,
  logicalFrame,
  logicalFrameFromSteps,
  readAimState,
  readBossState,
  readBoolean,
  readNavigationState,
  readNumber,
  readOptionalNumber,
  readOptionalString,
  readPoint,
  readString,
  remainingFrames,
  roundGameUnit,
  sortedEntries,
  type DecAimState,
  type DecBossState,
  type DecNavigationState,
  type DecPoint,
} from './projection.js';

export {
  DECENSO_ACTION_KINDS,
  DecemberEnsoProvider,
  EnsoInvalidSeedError,
  createDecemberEnsoProvider,
  type DecEnsoActionKind,
  type DecemberEnsoOptions,
} from './provider.js';
