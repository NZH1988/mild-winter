/**
 * unbiased —— nextInt 无偏映射（Lemire multiply-high + 低位拒绝采样）。
 *
 * 【D-015 · 无偏强制】禁止取整法 floor(next() × n)（系统偏差 ≈ n / 2^32，
 * 需约 1.8e15 次采样才可测出——测不出不代表不存在）；禁止任何全局随机兜底。
 *
 * 【P4 · 映射规则写死】（随回放/存档发布后冻结，变更须版本化迁移）
 * 对每个候选 x = nextUint32()：
 *   1. m = x × range（64 位精确拆乘，见下）
 *   2. high = m >> 32（商），low = m mod 2^32（余）
 *   3. threshold = (2^32 - range) mod range
 *   4. low < threshold → 本候选作废，回到 1 重取
 *      （P2：每次重取消耗一个完整 nextUint32 原语，无半消耗）
 *   5. 否则返回 min + high
 *
 * 无偏性依据 Lemire《Fast Random Integer Generation in an Interval》：
 * 拒绝域恰好补平 2^32 mod range 的不均匀；接受域内 high 与 [0, range)
 * 一一对应、等概率；threshold 取 (2^32 - range) mod range 使拒绝率最小。
 *
 * 【JS 数值安全 · 全整数精确】JS 位运算只有 32 位宽，而拆乘中间量 cross
 * 可达约 2^33，直接 `cross >>> 16` 会先被 ToUint32 截断而出错——因此拆乘
 * 全部用「乘法 / 取模 / 精确整除」实现，无取整函数、无对超 32 位值做位运算：
 *   P = x × range
 *     = prodHigh × 2^32 + cross × 2^16 + prodLow
 *     （prodHigh/prodLow = 高低 16 位两两积，cross = 两个交叉积之和）
 *   cross = crossHigh × 2^16 + crossLow（crossHigh = (cross - crossLow) / 2^16）
 *   lowWide = crossLow × 2^16 + prodLow（< 2^33）= carry × 2^32 + low
 *   high = prodHigh + crossHigh + carry（数学保证 x × range < 2^64，故 high < 2^32）
 * 每个中间量 < 2^53，number 全程精确；取整一律以「取模 + 精确整除」替代，
 * 进位 carry 以「与 2^32 比较」替代。
 *
 * 【P3 · 边界状态】本函数是纯映射（注入 nextUint32），不持有任何状态；
 * 拒绝循环的全部中间量均为局部变量，快照/恢复只发生在调用间隙。
 *
 * 【特例】range = 2^32：threshold = 0，无拒绝，映射为恒等 x → min + x；
 * 实现为显式快速路径，与通式数学等价（此时 P = x × 2^32，high = x，low = 0）。
 */

/** 位流原语注入类型（unbiasedInt 不直接依赖 Bitstream，保持纯映射可测） */
export type NextUint32 = () => number;

/**
 * [min, max] 闭区间无偏整数。
 *
 * 失败语义（必须抛错，不得静默）：
 *   - min / max 非整数（含 NaN / ±Infinity）→ RangeError
 *   - min > max → RangeError
 *   - range = max - min + 1 超出 32 位映射域 (1..2^32) → RangeError
 *     （工单 §四通式按 32 位域写死；超域口径见自检报告挂起清单）
 */
export function unbiasedInt(nextUint32: NextUint32, min: number, max: number): number {
  if (!Number.isInteger(min)) {
    throw new RangeError(`unbiasedInt: min 必须是有限整数，收到 ${String(min)}`);
  }
  if (!Number.isInteger(max)) {
    throw new RangeError(`unbiasedInt: max 必须是有限整数，收到 ${String(max)}`);
  }
  if (min > max) {
    throw new RangeError(`unbiasedInt: min(${String(min)}) 不能大于 max(${String(max)})`);
  }
  const range = max - min + 1;
  if (range > 0x100000000) {
    throw new RangeError(
      `unbiasedInt: range(${String(range)}) 超出 32 位无偏映射域 [1, 2^32]，口径见 W-102 自检报告`,
    );
  }

  // 恒等映射特例：每值恰对应一个 x，无偏，消耗 1 个原语（与通式数学等价）
  if (range === 0x100000000) {
    return min + nextUint32();
  }

  // 拒绝采样循环：每次迭代消耗一个完整 32 位原语（P2）；无外部中间状态（P3）
  for (;;) {
    const x = nextUint32();

    // 64 位拆乘：x 与 range 各拆高低 16 位，全部中间量 < 2^53（精确）
    const xHigh = x >>> 16;
    const xLow = x & 0xffff;
    const rHigh = (range - (range % 0x10000)) / 0x10000;
    const rLow = range % 0x10000;
    const prodHigh = xHigh * rHigh;
    const prodLow = xLow * rLow;
    const cross = xHigh * rLow + xLow * rHigh;
    const crossLow = cross % 0x10000;
    const crossHigh = (cross - crossLow) / 0x10000;
    const lowWide = crossLow * 0x10000 + prodLow;
    const carry = lowWide >= 0x100000000 ? 1 : 0;
    const low = lowWide - carry * 0x100000000;
    const high = prodHigh + crossHigh + carry;

    const threshold = (0x100000000 - range) % range;
    if (low < threshold) {
      continue; // 拒绝：候选整次作废，重取完整原语
    }
    return min + high;
  }
}
