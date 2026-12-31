/**
 * FixedRng —— with-enso 无损绕过测试用具（与 minimal-game 的同思路，接口全实现）。
 */

import type { ManagedRandom, RandomState } from '@mildwinter/shared/prng';

export class FixedRng implements ManagedRandom {
  private readonly seq: readonly number[];
  private index = 0;

  constructor(seq: readonly number[]) {
    if (seq.length === 0) throw new RangeError('FixedRng: 序列不能为空');
    this.seq = seq;
  }

  next(): number {
    const v = this.seq[this.index % this.seq.length];
    this.index += 1;
    if (v === undefined) throw new RangeError('FixedRng: 不可达分支（index 取模防御）');
    return (v % 1_000_000) / 1_000_000;
  }

  nextInt(min: number, max: number): number {
    const v = this.seq[this.index % this.seq.length];
    this.index += 1;
    if (v === undefined) throw new RangeError('FixedRng: 不可达分支（index 取模防御）');
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw new RangeError(`FixedRng.nextInt: 非法区间 [${String(min)}, ${String(max)}]`);
    }
    const span = max - min + 1;
    return min + (((v % span) + span) % span);
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError('FixedRng.pick: items 不能为空数组');
    const idx = this.nextInt(0, items.length - 1);
    const item = items[idx];
    if (item === undefined) throw new RangeError('FixedRng.pick: 索引越界（防御分支）');
    return item;
  }

  getState(): RandomState {
    return { state: this.index };
  }

  setState(state: RandomState): void {
    if (typeof state !== 'object' || state === null || !('state' in state)) {
      throw new RangeError('FixedRng.setState: 状态形态非法');
    }
    const v = (state as { state: unknown }).state;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
      throw new RangeError(`FixedRng.setState: state 必须是非负整数，收到 ${String(v)}`);
    }
    this.index = v;
  }
}
