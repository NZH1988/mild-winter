/**
 * mulberry32 —— 底层位流实现（32 位内部状态，确定、可快照、可恢复）。
 *
 * 【P4 · 算法写死声明】（03 §4.1 / D-015：本算法与 nextInt 映射规则一经
 * 随任何回放/存档发布即冻结，此后不得悄然改变；确需变更必须走显式版本化
 * 迁移，旧回放按旧算法解码。）
 *
 * 位流原语 nextUint32() 每次调用依次执行：
 *   1. a = (a + 0x6D2B79F5) | 0              // 状态前进（黄金常数），恒折回 int32
 *   2. t = Math.imul(a ^ (a >>> 15), 1 | a)  // 32 位精确乘法混合（Math.imul）
 *   3. t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
 *   4. 返回 (t ^ (t >>> 14)) >>> 0           // [0, 2^32) 均匀 uint32
 *
 * 本算法为社区通用 mulberry32（32 位状态流）。与部分社区版本「闭包变量
 * 持续累加不折回」不同，本实现每步把状态折回 int32：
 *   - 输出序列在 mod 2^32 意义下与累加版完全等价（位运算只取 ToUint32）；
 *   - 状态恒在 32 位内，杜绝累加版在约 2^53 / 0x6D2B79F5 ≈ 4.9e6 次调用后
 *     的浮点精度漂移（回放系统长期运行会踩；量级必须代入计算，不能凭直觉）。
 *
 * next() = nextUint32() / 2^32：被除数 t < 2^32、双精度尾数 53 位 > 32 位，
 * 除以 2^32 不丢尾数，结果在 [0, 1) 内离散均匀，无舍入偏差。
 *
 * 【P3 · 状态形态】内部状态 a 为单个 int32；getState() 以 uint32 形态返回
 * （a >>> 0），setState() 校验 [0, 2^32-1] 整数后折回 int32（a | 0）。
 * 快照只存在于位流边界（调用间隙），不存在半完成拒绝态。
 */

/** 位流层接口（模块内部抽象；公共面是 types.ts 的 ManagedRandom） */
export interface Bitstream {
  /** 消耗一个完整 32 位原语，返回 [0, 2^32) 均匀整数 */
  nextUint32(): number;
  /** [0, 1) 均匀浮点 = nextUint32() / 2^32 */
  next(): number;
  /** 位流边界状态的 uint32 形态 */
  getState(): number;
  /** 恢复位流边界状态；非法值抛错 */
  setState(state: number): void;
}

function assertUint32(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(
      `${label} 必须是 [0, 2^32-1] 内的整数，收到 ${String(value)}`,
    );
  }
}

/** 由 seed 构造 mulberry32 位流。seed 校验在本层与 createRandom 层各设一道（防御深度）。 */
export function createMulberry32(seed: number): Bitstream {
  assertUint32(seed, 'createMulberry32: seed');
  let a = seed | 0;

  const nextUint32 = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };

  return {
    nextUint32,
    next: () => nextUint32() / 0x100000000,
    getState: () => a >>> 0,
    setState: (state: number) => {
      assertUint32(state, 'Bitstream.setState: state');
      a = state | 0;
    },
  };
}
