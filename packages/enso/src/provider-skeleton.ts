/**
 * `createRealtimeEnsoProvider` —— K-45 / W-315（阶段二十五）
 *
 * 为自写 realtime 混合真值 Provider 提供的可组合协议骨架：作者只提供纯规则回调与声明，
 * 骨架统一固定五方法、拒绝全序、意图队列与固定步边界消费、reset／重建、快照同源与只读、
 * 真值存读与表现类附加数据的隔离边界。
 *
 * 协议边界：
 *   - 不改 `EnsoProvider` 五方法、不加第六方法；`stepFrame`／`restoreSnapshot`／`saveExtra`／`loadExtra`
 *     只存在于本工厂返回的类型上，是**非协议辅助方法**。
 *   - 纯 TS、浏览器安全：仅依赖既有 `@mildwinter/shared/canonicalize` 的 `stableStringify`、
 *     本包既有 `checkSnapshot` 与协议类型；不新增依赖，不读取系统时钟或全局随机源。
 *   - 本期仅支持 `timeModel: 'realtime'`；`describe().timeModel` 固定 `'realtime'`。
 *
 * 依据：`docs/工单/阶段二十五-K45契约预审裁定-小月-20270102.md`（开线批复 `496ca52d`）与
 * `docs/工单/W-315-阶段二十五-K45-createRealtimeEnsoProvider骨架工厂核心-小美-20270102.md`。
 */

import { stableStringify } from '@mildwinter/shared/canonicalize';
import { checkSnapshot } from './validate.js';
import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoRejectReason,
  type EnsoResult,
  type EnsoSnapshot,
  type EnsoStatus,
} from './types.js';

/** 骨架回调的固定步运行上下文。`frame` 为本次操作前的逻辑帧号。 */
export interface RealtimeEnsoProviderRunContext {
  readonly seed: number;
  readonly frame: number;
  readonly dt: number;
}

/** `validateParams`／`checkPrecondition` 的上下文（附当前协议快照）。 */
export interface RealtimeEnsoProviderValidationContext extends RealtimeEnsoProviderRunContext {
  readonly snapshot: EnsoSnapshot;
}

/** `snapshotOf` 返回的游戏侧快照片段（`frame` 与 `pendingIntents` 由骨架统一装配）。 */
export interface RealtimeEnsoProviderSnapshotContent {
  readonly status: EnsoStatus;
  readonly state: Readonly<Record<string, unknown>>;
}

/**
 * `createRealtimeEnsoProvider` 的配置。除声明字段与必需回调外均为可选。
 *
 * 真值铁律：凡影响后续行为、随机数、终局或 checksum 的状态（含未消费意图队列）必须由
 * `snapshotOf` 投影进入 `EnsoSnapshot.state`；`saveExtra`／`loadExtra` 只承载不影响协议
 * 行为的表现类附加数据。
 */
export interface RealtimeEnsoProviderConfig<TState, TEngine = undefined> {
  /** 稳定描述 id（非空字符串）。 */
  readonly id: string;
  /** 游戏业务说明段；骨架自动追加现行协议标准段。 */
  readonly summary: string;
  /** 声明动作全集（非空、去重、非空字符串）。 */
  readonly actionKinds: readonly string[];
  /** 是否承诺确定性；默认 `true`。 */
  readonly deterministic?: boolean;
  /** 每个固定步的常量时间秒；默认 `1/60`，须为正有限数。 */
  readonly dt?: number;
  /** 每次构造／reset 时新建的引擎实例工厂（支持多层子类引擎的整实例重建）。 */
  readonly createEngine?: (seed: number) => TEngine;
  /** 按种子创建一份全新的游戏状态；不得原地复用上一局状态。 */
  readonly initialState: (seed: number, engine?: TEngine) => TState;
  /** 初始状态创建后的配置重放钩子（纯返回新状态）；构造与 reset 都会调用。 */
  readonly applyGameConfig?: (state: TState, ctx: RealtimeEnsoProviderRunContext) => TState;
  /** 把游戏状态投影成 `{ status, state }`；`status`／`state` 须单一同源。 */
  readonly snapshotOf: (state: TState, ctx: RealtimeEnsoProviderRunContext) => RealtimeEnsoProviderSnapshotContent;
  /** 返回当前 `playing` 相位的可提交动作列表（非 `playing` 时骨架直接返回空数组）。 */
  readonly actions: (state: TState, ctx: RealtimeEnsoProviderRunContext) => readonly EnsoAction[];
  /** 从去掉骨架保留键 `pendingIntents` 的游戏快照状态纯重建游戏状态。 */
  readonly restoreState: (
    snapshotState: Readonly<Record<string, unknown>>,
    ctx: RealtimeEnsoProviderRunContext,
  ) => TState;
  /** 可选的游戏级快照状态校验；返回 `false` 或抛错均视为坏档。 */
  readonly validateSnapshotState?: (snapshot: EnsoSnapshot) => boolean | undefined;
  /** 每个固定步边界调用一次：接收当前边界意图只读副本并返回新游戏状态（纯回调）。 */
  readonly onBoundary: (
    state: TState,
    intents: readonly EnsoAction[],
    ctx: RealtimeEnsoProviderRunContext,
  ) => TState;
  /** 可选的同边界意图预合并纯函数（缺省恒等原序、不隐式丢弃）。 */
  readonly mergeIntents?: (
    intents: readonly EnsoAction[],
    ctx: RealtimeEnsoProviderRunContext,
  ) => readonly EnsoAction[];
  /** `invalid-params` 层的游戏参数结构校验：返回 `false` 或抛错均转 `invalid-params`。 */
  readonly validateParams?: (
    action: EnsoAction,
    ctx: RealtimeEnsoProviderValidationContext,
  ) => boolean | undefined;
  /** `precondition` 层业务前置钩子；`false`／`'precondition'`／已声明的 `'rate-limited'`。 */
  readonly checkPrecondition?: (
    action: EnsoAction,
    ctx: RealtimeEnsoProviderValidationContext,
  ) => boolean | undefined | 'precondition' | 'rate-limited';
  /** 扩展顶层动作键白名单（默认只允许 `kind`／`params`／`label`）。 */
  readonly extraActionKeys?: readonly string[];
  /** 是否支持 `params.pressed === false`；默认 `false`（该值在 `invalid-params` 拒绝）。 */
  readonly acceptPressedFalse?: boolean;
  /** 是否启用过滤型 `not-available` 层；默认 `false`。 */
  readonly filterUnavailable?: boolean;
  /** 是否允许前置钩子显式返回 `'rate-limited'`；默认 `false`。 */
  readonly allowRateLimited?: boolean;
  /** 表现类附加数据读取钩子；与 `loadExtra` 成对提供才挂载 `saveExtra`。 */
  readonly saveExtra?: (state: TState, ctx: RealtimeEnsoProviderRunContext) => unknown;
  /** 表现类附加数据恢复钩子（纯返回新状态）；与 `saveExtra` 成对提供才挂载 `loadExtra`。 */
  readonly loadExtra?: (state: TState, extra: unknown, ctx: RealtimeEnsoProviderRunContext) => TState;
  /** 可选附加数据校验；返回 `false` 或抛错均转 `invalid-extra`。 */
  readonly validateExtra?: (extra: unknown) => boolean | undefined;
}

/** 工厂返回的实时骨架对象：标准五方法 + 非协议辅助方法。 */
export interface RealtimeEnsoProvider extends EnsoProvider {
  /** 推进 `count` 个固定步（默认 1；0 不推边界不消费队列）；返回推进后的冻结快照。 */
  stepFrame(count?: number): EnsoSnapshot;
  /** 从完整快照原子恢复协议真值与未消费意图队列；坏档抛带 `code: 'invalid-snapshot'` 的 Error。 */
  restoreSnapshot(snapshot: EnsoSnapshot): void;
  /** 仅在配置同时提供 `saveExtra`／`loadExtra` 时存在：返回表现类附加数据深拷贝。 */
  saveExtra?(): unknown;
  /** 仅在配置同时提供 `saveExtra`／`loadExtra` 时存在：预校验后恢复表现类附加数据。 */
  loadExtra?(extra: unknown): void;
}

type SkeletonErrorCode = 'invalid-seed' | 'invalid-snapshot' | 'invalid-extra';

type SkeletonError = Error & { readonly code: SkeletonErrorCode };

function codedError(code: SkeletonErrorCode, message: string): SkeletonError {
  const error = new Error(message) as Error & { code?: SkeletonErrorCode };
  Object.defineProperty(error, 'code', { value: code, enumerable: true, writable: false, configurable: false });
  return error as SkeletonError;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function cloneJsonValue(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('数值必须是有限数');
    return value;
  }
  if (typeof value !== 'object') throw new TypeError(`非纯 JSON 值（${typeof value}）`);
  if (ancestors.has(value)) throw new TypeError('存在循环引用');
  if (Array.isArray(value)) {
    ancestors.add(value);
    try {
      const out: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        out.push(cloneJsonValue(value[index], ancestors));
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  if (!isPlainRecord(value)) throw new TypeError('只接受普通对象、数组与 JSON 原始值');
  if (Object.getOwnPropertySymbols(value).length > 0) throw new TypeError('对象不得含 symbol 键');
  ancestors.add(value);
  try {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneJsonValue(child, ancestors);
    return out;
  } finally {
    ancestors.delete(value);
  }
}

function cloneJson<T>(value: T): T {
  return cloneJsonValue(value, new WeakSet<object>()) as T;
}

function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet<object>()): T {
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) return value;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) deepFreeze(item, seen);
    } else {
      for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen);
    }
    Object.freeze(value);
  }
  return value;
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(cloneJson(value));
}

function reject(rejected: EnsoRejectReason): EnsoResult {
  return { ok: false, rejected };
}

const EMPTY_ACTIONS: readonly EnsoAction[] = Object.freeze([]);

function validateSeedValue(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw codedError('invalid-seed', `seed 必须是非负安全整数（含 0），收到 ${typeof value === 'number' ? String(value) : typeof value}`);
  }
  return value;
}

function isFunction(value: unknown): boolean {
  return typeof value === 'function';
}

/**
 * 创建 realtime 自写 Provider 可组合骨架工厂。
 *
 * @param config 游戏声明与纯规则回调；配置非法在任何状态创建前抛 `TypeError`／`RangeError`。
 * @returns 标准五方法 `EnsoProvider` 交叉类型对象；带非协议 `stepFrame`／`restoreSnapshot`／可选 `saveExtra`／`loadExtra`。
 */
export function createRealtimeEnsoProvider<TState, TEngine = undefined>(
  config: RealtimeEnsoProviderConfig<TState, TEngine>,
): RealtimeEnsoProvider {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('createRealtimeEnsoProvider 需要配置对象');
  }

  const requireFn = (name: string, value: unknown): void => {
    if (!isFunction(value)) throw new TypeError(`createRealtimeEnsoProvider：config.${name} 必须是函数`);
  };
  const optionalFn = (name: string, value: unknown): void => {
    if (value !== undefined && !isFunction(value)) throw new TypeError(`createRealtimeEnsoProvider：config.${name} 若提供必须是函数`);
  };

  if (typeof config.id !== 'string' || config.id.length === 0) {
    throw new TypeError('createRealtimeEnsoProvider：config.id 必须是非空字符串');
  }
  if (typeof config.summary !== 'string') throw new TypeError('createRealtimeEnsoProvider：config.summary 必须是字符串');
  if (!Array.isArray(config.actionKinds) || config.actionKinds.length === 0) {
    throw new TypeError('createRealtimeEnsoProvider：config.actionKinds 必须是非空字符串数组');
  }
  const actionKinds: string[] = [];
  const actionKindSet = new Set<string>();
  for (const kind of config.actionKinds as readonly unknown[]) {
    if (typeof kind !== 'string' || kind.length === 0) {
      throw new TypeError('createRealtimeEnsoProvider：config.actionKinds 每项必须是非空字符串');
    }
    if (actionKindSet.has(kind)) throw new TypeError(`createRealtimeEnsoProvider：config.actionKinds 重复声明 ${kind}`);
    actionKindSet.add(kind);
    actionKinds.push(kind);
  }
  if (config.deterministic !== undefined && typeof config.deterministic !== 'boolean') {
    throw new TypeError('createRealtimeEnsoProvider：config.deterministic 必须是布尔值');
  }
  const deterministic = config.deterministic ?? true;
  const dt = config.dt ?? 1 / 60;
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) {
    throw new TypeError('createRealtimeEnsoProvider：config.dt 必须是正有限数');
  }

  requireFn('initialState', config.initialState);
  requireFn('snapshotOf', config.snapshotOf);
  requireFn('actions', config.actions);
  requireFn('restoreState', config.restoreState);
  requireFn('onBoundary', config.onBoundary);
  optionalFn('createEngine', config.createEngine);
  optionalFn('applyGameConfig', config.applyGameConfig);
  optionalFn('validateSnapshotState', config.validateSnapshotState);
  optionalFn('mergeIntents', config.mergeIntents);
  optionalFn('validateParams', config.validateParams);
  optionalFn('checkPrecondition', config.checkPrecondition);
  optionalFn('saveExtra', config.saveExtra);
  optionalFn('loadExtra', config.loadExtra);
  optionalFn('validateExtra', config.validateExtra);
  if ((config.saveExtra === undefined) !== (config.loadExtra === undefined)) {
    throw new TypeError('createRealtimeEnsoProvider：config.saveExtra 与 config.loadExtra 必须成对提供');
  }
  if (config.acceptPressedFalse !== undefined && typeof config.acceptPressedFalse !== 'boolean') {
    throw new TypeError('createRealtimeEnsoProvider：config.acceptPressedFalse 必须是布尔值');
  }
  if (config.filterUnavailable !== undefined && typeof config.filterUnavailable !== 'boolean') {
    throw new TypeError('createRealtimeEnsoProvider：config.filterUnavailable 必须是布尔值');
  }
  if (config.allowRateLimited !== undefined && typeof config.allowRateLimited !== 'boolean') {
    throw new TypeError('createRealtimeEnsoProvider：config.allowRateLimited 必须是布尔值');
  }
  if (config.extraActionKeys !== undefined) {
    if (!Array.isArray(config.extraActionKeys)) throw new TypeError('createRealtimeEnsoProvider：config.extraActionKeys 必须是字符串数组');
    const seen = new Set<string>();
    for (const key of config.extraActionKeys as readonly unknown[]) {
      if (typeof key !== 'string' || key.length === 0) throw new TypeError('createRealtimeEnsoProvider：config.extraActionKeys 每项必须是非空字符串');
      if (seen.has(key)) throw new TypeError(`createRealtimeEnsoProvider：config.extraActionKeys 重复声明 ${key}`);
      if (key === 'kind' || key === 'params' || key === 'label') {
        throw new TypeError(`createRealtimeEnsoProvider：config.extraActionKeys 不得声明保留键 ${key}`);
      }
      seen.add(key);
    }
  }

  const extraActionKeys: readonly string[] = config.extraActionKeys !== undefined ? Object.freeze([...config.extraActionKeys]) : Object.freeze([]);
  const topLevelKeys = new Set<string>(['kind', 'params', 'label', ...extraActionKeys]);
  const acceptPressedFalse = config.acceptPressedFalse ?? false;
  const filterUnavailable = config.filterUnavailable ?? false;
  const allowRateLimited = config.allowRateLimited ?? false;
  const summaryPrefix = config.summary;

  const activeRejectCodes: string[] = ['unknown-kind', 'invalid-params', 'not-playing'];
  if (filterUnavailable) activeRejectCodes.push('not-available');
  if (config.checkPrecondition !== undefined) {
    activeRejectCodes.push('precondition');
    if (allowRateLimited) activeRejectCodes.push('rate-limited');
  }
  const orderParts: string[] = ['unknown-kind', 'invalid-params', 'not-playing'];
  if (filterUnavailable) orderParts.push('not-available');
  if (config.checkPrecondition !== undefined) orderParts.push('precondition');

  const autoSummary = [
    '标准协议补充（骨架自动追加）：',
    `即时拒绝码=${activeRejectCodes.join('、')}；固定判定全序=${orderParts.join(' → ')}。`,
    `params.pressed 缺省视为 true；${acceptPressedFalse ? '本 Provider 显式支持 params.pressed=false（由业务边界处理）' : '不支持 params.pressed=false（命中即在 invalid-params 层拒绝）'}；params.pressed 非布尔一律 invalid-params。`,
    filterUnavailable
      ? 'filterUnavailable 已开启：已声明但不在当前 actions() 枚举中的动作在 not-available 层拒绝。'
      : '',
    config.checkPrecondition !== undefined && allowRateLimited
      ? '前置钩子 checkPrecondition 可显式返回 rate-limited（已声明）。'
      : '',
    '非 playing 相位（paused／won／lost）下 act 返回 not-playing 且 actions() 返回 []。',
    'realtime：act 只投递意图入队，意图在固定步边界经 stepFrame 消费后生效，ok:true 不代表效果已发生；每个成功 stepFrame 固定步 frame 加一。',
  ].filter((part) => part.length > 0).join('');

  const descriptor: EnsoDescriptor = deepFreeze({
    id: config.id,
    ensoVersion: ENSO_VERSION,
    timeModel: 'realtime',
    actionKinds: [...actionKinds],
    deterministic,
    summary: `${summaryPrefix}${summaryPrefix.length > 0 ? '\n' : ''}${autoSummary}`,
  });

  // ---- 闭包内部状态（所有方法均用箭头函数，不依赖 this） ----
  let seed = 0;
  let frame = 0;
  let gameState: TState;
  let queue: EnsoAction[] = [];

  const runCtx = (): RealtimeEnsoProviderRunContext => ({ seed, frame, dt });

  const buildFresh = (nextSeed: number): TState => {
    const nextEngine = config.createEngine !== undefined ? config.createEngine(nextSeed) : undefined;
    let nextState = config.initialState(nextSeed, nextEngine);
    if (config.applyGameConfig !== undefined) {
      nextState = config.applyGameConfig(nextState, { seed: nextSeed, frame: 0, dt });
    }
    return nextState;
  };

  const buildSnapshot = (state: TState, forFrame: number, queueActions: readonly EnsoAction[]): EnsoSnapshot => {
    const content = config.snapshotOf(state, { seed, frame: forFrame, dt });
    if (content === null || typeof content !== 'object' || Array.isArray(content)) {
      throw new TypeError('provider-skeleton：config.snapshotOf 必须返回 { status, state } 对象');
    }
    const rawGameState: unknown = content.state;
    if (!isPlainRecord(rawGameState)) {
      throw new TypeError('provider-skeleton：config.snapshotOf().state 必须是普通对象');
    }
    if (hasOwn(rawGameState, 'pendingIntents')) {
      throw new TypeError('provider-skeleton：config.snapshotOf().state 不得自带保留键 pendingIntents');
    }
    const rawStatus: unknown = content.status;
    if (!isPlainRecord(rawStatus)) {
      throw new TypeError('provider-skeleton：config.snapshotOf().status 必须是普通对象');
    }
    let stateCopy: Record<string, unknown>;
    let statusCopy: unknown;
    let queueCopy: unknown[];
    try {
      stateCopy = cloneJsonValue(rawGameState, new WeakSet<object>()) as Record<string, unknown>;
      statusCopy = cloneJsonValue(rawStatus, new WeakSet<object>());
      queueCopy = queueActions.map((action) => cloneJsonValue(action, new WeakSet<object>()));
    } catch (error) {
      throw new TypeError(`provider-skeleton：快照必须为纯 JSON（${errorDetail(error)}）`);
    }
    stateCopy['pendingIntents'] = queueCopy;
    const rawSnapshot = { frame: forFrame as EnsoFrame, status: statusCopy, state: stateCopy };
    const checked = checkSnapshot(rawSnapshot as unknown as EnsoSnapshot);
    if (!checked.ok) {
      throw new TypeError(`provider-skeleton：生成的协议快照不合法（${checked.details.join('; ')}）`);
    }
    return deepFreeze(rawSnapshot as unknown as EnsoSnapshot);
  };

  const snapshot = (): EnsoSnapshot => buildSnapshot(gameState, frame, queue);

  const currentActions = (): readonly EnsoAction[] => {
    const ctx = runCtx();
    const content = config.snapshotOf(gameState, ctx);
    if (!isPlainRecord(content) || !isPlainRecord(content.status)) {
      throw new TypeError('provider-skeleton：config.snapshotOf 必须返回 { status, state } 对象');
    }
    if (content.status.phase !== 'playing') return EMPTY_ACTIONS;
    const listed = config.actions(gameState, ctx);
    if (!Array.isArray(listed)) throw new TypeError('provider-skeleton：config.actions 必须返回数组');
    return cloneAndFreeze(listed as readonly EnsoAction[]);
  };

  type NormalizeResult =
    | { readonly ok: true; readonly action: EnsoAction }
    | { readonly ok: false; readonly rejected: 'unknown-kind' | 'invalid-params' };

  const normalizeAction = (input: unknown): NormalizeResult => {
    if (!isPlainRecord(input)) return { ok: false, rejected: 'unknown-kind' };
    const rawKind = input['kind'];
    if (typeof rawKind !== 'string' || rawKind.length === 0 || !actionKindSet.has(rawKind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    if (Object.getOwnPropertySymbols(input).length > 0) return { ok: false, rejected: 'invalid-params' };
    for (const key of Object.keys(input)) {
      if (!topLevelKeys.has(key)) return { ok: false, rejected: 'invalid-params' };
    }
    let normalizedParams: Record<string, unknown> = {};
    if (hasOwn(input, 'params') && input['params'] !== undefined) {
      const rawParams = input['params'];
      if (!isPlainRecord(rawParams)) return { ok: false, rejected: 'invalid-params' };
      try {
        normalizedParams = cloneJsonValue(rawParams, new WeakSet<object>()) as Record<string, unknown>;
      } catch {
        return { ok: false, rejected: 'invalid-params' };
      }
    }
    if (hasOwn(normalizedParams, 'pressed')) {
      const pressed = normalizedParams['pressed'];
      if (typeof pressed !== 'boolean') return { ok: false, rejected: 'invalid-params' };
      if (pressed === false && !acceptPressedFalse) return { ok: false, rejected: 'invalid-params' };
    }
    let label: string | undefined;
    if (hasOwn(input, 'label') && input['label'] !== undefined) {
      const rawLabel = input['label'];
      if (typeof rawLabel !== 'string') return { ok: false, rejected: 'invalid-params' };
      label = rawLabel;
    }
    const normalized: Record<string, unknown> = { kind: rawKind, params: normalizedParams };
    if (label !== undefined) normalized['label'] = label;
    for (const key of extraActionKeys) {
      if (hasOwn(input, key)) {
        try {
          normalized[key] = cloneJsonValue(input[key], new WeakSet<object>());
        } catch {
          return { ok: false, rejected: 'invalid-params' };
        }
      }
    }
    return { ok: true, action: cloneAndFreeze(normalized) as unknown as EnsoAction };
  };

  const actionIdentity = (action: EnsoAction): string => {
    const record = action as unknown as Record<string, unknown>;
    const identity: Record<string, unknown> = {
      kind: record['kind'],
      params: isPlainRecord(record['params']) ? record['params'] : {},
    };
    for (const key of extraActionKeys) {
      if (hasOwn(record, key)) identity[key] = record[key];
    }
    return stableStringify(identity);
  };

  const describe = (): EnsoDescriptor => descriptor;

  const actions = (): readonly EnsoAction[] => currentActions();

  const act = (action: EnsoAction): EnsoResult => {
    const normalized = normalizeAction(action);
    if (!normalized.ok) return reject(normalized.rejected);
    const before = buildSnapshot(gameState, frame, queue);
    const ctx: RealtimeEnsoProviderRunContext = runCtx();
    const validationCtx: RealtimeEnsoProviderValidationContext = { ...ctx, snapshot: before };

    if (config.validateParams !== undefined) {
      let verdict: boolean | undefined;
      try {
        verdict = config.validateParams(normalized.action, validationCtx);
      } catch {
        return reject('invalid-params');
      }
      if (verdict === false) return reject('invalid-params');
      if (verdict !== true && verdict !== undefined) return reject('invalid-params');
    }

    if (before.status.phase !== 'playing') return reject('not-playing');

    if (filterUnavailable) {
      const allowed = currentActions();
      const wanted = actionIdentity(normalized.action);
      if (!allowed.some((candidate) => actionIdentity(candidate) === wanted)) {
        return reject('not-available');
      }
    }

    if (config.checkPrecondition !== undefined) {
      const verdict = config.checkPrecondition(normalized.action, validationCtx);
      if (verdict === false || verdict === 'precondition') return reject('precondition');
      if (verdict === 'rate-limited') {
        if (!allowRateLimited) throw new TypeError('provider-skeleton：checkPrecondition 返回了未声明的 rate-limited');
        return reject('rate-limited');
      }
      if (verdict !== true && verdict !== undefined) {
        throw new TypeError(`provider-skeleton：checkPrecondition 返回值非法（${String(verdict)}）`);
      }
    }

    queue.push(normalized.action);
    return { ok: true };
  };

  const stepFrame = (count?: number): EnsoSnapshot => {
    const steps = count === undefined ? 1 : count;
    if (typeof steps !== 'number' || !Number.isSafeInteger(steps) || steps < 0) {
      throw new RangeError(`provider-skeleton：stepFrame 的 count 必须是非负安全整数，收到 ${String(steps)}`);
    }
    if (steps === 0) return buildSnapshot(gameState, frame, queue);
    for (let index = 0; index < steps; index += 1) {
      const ctx = runCtx();
      const intents = Object.freeze(queue.slice()) as readonly EnsoAction[];
      let batch: readonly EnsoAction[] = intents;
      if (config.mergeIntents !== undefined) {
        const merged = config.mergeIntents(intents, ctx);
        if (!Array.isArray(merged)) throw new TypeError('provider-skeleton：config.mergeIntents 必须返回数组');
        batch = cloneAndFreeze(merged as readonly EnsoAction[]);
      }
      // 传入回调的游戏真值冻结为只读，回调无法在抛错前原地污染内部状态（atomic commit 保护）。
      deepFreeze(gameState);
      const nextState = config.onBoundary(gameState, batch, ctx);
      gameState = nextState;
      frame += 1;
      queue = [];
    }
    return buildSnapshot(gameState, frame, queue);
  };

  const reset = (options?: { readonly seed?: number }): void => {
    if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
      throw new TypeError('provider-skeleton：reset 的 options 若提供必须是对象');
    }
    const requested: unknown = options === undefined ? undefined : (options as { readonly seed?: unknown }).seed;
    const nextSeed = requested === undefined ? seed : validateSeedValue(requested);
    const nextState = buildFresh(nextSeed);
    seed = nextSeed;
    gameState = nextState;
    frame = 0;
    queue = [];
  };

  const restoreSnapshot = (snapshotArg: EnsoSnapshot): void => {
    const invalid = (detail: string): SkeletonError => codedError('invalid-snapshot', detail);
    const checked = checkSnapshot(snapshotArg);
    if (!checked.ok) throw invalid(`快照结构非法：${checked.details.join('; ')}`);
    let cloned: unknown;
    try {
      cloned = cloneJsonValue(snapshotArg, new WeakSet<object>());
    } catch (error) {
      throw invalid(`快照不是纯 JSON：${errorDetail(error)}`);
    }
    if (!isPlainRecord(cloned)) throw invalid('快照必须是普通对象');
    const candidate = cloned as unknown as EnsoSnapshot;
    const rawFrame: unknown = candidate.frame;
    if (typeof rawFrame !== 'number' || !Number.isSafeInteger(rawFrame) || rawFrame < 0) {
      throw invalid('快照 frame 必须是非负安全整数');
    }
    const candidateState: unknown = candidate.state;
    if (!isPlainRecord(candidateState)) throw invalid('快照 state 必须是普通对象');
    if (!hasOwn(candidateState, 'pendingIntents')) throw invalid('快照 state 缺少保留键 pendingIntents');
    const rawQueue: unknown = candidateState['pendingIntents'];
    if (!Array.isArray(rawQueue)) throw invalid('快照 state.pendingIntents 必须是数组');
    const restoredQueue: EnsoAction[] = [];
    for (const item of rawQueue) {
      const normalized = normalizeAction(item);
      if (!normalized.ok) throw invalid('快照 state.pendingIntents 含有非法动作');
      restoredQueue.push(normalized.action);
    }
    const gameStatePart: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(candidateState)) {
      if (key !== 'pendingIntents') gameStatePart[key] = value;
    }
    if (config.validateSnapshotState !== undefined) {
      let verdict: boolean | undefined;
      try {
        verdict = config.validateSnapshotState(candidate);
      } catch (error) {
        throw invalid(`validateSnapshotState 失败：${errorDetail(error)}`);
      }
      if (verdict === false) throw invalid('validateSnapshotState 拒绝了该快照');
      if (verdict !== true && verdict !== undefined) throw invalid('validateSnapshotState 返回值非法');
    }
    let nextState: TState;
    try {
      nextState = config.restoreState(gameStatePart, { seed, frame: rawFrame, dt });
    } catch (error) {
      throw invalid(`restoreState 失败：${errorDetail(error)}`);
    }
    const restored = buildSnapshot(nextState, rawFrame, restoredQueue);
    let equal = false;
    try {
      equal = stableStringify(restored) === stableStringify(candidate);
    } catch {
      equal = false;
    }
    if (!equal) throw invalid('恢复后的协议快照与给定快照不一致');
    gameState = nextState;
    frame = rawFrame;
    queue = restoredQueue;
  };

  const saveExtraHook = config.saveExtra;
  const loadExtraHook = config.loadExtra;
  const validateExtraHook = config.validateExtra;

  const saveExtra = saveExtraHook !== undefined && loadExtraHook !== undefined
    ? (): unknown => {
        try {
          const raw = saveExtraHook(gameState, runCtx());
          return cloneJsonValue(raw, new WeakSet<object>());
        } catch (error) {
          throw codedError('invalid-extra', `saveExtra 失败：${errorDetail(error)}`);
        }
      }
    : undefined;

  const loadExtra = saveExtraHook !== undefined && loadExtraHook !== undefined
    ? (extra: unknown): void => {
        let extraCopy: unknown;
        try {
          extraCopy = cloneJsonValue(extra, new WeakSet<object>());
        } catch (error) {
          throw codedError('invalid-extra', `extra 不是纯 JSON：${errorDetail(error)}`);
        }
        if (validateExtraHook !== undefined) {
          let verdict: boolean | undefined;
          try {
            verdict = validateExtraHook(extraCopy);
          } catch (error) {
            throw codedError('invalid-extra', `validateExtra 失败：${errorDetail(error)}`);
          }
          if (verdict === false) throw codedError('invalid-extra', 'validateExtra 拒绝了该 extra');
          if (verdict !== true && verdict !== undefined) throw codedError('invalid-extra', 'validateExtra 返回值非法');
        }
        const before = buildSnapshot(gameState, frame, queue);
        // 传入回调的游戏真值冻结为只读，异常时内部真值零半更新。
        deepFreeze(gameState);
        let nextState: TState;
        try {
          nextState = loadExtraHook(gameState, extraCopy, runCtx());
        } catch (error) {
          throw codedError('invalid-extra', `loadExtra 失败：${errorDetail(error)}`);
        }
        let after: EnsoSnapshot;
        try {
          after = buildSnapshot(nextState, frame, queue);
        } catch (error) {
          throw codedError('invalid-extra', `loadExtra 后协议快照非法：${errorDetail(error)}`);
        }
        if (stableStringify(before) !== stableStringify(after)) {
          throw codedError('invalid-extra', 'loadExtra 不得改变协议真值快照');
        }
        gameState = nextState;
      }
    : undefined;

  // 初始化当前局（seed 0；若配置提供 createEngine，则经其创建新实例并交给 initialState）
  gameState = buildFresh(0);
  frame = 0;
  queue = [];

  const provider: RealtimeEnsoProvider = {
    describe,
    snapshot,
    actions,
    act,
    reset,
    stepFrame,
    restoreSnapshot,
  };
  if (saveExtra !== undefined && loadExtra !== undefined) {
    provider.saveExtra = saveExtra;
    provider.loadExtra = loadExtra;
  }
  return provider;
}
