/**
 * Mild Winter · L1 运行时
 *
 * 固定步 RunLoop + 确定性门禁（W-001）。
 * 依据 `docs/02-运行时规范.md` v1.0；边界见工单第八节。
 *
 * 入口只做导出——与 `@mildwinter/enso` 同一约定。
 */

export {
  DEFAULT_RUNLOOP_CONFIG,
  NEAR_TICK_RATIO_EPSILON,
  RunLoop,
  RunLoopError,
  type AdvanceResult,
  type OverflowPolicy,
  type RunLoopConfig,
  type TickContext,
  type TickHooks,
} from './runloop.js';

export { GameClock } from './clock.js';

export {
  AiDriver,
  DEFAULT_SAMPLING_POLICY,
  QueueInputSource,
  ScriptedInputSource,
  resolveSamplingPolicy,
  shouldSample,
  type AiInputSource,
  type InputSource,
  type SamplingPolicy,
} from './input-source.js';

export {
  SnapshotError,
  assertRestorable,
  captureRuntimeSnapshot,
  checkRuntimeSnapshot,
  type PendingIntent,
  type RuntimeSnapshot,
  type SnapshotCheck,
  type SnapshotRejectReason,
  type SnapshotSource,
} from './snapshot.js';

// ---- W-255 官方宿主泵与 Provider 绑定面（runtime 核心，非协议原语） ----
export {
  EnsoHostPumpError,
  createEnsoHostPump,
  type EnsoHostPump,
  type EnsoHostPumpErrorCode,
  type EnsoHostPumpInput,
  type EnsoHostPumpOptions,
  type EnsoHostPumpSource,
  type HostPumpActionRecord,
  type HostPumpLoopOwnership,
  type HostPumpSampleKind,
  type HostPumpSampleRecord,
} from './host/host-pump.js';

// ---- W-273 HB-12 可选宿主控制面类型（type-only，非协议原语） ----
// 只声明类型，不新增任何运行时导出值；`captureControl`/`restoreControl` 是五方法之外的
// 可选扩展面，**不进** `EnsoProvider`。
export {
  type EnsoHostControl,
  type EnsoHostControlCapable,
  type EnsoHostControlInput,
  type EnsoHostControlIntent,
} from './host/host-control.js';

// ---- W-249 宿主工具（B4/B5，非协议原语） ----
export {
  ActionCursorError,
  createActionCursor,
  type ActionCursor,
  type ActionCursorCheckpoint,
  type ActionCursorHost,
  type ActionCursorRejectReason,
  type ActionCursorRestoreResult,
  type ActionLogEntry,
} from './host/action-cursor.js';

export {
  createEnsoHttpBridge,
  type BridgeAck,
  type BridgeActionOutcome,
  type BridgeConfig,
  type BridgeConfigPatch,
  type BridgeDeliveryResult,
  type BridgeErrorCode,
  type BridgeHelloInput,
  type BridgeHelloResult,
  type BridgePullResult,
  type BridgePushInput,
  type BridgePushResult,
  type BridgeQueuedCommand,
  type BridgeStatus,
  type ConfigAckResult,
  type ConfigSubmitResult,
  type EnsoHttpBridge,
  type EnsoHttpBridgeOptions,
  type OpQueryResult,
  type OpQueryStatus,
} from './host/enso-http-bridge.js';

export {
  createRenderThrottle,
  type RenderThrottle,
  type RenderThrottleOptions,
} from './host/render-throttle.js';

// ---- W-312 K-07 `stepUntil` 条件推进外层组合辅助（宿主工具，非协议原语） ----
export {
  stepUntil,
  type StepUntilOptions,
  type StepUntilPump,
  type StepUntilReason,
  type StepUntilResult,
} from './host/step-until.js';

// ---- W-313 K-06 expectedFrame 陈旧观测外层守卫（宿主工具，非协议原语） ----
export {
  ExpectedFrameGuardError,
  checkExpectedFrame,
  type ExpectedFrameCheckOptions,
  type ExpectedFrameCheckPass,
  type ExpectedFrameCheckReject,
  type ExpectedFrameCheckResult,
  type ExpectedFrameParamField,
  type ExpectedFrameRejectReason,
} from './host/observation-guard.js';
