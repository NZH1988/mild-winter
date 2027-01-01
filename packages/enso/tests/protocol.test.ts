/**
 * ENSO 协议层测试。
 *
 * 原则：每条断言都必须能证伪，且带非空跑前置。
 * 不使用 `not.toThrow`、不依赖墙钟、不依赖迭代顺序。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ENSO_VERSION,
  checkActions,
  checkDescriptor,
  checkSerializable,
  checkSnapshot,
  validateProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '../src/index.js';

/**
 * 一个最小的合规 Provider：计数器。
 *
 * 故意实现「意图在帧边界消费」的语义（口径 1）：
 * `act()` 只入队，`beginFrame()` 才真正生效。
 */
class CounterProvider implements EnsoProvider {
  #value = 0;
  #frame = 0;
  #pending: EnsoAction[] = [];

  describe(): EnsoDescriptor {
    return {
      id: 'counter',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based',
      actionKinds: ['inc', 'reset-to-zero'],
      deterministic: true,
      summary: '计数器。inc 让 value+1；达到 10 即 won。',
    };
  }

  snapshot(): EnsoSnapshot {
    return {
      frame: this.#frame as EnsoFrame,
      status: this.#value >= 10 ? { phase: 'won' } : { phase: 'playing' },
      state: { value: this.#value },
    };
  }

  actions(): readonly EnsoAction[] {
    if (this.#value >= 10) return [];
    return [
      { kind: 'inc', label: '加一' },
      { kind: 'reset-to-zero', label: '归零' },
    ];
  }

  act(action: EnsoAction): EnsoResult {
    const declared = this.describe().actionKinds;
    if (!declared.includes(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    if (this.#value >= 10) {
      return { ok: false, rejected: 'not-playing' };
    }
    // 只入队，不改状态
    this.#pending.push(action);
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    void options;
    this.#value = 0;
    this.#frame = 0;
    this.#pending = [];
  }

  /** 模拟帧边界：消费意图并推进帧号。 */
  beginFrame(): void {
    for (const action of this.#pending) {
      if (action.kind === 'inc') this.#value += 1;
      else if (action.kind === 'reset-to-zero') this.#value = 0;
    }
    this.#pending = [];
    this.#frame += 1;
  }
}

describe('ENSO 协议：合规检查', () => {
  it('合规 Provider 通过校验，且确实产出了非空动作与快照', () => {
    const p = new CounterProvider();

    // 前置：证明不是空跑
    expect(p.actions().length).toBe(2);
    expect(p.snapshot().state).toEqual({ value: 0 });

    const result = validateProvider(p);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('协议版本不匹配 → 拒绝挂载（不降级、不猜测）', () => {
    class WrongVersion extends CounterProvider {
      override describe(): EnsoDescriptor {
        return { ...super.describe(), ensoVersion: '0.9' };
      }
    }
    const result = validateProvider(new WrongVersion());
    expect(result.ok).toBe(false);
    expect(result.violations).toContain('version-mismatch');
  });
});

describe('ENSO 协议：snapshot 序列化不变量', () => {
  it('函数值被检出', () => {
    const r = checkSerializable({ f: () => 1 });
    expect(r.violations).toContain('contains-function');
  });

  it('undefined 值被检出（JSON 会丢键）', () => {
    const r = checkSerializable({ a: undefined });
    expect(r.violations).toContain('not-serializable');
  });

  it('NaN / Infinity 被检出', () => {
    expect(checkSerializable({ a: Number.NaN }).violations).toContain('not-serializable');
    expect(checkSerializable({ a: Number.POSITIVE_INFINITY }).violations).toContain(
      'not-serializable',
    );
  });

  it('循环引用被检出', () => {
    const a: Record<string, unknown> = {};
    a['self'] = a;
    expect(checkSerializable(a).violations).toContain('circular-reference');
  });

  // ── M1（W-109 评估产出）：DAG 不得被误判为环 ──────────────────────────
  // 旧实现用 WeakSet 记录「所有访问过的节点」，共享子对象第二次到达即误报。
  // DAG 与环的区别：DAG 的共享节点**不在自己的祖先链上**。
  it('M1 · 两层 DAG（共享子对象）不得误判为环', () => {
    const shared = { hp: 10 };
    const r = checkSerializable({ a: shared, b: shared });
    expect(r.violations).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('M1 · 三层 DAG 多路径汇合不得误判', () => {
    const leaf = { v: 1 };
    const r = checkSerializable({ p: { x: leaf }, q: { y: leaf }, direct: leaf });
    expect(r.violations).toEqual([]);
  });

  it('M1 · 数组内同一引用不得误判', () => {
    const item = { n: 1 };
    expect(checkSerializable([item, item]).violations).toEqual([]);
  });

  it('M1 · 真环仍被抓（修复不能放过环）', () => {
    const c: Record<string, unknown> = {};
    c['self'] = c;
    const r = checkSerializable(c);
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('circular-reference');
  });

  it('M1 · 间接环（A→B→A）仍被抓', () => {
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    a['to'] = b;
    b['back'] = a;
    expect(checkSerializable(a).violations).toContain('circular-reference');
  });

  it('纯 JSON 值通过，且空快照不误报', () => {
    expect(checkSerializable({ a: 1, b: [true, null, 'x'] }).ok).toBe(true);
  });
});

describe('ENSO 协议：snapshot 形状', () => {
  it('非整数 frame 被检出', () => {
    const snap: EnsoSnapshot = { frame: 1.5 as EnsoFrame, status: { phase: 'playing' }, state: {} };
    expect(checkSnapshot(snap).violations).toContain('frame-not-integer');
  });

  it('负 frame 被检出', () => {
    const snap: EnsoSnapshot = { frame: -1 as EnsoFrame, status: { phase: 'playing' }, state: {} };
    expect(checkSnapshot(snap).violations).toContain('frame-negative');
  });
});

describe('ENSO 协议：actions 枚举', () => {
  it('返回未声明的 kind → 违反协议', () => {
    const r = checkActions([{ kind: 'teleport' }], ['inc']);
    expect(r.ok).toBe(false);
    expect(r.violations).toContain('action-kind-undeclared');
  });

  it('空 kind → 违反协议', () => {
    const r = checkActions([{ kind: '' }], ['inc']);
    expect(r.violations).toContain('empty-action-kind');
  });

  it('全部声明内 → 通过', () => {
    expect(checkActions([{ kind: 'inc' }], ['inc']).ok).toBe(true);
  });
});

describe('ENSO 协议：act 只受理不生效（口径 1）', () => {
  it('act 返回 ok 后，状态未变；帧边界消费后才变', () => {
    const p = new CounterProvider();

    const before = p.snapshot().state;
    const accepted = p.act({ kind: 'inc' });

    expect(accepted.ok).toBe(true);
    // 受理≠生效
    expect(p.snapshot().state).toEqual(before);

    p.beginFrame();
    expect(p.snapshot().state).toEqual({ value: 1 });
  });

  it('拒绝必须给标准原因码，不是静默 false', () => {
    const p = new CounterProvider();
    const r = p.act({ kind: 'teleport' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('unknown-kind');
  });

  it('游戏结束后再 act → not-playing', () => {
    const p = new CounterProvider();
    for (let i = 0; i < 10; i++) {
      p.act({ kind: 'inc' });
      p.beginFrame();
    }
    // 前置：确实结束了
    expect(p.snapshot().status.phase).toBe('won');
    expect(p.actions()).toEqual([]);

    expect(p.act({ kind: 'inc' }).rejected).toBe('not-playing');
  });
});

describe('ENSO 协议：describe 自身必须合格（W-002 审计补充）', () => {
  it('id 为空 → 违规（变异「describe.id 置空」必须能红）', () => {
    class EmptyId extends CounterProvider {
      override describe(): EnsoDescriptor {
        return { ...super.describe(), id: '' };
      }
    }
    const result = validateProvider(new EmptyId());
    expect(result.ok).toBe(false);
    expect(result.violations).toContain('empty-descriptor-id');
  });

  it('id 只有空白字符 → 违规', () => {
    const r = checkDescriptor({ id: '   ', actionKinds: ['inc'] });
    expect(r.violations).toContain('empty-descriptor-id');
  });

  it('actionKinds 为空数组 → 违规（变异「ACTION_KINDS 置空」必须能红）', () => {
    class NoKinds extends CounterProvider {
      override describe(): EnsoDescriptor {
        return { ...super.describe(), actionKinds: [] };
      }
    }
    const result = validateProvider(new NoKinds());
    expect(result.ok).toBe(false);
    expect(result.violations).toContain('empty-action-kinds');
  });

  it('合格 describe 通过，且两条新检查互不误报', () => {
    const r = checkDescriptor({ id: 'counter', actionKinds: ['inc'] });
    expect(r.violations).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('ENSO 协议：协议层不依赖引擎（可分界 B）', () => {
  it('enso 源码不 import 任何引擎包', () => {
    const srcDir = join(process.cwd(), 'packages', 'enso', 'src');
    const forbidden = ['november', 'december', 'january', 'runtime', 'shared'];
    const offenders: string[] = [];

    for (const file of ['index.ts', 'types.ts', 'validate.ts']) {
      const text = readFileSync(join(srcDir, file), 'utf8');
      for (const name of forbidden) {
        // 匹配 from 'xxx' 形式的导入
        if (new RegExp(`from\\s+['"][^'"]*${name}`, 'i').test(text)) {
          offenders.push(`${file} -> ${name}`);
        }
      }
    }

    // 前置：确实读了三个文件
    expect(readFileSync(join(srcDir, 'types.ts'), 'utf8').length).toBeGreaterThan(1000);
    expect(offenders).toEqual([]);
  });
});