/**
 * W-232 · ENSO 快照必须可纯 JSON 往返（小美 2026-12-24）
 *
 * checkSerializable 继续按 tagged-codec 标准对齐（合法 Set/Map 可通过）；
 * checkSnapshot 单独按 01 §4.2 不变量1 的纯 JSON 快照口径收紧。
 */
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoSnapshotRejectedError,
  checkSerializable,
  checkSnapshot,
  guardProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoSnapshot,
} from '../src/index.js';

const frame = (n: number): EnsoFrame => n as EnsoFrame;
const good = (state: Record<string, unknown> = {}): EnsoSnapshot => ({
  frame: frame(0),
  status: { phase: 'playing' },
  state,
});
const asSnapshot = (value: unknown): EnsoSnapshot => value as EnsoSnapshot;

class CustomValue {
  constructor(readonly value: number) {}
}

function guardedSnapshot(snapshot: EnsoSnapshot): EnsoProvider {
  const provider: EnsoProvider = {
    describe: (): EnsoDescriptor => ({
      id: 'w232-fixture',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based',
      actionKinds: ['hold'],
      deterministic: true,
      summary: 'W-232 fixture',
    }),
    snapshot: () => snapshot,
    actions: (): readonly EnsoAction[] => [{ kind: 'hold' }],
    act: (): { ok: true } => ({ ok: true }),
    reset: (): void => {},
  };
  return guardProvider(provider, 'w232-fixture');
}

describe('W-232 · checkSnapshot 只接受纯 JSON 快照', () => {
  it('纯 JSON 嵌套结构、数组、null/boolean/string/finite number、共享DAG通过', () => {
    const leaf = { hp: 85 };
    const snap = good({ nested: [1, 2, null, true, 'x', leaf, leaf] });
    expect(checkSnapshot(snap).ok).toBe(true);
  });

  it.each([
    ['Set', new Set([1, 2])],
    ['Map', new Map<string, unknown>([['a', 1]])],
    ['Date', new Date(0)],
    ['RegExp', /x/g],
    ['自定义类实例', new CustomValue(3)],
    ['自定义原型对象', Object.assign(Object.create({ inherited: true }) as object, { own: 1 })],
  ])('state 含 %s → 检出 not-serializable', (_label, bad) => {
    const r = checkSnapshot(good({ bad }));
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('not-serializable');
  });

  it('guardProvider 对 Set/Map/类实例快照出口即抛 EnsoSnapshotRejectedError', () => {
    for (const bad of [new Set([1]), new Map([['a', 1]]), new CustomValue(1)]) {
      const guarded = guardedSnapshot(good({ bad }));
      expect(() => guarded.snapshot()).toThrow(EnsoSnapshotRejectedError);
    }
  });

  it('保留旧值域检查：undefined/NaN/Infinity/function/symbol/bigint/循环仍被拒', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    for (const bad of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, Symbol('x'), 1n, circular]) {
      expect(checkSnapshot(good({ bad })).ok).toBe(false);
    }
  });

  it('非法 status.phase、缺 state、status 非普通对象、null/原始值快照均返回 CheckResult 不裸抛', () => {
    const badPhase = { ...good(), status: { phase: 'bogus' } } as unknown as EnsoSnapshot;
    expect(checkSnapshot(badPhase).violations).toContain('invalid-status-phase');

    const noState = { frame: frame(0), status: { phase: 'playing' } } as unknown as EnsoSnapshot;
    expect(checkSnapshot(noState).ok).toBe(false);
    expect(checkSnapshot(noState).violations).toContain('invalid-snapshot-shape');

    const arrayState = asSnapshot({ frame: 0, status: { phase: 'playing' }, state: [] });
    expect(checkSnapshot(arrayState).violations).toContain('invalid-snapshot-shape');

    const nullStatus = asSnapshot({ frame: 0, status: null, state: {} });
    expect(checkSnapshot(nullStatus).ok).toBe(false);

    for (const raw of [null, undefined, 0, 'snapshot', []]) {
      expect(() => checkSnapshot(asSnapshot(raw))).not.toThrow();
      expect(checkSnapshot(asSnapshot(raw)).ok).toBe(false);
    }
  });

  it('status.reason 若存在应为 string', () => {
    const bad = asSnapshot({ frame: 0, status: { phase: 'lost', reason: 3 }, state: {} });
    expect(checkSnapshot(bad).violations).toContain('invalid-snapshot-shape');
    expect(checkSnapshot(asSnapshot({ frame: 0, status: { phase: 'lost', reason: 'ko' }, state: {} })).ok).toBe(true);
  });

  it('W-137 存档 codec 口径不回退：checkSerializable 仍通过合法 Set/Map', () => {
    expect(checkSerializable({ s: new Set([1, 2]), m: new Map([['a', 1]]) }).ok).toBe(true);
    expect(checkSerializable({ m: new Map([['bad', Number.NaN]]) }).ok).toBe(false);
  });
});
