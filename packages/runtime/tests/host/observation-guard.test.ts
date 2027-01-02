/**
 * W-313 K-06 · expectedFrame 陈旧观测外层守卫测试
 *
 * 覆盖工单 §二.5 全部点：
 *   - 默认 maxLagTicks=0：同帧通过、推进 1 tick 拒绝；
 *   - G-003 等价场景（基准帧后推进 9 tick）拒绝，且 act 调用 0 次、frame/checksum 无额外变化；
 *   - maxLagTicks=3：lag 3 通过、lag 4 拒绝；
 *   - 负 lag 一律拒绝（任意 maxLagTicks 含 Infinity）；
 *   - maxLagTicks=Infinity：正 lag 通过、负 lag 仍拒绝；
 *   - 非法参数（expectedFrame / maxLagTicks / getCurrentFrame 读数 / options）抛参数错误，
 *     不读当前帧（参数校验先于读取）、不误判 stale；
 *   - 返回字段精确、只读一次 getCurrentFrame、无 act/submit/stepOnce 副作用；
 *   - 包根公开导出可用（@mildwinter/runtime 主入口）。
 */
import { describe, expect, it } from 'vitest';
import {
  ExpectedFrameGuardError,
  checkExpectedFrame,
  type ExpectedFrameCheckOptions,
} from '../../src/host/observation-guard.js';
import {
  ExpectedFrameGuardError as RootExpectedFrameGuardError,
  checkExpectedFrame as rootCheckExpectedFrame,
} from '../../src/index.js';

interface FakeWorld {
  frame: number;
  checksum: string;
  actCalls: number;
  submitCalls: number;
  stepOnceCalls: number;
  snapshot(): { frame: number; checksum: string };
  act(action: unknown): { ok: true };
  submit(action: unknown): void;
  stepOnce(): void;
  advance(ticks: number): void;
}

/** 最小假世界：模拟 Provider 的 snapshot() 读数 + 写入面调用计数（用于证明零副作用）。 */
function createFakeWorld(initialFrame = 0): FakeWorld {
  const world: FakeWorld = {
    frame: initialFrame,
    checksum: `cs-${initialFrame}`,
    actCalls: 0,
    submitCalls: 0,
    stepOnceCalls: 0,
    snapshot() {
      return { frame: world.frame, checksum: world.checksum };
    },
    act(_action: unknown) {
      world.actCalls += 1;
      world.frame += 1;
      world.checksum = `cs-${world.frame}`;
      return { ok: true as const };
    },
    submit(_action: unknown) {
      world.submitCalls += 1;
    },
    stepOnce() {
      world.stepOnceCalls += 1;
      world.frame += 1;
      world.checksum = `cs-${world.frame}`;
    },
    advance(ticks: number) {
      world.frame += ticks;
      world.checksum = `cs-${world.frame}`;
    },
  };
  return world;
}

describe('checkExpectedFrame · W-313 K-06', () => {
  it('默认 maxLagTicks=0：同帧通过、推进 1 tick 拒绝；返回字段精确', () => {
    const world = createFakeWorld(10);

    const pass = checkExpectedFrame({ expectedFrame: 10, getCurrentFrame: () => world.snapshot().frame });
    expect(pass).toEqual({ ok: true, expectedFrame: 10, currentFrame: 10, lagTicks: 0 });
    expect(Object.keys(pass).sort()).toEqual(['currentFrame', 'expectedFrame', 'lagTicks', 'ok']);

    world.advance(1);
    const rejected = checkExpectedFrame({ expectedFrame: 10, getCurrentFrame: () => world.snapshot().frame });
    expect(rejected).toEqual({
      ok: false,
      reason: 'stale-observation',
      expectedFrame: 10,
      currentFrame: 11,
      lagTicks: 1,
      maxLagTicks: 0,
    });
    expect(Object.keys(rejected).sort()).toEqual([
      'currentFrame',
      'expectedFrame',
      'lagTicks',
      'maxLagTicks',
      'ok',
      'reason',
    ]);
  });

  it('G-003 等价场景：基准帧后推进 9 tick → 拒绝；先守卫后写入下 act 调用 0 次、frame/checksum 无额外变化', () => {
    const world = createFakeWorld(3);
    const observed = world.snapshot();
    const expectedFrame = observed.frame;

    // 慢推理期间世界被外部推进 9 tick
    world.advance(9);
    const before = { frame: world.frame, checksum: world.checksum };

    let guardPassedActs = 0;
    const check = checkExpectedFrame({
      expectedFrame,
      getCurrentFrame: () => world.snapshot().frame,
    });
    // 组合范式：守卫通过才写入
    if (check.ok) {
      world.act({ kind: 'noop' });
      guardPassedActs += 1;
    }

    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toBe('stale-observation');
      expect(check.expectedFrame).toBe(3);
      expect(check.currentFrame).toBe(12);
      expect(check.lagTicks).toBe(9);
      expect(check.maxLagTicks).toBe(0);
    }
    expect(guardPassedActs).toBe(0);
    expect(world.actCalls).toBe(0);
    expect(world.submitCalls).toBe(0);
    expect(world.stepOnceCalls).toBe(0);
    expect(world.snapshot()).toEqual(before);
    expect(world.snapshot().frame).toBe(12);
    expect(world.snapshot().checksum).toBe('cs-12');
  });

  it('maxLagTicks=3：lag 3 通过、lag 4 拒绝', () => {
    const world = createFakeWorld(20);

    const lag0 = checkExpectedFrame({ expectedFrame: 20, getCurrentFrame: () => world.frame, maxLagTicks: 3 });
    expect(lag0).toEqual({ ok: true, expectedFrame: 20, currentFrame: 20, lagTicks: 0 });

    world.advance(3);
    const lag3 = checkExpectedFrame({ expectedFrame: 20, getCurrentFrame: () => world.frame, maxLagTicks: 3 });
    expect(lag3).toEqual({ ok: true, expectedFrame: 20, currentFrame: 23, lagTicks: 3 });
    expect(Object.keys(lag3).sort()).toEqual(['currentFrame', 'expectedFrame', 'lagTicks', 'ok']);

    world.advance(1);
    const lag4 = checkExpectedFrame({ expectedFrame: 20, getCurrentFrame: () => world.frame, maxLagTicks: 3 });
    expect(lag4).toEqual({
      ok: false,
      reason: 'stale-observation',
      expectedFrame: 20,
      currentFrame: 24,
      lagTicks: 4,
      maxLagTicks: 3,
    });
  });

  it('负 lag 一律拒绝：maxLagTicks=0 / 3 / 100 / Infinity 及缺省值均拒', () => {
    const world = createFakeWorld(5);

    for (const maxLagTicks of [0, 3, 100, Infinity] as const) {
      const res = checkExpectedFrame({ expectedFrame: 9, getCurrentFrame: () => world.frame, maxLagTicks });
      expect(res).toEqual({
        ok: false,
        reason: 'stale-observation',
        expectedFrame: 9,
        currentFrame: 5,
        lagTicks: -4,
        maxLagTicks,
      });
      expect(res.ok).toBe(false);
    }

    // 缺省 maxLagTicks 同样拒绝负 lag
    const def = checkExpectedFrame({ expectedFrame: 9, getCurrentFrame: () => world.frame });
    expect(def).toEqual({
      ok: false,
      reason: 'stale-observation',
      expectedFrame: 9,
      currentFrame: 5,
      lagTicks: -4,
      maxLagTicks: 0,
    });
  });

  it('maxLagTicks=Infinity：正 lag 通过（含超大 lag）、负 lag 仍拒绝', () => {
    const world = createFakeWorld(0);
    world.advance(123456);

    const far = checkExpectedFrame({ expectedFrame: 0, getCurrentFrame: () => world.frame, maxLagTicks: Infinity });
    expect(far).toEqual({ ok: true, expectedFrame: 0, currentFrame: 123456, lagTicks: 123456 });

    const neg = checkExpectedFrame({
      expectedFrame: 123457,
      getCurrentFrame: () => world.frame,
      maxLagTicks: Infinity,
    });
    expect(neg).toEqual({
      ok: false,
      reason: 'stale-observation',
      expectedFrame: 123457,
      currentFrame: 123456,
      lagTicks: -1,
      maxLagTicks: Infinity,
    });
  });

  it('边界合法值：0 与 Number.MAX_SAFE_INTEGER 均按非负安全整数受理', () => {
    const max = Number.MAX_SAFE_INTEGER;

    expect(checkExpectedFrame({ expectedFrame: 0, getCurrentFrame: () => 0, maxLagTicks: 0 })).toEqual({
      ok: true,
      expectedFrame: 0,
      currentFrame: 0,
      lagTicks: 0,
    });
    expect(checkExpectedFrame({ expectedFrame: max, getCurrentFrame: () => max })).toEqual({
      ok: true,
      expectedFrame: max,
      currentFrame: max,
      lagTicks: 0,
    });
    expect(checkExpectedFrame({ expectedFrame: 0, getCurrentFrame: () => max, maxLagTicks: Infinity })).toEqual({
      ok: true,
      expectedFrame: 0,
      currentFrame: max,
      lagTicks: max,
    });
    expect(checkExpectedFrame({ expectedFrame: 0, getCurrentFrame: () => max, maxLagTicks: max })).toEqual({
      ok: true,
      expectedFrame: 0,
      currentFrame: max,
      lagTicks: max,
    });
  });

  it('expectedFrame 非法 → 抛 ExpectedFrameGuardError(RangeError)，不读当前帧、不误判 stale', () => {
    const invalid: unknown[] = [
      -1,
      -0.5,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      Number.MAX_SAFE_INTEGER * 2,
      '3',
      null,
      undefined,
      true,
      {},
      [1],
    ];
    for (const bad of invalid) {
      let reads = 0;
      let caught: unknown;
      try {
        checkExpectedFrame({
          expectedFrame: bad as number,
          getCurrentFrame: () => {
            reads += 1;
            return 0;
          },
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExpectedFrameGuardError);
      expect(caught).toBeInstanceOf(RangeError);
      expect(reads).toBe(0);
    }
  });

  it('maxLagTicks 非法 → 抛 ExpectedFrameGuardError(RangeError)，不读当前帧、不误判 stale', () => {
    const invalid: unknown[] = [
      -1,
      -0.5,
      1.5,
      NaN,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      '3',
      null,
      true,
      {},
      [3],
    ];
    for (const bad of invalid) {
      let reads = 0;
      let caught: unknown;
      try {
        checkExpectedFrame({
          expectedFrame: 0,
          getCurrentFrame: () => {
            reads += 1;
            return 0;
          },
          maxLagTicks: bad as number,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExpectedFrameGuardError);
      expect(caught).toBeInstanceOf(RangeError);
      expect(reads).toBe(0);
    }
  });

  it('getCurrentFrame 非法读数（NaN/±Infinity/小数/超安全整数/非数）→ 抛参数错误，不误判 stale', () => {
    const badReadings: unknown[] = [
      NaN,
      Infinity,
      -Infinity,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      '5',
      null,
      undefined,
      {},
      true,
    ];
    for (const bad of badReadings) {
      let reads = 0;
      let caught: unknown;
      try {
        checkExpectedFrame({
          expectedFrame: 0,
          getCurrentFrame: () => {
            reads += 1;
            return bad as number;
          },
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ExpectedFrameGuardError);
      expect(caught).toBeInstanceOf(RangeError);
      expect(reads).toBe(1);
    }
  });

  it('getCurrentFrame 非函数 / options 非对象 → 抛参数错误', () => {
    expect(() =>
      checkExpectedFrame({ expectedFrame: 0, getCurrentFrame: 42 as unknown as () => number }),
    ).toThrow(ExpectedFrameGuardError);
    expect(() => checkExpectedFrame({ expectedFrame: 0 } as unknown as ExpectedFrameCheckOptions)).toThrow(
      ExpectedFrameGuardError,
    );
    expect(() => checkExpectedFrame(null as unknown as ExpectedFrameCheckOptions)).toThrow(ExpectedFrameGuardError);
    expect(() => checkExpectedFrame(undefined as unknown as ExpectedFrameCheckOptions)).toThrow(
      ExpectedFrameGuardError,
    );
    expect(() => checkExpectedFrame([] as unknown as ExpectedFrameCheckOptions)).toThrow(ExpectedFrameGuardError);
    expect(() => checkExpectedFrame('x' as unknown as ExpectedFrameCheckOptions)).toThrow(ExpectedFrameGuardError);
  });

  it('getCurrentFrame 自身抛错原样透传（不包装成 stale-observation、不吞错）', () => {
    const boom = new Error('snapshot unavailable');
    let reads = 0;
    expect(() =>
      checkExpectedFrame({
        expectedFrame: 0,
        getCurrentFrame: () => {
          reads += 1;
          throw boom;
        },
      }),
    ).toThrow(boom);
    expect(reads).toBe(1);
  });

  it('纯判定零副作用：只读一次 getCurrentFrame、不触 act/submit/stepOnce、返回结果互不共享', () => {
    const world = createFakeWorld(7);
    let reads = 0;

    const r1 = checkExpectedFrame({
      expectedFrame: 7,
      getCurrentFrame: () => {
        reads += 1;
        return world.snapshot().frame;
      },
    });
    expect(reads).toBe(1);
    expect(r1).toEqual({ ok: true, expectedFrame: 7, currentFrame: 7, lagTicks: 0 });
    expect(Object.keys(r1).sort()).toEqual(['currentFrame', 'expectedFrame', 'lagTicks', 'ok']);
    expect(world.actCalls).toBe(0);
    expect(world.submitCalls).toBe(0);
    expect(world.stepOnceCalls).toBe(0);
    expect(world.frame).toBe(7);
    expect(world.checksum).toBe('cs-7');

    // 两次调用返回独立对象，改上一次返回值不影响下一次
    const r2 = checkExpectedFrame({ expectedFrame: 7, getCurrentFrame: () => world.frame });
    expect(r2).not.toBe(r1);
    expect(r2).toEqual(r1);
    (r1 as unknown as { lagTicks: number }).lagTicks = 999;
    expect(checkExpectedFrame({ expectedFrame: 7, getCurrentFrame: () => world.frame }).lagTicks).toBe(0);

    // 返回值可 JSON 序列化（无 undefined / 函数 / 循环）
    const passJson = JSON.parse(JSON.stringify(r2)) as unknown;
    expect(passJson).toEqual({ ok: true, expectedFrame: 7, currentFrame: 7, lagTicks: 0 });
  });

  it('包根公开导出可用（@mildwinter/runtime 主入口）', () => {
    expect(rootCheckExpectedFrame).toBe(checkExpectedFrame);
    expect(RootExpectedFrameGuardError).toBe(ExpectedFrameGuardError);
    const res = rootCheckExpectedFrame({ expectedFrame: 1, getCurrentFrame: () => 2 });
    expect(res).toEqual({
      ok: false,
      reason: 'stale-observation',
      expectedFrame: 1,
      currentFrame: 2,
      lagTicks: 1,
      maxLagTicks: 0,
    });
  });
});
