/**
 * ENSO（恩索）· 协议层
 *
 * 入口只做导出。协议不依赖引擎、渲染、浏览器。
 */

export {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoPhase,
  type EnsoProvider,
  type EnsoRejectReason,
  type EnsoResult,
  type EnsoSamplingPolicy,
  type EnsoSnapshot,
  type EnsoStatus,
  type EnsoTimeModel,
} from './types.js';

export {
  checkActions,
  checkDescriptor,
  checkSerializable,
  checkSnapshot,
  validateProvider,
  type CheckResult,
  type Violation,
} from './validate.js';

// W-134（D-026 丙′）：快照出口守卫。协议包侧纯函数，零引擎依赖。
export {
  EnsoActionsRejectedError,
  EnsoResultRejectedError,
  EnsoSnapshotRejectedError,
  guardProvider,
  isGuardedProvider,
} from './guard.js';

// W-237（Q2 终裁）：生命周期守卫非侵入句柄（五方法不增第六法）。
export {
  EnsoLifecycleError,
  guardLifecycle,
  type EnsoLifecycleHandle,
} from './lifecycle.js';

// W-153（D-030）：ENSO 回放信封（类型 + wrap/unwrap/validate 纯函数）。
export {
  EnsoReplayShapeError,
  validateEnsoReplay,
  unwrapEnsoReplay,
  wrapEnsoReplay,
  type EnsoReplay,
  type EnsoReplayClock,
  type EnsoReplayFrame,
  type EnsoReplayMeta,
  type UnwrappedEnsoReplay,
  type WrapEnsoReplayOptions,
} from './replay.js';

// W-300（K-41 单 B）：协议快照分支标准四键回放载荷 helper（构造 / 形状校验 / 真实发生史录制器）。
export {
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  validateEnsoProtocolReplayPayload,
  type EnsoProtocolActionRecord,
  type EnsoProtocolDecisionLogEntry,
  type EnsoProtocolPayloadValidation,
  type EnsoProtocolReplayChecks,
  type EnsoProtocolReplayPayload,
  type EnsoMalformedActionPolicy,
  type EnsoRawActionDigest,
  type EnsoReplayActionRecorder,
  type EnsoReplayActionRecorderOptions,
  type EnsoTerminalActPolicy,
} from './replay-payload.js';

// W-309（K-51）：浏览器安全协议回放重演器（默认复用 K-50 纯 TS sha256Hex）。
export {
  ENSO_PROTOCOL_REPLAY_DIAGNOSIS,
  replayEnsoProtocolReplay,
  type EnsoProtocolReplayDivergence,
  type EnsoProtocolReplayFailureReason,
  type EnsoProtocolReplayFailureStage,
  type EnsoProtocolReplayOptions,
  type EnsoProtocolReplayOutcome,
} from './protocol-replay.js';

// ---- W-315 K-45 自写 realtime Provider 可组合骨架工厂（可选公开 helper，非协议原语、不改五方法） ----
export {
  createRealtimeEnsoProvider,
  type RealtimeEnsoProvider,
  type RealtimeEnsoProviderConfig,
  type RealtimeEnsoProviderRunContext,
  type RealtimeEnsoProviderSnapshotContent,
  type RealtimeEnsoProviderValidationContext,
} from './provider-skeleton.js';
