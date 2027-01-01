/**
 * W-001 · 确定性门禁三条（工单 §六 / 规范 §7.2 / §九）
 *
 *   ① 同 seed 两次运行，snapshot 序列逐字段相同
 *   ② 存档 → 恢复 → 续跑 N 帧，与不中断跑 N 帧逐字段相同
 *   ③ 跑一遍游戏，Math.random / Date.now / performance.now 打桩未触发
 *
 * 每条都带"证伪对照组"：证明这条门禁不是永远绿的装饰。
 */

import { describe, expect, it } from 'vitest';
import {
  RunLoop,
  SnapshotError,
  assertRestorable,
  captureRuntimeSnapshot,
} from '../src/index.js';
import type { EnsoFrame, EnsoSnapshot } from '@mildwinter/enso';

const TICK_RATE = 60;
const DT = 1 / TICK_RATE;

/** 受管随机源：mulberry32，状态可导出/可恢复（对应 E-21 的 getState/fromState 模式）。 */
function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let r = Math.imul(state ^ (state >>> 15), 1 | state);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) >>> 0;
      return ((r ^ (state >>> 14)) >>> 0) / 4294967296;
    },
    getState(): number {
      return state;
    },
    setState(value: number): void {
      state = value >>> 0;
    },
  };
}

interface GameState {
  readonly x: number;
  readonly vx: number;
  readonly noise: number;
  readonly rngState: number;
}

/**
 * 最小确定性游戏：左右弹跳的球。
 *
 * 刻意让每个 tick 都消耗一次受管随机（noise），
 * 这样 rngState 一旦没恢复正确，后续快照立刻分叉——门禁②才有意义。
 */
class BouncingGame {
  private x = 0;
  private vx = 120;
  private noise = 0;
  private readonly rng: ReturnType<typeof createRng>;

  constructor(seed: number) {
    this.rng = createRng(seed);
  }

  step(dt: number): void {
    this.noise = this.rng.next();
    this.x += this.vx * dt;
    if (this.x > 100) {
      this.x = 100;
      this.vx = -Math.abs(this.vx);
    }
    if (this.x < -100) {
      this.x = -100;
      this.vx = Math.abs(this.vx);
    }
  }

  snapshot(): GameState {
    return { x: this.x, vx: this.vx, noise: this.noise, rngState: this.rng.getState() };
  }

  restore(state: GameState): void {
    this.x = state.x;
    this.vx = state.vx;
    this.noise = state.noise;
    this.rng.setState(state.rngState);
  }

  /** ENSO 观测：只给逻辑事实，不含表现数据。 */
  ensoSnapshot(frame: number): EnsoSnapshot {
    return {
      frame: frame as EnsoFrame,
      status: { phase: 'playing' },
      state: { x: this.x, vx: this.vx },
    };
  }
}

function makeRuntime(seed: number) {
  const game = new BouncingGame(seed);
  const published: GameState[] = [];
  const loop = new RunLoop({
    step: (dt) => game.step(dt),
    publishSnapshot: () => {
      published.push(game.snapshot());
    },
  });
  return { game, loop, published };
}

function runTicks(loop: RunLoop, count: number): void {
  for (let index = 0; index < count; index += 1) {
    loop.advance(DT);
  }
}

describe('门禁① · 同 seed 两次运行，快照序列逐字段相同', () => {
  it('240 帧逐字段相等', () => {
    const a = makeRuntime(12345);
    const b = makeRuntime(12345);
    runTicks(a.loop, 240);
    runTicks(b.loop, 240);

    expect(a.published.length).toBe(240); // 非空跑前置
    expect(a.published).toEqual(b.published);
  });

  it('证伪对照组：只改 seed，序列必须不同', () => {
    const a = makeRuntime(12345);
    const b = makeRuntime(12346);
    runTicks(a.loop, 60);
    runTicks(b.loop, 60);

    expect(a.published.length).toBe(60);
    expect(a.published).not.toEqual(b.published);
  });
});

describe('门禁② · 存档 → 恢复 → 续跑，与不中断逐字段相同', () => {
  it('第 100 帧存档，恢复后续跑 140 帧，与不中断跑完 240 帧一致', () => {
    const full = makeRuntime(777);
    runTicks(full.loop, 240);

    const interrupted = makeRuntime(777);
    runTicks(interrupted.loop, 100);
    expect(interrupted.published.length).toBe(100); // 非空跑前置

    const savedState = interrupted.game.snapshot();
    const snapshot = captureRuntimeSnapshot(interrupted.loop, savedState, savedState.rngState);

    const resumed = makeRuntime(777);
    assertRestorable(resumed.loop.config, snapshot);
    resumed.game.restore(snapshot.state as GameState);
    resumed.loop.restore({ frame: snapshot.frame, accumulator: snapshot.accumulator });
    runTicks(resumed.loop, 140);

    expect(resumed.published.length).toBe(140); // 非空跑前置
    expect(resumed.published).toEqual(full.published.slice(100));
  });

  it('配置不一致时恢复直接抛错，不得静默换算', () => {
    const runtime = makeRuntime(1);
    runTicks(runtime.loop, 10);
    const snapshot = captureRuntimeSnapshot(runtime.loop, runtime.game.snapshot(), 0);

    const mismatched = new RunLoop({ step: () => {} }, { tickRate: 30 });
    expect(() => assertRestorable(mismatched.config, snapshot)).toThrow(SnapshotError);
    expect(() => assertRestorable(mismatched.config, snapshot)).toThrow(/tickRate/);
  });
});

describe('门禁③ · 运行期间不得触碰非确定性源', () => {
  it('240 帧内 Math.random / Date.now / performance.now 均未触发', () => {
    const hits: string[] = [];
    const originalRandom = Math.random;
    const originalDateNow = Date.now;
    const performanceObject = performance as unknown as { now: () => number };
    const originalPerfNow = performanceObject.now;

    // 同步块内替换、同步块内恢复：期间不会被其他调度插入
    Math.random = () => {
      hits.push('Math.random');
      return 0.5;
    };
    Date.now = () => {
      hits.push('Date.now');
      return 0;
    };
    performanceObject.now = () => {
      hits.push('performance.now');
      return 0;
    };

    let frameCount = 0;
    try {
      const runtime = makeRuntime(2026);
      runTicks(runtime.loop, 240);
      frameCount = runtime.published.length;
    } finally {
      Math.random = originalRandom;
      Date.now = originalDateNow;
      performanceObject.now = originalPerfNow;
    }

    expect(frameCount).toBe(240); // 非空跑前置
    expect(hits).toEqual([]);
  });

  it('证伪对照组：故意用 Math.random 的 tick 确实会被抓到', () => {
    const originalRandom = Math.random;
    Math.random = () => {
      throw new Error('裸 Math.random 被调用');
    };
    try {
      const bad = new RunLoop({
        step: () => {
          Math.random();
        },
      });
      expect(() => bad.advance(DT)).toThrow(/Math\.random/);
    } finally {
      Math.random = originalRandom;
    }
  });
});
