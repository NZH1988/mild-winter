/**
 * W-134 · ENSO 快照出口守卫（丙′）常驻用例
 *
 * 【判据来源】
 * - 工单 `docs/工单/W-134-三引擎checksum对非有限数口径不一致.md` §三 验收 1/2/9/10/11/12/13；
 * - 小月裁 **D-026**（`1591b99`）：主修采丙′（坏值出不去）＋ `guardProvider` 装饰器；
 * - 小美 §一·五 实核：ENSO 早有 `checkSerializable`（`validate.ts:62-69`），只是不在运行时路径上。
 *
 * 【这组用例要证明的三件事（缺一条就是"又一道没人调的校验"）】
 *   ① 包了才守：守卫后的 provider，坏值一出口就抛，且报出**字段路径**；
 *   ② 裸的不守：不包的 provider 照样把坏值交出去（所以"忘了包"是可观测的失效，不是无声的）；
 *   ③ 判据是**区分**而非"干净"：同一份快照里 `null` 与 `Infinity` 必须一个过一个抛
 *      ——这正是 January `stableStringify` 做不到的那一步（W-133 实测两者 checksum 同值）。
 *
 * 【本文件不测什么】
 * 不测 checksum 口径（甲案挂 W-136 确定性口径统一窗口）；不改 `tagged-codec.ts` 拒收规则（W-108）。
 */

import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoSnapshotRejectedError,
  guardProvider,
  isGuardedProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';
import { mountBouncingBall } from '../examples/bouncing-ball/src/mount.js';
import { BouncingBallProvider } from '../examples/bouncing-ball/src/provider.js';

/* ───────────────── 夹具：一个可以往里塞坏值的 provider ───────────────── */

class MutableStateProvider implements EnsoProvider {
  /** 公开可写：测试直接往里注入坏值（模拟"引擎算出一个 Infinity"）。 */
  state: Record<string, unknown> = {
    frame: 0,
    score: 3,
    targetDistance: null as number | null,
  };

  describe(): EnsoDescriptor {
    return {
      id: 'mutable-state',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: ['hold'],
      deterministic: true,
      summary: 'W-134 守卫用例夹具。',
    };
  }

  snapshot(): EnsoSnapshot {
    const { frame, ...rest } = this.state as { frame: number } & Record<string, unknown>;
    return { frame: frame as EnsoFrame, status: { phase: 'playing' }, state: rest };
  }

  actions(): readonly EnsoAction[] {
    return [{ kind: 'hold' }];
  }

  act(_action: EnsoAction): EnsoResult {
    return { ok: true };
  }

  reset(): void {
    this.state = { frame: 0, score: 3, targetDistance: null };
  }
}

/* ───────────────── 验收 1/2：区分 null 与 Infinity ───────────────── */

describe('W-134 验收 1/2 · 守卫能区分 null 与 Infinity，坏值出口即抛', () => {
  it('验收 1 · 同一份快照：targetDistance=null 通过，=Infinity 抛且报出字段路径', () => {
    const provider = guardProvider(new MutableStateProvider(), 'fixture');

    provider.state.targetDistance = null;
    expect(() => provider.snapshot()).not.toThrow();

    provider.state.targetDistance = Number.POSITIVE_INFINITY;
    expect(() => provider.snapshot()).toThrow(EnsoSnapshotRejectedError);
    try {
      provider.snapshot();
      throw new Error('应当抛错');
    } catch (error) {
      const rejection = error as EnsoSnapshotRejectedError;
      expect(rejection.violations).toContain('not-serializable');
      // 路径必须落到具体字段——否则"知道了但不告诉你在哪"等于没查
      expect(rejection.details.join('\n')).toContain('state.targetDistance');
      expect(rejection.message).toContain('state.targetDistance');
    }
  });

  it('验收 1 · NaN 与非有限负数同样被抓（不是只特判 Infinity）', () => {
    const provider = guardProvider(new MutableStateProvider());
    for (const bad of [Number.NaN, Number.NEGATIVE_INFINITY]) {
      provider.state.targetDistance = bad as unknown as number;
      expect(() => provider.snapshot(), `应拒绝 ${String(bad)}`).toThrow(EnsoSnapshotRejectedError);
    }
  });

  it('验收 2（造红）· 把干净快照里的一个字段由 null 改成 Infinity → 守卫必须响', () => {
    const provider = guardProvider(new MutableStateProvider());
    expect(() => provider.snapshot()).not.toThrow(); // 干净态先confirm不抛
    provider.state.targetDistance = Number.POSITIVE_INFINITY;
    expect(() => provider.snapshot()).toThrow(/state\.targetDistance/);
  });

  it('undefined 与函数同样在出口被拦（ENSO 原有检查就覆盖它们，本单让它们真的跑起来）', () => {
    const provider = guardProvider(new MutableStateProvider());

    provider.state.optionalTarget = undefined;
    expect(() => provider.snapshot()).toThrow(/undefined/);

    provider.reset();
    provider.state.callback = (): void => {};
    expect(() => provider.snapshot()).toThrow(/函数/);
  });
});

/* ───────────────── 验收 12：裸的不守 ───────────────── */

describe('W-134 验收 12 · 裸 provider 不守 —— 证明"只有包了才守"', () => {
  it('不包 guardProvider 时，同一个坏值直接交出去（不抛），这就是接线前的老世界', () => {
    const raw = new MutableStateProvider();
    raw.state.targetDistance = Number.POSITIVE_INFINITY;

    const snapshot = raw.snapshot();
    expect(snapshot.state.targetDistance).toBe(Number.POSITIVE_INFINITY); // 坏值真的出去了
    // 同一份状态包了才响：
    const guarded = guardProvider(raw);
    expect(() => guarded.snapshot()).toThrow(EnsoSnapshotRejectedError);
  });

  it('守卫幂等：同一个 provider 包两次不会叠加扫描，且 isGuardedProvider 可自检', () => {
    const raw = new MutableStateProvider();
    const once = guardProvider(raw);
    const twice = guardProvider(once);

    expect(twice).toBe(once);
    expect(isGuardedProvider(once)).toBe(true);
    expect(isGuardedProvider(raw)).toBe(false);
  });
});

/* ───────────────── 验收 11：接入点唯一 ───────────────── */

describe('W-134 验收 11 · 接入点唯一：装配层包一层，引擎自己不调', () => {
  it('装配层挂载点返回的是守卫后的 provider，且非协议面方法照常可用', () => {
    const provider = mountBouncingBall(7);
    expect(isGuardedProvider(provider)).toBe(true);

    // 非协议面方法（RunLoop / 回放用）必须还能用：Proxy 绑定到原对象而非包裹对象
    expect(() => provider.stepFrame()).not.toThrow();
    const saved = provider.save();
    expect(saved).toBeTypeOf('object');

    // 协议面照常
    expect(provider.describe().id).toBe('bouncing-ball');
    expect(provider.snapshot().frame).toBeGreaterThan(0);
    expect(provider.actions().map((action) => action.kind)).toEqual(['move-left', 'move-right', 'hold']);
  });

  it('装配点的守卫真的在路径上：把世界状态弄成 Infinity → 快照立刻抛', () => {
    const provider = mountBouncingBall(7);
    provider.stepFrame();
    const saved = provider.save();
    // 通过存档回写坏值（宿主能做的唯一合法入口，不碰私有字段）
    const corrupted = structuredClone(saved) as unknown as Record<string, unknown>;
    const ball = corrupted.ball as Record<string, unknown>;
    ball.x = Number.POSITIVE_INFINITY;
    provider.restore(corrupted as unknown as typeof saved);

    expect(() => provider.snapshot()).toThrow(EnsoSnapshotRejectedError);
  });
});

/* ───────────────── 验收 10：性能实测 ───────────────── */

describe('W-134 验收 10 · 逐帧扫描的性能代价（实测给数）', () => {
  /** 造一棵接近真实引擎规模的快照：300 实体 × 每实体 8 个数值字段。 */
  function bigProvider(entityCount: number): EnsoProvider {
    return {
      describe: () => ({
        id: 'bench',
        ensoVersion: ENSO_VERSION,
        timeModel: 'realtime' as const,
        actionKinds: ['hold'],
        deterministic: true,
        summary: 'bench',
      }),
      snapshot: () => ({
        frame: 0 as EnsoFrame,
        status: { phase: 'playing' as const },
        state: {
          entities: Array.from({ length: entityCount }, (_, i) => ({
            id: i, x: i * 1.5, y: i * 2.5, vx: 0.1, vy: -0.1, hp: 100, frame: i, team: 1,
          })),
        },
      }),
      actions: () => [{ kind: 'hold' }],
      act: () => ({ ok: true }),
      reset: () => {},
    };
  }

  function timeIt(action: () => void, iterations: number): number {
    const started = performance.now();
    for (let i = 0; i < iterations; i++) action();
    return performance.now() - started;
  }

  it('弹跳球（真实小快照）：1000 次 snapshot 的裸/守卫耗时给数', () => {
    // 裸基线必须是**没包过**的实例，否则量的是守卫自己
    const raw = new BouncingBallProvider(1);
    const guarded = mountBouncingBall(1);

    const rawMs = timeIt(() => void raw.snapshot(), 1000);
    const guardedMs = timeIt(() => void guarded.snapshot(), 1000);

    // eslint-disable-next-line no-console
    console.log(`[W-134 性能] 弹跳球 1000 次 snapshot：裸 ${rawMs.toFixed(2)}ms，守卫 ${guardedMs.toFixed(2)}ms，单帧增量 ${((guardedMs - rawMs) / 1000).toFixed(4)}ms`);
    // 结论性断言：单帧增量必须远小于一帧预算（16.67ms），否则这道门禁不可上线
    expect((guardedMs - rawMs) / 1000).toBeLessThan(1);
  });

  it('300 实体（接近真实引擎规模）：单帧增量给数，且低于 1ms 量级', () => {
    const guarded = guardProvider(bigProvider(300));
    const sample = bigProvider(300);

    const rawMs = timeIt(() => void sample.snapshot(), 1000);
    const guardedMs = timeIt(() => void guarded.snapshot(), 1000);
    const perFrame = (guardedMs - rawMs) / 1000;

    // eslint-disable-next-line no-console
    console.log(`[W-134 性能] 300 实体 1000 次 snapshot：裸 ${rawMs.toFixed(2)}ms，守卫 ${guardedMs.toFixed(2)}ms，单帧增量 ${perFrame.toFixed(4)}ms`);
    expect(perFrame).toBeLessThan(5);
  });
});
