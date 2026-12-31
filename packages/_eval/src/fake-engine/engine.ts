/**
 * W-109 评估用 · 最小假引擎（模拟 step + state + serialize）
 *
 * 依据：`docs/工单/W-109-S级-引擎迁移前三包整体评估.md` §四 方法要求第 1 条。
 *
 * 【为什么需要它】
 * 真实引擎（2d-battle-engine，18,882 行）还没搬进来。本文件用 ~100 行模拟它的
 * **形状特征**，让三包（enso / runtime / shared）真的接一次：
 *   - state 里有 Set / Map / Date（引擎真实用法：eventsFired / hitTargets）
 *   - state 里有**共享子对象**（DAG：两个实体引用同一个 buff 定义）——用来验
 *     ENSO checkSerializable 与 persistence tagged-codec 对 DAG 的口径是否一致
 *   - step(dt) 可被要求"干重活"（一帧 N 次碰撞）——用来验 runtime 补跑行为
 *   - 渲染层**可整个删掉**——用来验分界 A（01 §4.2 可验收判据）
 *
 * 【边界】这不是引擎实现，不追求物理正确，只提供形状与可删的渲染层。
 * 不改任何产品代码；本目录只读三包、不被三包引用。
 */

/** 引擎状态：刻意包含 Set / Map / Date 与共享子对象。 */
export interface FakeEngineState {
  frame: number;
  /** 引擎真实用法：已触发事件 ID 集合（2d-battle-engine types.ts:237） */
  eventsFired: Set<string>;
  /** 引擎真实用法：当前攻击实例已命中目标（types.ts:238） */
  hitTargets: Set<string>;
  /** Map：实体 ID → 生命值 */
  hp: Map<string, number>;
  /** Date：引擎里常见的时间戳 */
  lastHitAt: Date;
  /** 共享子对象（DAG，非循环）：两个实体引用同一份 buff 定义 */
  entities: {
    a: { id: string; buff: BuffDef };
    b: { id: string; buff: BuffDef };
  };
  /** 纯数值：干重活时会被高频读写 */
  collisionCount: number;
  score: number;
}

export interface BuffDef {
  readonly id: string;
  readonly name: string;
  readonly modifiers: { atk: number; def: number };
}

/** 渲染层：纯表现数据，**可整个删掉**（分界 A 实验对象）。 */
export interface FakeRenderLayer {
  particles: number[];
  cameraX: number;
  drawCalls: number;
}

export interface FakeEngineOptions {
  /** 每帧碰撞次数（干重活实验用）。默认 10。 */
  readonly collisionsPerFrame?: number;
  /** 是否带渲染层。false = 删掉渲染层（分界 A）。默认 true。 */
  readonly withRender?: boolean;
  /** 是否在 state 里放 Date（验 persistence 拒绝类）。默认 true。 */
  readonly withDate?: boolean;
}

export class FakeEngine {
  readonly state: FakeEngineState;
  /** 渲染层；withRender=false 时为 null（删掉渲染层的状态）。 */
  readonly render: FakeRenderLayer | null;
  private readonly collisionsPerFrame: number;

  constructor(options: FakeEngineOptions = {}) {
    this.collisionsPerFrame = options.collisionsPerFrame ?? 10;
    const withRender = options.withRender ?? true;
    const withDate = options.withDate ?? true;

    // 关键：同一个 buff 对象被两个实体引用 —— DAG，不是循环引用。
    const sharedBuff: BuffDef = {
      id: 'buff-burn',
      name: '灼烧',
      modifiers: { atk: 5, def: 0 },
    };

    this.state = {
      frame: 0,
      eventsFired: new Set<string>(),
      hitTargets: new Set<string>(),
      hp: new Map<string, number>([
        ['hero', 100],
        ['slime', 30],
      ]),
      lastHitAt: withDate ? new Date(0) : (undefined as unknown as Date),
      entities: {
        a: { id: 'hero', buff: sharedBuff },
        b: { id: 'slime', buff: sharedBuff },
      },
      collisionCount: 0,
      score: 0,
    };

    this.render = withRender
      ? { particles: [], cameraX: 0, drawCalls: 0 }
      : null;
  }

  /** 固定步推进一帧。dt 由 RunLoop 给出。 */
  step(dt: number): void {
    this.state.frame += 1;

    // 干重活：一帧 N 次碰撞（模拟引擎一帧上千次碰撞）
    for (let i = 0; i < this.collisionsPerFrame; i += 1) {
      this.state.collisionCount += 1;
      // 每次碰撞推进一点数值，让重活真的有副作用
      this.state.score = (this.state.score + dt * 0.001) % 1000;
    }

    this.state.eventsFired.add(`evt-${this.state.frame}`);
    this.state.hitTargets.add(`target-${this.state.frame % 3}`);
    const heroHp = this.state.hp.get('hero') ?? 0;
    this.state.hp.set('hero', heroHp > 1 ? heroHp - 1 : 100);

    // 渲染层：只读 state、只写自己的表现数据，**绝不回写 state**（02 §2.1）
    if (this.render !== null) {
      this.render.drawCalls += 1;
      this.render.cameraX = this.state.frame * 2;
      this.render.particles.push(this.state.frame);
    }
  }

  /**
   * 序列化 state（引擎自带的最朴素做法）。
   * 刻意**不处理** Set/Map/Date——真实引擎往往就是这样把 state 丢给存档层的。
   */
  serialize(): unknown {
    return {
      frame: this.state.frame,
      eventsFired: this.state.eventsFired,
      hitTargets: this.state.hitTargets,
      hp: this.state.hp,
      lastHitAt: this.state.lastHitAt,
      entities: this.state.entities,
      collisionCount: this.state.collisionCount,
      score: this.state.score,
    };
  }

  /** 引擎当前是否仍在进行（给 Provider 判断 phase）。 */
  isOver(): boolean {
    return (this.state.hp.get('slime') ?? 0) <= 0;
  }
}
