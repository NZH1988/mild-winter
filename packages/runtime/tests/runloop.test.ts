/**
 * W-001 · 不变量测试 R1–R6 + 工单第七节验收 1–5
 *
 * 每条断言都带"非空跑前置"：先证明场景真的跑起来了（≥1 帧 / 有副作用），
 * 再断言结果。防止场景退化后测试仍然绿。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RUNLOOP_CONFIG,
  RunLoop,
  RunLoopError,
  type RunLoopConfig,
} from '../src/index.js';
import type { GameClock } from '../../shared/src/time/clock.js';

const DT = 1 / 60;

interface TickLog {
  readonly seq: string[];
  tickCount: number;
}

function makeSpyHooks(log: TickLog = { seq: [], tickCount: 0 }) {
  return {
    log,
    hooks: {
      consumeIntents: () => log.seq.push('consumeIntents'),
      step: (_dt: number) => {
        log.seq.push('step');
        log.tickCount += 1;
      },
      flushFrameEnd: () => log.seq.push('flushFrameEnd'),
      publishSnapshot: () => log.seq.push('publishSnapshot'),
      sampleInput: (frame: number) => log.seq.push(`sampleInput:${frame}`),
    },
  };
}

describe('R1 · dt 恒等于 1/tickRate', () => {
  it('每个逻辑帧收到的 dt 都严格等于 1/60，与真实 delta 无关', () => {
    const dtValues: number[] = [];
    const loop = new RunLoop({ step: (dt) => dtValues.push(dt) });

    // 用一个绝不等于 dt 倍数的真实间隔
    loop.advance(0.0173);

    // 非空跑前置：确实推进了帧
    expect(dtValues.length).toBeGreaterThanOrEqual(1);
    for (const dt of dtValues) {
      expect(dt).toBe(DT);
    }
  });

  it('tickRate 可配置，dt 随之为 1/tickRate', () => {
    const dtValues: number[] = [];
    const loop = new RunLoop({ step: (dt) => dtValues.push(dt) }, { tickRate: 30 });
    loop.advance(0.1);
    expect(dtValues.length).toBeGreaterThanOrEqual(1);
    expect(dtValues.every((dt) => dt === 1 / 30)).toBe(true);
  });
});

describe('R2 · 单次 advance 帧数 ≤ maxCatchUpTicks', () => {
  it('advance(60) 只推进 maxCatchUpTicks 帧，其余按策略处理', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });
    const result = loop.advance(60);

    // 60 秒 @60Hz 理论上有 3600 帧
    expect(result.ticks).toBe(DEFAULT_RUNLOOP_CONFIG.maxCatchUpTicks);
    expect(ticks).toBe(DEFAULT_RUNLOOP_CONFIG.maxCatchUpTicks);
    // discard 策略下，超出的整帧被记为 dropped
    expect(result.dropped).toBe(3600 - DEFAULT_RUNLOOP_CONFIG.maxCatchUpTicks);
  });

  it('自定义 maxCatchUpTicks 生效', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) }, { maxCatchUpTicks: 2 });
    const result = loop.advance(10);
    expect(result.ticks).toBe(2);
    expect(ticks).toBe(2);
  });
});

describe('R3 · discard 后累积器 ∈ [0, dt)', () => {
  it('大量溢出后只保留小数余量，且不为负', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });

    // 3600.3 帧：5 帧执行，3595 帧丢弃，保留 0.3 帧的小数
    const result = loop.advance(60 + 0.3 * DT);

    expect(ticks).toBeGreaterThanOrEqual(1); // 非空跑前置
    expect(result.accumulator).toBeGreaterThanOrEqual(0);
    expect(result.accumulator).toBeLessThan(DT);
    // 保留的应当是那 0.3 帧
    expect(result.accumulator).toBeCloseTo(0.3 * DT, 12);
  });

  it('恰好整帧时累积器归零', () => {
    const loop = new RunLoop({ step: () => {} });
    const result = loop.advance(1);
    expect(result.ticks).toBeGreaterThanOrEqual(1);
    expect(result.accumulator).toBeLessThan(DT);
    expect(result.accumulator).toBeCloseTo(0, 12);
  });
});

describe('R4 · pause 期间不推进也不累积', () => {
  it('暂停 10 秒后恢复，不补跑 600 帧', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });

    loop.advance(0.5);
    expect(ticks).toBeGreaterThanOrEqual(1); // 非空跑前置
    const frameBefore = loop.frame;
    const accBefore = loop.accumulator;

    loop.pause();
    const paused = loop.advance(10);

    expect(paused.ticks).toBe(0);
    expect(loop.frame).toBe(frameBefore);
    expect(loop.accumulator).toBe(accBefore);

    loop.resume();
    // 恢复后不再有隐藏积压：下一帧只按新的真实时间推进
    const resumed = loop.advance(DT);
    expect(resumed.ticks).toBeGreaterThanOrEqual(1);
  });

  it('hidden 与 pause 同效：不推进、不累积', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });
    loop.advance(0.1);
    expect(ticks).toBeGreaterThanOrEqual(1);

    loop.setHidden(true);
    const hidden = loop.advance(5);
    expect(hidden.ticks).toBe(0);
    expect(ticks).toBe(loop.frame);
  });
});

describe('R5 · stepOnce 精确推进一帧且不碰累积器', () => {
  it('累积器保持原值，帧序号 +1', () => {
    const loop = new RunLoop({ step: () => {} });
    loop.advance(0.5 * DT);
    expect(loop.frame).toBe(0); // 半步不足一帧
    const accBefore = loop.accumulator;
    expect(accBefore).toBeGreaterThan(0);

    const context = loop.stepOnce();

    expect(context.frame).toBe(0);
    expect(context.dt).toBe(DT);
    expect(loop.frame).toBe(1);
    expect(loop.accumulator).toBe(accBefore);
  });
});

describe('R6 · dispose 后的调用必须抛错', () => {
  it('advance / stepOnce / pause / reset 均抛 RunLoopError', () => {
    const loop = new RunLoop({ step: () => {} });
    loop.advance(0.1);

    loop.dispose();
    expect(loop.isDisposed).toBe(true);

    expect(() => loop.advance(0.016)).toThrow(RunLoopError);
    expect(() => loop.stepOnce()).toThrow(RunLoopError);
    expect(() => loop.pause()).toThrow(RunLoopError);
    expect(() => loop.reset()).toThrow(RunLoopError);
    expect(() => loop.restore({ frame: 1, accumulator: 0 })).toThrow(RunLoopError);
  });

  it('dispose 幂等', () => {
    const loop = new RunLoop({ step: () => {} });
    loop.dispose();
    expect(() => loop.dispose()).not.toThrow();
  });
});

describe('浮点容差（§3.2 / 验收 §七·1）', () => {
  it('acc/dt = 0.9999999999 仍跑 1 帧', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });
    const result = loop.advance(DT * 0.9999999999);

    expect(result.ticks).toBe(1);
    expect(ticks).toBe(1);
  });

  it('显著不足一帧时确实不跑（证明容差没有放大成"任何数都算一帧"）', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });
    const result = loop.advance(DT * 0.9);
    expect(result.ticks).toBe(0);
    expect(ticks).toBe(0);
  });
});

describe('carry 策略（§5.2）', () => {
  it('保留积压，累积器可 ≥ dt，后续调用继续受上限约束', () => {
    let ticks = 0;
    const loop = new RunLoop(
      { step: () => (ticks += 1) },
      { overflowPolicy: 'carry', maxCatchUpTicks: 5 },
    );

    const first = loop.advance(1);
    expect(first.ticks).toBe(5);
    expect(first.dropped).toBe(0);
    expect(loop.accumulator).toBeGreaterThanOrEqual(DT);

    const second = loop.advance(0);
    expect(second.ticks).toBe(5);
    expect(ticks).toBe(10);
  });
});

describe('可见性恢复（§六）', () => {
  it('恢复间隔 ≥ visibilityResetMs 时丢弃该间隔', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });

    loop.advance(0.1);
    expect(ticks).toBeGreaterThanOrEqual(1);

    loop.setHidden(true);
    loop.advance(1);
    const frameBefore = loop.frame;

    loop.resumeFromHidden(250);
    expect(loop.frame).toBe(frameBefore);
    expect(loop.accumulator).toBe(0);
  });

  it('恢复间隔小于阈值时按正常时间计入', () => {
    const loop = new RunLoop({ step: () => {} }, { visibilityResetMs: 200 });
    loop.setHidden(true);
    loop.resumeFromHidden(16);
    expect(loop.accumulator).toBeGreaterThan(0);
  });
});

describe('相位一致（§4.3 / 验收清单第 6 条）', () => {
  it('advance 与 stepOnce 的单帧调用序列完全相同', () => {
    const logA: TickLog = { seq: [], tickCount: 0 };
    const logB: TickLog = { seq: [], tickCount: 0 };
    const a = makeSpyHooks(logA);
    const b = makeSpyHooks(logB);

    const loopA = new RunLoop(a.hooks);
    const loopB = new RunLoop(b.hooks);

    loopA.advance(DT);
    loopB.stepOnce();

    expect(logA.tickCount).toBe(1); // 非空跑前置
    expect(logB.tickCount).toBe(1);
    expect(logA.seq).toEqual(logB.seq);
    // 六步相位必须都出现，且顺序固定
    expect(logA.seq).toEqual([
      'consumeIntents',
      'step',
      'flushFrameEnd',
      'publishSnapshot',
      'sampleInput:0',
    ]);
  });
});

describe('配置校验（§3.1）', () => {
  it('非法配置在创建时即抛错', () => {
    expect(() => new RunLoop({ step: () => {} }, { tickRate: 0 })).toThrow(RunLoopError);
    expect(() => new RunLoop({ step: () => {} }, { tickRate: -60 })).toThrow(RunLoopError);
    expect(() => new RunLoop({ step: () => {} }, { maxCatchUpTicks: 0 })).toThrow(RunLoopError);
    expect(() => new RunLoop({ step: () => {} }, { maxCatchUpTicks: 1.5 })).toThrow(RunLoopError);
    expect(() =>
      new RunLoop({ step: () => {} }, { overflowPolicy: 'bogus' as RunLoopConfig['overflowPolicy'] }),
    ).toThrow(RunLoopError);
    expect(() => new RunLoop({ step: () => {} }, { visibilityResetMs: -1 })).toThrow(RunLoopError);
  });

  it('advance 拒绝负值与 NaN', () => {
    const loop = new RunLoop({ step: () => {} });
    expect(() => loop.advance(-0.1)).toThrow(RunLoopError);
    expect(() => loop.advance(Number.NaN)).toThrow(RunLoopError);
    expect(() => loop.advance(Number.POSITIVE_INFINITY)).toThrow(RunLoopError);
  });
});

describe('reset（§8.1）', () => {
  it('重置泵状态但保留实例可用', () => {
    let ticks = 0;
    const loop = new RunLoop({ step: () => (ticks += 1) });
    loop.advance(1);
    expect(ticks).toBeGreaterThanOrEqual(1);

    loop.reset();
    expect(loop.frame).toBe(0);
    expect(loop.accumulator).toBe(0);

    const ticksBefore = ticks;
    loop.advance(DT);
    expect(ticks).toBe(ticksBefore + 1);
  });
});

/* ───────────────── W-111 M4 · TickContext.elapsed ───────────────── */

/**
 * A-1 修正（灵犀审计 69f6ace / 大王 20:39 令）：改用 shared `GameClock` **真类型**做编译期断言。
 *
 * 原实现用本地三字段「镜像」自证兼容——灵犀 M-D 变异证明：给 shared GameClock 加第四字段后，
 * 真类型立刻 tsc 红，而镜像断言全绿毫无反应。镜像证明的是「包含镜像」，不是「包含真类型」；
 * shared 哪天演进，那道编译期防线会静默失效。故换真类型。
 *
 * 为什么用相对路径而不是 `@mildwinter/shared/time`：runtime 未声明 shared 依赖，
 * 加 devDep 需 pnpm 更新 lockfile（本机 pnpm 不可用，手改 lockfile 违反纪律）。
 * `import type` 在编译后完全擦除，不产生运行时依赖，也不改变 src 的包边界。
 */

describe('W-111 M4 · TickContext 携带 elapsed', () => {
  it('elapsed 存在且严格等于 frame * dt', () => {
    const loop = new RunLoop({ step: () => {} });
    const first = loop.stepOnce();

    expect(first.frame).toBe(0);
    expect(first.dt).toBe(DT);
    expect(first.elapsed).toBe(first.frame * first.dt); // 0
    expect(first.elapsed).toBe(0);

    const second = loop.stepOnce();
    expect(second.frame).toBe(1);
    expect(second.elapsed).toBe(second.frame * second.dt); // 严格相等，不留容差
    expect(second.elapsed).toBe(DT);
  });

  it('连续推进时 elapsed 单调递增，且每帧增量在浮点容差内等于 dt', () => {
    const loop = new RunLoop({ step: () => {} });
    let previous = loop.stepOnce();
    expect(previous.elapsed).toBe(0); // 前置：确实从 0 起

    for (let i = 1; i <= 30; i += 1) {
      const current = loop.stepOnce();
      // 严格：elapsed 恒等于 frame * dt（同一乘积，逐位相等）
      expect(current.elapsed).toBe(current.frame * current.dt);
      // 单调递增：这是 elapsed 的语义下限保证
      expect(current.elapsed).toBeGreaterThan(previous.elapsed);
      // 增量≈dt：**不保证**严格 === dt（注意不是「不能」）——
      // 小美实测：n=0→1 与 n=1→2 两帧恰好严格相等，从 n=2 起才普遍差 1 ULP；
      // 全称否定「不能」会让人写出「差值 === dt」当反例，前两帧恰好通过、误导判断。
      // 这是 IEEE-754 乘法性质，不是缺陷；W-111 M4 的验收只要求 elapsed === frame*dt。
      expect(current.elapsed - previous.elapsed).toBeCloseTo(DT, 12);
      previous = current;
    }
  });

  it('可直接赋给 GameClock 形参（编译期结构兼容，非运行时断言）', () => {
    const loop = new RunLoop({ step: () => {} });
    const context = loop.stepOnce();

    // 若 TickContext 不兼容 GameClock 形状，tsc 会在此报错——这条断言的价值在编译期
    const asClock: GameClock = context;
    expect(asClock.frame).toBe(context.frame);
    expect(asClock.dt).toBe(context.dt);
    expect(asClock.elapsed).toBe(context.elapsed);

    // 形参传递场景：拿它直接喂一个只认 GameClock 形状的函数
    const readElapsed = (clock: GameClock): number => clock.elapsed;
    expect(readElapsed(context)).toBe(context.frame * context.dt);
  });
});
