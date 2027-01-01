import type { PRNG } from './types.js';
// W-136（D-026 三）：归一化收成 shared 一份。本文件不再自带实现，只做转发。
import { checksumOf, stableStringify as sharedStableStringify } from '@mildwinter/shared/canonicalize';
import { createRandom } from '@mildwinter/shared/prng';

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`createPRNG: ${label} 必须是安全整数，收到 ${String(value)}`);
  }
}

/**
 * January 引擎 PRNG 适配层（W-258 · A-4 三引擎无偏 PRNG 统一收口）。
 *
 * 底层统一走 `@mildwinter/shared/prng` 公开 `createRandom`（mulberry32＋Lemire）。
 * - `nextInt(min,max)` 保持 [min,max] 闭区间；min>max、非整数、非安全整数或区间宽度 >2^32 抛 RangeError
 *   （删除旧 `Math.max(min,max)` 静默纠正）。
 * - `nextFloat()` 保持旧外观 `random.next()*2-1`，区间 [-1, 1)。
 * - `getState()`/`setState(state)` 适配 shared 的 `{ state }` 形状。
 */
export function createPRNG(seed: number): PRNG {
  // 对外 seed 契约保持 W-140：任意安全整数均可；适配层按旧行为折叠到 u32 后交给 shared（其只收 [0,2^32-1]）。
  const random = createRandom(seed >>> 0);
  return {
    next: () => random.next(),
    nextInt: (min, max) => {
      assertSafeInteger(min, 'min');
      assertSafeInteger(max, 'max');
      return random.nextInt(min, max);
    },
    nextFloat: () => random.next() * 2 - 1,
    getState: () => random.getState().state,
    setState: (value) => {
      random.setState({ state: value });
    },
  };
}

/**
 * W-136（D-026 三）：指纹口径改为 shared 一份。
 *
 * 【旧口径（已废弃）】本文件原先自带一份 `stableStringify`：非有限数→`'null'`、undefined→`'null'`、
 * **filter 掉 undefined 键**、Set/Map→`{}`、bigint→`${v}n`。前两项让指纹对坏值**结构性失明**
 * （W-133 实测 `Infinity` 与 `null` 的 checksum 同为 `1307797536`），第三项让「键存在但值为 undefined」
 * 与「键不存在」不可区分，第四项丢容器数据。
 *
 * 【新口径】shared `@mildwinter/shared/canonicalize`：显式标记（`['number','Infinity']` /
 * `['undefined']` / `['bigint', ...]` / `['set',...]` / `['map',...]`），保留 undefined 键。
 * 哈希循环（FNV-1a，`0x811c9dc5` + `0x01000193`）与旧实现**逐字相同**，本单只换归一化那一层。
 *
 * 【后果】凡是快照里出现过非有限数 / undefined 值 / undefined 键 / Set / Map / bigint 的，
 * checksum 全变——逐项清单见 W-136 报告（验收 4）。
 */
export function checksum(value: unknown): number {
  return checksumOf(value);
}

/** 转发到 shared（合并前本文件自带实现，见上方 W-136 说明）。 */
export function stableStringify(value: unknown): string {
  return sharedStableStringify(value);
}

/**
 * 深克隆（W-133：**保真**，不做 JSON 洗白）。
 *
 * 【为什么不再 `JSON.parse(stableStringify(...))`】那是 **JSON 往返洗白**，在快照交付前
 * 就把坏值悄悄抹平：对象属性里的 `undefined` → 该键被 `stableStringify` 的 filter 整个滤掉；
 * `Infinity` / `NaN` → `null`（静默变形，最隐蔽）；`Map` / `Set` → `{}`（丢数据）；
 * `Date` → 字符串（类型丢失）。后果不是「存不下去」，而是**存下来了、读得回、值是错的，
 * 而所有断言仍然绿**——同一件事 November 走 `structuredClone` 会活到 codec 面前被拒收
 * （响的），January 却是哑的。本单按 W-133 §三 甲案改为保真克隆：坏值该在源头响，
 * 不该在送出去的路上被抹平。口径与 November / December / `@mildwinter/shared` 的 rpg 拷贝一致。
 *
 * 【代价与不变项】① 快照内容会变（原先被洗掉的值现在活着）——这是本单的目的不是回归，
 * 见 W-133 §五·六；② `stableStringify` **保留**：`checksum()` 仍用它（键序稳定、`-0→0`、
 * 非有限数→`'null'`），那是「指纹口径」职责、与克隆无关（验收 7）；③ 干净状态两种克隆
 * 逐位等价，克隆语义之差只体现在「坏值能不能走到 codec」。
 *
 * 【名字沿革】W-133 前本函数叫 cloneSerializable（JSON 洗白）；W-133 改成保真克隆后
 * 该名不再准确（不再要求「可序列化」，反而专门保留坏值）。W-135 机械改名为
 * cloneFidelity（与 clone-fidelity.test.ts 呼应），函数体一字未动。
 */
export function cloneFidelity<T>(value: T): T {
  return structuredClone(value);
}
