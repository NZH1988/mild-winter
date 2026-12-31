/**
 * W-237 · 阶段十四 · Provider 生命周期守卫 `guardLifecycle`（Q2 终裁 3547841）
 *
 * 验收①–③＋组合顺序：句柄非侵入（五方法不增第六法）；未终结前透明转发、非协议面方法可用；
 * dispose 幂等不可逆；终结后五方法（含 describe）全抛 EnsoLifecycleError
 * （name/code provider-disposed/message 含 context），优先于 unknown-kind 等业务结果；
 * 先 guardProvider 再 guardLifecycle 放最外层，终结后不做快照扫描；原裸 provider 不被改变。
 */
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoLifecycleError,
  EnsoSnapshotRejectedError,
  guardLifecycle,
  guardProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';

class FixtureProvider implements EnsoProvider {
  #counter = 0;
  #calls: string[] = [];
  state: Record<string, unknown> = { score: 0 };
  describeCalls = 0;
  snapshotCalls = 0;
  actionsCalls = 0;
  actCalls = 0;
  resetCalls = 0;
  lastReset: { readonly seed?: number } | undefined;
  readonly extraCalls: string[] = [];

  calls(): readonly string[] {
    return [...this.#calls];
  }

  describe(): EnsoDescriptor {
    this.describeCalls += 1;
    this.#calls.push('describe');
    return {
      id: 'w237-fixture',
      ensoVersion: ENSO_VERSION,
      timeModel: 'realtime',
      actionKinds: ['move', 'wait'],
      deterministic: true,
      summary: 'W-237 lifecycle fixture',
    };
  }

  snapshot(): EnsoSnapshot {
    this.snapshotCalls += 1;
    this.#calls.push('snapshot');
    return {
      frame: this.#counter as EnsoFrame,
      status: { phase: 'playing' },
      state: { ...this.state },
    };
  }

  actions(): readonly EnsoAction[] {
    this.actionsCalls += 1;
    this.#calls.push('actions');
    return [{ kind: 'move' }, { kind: 'wait' }];
  }

  act(action: EnsoAction): EnsoResult {
    this.actCalls += 1;
    this.#calls.push(`act:${action.kind}`);
    return action.kind === 'move' || action.kind === 'wait'
      ? { ok: true }
      : { ok: false, rejected: 'unknown-kind' };
  }

  reset(options?: { readonly seed?: number }): void {
    this.resetCalls += 1;
    this.#calls.push('reset');
    this.lastReset = options;
    this.#counter = 0;
  }

  /** 非协议面方法（访问私有字段，验证代理绑定）。 */
  bump(): number {
    this.#counter += 1;
    this.#calls.push('bump');
    return this.#counter;
  }

  lastExtra(label: string): string {
    this.extraCalls.push(label);
    return `extra:${label}:${this.#counter}`;
  }

  get tag(): string {
    return `tag-${this.#counter}`;
  }
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

const PROTOCOL_METHODS: readonly string[] = ['describe', 'snapshot', 'actions', 'act', 'reset'];

function expectLifecycleError(error: unknown, context: string, method: string): void {
  expect(error).toBeInstanceOf(EnsoLifecycleError);
  expect(error).toBeInstanceOf(Error);
  const lifecycle = error as EnsoLifecycleError;
  expect(lifecycle.name).toBe('EnsoLifecycleError');
  expect(lifecycle.code).toBe('provider-disposed');
  expect(lifecycle.message).toContain(context);
  expect(lifecycle.message).toContain(method);
}

describe('W-237 · guardLifecycle 句柄形状与未终结透明转发', () => {
  it('句柄形状：dispose 在句柄上，provider 引用稳定，五方法齐全且不增第六法', () => {
    const raw = new FixtureProvider();
    const life = guardLifecycle(raw, 'w237-ctx');
    expect(typeof guardLifecycle).toBe('function');
    expect(life.disposed).toBe(false);
    expect(life.provider).toBe(life.provider);
    expect(life.provider).not.toBe(raw);
    expect(typeof life.dispose).toBe('function');
    for (const method of PROTOCOL_METHODS) {
      expect(typeof (life.provider as unknown as Record<string, unknown>)[method]).toBe('function');
    }
    expect((life.provider as unknown as { dispose?: unknown }).dispose).toBeUndefined();
  });

  it('未终结前五方法透明转发：调用落到原 provider、返回值一致、reset 参数原样', () => {
    const raw = new FixtureProvider();
    const provider = guardLifecycle(raw, 'w237-ctx').provider;
    expect(provider.describe().id).toBe('w237-fixture');
    expect(provider.snapshot().frame).toBe(0);
    expect(provider.actions()).toEqual([{ kind: 'move' }, { kind: 'wait' }]);
    expect(provider.act({ kind: 'move' })).toEqual({ ok: true });
    expect(provider.act({ kind: 'bogus' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    provider.reset({ seed: 3 });
    expect(raw.lastReset).toEqual({ seed: 3 });
    expect(raw.calls()).toEqual(['describe', 'snapshot', 'actions', 'act:move', 'act:bogus', 'reset']);
    expect(raw.describeCalls).toBe(1);
    expect(raw.snapshotCalls).toBe(1);
    expect(raw.actionsCalls).toBe(1);
    expect(raw.actCalls).toBe(2);
    expect(raw.resetCalls).toBe(1);
  });

  it('未终结前非协议面方法与属性仍绑定可用（私有字段、解构调用、getter）', () => {
    const raw = new FixtureProvider();
    const provider = guardLifecycle(raw, 'w237-ctx').provider;
    expect(provider.bump()).toBe(1);
    expect(provider.bump()).toBe(2);
    expect(provider.lastExtra('a')).toBe('extra:a:2');
    expect(provider.tag).toBe('tag-2');
    const bump = provider.bump; // 解构后仍绑定原对象（代理 get 每次绑定）
    expect(bump()).toBe(3);
    expect(raw.extraCalls).toEqual(['a']);
  });

  it('dispose 幂等、disposed 置 true、不可逆；原裸 provider 不被改变仍可用', () => {
    const raw = new FixtureProvider();
    const life = guardLifecycle(raw, 'w237-ctx');
    const provider = life.provider;
    expect(provider.snapshot().frame).toBe(0);

    life.dispose();
    expect(life.disposed).toBe(true);
    life.dispose();
    life.dispose();
    expect(life.disposed).toBe(true);

    // 原裸 provider 不因包装/释放而改变自身状态
    expect(raw.snapshot().frame).toBe(0);
    expect(raw.act({ kind: 'move' })).toEqual({ ok: true });
    raw.reset();
    expect(raw.resetCalls).toBeGreaterThan(0);

    // 终结后调用抛错也不会把 disposed 改回 false
    expect(captureError(() => provider.describe())).toBeInstanceOf(EnsoLifecycleError);
    expect(life.disposed).toBe(true);
  });

  it('终结后五方法（含 describe）全抛 EnsoLifecycleError：name/code/message 含 context，且不转发到原 provider', () => {
    const raw = new FixtureProvider();
    const life = guardLifecycle(raw, 'ctx-w237');
    const provider = life.provider;
    life.dispose();
    const before = raw.calls().length;

    const invocations: ReadonlyArray<readonly [string, () => unknown]> = [
      ['describe', () => provider.describe()],
      ['snapshot', () => provider.snapshot()],
      ['actions', () => provider.actions()],
      ['act', () => provider.act({ kind: 'move' })],
      ['act', () => provider.act({ kind: 'bogus' })],
      ['reset', () => provider.reset({ seed: 9 })],
    ];
    for (const [method, call] of invocations) {
      expectLifecycleError(captureError(call), 'ctx-w237', method);
    }
    expect(raw.calls().length).toBe(before);
    expect(raw.actCalls).toBe(0);
    expect(raw.resetCalls).toBe(0);
  });

  it('终结前取出的方法引用在终结后调用同样抛生命周期错误（按调用时状态拦截）', () => {
    const raw = new FixtureProvider();
    const life = guardLifecycle(raw, 'extract-ctx');
    const provider = life.provider;
    const describe = provider.describe;
    const act = provider.act;
    expect(describe().id).toBe('w237-fixture');
    expect(act({ kind: 'move' })).toEqual({ ok: true });
    life.dispose();
    expectLifecycleError(captureError(() => describe()), 'extract-ctx', 'describe');
    expectLifecycleError(captureError(() => act({ kind: 'move' })), 'extract-ctx', 'act');
    expect(raw.actCalls).toBe(1);
  });

  it('终结后生命周期错误优先于业务结果：act 未知动作/合法动作/not-playing 均不返回结果', () => {
    const raw = new FixtureProvider();
    const life = guardLifecycle(raw, 'priority-ctx');
    life.dispose();
    for (const action of [{ kind: 'bogus' }, { kind: 'move' }, { kind: 'wait' }]) {
      const error = captureError(() => life.provider.act(action));
      expectLifecycleError(error, 'priority-ctx', 'act');
    }
    // 未终结时同动作仍返回业务结果（对照，证明上面不是恒抛）
    const live = guardLifecycle(new FixtureProvider(), 'live-ctx');
    expect(live.provider.act({ kind: 'bogus' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(live.provider.act({ kind: 'move' })).toEqual({ ok: true });
  });

  it('未传 context 时 message 仍含默认标签 provider', () => {
    const life = guardLifecycle(new FixtureProvider());
    life.dispose();
    expectLifecycleError(captureError(() => life.provider.describe()), 'provider', 'describe');
  });

  it('同一原 provider 的两个句柄互不影响：dispose 一个不终结另一个', () => {
    const raw = new FixtureProvider();
    const left = guardLifecycle(raw, 'left-ctx');
    const right = guardLifecycle(raw, 'right-ctx');
    left.dispose();
    expect(left.disposed).toBe(true);
    expect(right.disposed).toBe(false);
    expect(right.provider.snapshot().frame).toBe(0);
    expectLifecycleError(captureError(() => left.provider.snapshot()), 'left-ctx', 'snapshot');
    right.dispose();
    expect(right.disposed).toBe(true);
    expectLifecycleError(captureError(() => right.provider.snapshot()), 'right-ctx', 'snapshot');
  });

  it('非对象入参显式抛 TypeError（不静默造坏句柄）', () => {
    expect(() => guardLifecycle(null as unknown as EnsoProvider)).toThrow(TypeError);
    expect(() => guardLifecycle(undefined as unknown as EnsoProvider)).toThrow(TypeError);
    expect(() => guardLifecycle(42 as unknown as EnsoProvider)).toThrow(TypeError);
  });
});

describe('W-237 · 组合顺序：先 guardProvider 再 guardLifecycle 放最外层', () => {
  it('未终结时快照守卫仍生效；终结后优先抛 EnsoLifecycleError 且不做快照扫描；非协议面方法仍可用', () => {
    const raw = new FixtureProvider();
    const guarded = guardProvider(raw, 'guard-ctx');
    const life = guardLifecycle(guarded, 'life-ctx');
    const provider = life.provider;

    expect(provider.snapshot().frame).toBe(0);
    raw.state.bad = Number.POSITIVE_INFINITY;
    expect(() => provider.snapshot()).toThrow(EnsoSnapshotRejectedError);

    const snapshotsBeforeDispose = raw.snapshotCalls;
    life.dispose();
    expectLifecycleError(captureError(() => provider.snapshot()), 'life-ctx', 'snapshot');
    expect(raw.snapshotCalls).toBe(snapshotsBeforeDispose);
    expectLifecycleError(captureError(() => provider.act({ kind: 'bogus' })), 'life-ctx', 'act');
    expectLifecycleError(captureError(() => provider.reset()), 'life-ctx', 'reset');

    // 两个守卫组合后非协议面方法仍可正常绑定调用
    expect(provider.bump()).toBeGreaterThan(0);
    expect(provider.lastExtra('z')).toContain('extra:z:');
  });

  it('未终结时 guardProvider 的每次调用严校不回退（actions/act 违规仍按专用错误抛）', () => {
    const raw = new FixtureProvider();
    const guarded = guardProvider(raw, 'guard-ctx');
    const provider = guardLifecycle(guarded, 'life-ctx').provider;
    raw.act = (): EnsoResult => ({ ok: false }); // 缺 rejected → W-240 guard 应拦
    expect(() => provider.act({ kind: 'move' })).toThrow(/EnsoResultRejectedError|rejected/);
    // 恢复后正常
    raw.act = (): EnsoResult => ({ ok: true });
    expect(provider.act({ kind: 'move' })).toEqual({ ok: true });
  });
});
