/**
 * 运行时快照与恢复 —— §七 / W-111 M2
 *
 * 快照里必须包含"影响后续行为"的一切：
 *   state（引擎与游戏的完整模拟状态）、frame（RunLoop tick 序号）、
 *   rngState（可无损恢复的受管随机源状态）、accumulator（累积器余量）、config，
 *   **以及 W-111 M2 新增的三项**：待消费意图队列、全局消费进度、输入源恢复点。
 *
 * §7.4：渲染缓存、纹理句柄、DOM 引用、事件监听器、音频节点不进快照；
 * 但影响动作、碰撞、AI 或随机序列的数据**不是纯缓存，必须进快照**。
 */

import type { RunLoopConfig } from './runloop.js';

/**
 * 待消费意图（W-111 M2）。
 *
 * 队列**全局按受理顺序**（`01` §4.4 不变量 5「默认按到达顺序排队」）——
 * 消费进度因此是全局一个数字，不是每源一个。
 */
export interface PendingIntent {
  /** 哪个输入源投的（多输入源时可区分来源）。 */
  readonly sourceId: string;
  /** 仅用于审计（FIFO 的见证），**不参与任何业务逻辑与排序**。 */
  readonly acceptedAtFrame: number;
  /** 与 `state: unknown` 同策略：运行时不解包语义，由上层负责。 */
  readonly action: unknown;
}

export interface RuntimeSnapshot {
  /** 引擎与游戏的完整模拟状态（运行时不解包，由上层负责其语义）。 */
  readonly state: unknown;
  /** RunLoop 固定步 tick 序号。 */
  readonly frame: number;
  /** 可无损恢复的受管随机源状态。 */
  readonly rngState: unknown;
  /** 累积器余量。 */
  readonly accumulator: number;
  /** 创建快照时的运行时配置，恢复时用于一致性校验。 */
  readonly config: RunLoopConfig;

  /**
   * 待消费意图队列（W-111 M2）。缺失 = 空队列。
   *
   * **消费后不得移除元素**——`consumedIntentCount` 是数组下标，
   * 裁剪会让下标与长度脱钩、恢复校验必红。清空只允许发生在
   * `reset()` / 新建运行时 / 整体重建快照（同时归零计数）。
   */
  readonly pendingIntents?: readonly PendingIntent[];

  /**
   * 已消费条数（全局下标，0 = 一条都没消费）。缺失 = 0。
   *
   * 恢复时**原样写回，不 +1 也不 -1**：预加 = 漏投一条，回退 = 重投一条。
   */
  readonly consumedIntentCount?: number;

  /**
   * 输入源自报的恢复点，runtime **只存不解释**（opaque）。缺失 = {}。
   *
   * 实时输入源（键盘/AI）不需要，不填；回放类输入源填自己的游标（形状自定）。
   * 运行时规定形状会锁死开放接口，故类型为 `unknown`——宁可校验不了，
   * 也不绑死输入源实现（`02` §4.1 的 `InputSource` 是无状态签名）。
   */
  readonly inputCursors?: Readonly<Record<string, unknown>>;
}

/** 捕获快照所需的最小运行时表面（避免 snapshot ⇄ runloop 循环依赖）。 */
export interface SnapshotSource {
  readonly frame: number;
  readonly accumulator: number;
  readonly config: Readonly<RunLoopConfig>;
  /** 可选：运行时若维护意图队列，直接读这里（W-111 M2）。 */
  readonly pendingIntents?: readonly PendingIntent[];
  readonly consumedIntentCount?: number;
  readonly inputCursors?: Readonly<Record<string, unknown>>;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** 恢复拒绝原因（W-111 M2：越界等失败必须返回结果对象，不抛异常）。 */
export type SnapshotRejectReason = 'invalid-snapshot' | 'config-mismatch';

export type SnapshotCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: SnapshotRejectReason; readonly detail: string };

/**
 * 从运行时捕获快照。
 *
 * `state` 与 `rngState` 由调用方给出：运行时不知道游戏状态长什么样，
 * 也不该替游戏决定随机源如何序列化——它只负责把两者**放进同一个快照**，
 * 并保证恢复时 config 不会悄悄换掉。
 *
 * W-111 M2：若 `source` 暴露了意图队列字段（RunLoop 会），一并带上；
 * 字段缺失时**不写键**——这样「无意图」快照与旧格式逐键相同。
 */
export function captureRuntimeSnapshot(
  source: SnapshotSource,
  state: unknown,
  rngState: unknown,
): RuntimeSnapshot {
  const snapshot: {
    state: unknown;
    frame: number;
    rngState: unknown;
    accumulator: number;
    config: RunLoopConfig;
    pendingIntents?: readonly PendingIntent[];
    consumedIntentCount?: number;
    inputCursors?: Readonly<Record<string, unknown>>;
  } = {
    state,
    frame: source.frame,
    rngState,
    accumulator: source.accumulator,
    config: { ...source.config },
  };
  // 「无意图」必须与旧格式**逐键相同**：空队列 / 零进度 / 空游标都不写键。
  // 默认值语义由读取侧统一兜底（`pendingIntents ?? []` / `consumedIntentCount ?? 0`）。
  const intents = source.pendingIntents;
  if (intents !== undefined && intents.length > 0) snapshot.pendingIntents = [...intents];
  const count = source.consumedIntentCount;
  if (count !== undefined && count > 0) snapshot.consumedIntentCount = count;
  const cursors = source.inputCursors;
  if (cursors !== undefined && Object.keys(cursors).length > 0) snapshot.inputCursors = { ...cursors };
  return snapshot;
}

/** 形状校验（既有五字段 + M2 三字段）。返回 null 表示通过。 */
function snapshotShapeProblem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return 'RuntimeSnapshot 必须是对象';
  }
  const candidate = value as Partial<RuntimeSnapshot>;
  if (!Number.isInteger(candidate.frame) || (candidate.frame ?? -1) < 0) {
    return `RuntimeSnapshot.frame 必须为非负整数，收到 ${String(candidate.frame)}`;
  }
  if (
    typeof candidate.accumulator !== 'number' ||
    !Number.isFinite(candidate.accumulator) ||
    candidate.accumulator < 0
  ) {
    return `RuntimeSnapshot.accumulator 必须为非负有限数，收到 ${String(candidate.accumulator)}`;
  }
  if (typeof candidate.config !== 'object' || candidate.config === null) {
    return 'RuntimeSnapshot.config 缺失';
  }
  if (!('state' in candidate)) return 'RuntimeSnapshot.state 缺失';
  if (!('rngState' in candidate)) return 'RuntimeSnapshot.rngState 缺失';

  // ── M2 三字段（可选；存在则必须合法）──
  const intents = candidate.pendingIntents;
  if (intents !== undefined) {
    if (!Array.isArray(intents)) return 'pendingIntents 必须是数组';
    for (let i = 0; i < intents.length; i += 1) {
      const item = intents[i] as Partial<PendingIntent> | undefined;
      if (item === null || typeof item !== 'object') {
        return `pendingIntents[${i}] 必须是对象`;
      }
      if (typeof item.sourceId !== 'string' || item.sourceId.length === 0) {
        return `pendingIntents[${i}].sourceId 必须是非空字符串，收到 ${String(item.sourceId)}`;
      }
      if (!Number.isInteger(item.acceptedAtFrame)) {
        return `pendingIntents[${i}].acceptedAtFrame 必须是整数，收到 ${String(item.acceptedAtFrame)}`;
      }
    }
  }

  const count = candidate.consumedIntentCount;
  if (count !== undefined) {
    if (!Number.isInteger(count) || count < 0) {
      return `consumedIntentCount 必须是 0 起的整数，收到 ${String(count)}`;
    }
    const length = intents?.length ?? 0;
    if (count > length) {
      return `consumedIntentCount=${String(count)} 超出 pendingIntents.length=${String(length)}`;
    }
  }

  const cursors = candidate.inputCursors;
  if (cursors !== undefined) {
    if (typeof cursors !== 'object' || cursors === null || Array.isArray(cursors)) {
      return 'inputCursors 必须是对象（Record<string, unknown>）';
    }
  }

  return null;
}

/**
 * 恢复前校验（返回式，W-111 M2）——越界等失败**返回结果对象，不抛异常**。
 *
 * 依据：`03` §4.4 要求 `{ok:false, reason}`；`02` §7.3 的「拒绝恢复」是正常结果；
 * 调用方需要能区分「快照坏了」与「程序 bug」。
 */
export function checkRuntimeSnapshot(
  current: Readonly<RunLoopConfig>,
  snapshot: RuntimeSnapshot,
): SnapshotCheck {
  const shapeProblem = snapshotShapeProblem(snapshot);
  if (shapeProblem !== null) {
    return { ok: false, reason: 'invalid-snapshot', detail: shapeProblem };
  }

  const fields: ReadonlyArray<keyof RunLoopConfig> = [
    'tickRate',
    'maxCatchUpTicks',
    'overflowPolicy',
    'visibilityResetMs',
  ];
  for (const field of fields) {
    const saved = snapshot.config[field];
    const now = current[field];
    if (saved !== now) {
      return {
        ok: false,
        reason: 'config-mismatch',
        detail: `恢复被拒绝：配置字段 ${field} 不一致（快照 ${String(saved)}，当前 ${String(now)}）`,
      };
    }
  }

  return { ok: true };
}

/**
 * 恢复前校验（抛错式，W-001 既定契约）。
 *
 * 保留给既有调用方；内部走 `checkRuntimeSnapshot`，失败抛 `SnapshotError`。
 * **新代码建议直接用 `checkRuntimeSnapshot`**（拒绝是正常结果，不是异常）。
 */
export function assertRestorable(
  current: Readonly<RunLoopConfig>,
  snapshot: RuntimeSnapshot,
): void {
  const result = checkRuntimeSnapshot(current, snapshot);
  if (!result.ok) throw new SnapshotError(result.detail);
}
