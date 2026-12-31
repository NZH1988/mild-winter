/**
 * prng 公共接口 —— 03 §4.1 写死；D-015 无偏强制。
 *
 * 本模块是项目确定性的根：任何偏差或不确定性会传到所有游戏。
 * 依赖独立：不依赖 time / audio / 其他共享模块（03 §3.1 DAG）。
 */

export interface RandomState {
  /**
   * 位流边界状态（mulberry32 内部 32 位状态的 uint32 形态）。
   * P3：快照只存在于调用间隙，不存在"半完成拒绝态"。
   */
  readonly state: number;
}

export interface ManagedRandom {
  /** [0, 1) 均匀分布 */
  next(): number;
  /** [min, max] 闭区间整数，必须无偏（D-015：Lemire multiply-high + 低位拒绝采样） */
  nextInt(min: number, max: number): number;
  /** 按均匀分布从非空数组中选择一项 */
  pick<T>(items: readonly T[]): T;
  /** 导出位流边界状态 */
  getState(): RandomState;
  /** 恢复位流边界状态；非法状态必须抛错，不得静默回到初始 seed（03 §4.1） */
  setState(state: RandomState): void;
}
