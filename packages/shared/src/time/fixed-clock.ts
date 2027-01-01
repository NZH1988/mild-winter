/**
 * fixed-clock —— GameClock 默认实现（由 frame + tickRate 推导）
 *
 * 依据：`docs/03-共享层规格.md` §4.5；工单 `W-101` §三（接口写死）。
 *
 * 边界（03 §4.5 / 工单 §四，明确不做）：
 *   - 不提供 `pause()` / `scale()` / 变速（RunLoop 与玩法职责）
 *   - 不提供定时器与真实时间查询（真实时间只允许在 RunLoop 内部）
 *   - 不含游戏日期 / 季节 / 回合倒计时等玩法语义
 *
 * 浮点实现口径（K-001 教训：边界关系必须由构造方式保证，不能靠事后容差）：
 *   - `dt` 与 `elapsed` 由同一表达式链条产出：`dt = 1 / tickRate`，`elapsed = frame * dt`；
 *   - 因此 `elapsed === frame * dt` 与 `dt === 1 / tickRate` 两条不变量按构造恒真
 *     （同一 IEEE-754 乘积，严格相等成立）；
 *   - 不采用 `frame / tickRate` 直接算 `elapsed`——它与 `frame * (1 / tickRate)`
 *     可能相差 1 ULP，会使不变量在严格相等断言下偶发破裂。
 */

import type { GameClock } from './clock';

/**
 * 构造注入：(frame, tickRate) → GameClock。
 *
 * 03 §3.2：可变实现一律显式构造，无全局 setter、无隐式单例；本函数是纯映射，
 * 不读取任何全局状态，多次调用互不影响。
 *
 * 失败语义（工单 §五断言 5 / 6）：
 *   - `frame < 0` 或非整数（含 NaN / ±Infinity）→ 抛 RangeError
 *   - `tickRate <= 0` 或非有限数 → 抛 RangeError
 */
export function createGameClock(frame: number, tickRate: number): GameClock {
  if (!Number.isInteger(frame) || frame < 0) {
    throw new RangeError(
      `createGameClock: frame 必须是非负整数，收到 ${String(frame)}`,
    );
  }
  if (!Number.isFinite(tickRate) || tickRate <= 0) {
    throw new RangeError(
      `createGameClock: tickRate 必须是有限正数，收到 ${String(tickRate)}`,
    );
  }
  const dt = 1 / tickRate;
  // 冻结：03 §4.5 验收「外部不能改写」；键集恰为 frame / dt / elapsed（工单 §五断言 4）
  return Object.freeze({ frame, dt, elapsed: frame * dt });
}
