/**
 * W-236 · 阶段十四 · ENSO 挂载/静态守卫硬账（小美自修）
 *
 * 证据：audit报告暗缝4b/4c/4d + 小月Q4裁定（3547841）+ 小美工单补文9fef341。
 * 范围仅:validateProvider五方法齐全、checkActions结构防御、guardProvider同原对象幂等。
 * events/rejected运行期严校归 W-240，不在此文件。
 */
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  checkActions,
  guardProvider,
  isGuardedProvider,
  validateProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';

const PROVIDER_METHODS = ['describe', 'snapshot', 'actions', 'act', 'reset'] as const;

function goodProvider(): EnsoProvider {
  return {
    describe(): EnsoDescriptor {
      return {
        id: 'w236-fixture',
        ensoVersion: ENSO_VERSION,
        timeModel: 'turn-based',
        actionKinds: ['hold'],
        deterministic: true,
        summary: 'W-236 guard hardening fixture.',
      };
    },
    snapshot(): EnsoSnapshot {
      return { frame: 0 as EnsoFrame, status: { phase: 'playing' }, state: { score: 0 } };
    },
    actions(): readonly EnsoAction[] {
      return [{ kind: 'hold' }];
    },
    act(): EnsoResult {
      return { ok: true };
    },
    reset(): void {},
  };
}

describe('W-236 · validateProvider 五方法齐全性', () => {
  it('合规 provider 仍通过', () => {
    expect(validateProvider(goodProvider()).ok).toBe(true);
  });

  it.each(PROVIDER_METHODS)('缺少 %s 时返回结构化 CheckResult(ok:false)，不裸抛', (method) => {
    const partial = goodProvider() as unknown as Record<string, unknown>;
    delete partial[method];

    let result: ReturnType<typeof validateProvider> | undefined;
    expect(() => {
      result = validateProvider(partial as unknown as EnsoProvider);
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.violations).toContain('missing-provider-method');
    expect(result?.details.join('\n')).toContain(method);
  });

  it('null/undefined provider 也不裸抛，返回结构化缺失方法', () => {
    for (const raw of [null, undefined]) {
      let result: ReturnType<typeof validateProvider> | undefined;
      expect(() => {
        result = validateProvider(raw as unknown as EnsoProvider);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      expect(result?.violations.filter((v) => v === 'missing-provider-method')).toHaveLength(5);
    }
  });
});

describe('W-236 · checkActions 结构防御', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['普通对象', { kind: 'hold' }],
    ['字符串', 'actions'],
    ['数字', 7],
  ])('actions 为非数组（%s）→ 返回 CheckResult(ok:false) 不裸抛', (_label, raw) => {
    let result: ReturnType<typeof checkActions> | undefined;
    expect(() => {
      result = checkActions(raw as unknown as readonly EnsoAction[], ['hold']);
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.violations).toContain('invalid-actions-result');
  });

  it.each([
    ['null 条目', [null]],
    ['undefined 条目', [undefined]],
    ['数字条目', [3]],
    ['数组条目', [[]]],
    ['Date 实例条目', [new Date(0)]],
    ['非字符串 kind', [{ kind: 42 }]],
    ['null kind', [{ kind: null }]],
  ])('actions 含 %s → 结构化 invalid-actions-result，不裸抛', (_label, raw) => {
    let result: ReturnType<typeof checkActions> | undefined;
    expect(() => {
      result = checkActions(raw as unknown as readonly EnsoAction[], ['hold']);
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.violations).toContain('invalid-actions-result');
  });

  it('合法 actions 旧语义保持：空 kind 报 empty-action-kind，未声明 kind 报 action-kind-undeclared', () => {
    expect(checkActions([{ kind: 'hold' }], ['hold']).ok).toBe(true);
    expect(checkActions([{ kind: '' }], ['hold']).violations).toContain('empty-action-kind');
    expect(checkActions([{ kind: 'teleport' }], ['hold']).violations).toContain('action-kind-undeclared');
  });
});

describe('W-236 · guardProvider 对同一原对象幂等', () => {
  it('guardProvider(p) === guardProvider(p)，代理再 guard 亦不叠加，旧 isGuardedProvider 语义保持', () => {
    const raw = goodProvider();
    const once = guardProvider(raw);
    const twice = guardProvider(raw);

    expect(twice).toBe(once);
    expect(guardProvider(once)).toBe(once);
    expect(isGuardedProvider(once)).toBe(true);
    // 旧行为：isGuardedProvider 只认守卫代理；裸对象尚未被包装本身仍是 false。
    expect(isGuardedProvider(raw)).toBe(false);
    expect(once.snapshot().state).toEqual({ score: 0 });
    expect(once.describe().id).toBe('w236-fixture');
  });

  it('原对象两次 guard 实际只扫一次 snapshot（同引用，不叠扫描）', () => {
    const raw = goodProvider();
    const first = guardProvider(raw);
    const second = guardProvider(raw);
    expect(second).toBe(first);
    // 同一引用的 snapshot 调用只走它自己的单层检查；正常结果仍返回。
    expect(second.snapshot().state).toEqual({ score: 0 });
  });
});
