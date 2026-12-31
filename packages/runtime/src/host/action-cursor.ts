/**
 * 宿主侧「动作日志游标」checkpoint 包装 —— W-249 B4（非协议原语）
 *
 * 解决的问题（鹈鹕踩过的坑）：
 *   带动作日志的会话在「存档 → 继续跑 → 读档回分支」时，必须把日志截断到存档点、
 *   清掉待消费队列、把 seq/派生计数重置回存档点；漏一处，分支回放的 `verifyReplay`
 *   就会因为日志里混入"未发生"的动作而炸。过去每个游戏手写一遍，容易漏。
 *
 * 本模块提供**可选的宿主层包装**：与任何暴露「动作日志 + 状态 capture/restore」的
 * 会话/Provider 绑定，`capture()` 存当前游标，`restore()` 原子恢复。它**不是协议原语**：
 *   - 不改 `EnsoProvider` 五方法、不加第六方法；
 *   - 不改 `06` 回放格式；日志条目由宿主定义（只要求 `frame`/`seq` 两个游标字段）；
 *   - 不把日志/队列塞进 `state` 真值快照——checkpoint 是宿主自己的存档结构。
 *
 * 宿主契约（`ActionCursorHost`）：
 *   - `records()`：按消费顺序返回动作日志，`frame` 非递减、`seq` 严格递增；
 *   - `restoreState(state)`：**必须自身原子**（要么完整恢复，要么不改）；
 *   - `clearPending()` / `resetDerived(lastSeq)` / `truncate(len)`：
 *     对合法输入**不得抛错**（预期是纯队列/数组操作）；
 *   - `validateCheckpoint(cp)`（可选）：在改动任何状态**之前**做宿主侧预检
 *     （例如校验 cp.frame 与 cp.state 自洽），抛错即中止且零改动。
 *
 * 失败语义：所有校验（checkpoint 形状、当前日志与游标一致性、宿主预检）都在
 * 第一次写操作之前完成；`restoreState` 是唯一可能失败的写操作且排在队列清理/
 * 日志截断之前。因此「恢复失败」不会留下半更新（测试用失败注入证明）。
 */
import type {
  ActionCursorCheckpoint,
  ActionCursorHost,
  ActionCursorRestoreResult,
  ActionLogEntry,
} from './types.js';

export type { ActionCursorCheckpoint, ActionCursorHost, ActionCursorRestoreResult, ActionLogEntry };

export type ActionCursorRejectReason =
  | 'invalid-log'
  | 'invalid-checkpoint'
  | 'log-shorter'
  | 'log-mismatch'
  | 'restore-failed';

export class ActionCursorError extends Error {
  readonly reason: ActionCursorRejectReason;
  readonly detail: string;

  constructor(reason: ActionCursorRejectReason, detail: string) {
    super(`动作游标拒绝（${reason}）：${detail}`);
    this.name = 'ActionCursorError';
    this.reason = reason;
    this.detail = detail;
  }
}

export interface ActionCursor<TEntry extends ActionLogEntry, TState> {
  /** 捕获当前游标：日志最后帧/长度/最后 seq + 宿主状态快照。 */
  capture(): ActionCursorCheckpoint<TState>;
  /** 恢复到 checkpoint：原子截断日志、清待消费队列、重置 seq/派生计数。 */
  restore(checkpoint: ActionCursorCheckpoint<TState>): ActionCursorRestoreResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertLog(entries: readonly ActionLogEntry[]): void {
  let prevFrame = -1;
  let prevSeq = -1;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isRecord(entry)) throw new ActionCursorError('invalid-log', `records()[${i}] 不是对象`);
    const frame = entry['frame'];
    const seq = entry['seq'];
    if (!Number.isInteger(frame) || (frame as number) < 0) {
      throw new ActionCursorError('invalid-log', `records()[${i}].frame 必须是非负整数`);
    }
    if (!Number.isInteger(seq) || (seq as number) < 0) {
      throw new ActionCursorError('invalid-log', `records()[${i}].seq 必须是非负整数`);
    }
    if ((frame as number) < prevFrame) {
      throw new ActionCursorError('invalid-log', `records()[${i}].frame 倒退（${String(frame)} < ${prevFrame}）`);
    }
    if ((seq as number) <= prevSeq) {
      throw new ActionCursorError('invalid-log', `records()[${i}].seq 未严格递增（${String(seq)} <= ${prevSeq}）`);
    }
    prevFrame = frame as number;
    prevSeq = seq as number;
  }
}

function assertCheckpoint(checkpoint: unknown): asserts checkpoint is ActionCursorCheckpoint<unknown> {
  if (!isRecord(checkpoint)) throw new ActionCursorError('invalid-checkpoint', 'checkpoint 必须是对象');
  if (checkpoint['cursorVersion'] !== 1) throw new ActionCursorError('invalid-checkpoint', 'cursorVersion 必须为 1');
  const frame = checkpoint['frame'];
  const logLength = checkpoint['logLength'];
  const lastSeq = checkpoint['lastSeq'];
  if (!Number.isInteger(frame) || (frame as number) < 0) {
    throw new ActionCursorError('invalid-checkpoint', 'frame 必须是非负整数');
  }
  if (!Number.isInteger(logLength) || (logLength as number) < 0) {
    throw new ActionCursorError('invalid-checkpoint', 'logLength 必须是非负整数');
  }
  if (!Number.isInteger(lastSeq) || (lastSeq as number) < -1) {
    throw new ActionCursorError('invalid-checkpoint', 'lastSeq 必须是 ≥-1 的整数');
  }
  if ((logLength as number) === 0 && (lastSeq as number) !== -1) {
    throw new ActionCursorError('invalid-checkpoint', '空日志（logLength=0）时 lastSeq 必须为 -1');
  }
  if ((logLength as number) > 0 && (lastSeq as number) < 0) {
    throw new ActionCursorError('invalid-checkpoint', '非空日志（logLength>0）时 lastSeq 必须 ≥0');
  }
  if (checkpoint['state'] === undefined) {
    throw new ActionCursorError('invalid-checkpoint', '缺少 state（undefined 不是合法 JSON，checkpoint 必须携带状态快照）');
  }
}

/**
 * 绑定一个宿主（会话/Provider），返回 capture/restore 包装。
 *
 * 使用示例（游戏层）：
 * ```ts
 * const cursor = createActionCursor({
 *   records: () => rt.actionRecords(),
 *   truncate: (len) => rt.truncateActionRecords(len),      // 宿主自备（或从 records 派生）
 *   clearPending: () => rt.clearPendingIntents(),
 *   resetDerived: (lastSeq) => rt.resetSeqCounter(lastSeq),
 *   captureState: () => rt.sim.createCheckpoint(),
 *   restoreState: (cp) => rt.sim.restoreCheckpoint(cp),
 *   validateCheckpoint: (cp) => { if (cp.state.frame !== cp.frame) throw new Error('…'); },
 * });
 * const box = cursor.capture();       // 存档时
 * cursor.restore(box);                // 读档/分支回放时
 * ```
 */
export function createActionCursor<TEntry extends ActionLogEntry, TState>(
  host: ActionCursorHost<TEntry, TState>,
): ActionCursor<TEntry, TState> {
  const capture = (): ActionCursorCheckpoint<TState> => {
    const entries = host.records();
    assertLog(entries);
    const last = entries[entries.length - 1];
    return {
      cursorVersion: 1,
      frame: last?.frame ?? 0,
      logLength: entries.length,
      lastSeq: last?.seq ?? -1,
      state: host.captureState(),
    };
  };

  const restore = (checkpoint: ActionCursorCheckpoint<TState>): ActionCursorRestoreResult => {
    // ---- 阶段 1：全部校验（零写操作） ----
    assertCheckpoint(checkpoint);
    const cp = checkpoint as ActionCursorCheckpoint<TState>;
    const current = host.records();
    assertLog(current);
    if (current.length < cp.logLength) {
      throw new ActionCursorError(
        'log-shorter',
        `当前日志 ${current.length} 条 < 存档游标 ${cp.logLength} 条（不能把旧存档恢复到更短的历史上；从零重放请走 replay 而非 restore）`,
      );
    }
    if (cp.logLength > 0) {
      const edge = current[cp.logLength - 1]!;
      if (edge.frame !== cp.frame || edge.seq !== cp.lastSeq) {
        throw new ActionCursorError(
          'log-mismatch',
          `当前日志第 ${cp.logLength} 条（frame=${edge.frame}, seq=${edge.seq}）与存档游标（frame=${cp.frame}, seq=${cp.lastSeq}）不一致——checkpoint 与日志不是同一段历史`,
        );
      }
    }
    host.validateCheckpoint?.(cp);

    // ---- 阶段 2：先做唯一可能失败的写操作（宿主承诺自身原子） ----
    try {
      host.restoreState(cp.state);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ActionCursorError('restore-failed', `restoreState 失败（队列/日志未动）：${detail}`);
    }

    // ---- 阶段 3：对合法输入不得抛错的三步清理 ----
    host.clearPending?.();
    host.resetDerived?.(cp.lastSeq);
    const removed = current.length - cp.logLength;
    if (removed > 0) host.truncate(cp.logLength);

    return { removed, frame: cp.frame, lastSeq: cp.lastSeq, logLength: cp.logLength };
  };

  return { capture, restore };
}
