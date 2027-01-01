/**
 * 共享层 · `prng` 模块导出面与工厂。
 *
 * 公共导出面保持最小（03 §4.1 接口）：ManagedRandom / RandomState / createRandom。
 * 位流层（mulberry32）与映射层（unbiased）为模块内部件，测试与审计可经
 * 深路径直接导入（`../../src/prng/mulberry32`、`../../src/prng/unbiased`）。
 *
 * 【构造注入（03 §3.2）】所有状态都活在 createRandom 返回的实例里，
 * 无包级可变变量、无全局 setter、无隐式单例；多实例互不污染。
 */

import type { ManagedRandom, RandomState } from './types';
import { createMulberry32 } from './mulberry32';
import { unbiasedInt } from './unbiased';

function readStateValue(state: RandomState): number {
  // 运行时防御：RandomState 是类型契约，跨序列化边界（JSON / 存档）可能变形；
  // 工单 §六：非法状态必须抛错，不得静默回到初始 seed
  if (typeof state !== 'object' || state === null || !('state' in state)) {
    throw new RangeError(
      'setState: 状态形态非法，必须为 { state: number }（mulberry32 位流边界状态）',
    );
  }
  const value = state.state;
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(
      `setState: state 必须是 [0, 2^32-1] 内的整数，收到 ${String(value)}`,
    );
  }
  return value;
}

/**
 * 由 seed 构造受管随机源（mulberry32 位流 + Lemire 无偏映射）。
 *
 * 失败语义：seed 必须是 [0, 2^32-1] 内的整数，否则抛 RangeError
 * （工单 §六未列 seed 口径，按"不静默折转"原则从严校验，见自检报告挂起清单）。
 */
export function createRandom(seed: number): ManagedRandom {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError(
      `createRandom: seed 必须是 [0, 2^32-1] 内的整数，收到 ${String(seed)}`,
    );
  }
  const bits = createMulberry32(seed);

  const random: ManagedRandom = {
    next: () => bits.next(),

    nextInt: (min: number, max: number): number =>
      unbiasedInt(bits.nextUint32, min, max),

    pick<T>(items: readonly T[]): T {
      if (items.length === 0) {
        throw new RangeError('pick: items 不能为空数组');
      }
      const index = unbiasedInt(bits.nextUint32, 0, items.length - 1);
      // noUncheckedIndexedAccess 收窄；index ∈ [0, length-1]，分支不可达（防御）
      const item = items[index];
      if (item === undefined) {
        throw new RangeError(`pick: 索引 ${String(index)} 越界（防御分支，不可达）`);
      }
      return item;
    },

    getState: (): RandomState => ({ state: bits.getState() }),

    setState: (state: RandomState): void => {
      bits.setState(readStateValue(state));
    },
  };

  return random;
}

export type { ManagedRandom, RandomState } from './types';
