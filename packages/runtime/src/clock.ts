/**
 * GameClock —— 逻辑时钟
 *
 * 依据：`docs/02-运行时规范.md` §2.2 / §三
 *
 * 关键区分（工单与规范都强调）：
 *   - 本时钟的 `frame` 是 **RunLoop tick 序号**（0 起，每个逻辑帧 +1）
 *   - `EnsoSnapshot.frame` 是 **Provider 自己语义的逻辑时钟**
 *   两者不是一回事，存档与回放不得混用。
 *
 * 本类不读任何墙钟（`Date.now` / `performance.now`）：elapsed 只由 dt 累加。
 * 这是运行时确定性的一部分——真实时间只允许存在于泵外面。
 */

export class GameClock {
  private frameValue = 0;
  private elapsedSecondsValue = 0;
  private readonly tickRateValue: number;

  constructor(tickRate = 60) {
    if (!Number.isFinite(tickRate) || tickRate <= 0) {
      throw new RangeError(`GameClock tickRate 必须为有限正数，收到 ${String(tickRate)}`);
    }
    this.tickRateValue = tickRate;
  }

  get tickRate(): number {
    return this.tickRateValue;
  }

  /** 已完成的逻辑帧数（下一个要推进的帧序号）。 */
  get frame(): number {
    return this.frameValue;
  }

  /** 逻辑经过的秒数，只由 dt 累加，与真实时间无关。 */
  get elapsed(): number {
    return this.elapsedSecondsValue;
  }

  get elapsedMs(): number {
    return this.elapsedSecondsValue * 1000;
  }

  /** 推进一帧。dt 由 RunLoop 给出，恒为 1/tickRate。 */
  tick(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) {
      throw new RangeError(`GameClock.tick 需要有限正 dt，收到 ${String(dt)}`);
    }
    this.frameValue += 1;
    this.elapsedSecondsValue += dt;
  }

  reset(): void {
    this.frameValue = 0;
    this.elapsedSecondsValue = 0;
  }
}
