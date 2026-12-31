/**
 * 04 §3.2 CharacterMotion —— November 引擎公开面（W-184 / D-039）。
 *
 * November 是速度驱动 + 接触求解的引擎：`move(desired)` 不克隆 body、不另跑
 * 一套位移查询，而是把 desired 记为这一固定步的运动意图，然后推进一个真实
 * `fixedStep`，返回该步的真实结果。这样 `moved` 一定来自实际物理与接触求解，
 * 不会形成 04:157 所禁止的第二条物理路径。
 *
 * `lastMotion` 由每一次真实固定步记录，是引擎运行时观测值：不进入快照、
 * 不参与 checksum，也不改变既有模拟语义。desired/moved 均为「一个固定步内的
 * 世界位移」，不是速度。
 *
 * 失败语义（D-039）：desired.x / desired.y 任一不是有限数时抛 `RangeError`，
 * 校验先于任何状态变化。
 */

export interface CharacterMotionDesired {
  x: number;
  y: number;
}

export interface CharacterMotionResult {
  moved: { x: number; y: number };
  blocked: { x: boolean; y: boolean };
  onGround: boolean;
}

/** 真实固定步产出的运动记录：在 04 结果之外多带一份“本来想移动多少”。 */
export interface CharacterMotionLastMotion extends CharacterMotionResult {
  desired: CharacterMotionDesired;
}

export interface CharacterMotion {
  /**
   * 显式请求一个固定步内的位移；推进真实 fixedStep 后返回该步结果。
   *
   * 边界（W-187 A 类契约，现状即契约；按检查顺序）：
   * - desired 非有限数 → 先抛 `RangeError`，状态不变（优先于下列状态检查）；
   * - 回放录制中 → 抛 `Error`：录制只记输入帧、无可重放的显式 move 意图通道；
   *   要支持须另行走意图记录（W-187 B 类提案另裁，不在本单扩回放格式）；
   * - 命中停顿中 → 抛 `Error`：停顿不进入真实固定步，请等停顿结束后再调用；
   * - 其余可运动状态 → 正常推进一个真实固定步并返回该步结果。
   * 上述抛错均不推进帧、不改位置与 `lastMotion`，也不消耗录制输入帧。
   */
  move(desired: CharacterMotionDesired): CharacterMotionResult;
  /** 最近一次真实固定步为该角色记录的结果；尚未步进时是 null。 */
  readonly lastMotion: CharacterMotionLastMotion | null;
}
