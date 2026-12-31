/**
 * W-109 评估用 · 假引擎的 ENSO Provider 适配
 *
 * 依据：`docs/01-ENSO协议规范.md` §三 协议最小集、§四 五个概念的规范。
 *
 * 【本文件要验什么】
 * 用最朴素的"把引擎 state 直接当 snapshot.state"的做法接一次协议，看三包接缝
 * 在哪里断。刻意**不做任何规避**——遇到问题就是评估的产出。
 */

import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../../../enso/src/index';
import { FakeEngine, type FakeEngineOptions } from './engine';

const ACTION_KINDS = ['attack', 'guard', 'wait'] as const;
type Intent = (typeof ACTION_KINDS)[number];
const isIntent = (kind: string): kind is Intent =>
  (ACTION_KINDS as readonly string[]).includes(kind);

export class FakeEngineProvider implements EnsoProvider {
  readonly engine: FakeEngine;
  /** 待消费意图队列（帧边界消费）。 */
  private intents: Intent[] = [];

  constructor(options: FakeEngineOptions = {}) {
    this.engine = new FakeEngine(options);
  }

  describe(): EnsoDescriptor {
    return {
      id: 'fake-engine',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: [...ACTION_KINDS],
      deterministic: true,
      summary:
        '假引擎（评估用）。每帧固定次数碰撞；state 含 Set/Map/Date 与共享子对象。' +
        'attack 命中削减 slime 生命、guard 无副作用、wait 空转。',
    };
  }

  /**
   * 观测：把引擎 state 直接当 state（不做投影、不做深拷贝）。
   *
   * 刻意保留 Set/Map/Date 与共享子对象 —— 这正是 Q3 要验的：
   * 引擎的 state 里有这些时，shared 的 persistence 能不能存、
   * enso 的 checkSerializable 会不会判协议违反。
   */
  snapshot(): EnsoSnapshot {
    return {
      frame: this.engine.state.frame as EnsoFrame,
      status: { phase: this.engine.isOver() ? 'won' : 'playing' },
      state: this.engine.serialize() as Record<string, unknown>,
    };
  }

  actions(): readonly EnsoAction[] {
    return ACTION_KINDS.map((kind) => ({ kind, label: kind }));
  }

  /** 受理≠生效：只入队，实际效果在下一帧边界消费（01 §4.4 不变量 1）。 */
  act(action: EnsoAction): EnsoResult {
    if (this.engine.isOver()) {
      return { ok: false, rejected: 'not-playing' };
    }
    if (!isIntent(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    this.intents.push(action.kind);
    // W-240（Q4 3547841）：EnsoResult.events 已从协议类型移除；
    // act 只返回受理结果，不返回未来帧事件。
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    void options;
    this.intents = [];
    // 简化：重建引擎（真实引擎换关卡要重新烘焙导航网格——Q4 的观察点）
    this.engine.state.frame = 0;
    this.engine.state.eventsFired.clear();
    this.engine.state.hitTargets.clear();
    this.engine.state.hp.set('hero', 100);
    this.engine.state.hp.set('slime', 30);
    this.engine.state.collisionCount = 0;
    this.engine.state.score = 0;
  }

  // ---- 非协议面：与 RunLoop 对接 ----

  /** 帧边界第 1 步：消费意图。 */
  consumeIntents(): void {
    const queue = this.intents;
    this.intents = [];
    for (const intent of queue) {
      if (intent === 'attack') {
        const slime = this.engine.state.hp.get('slime') ?? 0;
        this.engine.state.hp.set('slime', Math.max(0, slime - 10));
      }
      // guard / wait 无副作用
    }
  }

  /** 帧边界第 2 步：推进模拟。 */
  step(dt: number): void {
    this.engine.step(dt);
  }

  /** 待消费意图数（验证 reset 是否清干净）。 */
  get pendingIntents(): number {
    return this.intents.length;
  }
}
