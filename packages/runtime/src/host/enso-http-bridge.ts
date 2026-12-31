/**
 * 共享 HTTP ENSO 桥适配器 —— W-249 B5（宿主工具，非协议原语）
 *
 * 从《鹈鹕外卖员》`serve.mjs` 的实践里提炼**与具体游戏无关**的那部分时序状态机：
 *   动作请求排队 → 页面在帧边界消费 → 按 batchId 回执；无页面/超时/页面更换都必须
 *   给客户端明确结果，不许「假在线」或静默丢单；配置提交**先校验、后待确认**，
 *   失败可重试且不落脏账；模式切换/reset 要原子地清掉旧待消费命令。
 *
 * 设计边界（与工单一致）：
 *   - 不引入网络框架/新依赖——本模块是**纯状态机**，HTTP 由宿主用 node:http 等自接；
 *   - 不改 ENSO 五方法、不加第六方法、不把桥状态塞进 `state` 真值快照；
 *   - 保持 127.0.0.1 本地信任模型：不做认证、不设计公网暴露；
 *   - 不要求替代现有 `serve.mjs`——给出明确 API、测试与接入示例（见模块尾注释）。
 *
 * 时序建议（渲染/仿真解耦）：
 *   - 页面主循环用固定步推进仿真，渲染单独节流（可用 `createRenderThrottle`），
 *     绝不让「等渲染画完」阻塞回执推送——先推 back ack/状态，再触发下一帧渲染；
 *   - 同一页面实例的 push 用单调 `pushSeq`，乱序/旧实例推送一律丢弃；
 *   - `pull` 返回的命令按 `cmdId` 升序，页面逐条在帧边界消费并回 ack（batchId 对应），
 *     ack 可以乱序到达，桥按 batchId 精确解耦，不串结果。
 */
import type { EnsoAction } from '@mildwinter/enso';

export type BridgeErrorCode =
  | 'browser-not-connected'
  | 'ack-timeout'
  | 'page-replaced'
  | 'superseded'
  | 'disposed'
  | 'queue-full'
  | 'invalid-actions'
  | 'invalid-seed'
  | 'invalid-config'
  | 'stale-instance'
  | 'stale-push'
  | 'no-pending-config'
  | 'stale-config'
  | 'page-error';

export interface BridgeConfig {
  readonly controlMode: string;
  readonly policyId?: string;
  readonly speedMultiplier: number;
  readonly paused: boolean;
  /** 已提交配置的序号（单调递增）。 */
  readonly configSeq: number;
}

export interface BridgeConfigPatch {
  readonly controlMode?: string;
  readonly policyId?: string;
  readonly speedMultiplier?: number;
  readonly paused?: boolean;
}

/** 页面回执里的逐动作结果（语义由游戏定义，桥只透传）。 */
export type BridgeActionOutcome = Readonly<Record<string, unknown>>;

export interface BridgeAck {
  readonly batchId: number;
  readonly cmdId?: number;
  readonly type?: string;
  readonly error?: string;
  readonly outcomes?: readonly BridgeActionOutcome[];
  readonly snapshot?: unknown;
  readonly status?: unknown;
}

export interface BridgeQueuedCommand {
  readonly cmdId: number;
  readonly batchId: number;
  readonly type: 'act' | 'reset';
  readonly actions?: readonly EnsoAction[];
  readonly seed?: number;
}

export interface BridgeDeliveryResult {
  readonly ok: boolean;
  readonly live: boolean;
  readonly queued: boolean;
  readonly error?: BridgeErrorCode;
  readonly cmdId?: number;
  readonly batchId?: number;
  readonly type?: 'act' | 'reset';
  readonly results?: readonly BridgeActionOutcome[];
  readonly snapshot?: unknown;
  readonly message?: string;
}

export interface BridgeHelloInput {
  readonly pageInstanceId: string;
  readonly descriptor?: unknown;
  readonly url?: string;
  readonly speedMultiplier?: number;
  readonly nowMs?: number;
}

export interface BridgePushInput {
  readonly pageInstanceId: string;
  readonly pushSeq: number;
  readonly snapshot?: unknown;
  readonly status?: unknown;
  readonly acks?: readonly BridgeAck[];
  readonly nowMs?: number;
}

export interface BridgePullResult {
  readonly ok: true;
  readonly items: readonly BridgeQueuedCommand[];
  /** 页面应采用的配置（有待确认配置时给待确认值，否则给已提交值）。 */
  readonly config: BridgeConfig;
  readonly committedSeq: number;
  readonly pendingConfig: boolean;
}

export interface BridgeHelloResult {
  readonly ok: true;
  readonly pageInstanceId: string;
  readonly epoch: number;
  readonly config: BridgeConfig;
  readonly committedSeq: number;
  readonly pendingConfig: boolean;
  readonly clearedCommands: number;
}

export interface BridgePushResult {
  readonly ok: boolean;
  readonly error?: 'stale-instance' | 'stale-push';
  readonly resolved: number;
  readonly duplicateAcks: number;
  readonly ignoredAcks: number;
}

export interface ConfigSubmitResult {
  readonly ok: boolean;
  readonly error?: BridgeErrorCode;
  readonly detail?: string;
  readonly configSeq?: number;
  readonly config?: BridgeConfig;
}

export interface ConfigAckResult {
  readonly ok: boolean;
  readonly error?: BridgeErrorCode;
  readonly committed: boolean;
  readonly pending: boolean;
  readonly configSeq?: number;
}

export interface BridgeStatus {
  readonly connected: boolean;
  readonly pageInstanceId: string;
  readonly epoch: number;
  readonly queuedCommands: number;
  readonly pendingWaits: number;
  readonly lateAcks: number;
  readonly duplicateAcks: number;
  readonly config: BridgeConfig;
  readonly pendingConfig: BridgeConfig | null;
  readonly lastHelloMs: number;
  readonly lastPushMs: number;
  readonly lastPushSeq: number;
}

export interface EnsoHttpBridgeOptions {
  /** 墙钟注入（必传）：门禁 5 禁裸 Date.now/墙钟，由宿主在自己的非 src 层接 Date.now。 */
  readonly now: () => number;
  /** 连接新鲜度窗口（毫秒）；默认 2000。 */
  readonly connectionTimeoutMs?: number;
  /** 待消费命令队列上限；默认 2000。 */
  readonly maxCommands?: number;
  /** 最近回执缓存条数（用于重复 ack 去重与审计）；默认 300。 */
  readonly maxRecentAcks?: number;
  /** 单次 pull 最多返回条数；默认 50。 */
  readonly maxCommandsPerPull?: number;
  /** 默认等待回执毫秒数；默认 1200。 */
  readonly defaultWaitMs?: number;
  /** 单次等待上限毫秒数；默认 8000。 */
  readonly maxWaitMs?: number;
  /** 允许的控制模式；默认 policy/external/manual/assist。 */
  readonly allowedControlModes?: readonly string[];
  readonly minSpeedMultiplier?: number;
  readonly maxSpeedMultiplier?: number;
  /** 初始已提交配置（不含 configSeq）。 */
  readonly initialConfig?: Omit<BridgeConfig, 'configSeq'>;
}

export interface EnsoHttpBridge {
  /** 页面 hello：新实例会推进 epoch、清旧队列、丢弃待确认配置（已提交配置保留）。 */
  hello(input: BridgeHelloInput): BridgeHelloResult;
  /** 页面拉取：按 cmdId 升序返回未消费命令（≤maxCommandsPerPull）。 */
  pull(sinceCmdId: number, nowMs?: number): BridgePullResult;
  /** 页面推送：快照/状态/回执；旧实例或旧 pushSeq 一律丢弃。 */
  push(input: BridgePushInput): BridgePushResult;
  /** 当前是否有页面在线（推送新鲜或 hello 新鲜）。 */
  connected(nowMs?: number): boolean;
  /** 下发一批动作（与游戏无关的排队/回执语义）。 */
  enqueueAct(actions: readonly EnsoAction[], options?: { readonly waitMs?: number }): Promise<BridgeDeliveryResult>;
  /** 下发重开一局。 */
  enqueueReset(seed?: number, options?: { readonly waitMs?: number }): Promise<BridgeDeliveryResult>;
  /** 提交配置：先校验，置为待确认；不改变已提交配置。 */
  submitConfig(patch: BridgeConfigPatch): ConfigSubmitResult;
  /** 页面确认配置：applied=true 才落账；模式变化会原子清掉旧待消费命令。 */
  ackConfig(input: { readonly pageInstanceId: string; readonly configSeq: number; readonly applied: boolean }): ConfigAckResult;
  status(): BridgeStatus;
  /** 关停：所有等待中的请求明确以 disposed 结束。 */
  dispose(): void;
}

interface PendingWait {
  readonly cmdId: number;
  readonly type: 'act' | 'reset';
  readonly resolve: (result: BridgeDeliveryResult) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clampWait(value: number | undefined, fallback: number, max: number): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(Math.max(0, n), max);
}

/**
 * 创建一个桥状态机。宿主把 HTTP 请求映射到 `hello` / `pull` / `push` / `enqueue*` / `submitConfig` / `ackConfig`。
 */
export function createEnsoHttpBridge(options: EnsoHttpBridgeOptions): EnsoHttpBridge {
  const now = options.now;
  const connectionTimeoutMs = options.connectionTimeoutMs ?? 2000;
  const maxCommands = options.maxCommands ?? 2000;
  const maxRecentAcks = options.maxRecentAcks ?? 300;
  const maxCommandsPerPull = options.maxCommandsPerPull ?? 50;
  const defaultWaitMs = options.defaultWaitMs ?? 1200;
  const maxWaitMs = options.maxWaitMs ?? 8000;
  const allowedModes = options.allowedControlModes ?? ['policy', 'external', 'manual', 'assist'];
  const minSpeed = options.minSpeedMultiplier ?? 0.25;
  const maxSpeed = options.maxSpeedMultiplier ?? 16;

  let config: BridgeConfig = {
    controlMode: options.initialConfig?.controlMode ?? 'policy',
    ...(options.initialConfig?.policyId !== undefined ? { policyId: options.initialConfig.policyId } : {}),
    speedMultiplier: options.initialConfig?.speedMultiplier ?? 1,
    paused: options.initialConfig?.paused ?? false,
    configSeq: 1,
  };
  let pendingConfig: BridgeConfig | null = null;

  let pageInstanceId = '';
  let epoch = 0;
  let lastHelloMs = 0;
  let lastPushMs = 0;
  let lastPushSeq = 0;
  let snapshot: unknown = null;
  let pageStatus: unknown = null;
  let descriptor: unknown = null;
  let pageUrl = '';

  let commands: BridgeQueuedCommand[] = [];
  const pending = new Map<number, PendingWait>();
  const recentAcks = new Map<number, BridgeDeliveryResult>();
  let nextCmdId = 1;
  let nextBatchId = 1;
  let lateAcks = 0;
  let duplicateAcks = 0;
  let disposed = false;

  const isConnected = (atMs: number): boolean => {
    if (disposed) return false;
    if (pageInstanceId === '') return false;
    if (lastPushMs > 0) return atMs - lastPushMs < connectionTimeoutMs;
    return lastHelloMs > 0 && atMs - lastHelloMs < connectionTimeoutMs;
  };

  const effectiveConfig = (): BridgeConfig => pendingConfig ?? config;

  const rememberAck = (batchId: number, result: BridgeDeliveryResult): void => {
    recentAcks.set(batchId, result);
    while (recentAcks.size > maxRecentAcks) {
      const first = recentAcks.keys().next().value;
      if (first === undefined) break;
      recentAcks.delete(first);
    }
  };

  const resolveWait = (batchId: number, result: BridgeDeliveryResult, late: boolean): boolean => {
    const waiter = pending.get(batchId);
    if (!waiter) {
      if (late) lateAcks++;
      return false;
    }
    clearTimeout(waiter.timer);
    pending.delete(batchId);
    waiter.resolve({ ...result, cmdId: waiter.cmdId, batchId, type: waiter.type });
    return true;
  };

  /** 清空未消费命令：等待中的请求以明确错误结束（不是假成功）。 */
  const clearCommands = (reason: BridgeErrorCode, live: boolean): number => {
    const cleared = commands.length;
    commands = [];
    for (const [batchId, waiter] of [...pending.entries()]) {
      clearTimeout(waiter.timer);
      pending.delete(batchId);
      waiter.resolve({ ok: false, live, queued: true, error: reason, cmdId: waiter.cmdId, batchId, type: waiter.type });
    }
    return cleared;
  };

  const deliveryFromAck = (ack: BridgeAck): BridgeDeliveryResult => {
    const ok = !ack.error;
    return {
      ok,
      live: true,
      queued: false,
      type: ack.type === 'reset' ? 'reset' : 'act',
      ...(ok ? {} : { error: 'page-error' as BridgeErrorCode, message: typeof ack.error === 'string' ? ack.error : '页面回执失败' }),
      ...(ack.outcomes !== undefined ? { results: ack.outcomes } : {}),
      ...(ack.snapshot !== undefined ? { snapshot: ack.snapshot } : {}),
    };
  };

  const hello = (input: BridgeHelloInput): BridgeHelloResult => {
    const at = input.nowMs ?? now();
    const nextId = typeof input.pageInstanceId === 'string' ? input.pageInstanceId : '';
    if (nextId === '') throw new Error('hello 需要非空 pageInstanceId');
    let cleared = 0;
    if (pageInstanceId === '' || nextId !== pageInstanceId) {
      // 新页面实例：旧队列/旧待确认配置/旧快照全部作废，避免串局。
      epoch += 1;
      cleared = clearCommands('page-replaced', false);
      pendingConfig = null;
      lastPushSeq = 0;
      lastPushMs = 0;
      snapshot = null;
      pageStatus = null;
    }
    pageInstanceId = nextId;
    lastHelloMs = at;
    if (input.descriptor !== undefined) descriptor = input.descriptor;
    if (typeof input.url === 'string') pageUrl = input.url;
    if (typeof input.speedMultiplier === 'number' && Number.isFinite(input.speedMultiplier)
      && input.speedMultiplier >= minSpeed && input.speedMultiplier <= maxSpeed
      && pendingConfig === null) {
      // 页面自报倍速只在没有待确认配置时作为已提交配置修正（与 serve 行为一致）。
      config = { ...config, speedMultiplier: input.speedMultiplier, configSeq: config.configSeq + 1 };
    }
    return {
      ok: true,
      pageInstanceId,
      epoch,
      config: effectiveConfig(),
      committedSeq: config.configSeq,
      pendingConfig: pendingConfig !== null,
      clearedCommands: cleared,
    };
  };

  const pull = (sinceCmdId: number, nowMs?: number): BridgePullResult => {
    const at = nowMs ?? now();
    if (pageInstanceId !== '') lastHelloMs = at;
    const since = Number.isFinite(sinceCmdId) ? Math.max(0, Math.floor(sinceCmdId)) : 0;
    const items = commands.filter((c) => c.cmdId > since).slice(0, maxCommandsPerPull);
    return {
      ok: true,
      items,
      config: effectiveConfig(),
      committedSeq: config.configSeq,
      pendingConfig: pendingConfig !== null,
    };
  };

  const push = (input: BridgePushInput): BridgePushResult => {
    if (input.pageInstanceId !== pageInstanceId || pageInstanceId === '') {
      return { ok: false, error: 'stale-instance', resolved: 0, duplicateAcks: 0, ignoredAcks: 0 };
    }
    const pushSeq = Number.isInteger(input.pushSeq) ? input.pushSeq : -1;
    if (pushSeq < lastPushSeq) {
      return { ok: false, error: 'stale-push', resolved: 0, duplicateAcks: 0, ignoredAcks: 0 };
    }
    const at = input.nowMs ?? now();
    lastPushSeq = pushSeq;
    lastPushMs = at;
    lastHelloMs = at;
    if (input.snapshot !== undefined) snapshot = input.snapshot;
    if (input.status !== undefined) pageStatus = input.status;

    let resolved = 0;
    let duplicates = 0;
    let ignored = 0;
    const acks = Array.isArray(input.acks) ? input.acks : [];
    for (const ack of acks) {
      if (!isRecord(ack) || !Number.isInteger(ack['batchId'])) { ignored++; continue; }
      const typed = ack as unknown as BridgeAck;
      const batchId = typed.batchId;
      if (recentAcks.has(batchId)) { duplicates++; continue; }
      const result = deliveryFromAck(typed);
      rememberAck(batchId, result);
      const wasPending = resolveWait(batchId, result, true);
      if (wasPending) resolved++;
      // 已回执的命令出队（含晚到回执）：queuedCommands 只反映尚未被确认的命令。
      const idx = commands.findIndex((c) => c.batchId === batchId);
      if (idx >= 0) commands.splice(idx, 1);
      if (result.type === 'reset' && result.ok) {
        // reset 成功：旧世界的待消费命令作废，快照清到下次推送。
        clearCommands('superseded', true);
        snapshot = null;
      }
    }
    return { ok: true, resolved, duplicateAcks: duplicates, ignoredAcks: ignored };
  };

  const enqueue = (
    type: 'act' | 'reset',
    payload: { actions?: readonly EnsoAction[]; seed?: number },
    waitMsOption: number | undefined,
  ): Promise<BridgeDeliveryResult> => {
    if (disposed) return Promise.resolve({ ok: false, live: false, queued: false, error: 'disposed', type });
    if (type === 'act' && (!Array.isArray(payload.actions) || payload.actions.length === 0)) {
      return Promise.resolve({ ok: false, live: false, queued: false, error: 'invalid-actions', type });
    }
    if (type === 'reset' && payload.seed !== undefined
      && (!Number.isInteger(payload.seed) || (payload.seed as number) < 0)) {
      return Promise.resolve({ ok: false, live: false, queued: false, error: 'invalid-seed', type });
    }
    const at = now();
    const live = isConnected(at);
    // 关键修复（W-242 B-3 教训）：无页面时**无论 waitMs 是否为 0** 都明确报错，
    // 不入队、不返回 live:true，避免动作被新页面 hello 静默清掉。
    if (!live) {
      return Promise.resolve({
        ok: false,
        live: false,
        queued: false,
        error: 'browser-not-connected',
        type,
        message: '游戏页面未连接；动作未入队。请先打开游戏页面或改用无头接口。',
      });
    }
    if (commands.length >= maxCommands) {
      return Promise.resolve({ ok: false, live: true, queued: false, error: 'queue-full', type });
    }
    const waitMs = clampWait(waitMsOption, defaultWaitMs, maxWaitMs);
    const cmdId = nextCmdId++;
    const batchId = nextBatchId++;
    const command: BridgeQueuedCommand = {
      cmdId,
      batchId,
      type,
      ...(type === 'act' ? { actions: payload.actions } : {}),
      ...(type === 'reset' && payload.seed !== undefined ? { seed: payload.seed } : {}),
    };
    commands.push(command);
    if (commands.length > maxCommands) commands.splice(0, commands.length - maxCommands);
    if (waitMs === 0) {
      return Promise.resolve({ ok: true, live: true, queued: true, cmdId, batchId, type });
    }
    return new Promise<BridgeDeliveryResult>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(batchId);
        resolve({
          ok: false,
          live: isConnected(now()),
          queued: true,
          error: 'ack-timeout',
          cmdId,
          batchId,
          type,
          message: `等待 ${waitMs}ms 未收到页面回执；动作可能已入队/已消费，请查快照确认`,
        });
      }, waitMs);
      pending.set(batchId, { cmdId, type, resolve, timer });
    });
  };

  const submitConfig = (patch: BridgeConfigPatch): ConfigSubmitResult => {
    if (disposed) return { ok: false, error: 'disposed' };
    if (!isRecord(patch)) return { ok: false, error: 'invalid-config', detail: 'patch 必须是对象' };
    const p = patch as unknown as BridgeConfigPatch;
    const keys = Object.keys(p);
    for (const key of keys) {
      if (!['controlMode', 'policyId', 'speedMultiplier', 'paused'].includes(key)) {
        return { ok: false, error: 'invalid-config', detail: `未知配置键：${key}` };
      }
    }
    if (p.controlMode !== undefined && (typeof p.controlMode !== 'string' || !allowedModes.includes(p.controlMode))) {
      return { ok: false, error: 'invalid-config', detail: `controlMode 须为 ${allowedModes.join('/')}` };
    }
    if (p.policyId !== undefined && (typeof p.policyId !== 'string' || p.policyId.length === 0)) {
      return { ok: false, error: 'invalid-config', detail: 'policyId 须为非空字符串' };
    }
    const speed = p.speedMultiplier;
    if (speed !== undefined && (!Number.isFinite(speed) || speed < minSpeed || speed > maxSpeed)) {
      return { ok: false, error: 'invalid-config', detail: `speedMultiplier 须在 ${minSpeed}..${maxSpeed}` };
    }
    if (p.paused !== undefined && typeof p.paused !== 'boolean') {
      return { ok: false, error: 'invalid-config', detail: 'paused 须为布尔' };
    }
    const base = pendingConfig ?? config;
    const next: BridgeConfig = {
      ...base,
      ...(p.controlMode !== undefined ? { controlMode: p.controlMode } : {}),
      ...(p.policyId !== undefined ? { policyId: p.policyId } : {}),
      ...(speed !== undefined ? { speedMultiplier: speed } : {}),
      ...(p.paused !== undefined ? { paused: p.paused } : {}),
      configSeq: base.configSeq + 1,
    };
    pendingConfig = next;
    return { ok: true, configSeq: next.configSeq, config: next };
  };

  const ackConfig = (input: { pageInstanceId: string; configSeq: number; applied: boolean }): ConfigAckResult => {
    if (disposed) return { ok: false, error: 'disposed', committed: false, pending: false };
    if (input.pageInstanceId !== pageInstanceId || pageInstanceId === '') {
      return { ok: false, error: 'stale-instance', committed: false, pending: pendingConfig !== null };
    }
    if (pendingConfig === null) {
      return { ok: false, error: 'no-pending-config', committed: false, pending: false };
    }
    if (input.configSeq !== pendingConfig.configSeq) {
      return { ok: false, error: 'stale-config', committed: false, pending: true };
    }
    if (input.applied !== true) {
      // 失败可重试：待确认配置保留，已提交配置不动。
      return { ok: true, committed: false, pending: true, configSeq: pendingConfig.configSeq };
    }
    const previousMode = config.controlMode;
    config = pendingConfig;
    pendingConfig = null;
    if (config.controlMode !== previousMode) {
      // 模式切换原子性：旧模式下排队的命令不再执行。
      clearCommands('superseded', true);
    }
    return { ok: true, committed: true, pending: false, configSeq: config.configSeq };
  };

  const status = (): BridgeStatus => ({
    connected: isConnected(now()),
    pageInstanceId,
    epoch,
    queuedCommands: commands.length,
    pendingWaits: pending.size,
    lateAcks,
    duplicateAcks,
    config,
    pendingConfig,
    lastHelloMs,
    lastPushMs,
    lastPushSeq,
  });

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearCommands('disposed', false);
    recentAcks.clear();
    pageInstanceId = '';
    lastHelloMs = 0;
    lastPushMs = 0;
    snapshot = null;
    pageStatus = null;
  };

  return {
    hello,
    pull,
    push,
    connected: (nowMs?: number) => isConnected(nowMs ?? now()),
    enqueueAct: (actions, opts) => enqueue('act', { actions }, opts?.waitMs),
    enqueueReset: (seed, opts) => enqueue('reset', seed === undefined ? {} : { seed }, opts?.waitMs),
    submitConfig,
    ackConfig,
    status,
    dispose,
  };
}

// ---------------------------------------------------------------------------
// 接入示例（宿主侧，不要求立刻替换 serve.mjs）：
//
// const bridge = createEnsoHttpBridge({ initialConfig: { controlMode: 'policy', speedMultiplier: 1, paused: false } });
// GET  /api/enso/status   -> res.json(bridge.status())
// POST /api/enso/mode     -> res.json(bridge.submitConfig(body))        // 待页面 ack 才落账
// POST /api/enso/act      -> res.json(await bridge.enqueueAct(body.actions, { waitMs: body.waitMs }))
// POST /api/enso/reset    -> res.json(await bridge.enqueueReset(body.seed, { waitMs: body.waitMs }))
// 页面侧：
//   POST /__bridge/hello  -> bridge.hello({ pageInstanceId, descriptor })
//   GET  /__bridge/pull   -> bridge.pull(since)
//   POST /__bridge/push   -> bridge.push({ pageInstanceId, pushSeq, snapshot, status, acks })
//   配置应用成功/失败后 -> bridge.ackConfig({ pageInstanceId, configSeq, applied })
//
// 渲染/仿真解耦建议：固定步推进仿真；渲染用 createRenderThrottle 自适应降频，
// 但 ack/状态推送不要等渲染完成——先 ack，再画下一帧。
// ---------------------------------------------------------------------------
