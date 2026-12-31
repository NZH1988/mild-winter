/**
 * GameClock —— 逻辑时间读数（共享层版，依赖叶子）
 *
 * 依据：`docs/03-共享层规格.md` §3.1（依赖 DAG 叶子）、§4.5（接口写死）。
 *
 * 与 `packages/runtime/src/clock.ts` 的职责区分（W-101 §七：不复制运行时职责）：
 *   - 共享层 `GameClock` 是**只读读数**：RunLoop 推进后发布，供 `audio` 等共享模块
 *     与游戏读取；本模块不拥有真实时间泵，也不做任何真实时间查询
 *     （`docs/02-运行时规范.md` §一：真实时间只允许出现在 RunLoop 内部）。
 *   - 运行时 `GameClock` 类拥有推进职责（`tick()` 推进 frame 并累加 elapsed），
 *     两者同名不同物，存档与回放不得混用。
 *
 * 不变量（03 §4.5 验收）：
 *   - `dt === 1 / tickRate`
 *   - `elapsed === frame * dt`
 *   - 外部无法写入（实现以对象冻结保证）
 */

export interface GameClock {
  /** 当前逻辑 tick 序号 */
  readonly frame: number;
  /** 固定帧长，恒等于 1 / tickRate */
  readonly dt: number;
  /** 游戏内累计时间，恒等于 frame * dt */
  readonly elapsed: number;
}
