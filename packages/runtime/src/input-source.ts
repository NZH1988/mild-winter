/**
 * 输入源 —— AI 与真人共用同一条管线
 *
 * 依据：`docs/02-运行时规范.md` §四
 *
 * 核心主张：**AI 不是"按真实时间自己投递动作的外部循环"，而是运行时管理的输入源**。
 * 它与键盘、手柄一样，只在确定的帧边界被采样。
 *
 * 边界（工单第八节）：本文件不做输入事件绑定（键鼠、触摸属于平台层），
 * 只定义"到了帧边界，读什么、以什么节奏读"。
 */

import type { EnsoAction, EnsoSnapshot } from '@mildwinter/enso';

/** 帧边界采样入口。实现者不得直接修改游戏状态（§4.1）。 */
export interface InputSource<T> {
  sample(frame: number, snapshot: EnsoSnapshot): T;
}

/** 采样节奏属于策略（§4.2），必须能写进 describe()。 */
export interface SamplingPolicy {
  /** 每 N 个逻辑帧采样一次。默认 1，必须为有限正整数。 */
  readonly sampleEveryNthTick: number;
}

export const DEFAULT_SAMPLING_POLICY: Readonly<SamplingPolicy> = Object.freeze({
  sampleEveryNthTick: 1,
});

export function resolveSamplingPolicy(policy: Partial<SamplingPolicy> = {}): SamplingPolicy {
  const n = policy.sampleEveryNthTick ?? DEFAULT_SAMPLING_POLICY.sampleEveryNthTick;
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`sampleEveryNthTick 必须为有限正整数，收到 ${String(n)}`);
  }
  return { sampleEveryNthTick: n };
}

/** 到达采样点？（frame 从 0 起，0 % n === 0，第一个 tick 就采） */
export function shouldSample(frame: number, policy: SamplingPolicy): boolean {
  return frame % policy.sampleEveryNthTick === 0;
}

/**
 * AI 驱动器：把任意 InputSource 按策略节流。
 *
 * 不在采样点时返回 `undefined` —— 由调用方把它当作"这一帧没有新输入"，
 * 而不是"输入为空"（后者是 Provider 的语义，运行时不管）。
 */
export class AiDriver<T> {
  private readonly source: InputSource<T>;
  private readonly policy: SamplingPolicy;

  constructor(source: InputSource<T>, policy: Partial<SamplingPolicy> = {}) {
    this.source = source;
    this.policy = resolveSamplingPolicy(policy);
  }

  get samplingPolicy(): SamplingPolicy {
    return this.policy;
  }

  /** 帧边界调用；未到采样点返回 undefined。 */
  sampleAt(frame: number, snapshot: EnsoSnapshot): T | undefined {
    if (!shouldSample(frame, this.policy)) return undefined;
    return this.source.sample(frame, snapshot);
  }

  /** 采样节奏进 describe()（§4.2：它改变动作流，属策略）。 */
  describe(): { readonly sampleEveryNthTick: number } {
    return { sampleEveryNthTick: this.policy.sampleEveryNthTick };
  }
}

/**
 * 人类／回放输入：按帧脚本。
 *
 * 存在的意义是证明"人在玩"与"AI 在玩"在运行时眼里没有区别——
 * 同一个 `InputSource` 接口，同一个采样点。
 */
export class ScriptedInputSource<T> implements InputSource<T> {
  private readonly script: Map<number, T>;
  private readonly fallback: T;

  constructor(script: ReadonlyArray<readonly [frame: number, value: T]>, fallback: T) {
    this.script = new Map(script);
    this.fallback = fallback;
  }

  sample(frame: number, _snapshot: EnsoSnapshot): T {
    return this.script.get(frame) ?? this.fallback;
  }
}

/**
 * 实时人类输入：事件到达时入队，**帧边界消费**（§4.6 禁止回调直接推进逻辑）。
 *
 * `push` 可以在任意时刻调用（UI 线程），但只有 `sample` 时才会被读到；
 * 且一次采样只取队首一个，保证"一帧最多一个输入意图"。
 */
export class QueueInputSource<T> implements InputSource<T> {
  private readonly queue: T[] = [];
  private readonly idle: T;

  constructor(idle: T) {
    this.idle = idle;
  }

  push(value: T): void {
    this.queue.push(value);
  }

  get pending(): number {
    return this.queue.length;
  }

  sample(_frame: number, _snapshot: EnsoSnapshot): T {
    const next = this.queue.shift();
    return next ?? this.idle;
  }

  clear(): void {
    this.queue.length = 0;
  }
}

/** AI 输入源的协议类型（§4.1）。 */
export type AiInputSource = InputSource<EnsoAction | null>;
