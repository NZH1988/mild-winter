/**
 * W-312 · K-07 `stepUntil` 条件推进外层组合辅助测试（阶段二十四 · 难度 B）
 *
 * 依据：`docs/工单/W-312-阶段二十四-K07-stepUntil条件推进外层组合辅助-小美-20270102.md` §二.5
 *
 * 覆盖（逐条对应工单验收点）：
 *   1. 初始即满足 → 0 步、`condition`；
 *   2. 第 N tick 满足：`N < maxTicks` 与 `N === maxTicks` 各一例，均精确推进 N 步；
 *   3. 永不满足 → 精确停在第 `maxTicks` 步、`max-ticks`；
 *   4. `maxTicks=0` 的满足／不满足两分支；
 *   5. 非法 `maxTicks`（负数、小数、`NaN`、`Infinity`）动泵前抛错（`stepOnce` 0 次、`snapshot` 0 次）；
 *   6. `predicate` 非函数动泵前拒绝；`predicate` 抛出的异常原样上抛（不吞）；
 *   7. 硬顺序：**先求 predicate 再 step**（事件序列断言）；
 *   8. 同脚本 `stepUntil` 与手工 `stepOnce()` 循环的终态快照深相等（真实 `EnsoHostPump`）；
 *   9. 不新增第六方法（Provider 五方法面不变、辅助不向 Provider 挂任何东西）；`EnsoHostPump` 可直接传入；
 *  10. 返回字段命名：结果键恰为 `reason` / `ticksAdvanced` / `snapshot`（无 `lastSnapshot`），`reason` 只有两值。
 */
import { describe, expect, it } from 'vitest';
import {
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import {
  createEnsoHostPump,
  stepUntil,
  type StepUntilPump,
  type StepUntilReason,
} from '../../src/index.js';

/** 记录事件顺序的计数桩泵（同时可断言「动泵前 0 次调用」）。 */
interface StubPump extends StepUntilPump {
  /** 事件顺序：`'snapshot'` / `'predicate'` / `'step'`。 */
  readonly events: string[];
  /** 当前逻辑帧（每次 `stepOnce` 前进 1）。 */
  frame: number;
}

function createStubPump(options: { readonly startFrame?: number } = {}): StubPump {
  const events: string[] = [];
  const pump: StubPump = {
    events,
    frame: options.startFrame ?? 0,
    provider: {
      snapshot: (): EnsoSnapshot => {
        events.push('snapshot');
        return {
          frame: pump.frame as EnsoFrame,
          status: { phase: 'playing' },
          state: { frame: pump.frame },
        };
      },
    },
    stepOnce: () => {
      events.push('step');
      pump.frame += 1;
      return { frame: pump.frame, dt: 1 / 60, elapsed: pump.frame / 60 };
    },
  };
  return pump;
}

/** 终态快照深比较用：真实泵 + 真实 Provider 的确定性计数世界。 */
function createCounterWorld(seed: number): {
  provider: EnsoProvider;
  pump: ReturnType<typeof createEnsoHostPump>;
} {
  let frame = 0;
  const provider: EnsoProvider = {
    describe: (): EnsoDescriptor => ({
      id: 'w312-counter',
      ensoVersion: '1.0',
      timeModel: 'realtime',
      actionKinds: ['noop'],
      deterministic: true,
      summary: 'W-312 测试用计数世界：每 tick 帧号 +1',
    }),
    snapshot: (): EnsoSnapshot => ({
      frame: frame as EnsoFrame,
      status: { phase: 'playing' },
      state: { frame },
    }),
    actions: (): readonly EnsoAction[] => [],
    act: (): EnsoResult => ({ ok: true }),
    reset: (): void => {
      frame = 0;
    },
  };
  const pump = createEnsoHostPump({
    provider,
    onStep: () => {
      frame += 1;
    },
  });
  pump.reset({ seed });
  return { provider, pump };
}

describe('W-312 K-07 · stepUntil 条件推进外层组合辅助', () => {
  it('初始即满足 → 0 步、reason=condition、快照为初始快照', () => {
    const pump = createStubPump();
    const result = stepUntil(pump, {
      predicate: (snapshot) => snapshot.state['frame'] === 0,
      maxTicks: 10,
    });
    expect(result.reason).toBe('condition');
    expect(result.ticksAdvanced).toBe(0);
    expect(result.snapshot.state['frame']).toBe(0);
    expect(pump.events.filter((event) => event === 'step')).toHaveLength(0);
  });

  it('第 N tick 满足（N < maxTicks）→ 精确推进 N 步、reason=condition', () => {
    const pump = createStubPump();
    const result = stepUntil(pump, {
      predicate: (snapshot) => snapshot.state['frame'] === 3,
      maxTicks: 10,
    });
    expect(result.reason).toBe('condition');
    expect(result.ticksAdvanced).toBe(3);
    expect(result.snapshot.state['frame']).toBe(3);
    expect(pump.events.filter((event) => event === 'step')).toHaveLength(3);
  });

  it('第 N tick 满足且 N === maxTicks → 仍返回 condition、ticksAdvanced=N', () => {
    const pump = createStubPump();
    const result = stepUntil(pump, {
      predicate: (snapshot) => snapshot.state['frame'] === 5,
      maxTicks: 5,
    });
    expect(result.reason).toBe('condition');
    expect(result.ticksAdvanced).toBe(5);
    expect(result.snapshot.state['frame']).toBe(5);
    expect(pump.events.filter((event) => event === 'step')).toHaveLength(5);
  });

  it('永不满足 → 精确停在第 maxTicks 步、reason=max-ticks', () => {
    const pump = createStubPump();
    const result = stepUntil(pump, {
      predicate: () => false,
      maxTicks: 4,
    });
    expect(result.reason).toBe('max-ticks');
    expect(result.ticksAdvanced).toBe(4);
    expect(result.snapshot.state['frame']).toBe(4);
    expect(pump.events.filter((event) => event === 'step')).toHaveLength(4);
  });

  it('maxTicks=0 的两个分支：满足 → condition/0 步；不满足 → max-ticks/0 步', () => {
    const satisfied = createStubPump();
    const okResult = stepUntil(satisfied, {
      predicate: (snapshot) => snapshot.state['frame'] === 0,
      maxTicks: 0,
    });
    expect(okResult.reason).toBe('condition');
    expect(okResult.ticksAdvanced).toBe(0);
    expect(satisfied.events.filter((event) => event === 'step')).toHaveLength(0);

    const unmet = createStubPump();
    const failResult = stepUntil(unmet, {
      predicate: () => false,
      maxTicks: 0,
    });
    expect(failResult.reason).toBe('max-ticks');
    expect(failResult.ticksAdvanced).toBe(0);
    expect(unmet.events.filter((event) => event === 'step')).toHaveLength(0);
  });

  it('非法 maxTicks（负数／小数／NaN／Infinity）动泵前抛错，且一次泵都不推', () => {
    const invalidValues: readonly number[] = [-1, -0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const value of invalidValues) {
      const pump = createStubPump();
      expect(() =>
        stepUntil(pump, {
          predicate: () => true,
          maxTicks: value,
        }),
      ).toThrow(RangeError);
      expect(pump.events).toEqual([]);
      expect(pump.events.filter((event) => event === 'snapshot')).toHaveLength(0);
      expect(pump.events.filter((event) => event === 'step')).toHaveLength(0);
    }
  });

  it('predicate 非函数 → 动泵前拒绝（TypeError），一次泵都不推', () => {
    const pump = createStubPump();
    expect(() =>
      stepUntil(pump, {
        predicate: undefined as unknown as (snapshot: EnsoSnapshot) => boolean,
        maxTicks: 3,
      }),
    ).toThrow(TypeError);
    expect(pump.events).toEqual([]);
  });

  it('predicate 抛出的异常原样上抛（不被吞）', () => {
    const pump = createStubPump();
    const boom = new Error('predicate-boom');
    expect(() =>
      stepUntil(pump, {
        predicate: (snapshot) => {
          if (snapshot.state['frame'] === 1) throw boom;
          return false;
        },
        maxTicks: 5,
      }),
    ).toThrow(boom);
    // 异常抛出前已推进的步数不被隐藏（语义透明，不静默改写）。
    expect(pump.events.filter((event) => event === 'step')).toHaveLength(1);
  });

  it('硬顺序：先求 predicate 再 step（不得「先 step 后求 predicate」）', () => {
    const pump = createStubPump();
    stepUntil(pump, {
      predicate: (snapshot) => {
        // 记录 predicate 求值点：与泵的 snapshot/step 事件混在同一时间线上。
        pump.events.push('predicate');
        return snapshot.state['frame'] === 2;
      },
      maxTicks: 10,
    });
    expect(pump.events).toEqual([
      'snapshot',
      'predicate',
      'step',
      'snapshot',
      'predicate',
      'step',
      'snapshot',
      'predicate',
    ]);
  });

  it('同脚本 stepUntil 与手工 stepOnce 循环的终态快照深相等（真实 EnsoHostPump）', () => {
    const auto = createCounterWorld(7);
    const autoResult = stepUntil(auto.pump, {
      predicate: (snapshot) => snapshot.state['frame'] === 3,
      maxTicks: 10,
    });
    expect(autoResult.reason).toBe('condition');
    expect(autoResult.ticksAdvanced).toBe(3);

    const manual = createCounterWorld(7);
    let manualSteps = 0;
    while ((manual.pump.provider.snapshot().state['frame'] as number) < 3) {
      manual.pump.stepOnce();
      manualSteps += 1;
    }
    expect(manualSteps).toBe(autoResult.ticksAdvanced);
    expect(auto.pump.provider.snapshot()).toEqual(manual.pump.provider.snapshot());
  });

  it('EnsoHostPump 可直接传入；不新增第六方法、辅助不向 Provider 挂任何东西', () => {
    const { provider, pump } = createCounterWorld(11);
    const fiveMethods = ['describe', 'snapshot', 'actions', 'act', 'reset'] as const;
    const before = Object.keys(provider).sort();

    const result = stepUntil(pump, {
      predicate: (snapshot) => snapshot.state['frame'] === 2,
      maxTicks: 5,
    });
    expect(result.reason).toBe('condition');
    expect(result.ticksAdvanced).toBe(2);

    const after = Object.keys(provider).sort();
    expect(after).toEqual(before);
    expect(after).toEqual([...fiveMethods].sort());
    // Provider 五方法面没有被辅助扩张（不新增第六方法）。
    expect(fiveMethods).toHaveLength(5);
  });

  it('返回字段命名与 reason 取值域：键恰为 reason/ticksAdvanced/snapshot，reason 只有两值', () => {
    // 两个分支都要验：条件成立分支与达到上限分支的返回形状都必须一致。
    const satisfied = createStubPump();
    const okResult = stepUntil(satisfied, {
      predicate: (snapshot) => snapshot.state['frame'] === 0,
      maxTicks: 1,
    });
    expect(okResult.reason).toBe('condition');
    expect(Object.keys(okResult).sort()).toEqual(['reason', 'snapshot', 'ticksAdvanced']);
    expect(okResult).not.toHaveProperty('lastSnapshot');

    const pump = createStubPump();
    const result = stepUntil(pump, {
      predicate: () => false,
      maxTicks: 1,
    });
    expect(result.reason).toBe('max-ticks');
    expect(Object.keys(result).sort()).toEqual(['reason', 'snapshot', 'ticksAdvanced']);
    expect(result).not.toHaveProperty('lastSnapshot');
    const reasons: readonly StepUntilReason[] = ['condition', 'max-ticks'];
    expect(reasons).toContain(result.reason);
  });
});
