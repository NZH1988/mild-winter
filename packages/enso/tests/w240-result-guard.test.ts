/**
 * W-240 · 阶段十四 · 动作出口严格守卫与 EnsoResult.events 清理（小美自修）
 * Q4 终裁：3547841；工单补文：9fef341。
 */
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoActionsRejectedError,
  EnsoResultRejectedError,
  guardProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';

function makeProvider(overrides: Partial<EnsoProvider> = {}): EnsoProvider {
  return {
    describe: (): EnsoDescriptor => ({
      id: 'w240-fixture',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based',
      actionKinds: ['hold'],
      deterministic: true,
      summary: 'W-240 fixture',
    }),
    snapshot: (): EnsoSnapshot => ({
      frame: 0 as EnsoFrame,
      status: { phase: 'playing' },
      state: { score: 0 },
    }),
    actions: (): readonly EnsoAction[] => [{ kind: 'hold' }],
    act: (): EnsoResult => ({ ok: true }),
    reset: (): void => {},
    ...overrides,
  };
}

function captureError(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a thrown error');
}

const invalidActions: readonly [label: string, raw: unknown, code: string, pathFragment: string][] = [
  ['null', null, 'invalid-actions-result', 'actions()'],
  ['undefined', undefined, 'invalid-actions-result', 'actions()'],
  ['对象非数组', { kind: 'hold' }, 'invalid-actions-result', 'actions()'],
  ['null条目', [null], 'invalid-actions-result', 'actions()[0]'],
  ['非对象条目', [7], 'invalid-actions-result', 'actions()[0]'],
  ['Date条目', [new Date(0)], 'invalid-actions-result', 'actions()[0]'],
  ['非string kind', [{ kind: 42 }], 'invalid-actions-result', 'actions()[0].kind'],
  ['空kind', [{ kind: '' }], 'empty-action-kind', 'actions()[0].kind'],
  ['未声明kind', [{ kind: 'bogus' }], 'action-kind-undeclared', 'bogus'],
  ['params为null', [{ kind: 'hold', params: null }], 'invalid-action-params', 'actions()[0].params'],
  ['params为数组', [{ kind: 'hold', params: [] }], 'invalid-action-params', 'actions()[0].params'],
  ['params含NaN', [{ kind: 'hold', params: { x: Number.NaN } }], 'invalid-action-params', 'actions()[0].params'],
  ['params含Infinity', [{ kind: 'hold', params: { x: Number.POSITIVE_INFINITY } }], 'invalid-action-params', 'actions()[0].params'],
  ['params含undefined', [{ kind: 'hold', params: { u: undefined } }], 'invalid-action-params', 'actions()[0].params'],
  ['params含函数', [{ kind: 'hold', params: { fn: () => 1 } }], 'invalid-action-params', 'actions()[0].params'],
  ['params含Date', [{ kind: 'hold', params: { d: new Date(0) } }], 'invalid-action-params', 'actions()[0].params'],
  ['label非string', [{ kind: 'hold', label: 9 }], 'invalid-actions-result', 'actions()[0].label'],
];

describe('W-240 · guardProvider 每次调用 actions() 都严格校验', () => {
  it.each(invalidActions)('%s → EnsoActionsRejectedError（%s）', (_label, raw, code, pathFragment) => {
    const guarded = guardProvider(makeProvider({ actions: () => raw as readonly EnsoAction[] }));
    const error = captureError(() => guarded.actions());
    expect(error).toBeInstanceOf(EnsoActionsRejectedError);
    expect(error.name).toBe('EnsoActionsRejectedError');
    expect((error as EnsoActionsRejectedError).violations).toContain(code);
    expect((error as EnsoActionsRejectedError).details.join('\n')).toContain(pathFragment);
  });

  it('params含循环引用 → invalid-action-params（不栈溢出）', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    const guarded = guardProvider(makeProvider({ actions: () => [{ kind: 'hold', params: cyclic }] }));
    const error = captureError(() => guarded.actions());
    expect(error).toBeInstanceOf(EnsoActionsRejectedError);
    expect((error as EnsoActionsRejectedError).violations).toContain('invalid-action-params');
  });

  it('合法 actions/params/label 通过；首次正常第二次脏也必须被拦（每次调用都查）', () => {
    let calls = 0;
    const guarded = guardProvider(
      makeProvider({
        actions: () => {
          calls += 1;
          return calls === 1
            ? [{ kind: 'hold', label: 'a', params: { x: 1, nested: [null, true, 'ok'] } }]
            : [{ kind: 'undeclared' }];
        },
      }),
    );
    expect(guarded.actions()).toHaveLength(1);
    expect(() => guarded.actions()).toThrow(EnsoActionsRejectedError);
  });
});

const invalidActResults: readonly [label: string, raw: unknown, code: string, pathFragment: string][] = [
  ['null', null, 'invalid-act-result', 'act()'],
  ['数组', [], 'invalid-act-result', 'act()'],
  ['非对象', 3, 'invalid-act-result', 'act()'],
  ['缺ok', {}, 'invalid-act-result', 'act().ok'],
  ['ok非boolean', { ok: 'yes' }, 'invalid-act-result', 'act().ok'],
  ['ok:false缺rejected', { ok: false }, 'missing-reject-reason', 'act().ok 为 false'],
  ['ok:false rejected undefined', { ok: false, rejected: undefined }, 'missing-reject-reason', 'act().ok 为 false'],
  ['ok:false 非法码', { ok: false, rejected: 'bogus' }, 'unknown-reject-reason', 'act().rejected'],
  ['ok:false x-后无字符', { ok: false, rejected: 'x-' }, 'unknown-reject-reason', 'act().rejected'],
  ['ok:false rejected非string', { ok: false, rejected: 42 }, 'unknown-reject-reason', 'act().rejected'],
  ['ok:true带有效rejected', { ok: true, rejected: 'not-playing' }, 'unexpected-reject-reason', 'act().ok 为 true'],
  ['ok:true带x- rejected', { ok: true, rejected: 'x-custom' }, 'unexpected-reject-reason', 'act().ok 为 true'],
  ['ok:true带null rejected', { ok: true, rejected: null }, 'unexpected-reject-reason', 'act().ok 为 true'],
  ['ok:true含events空数组', { ok: true, events: [] }, 'unexpected-events-field', 'act().events'],
  ['ok:true含events undefined', { ok: true, events: undefined }, 'unexpected-events-field', 'act().events'],
  ['ok:true含events对象', { ok: true, events: [{ type: 'future' }] }, 'unexpected-events-field', 'act().events'],
];

describe('W-240 · guardProvider 每次调用 act() 都严格校验', () => {
  it.each(invalidActResults)('%s → EnsoResultRejectedError（%s）', (_label, raw, code, pathFragment) => {
    const guarded = guardProvider(makeProvider({ act: () => raw as EnsoResult }));
    const error = captureError(() => guarded.act({ kind: 'hold' }));
    expect(error).toBeInstanceOf(EnsoResultRejectedError);
    expect(error.name).toBe('EnsoResultRejectedError');
    expect((error as EnsoResultRejectedError).violations).toContain(code);
    expect((error as EnsoResultRejectedError).details.join('\n')).toContain(pathFragment);
  });

  it('合法 ok:true / ok:true+rejected:undefined / ok:false六标准码及x-*均通过', () => {
    const validResults: readonly unknown[] = [
      { ok: true },
      { ok: true, rejected: undefined },
      { ok: false, rejected: 'not-playing' },
      { ok: false, rejected: 'unknown-kind' },
      { ok: false, rejected: 'not-available' },
      { ok: false, rejected: 'invalid-params' },
      { ok: false, rejected: 'precondition' },
      { ok: false, rejected: 'rate-limited' },
      { ok: false, rejected: 'x-my-reason' },
    ];
    for (const raw of validResults) {
      const guarded = guardProvider(makeProvider({ act: () => raw as EnsoResult }));
      expect(() => guarded.act({ kind: 'hold' })).not.toThrow();
    }
  });

  it('首次正常、第二次返回脏结果 → 每次调用都查，第二次抛', () => {
    let calls = 0;
    const guarded = guardProvider(
      makeProvider({
        act: () => {
          calls += 1;
          return calls === 1 ? { ok: true } : ({ ok: false } as EnsoResult);
        },
      }),
    );
    expect(guarded.act({ kind: 'hold' })).toEqual({ ok: true });
    expect(() => guarded.act({ kind: 'hold' })).toThrow(EnsoResultRejectedError);
  });

  it('合法 snapshot 与同原对象幂等旧行为不回退', () => {
    const raw = makeProvider();
    const once = guardProvider(raw);
    expect(guardProvider(raw)).toBe(once);
    expect(guardProvider(once)).toBe(once);
    expect(once.snapshot().state).toEqual({ score: 0 });
    expect(once.actions()).toEqual([{ kind: 'hold' }]);
    expect(once.act({ kind: 'hold' })).toEqual({ ok: true });
  });
});
