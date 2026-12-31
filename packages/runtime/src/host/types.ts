/**
 * 宿主工具层共享类型 —— W-249（B4/B5）
 *
 * 这些类型只描述「宿主 ↔ 工具」的契约，不是 ENSO 协议原语：
 * 不进入 `EnsoProvider` 五方法，不进入 `state` 真值快照，不进入 `06` 回放信封。
 */

/** 动作日志条目的最小游标字段（宿主可附加任意自有字段）。 */
export interface ActionLogEntry {
  /** 该动作被帧边界消费时的逻辑帧号（整数、非递减）。 */
  readonly frame: number;
  /** 全局受理/消费序号（整数、严格递增；用于恢复后继续递增）。 */
  readonly seq: number;
}

/** 动作日志游标 checkpoint（宿主存档结构的一部分，纯 JSON）。 */
export interface ActionCursorCheckpoint<TState> {
  readonly cursorVersion: 1;
  /** 游标处最后一条日志的 frame；空日志为 0。 */
  readonly frame: number;
  /** 截断点：保留 `records()[0..logLength)`。 */
  readonly logLength: number;
  /** 游标处最后一条日志的 seq；空日志为 -1。 */
  readonly lastSeq: number;
  /** 宿主自定义真值快照（必须可 JSON 序列化）。 */
  readonly state: TState;
}

/** 恢复结果。 */
export interface ActionCursorRestoreResult {
  /** 被截断的「未发生」日志条数。 */
  readonly removed: number;
  readonly frame: number;
  readonly lastSeq: number;
  readonly logLength: number;
}

/**
 * 宿主契约。
 *
 * 关键约束（失败原子性的基础）：
 * - `restoreState` 必须**自身原子**：要么完整恢复，要么不改；
 * - `clearPending` / `resetDerived` / `truncate` 对合法输入**不得抛错**
 *   （预期实现为纯队列/数组操作）；
 * - `validateCheckpoint` 在改动任何状态之前调用，供宿主做 pre-check。
 */
export interface ActionCursorHost<TEntry extends ActionLogEntry, TState> {
  /** 按消费顺序返回动作日志（frame 非递减、seq 严格递增）。 */
  records(): readonly TEntry[];
  /** 截断到前 `length` 条（只缩短，不增长）。 */
  truncate(length: number): void;
  /** 清空待消费意图队列（可选）。 */
  clearPending?(): void;
  /** 把 seq/派生计数重置到 `lastSeq`（可选；传 -1 表示回到初始）。 */
  resetDerived?(lastSeq: number): void;
  captureState(): TState;
  restoreState(state: TState): void;
  /** 写操作之前的宿主侧预检；抛错即中止且零改动。 */
  validateCheckpoint?(checkpoint: ActionCursorCheckpoint<TState>): void;
}
