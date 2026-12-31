import { describe, it, expect } from 'vitest';
import {
  ENSO_VERSION,
  isGuardedProvider,
  validateProvider,
} from '@mildwinter/enso';
import { FrostProvider, createFrostProvider } from '../src/provider.js';
import { ACTION_KINDS, STEP_LIMIT } from '../src/game.js';

describe('FrostProvider · ENSO 五方法', () => {
  it('挂载前校验零违规', () => {
    const result = validateProvider(new FrostProvider(1));
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('describe 稳定，动作全集与 actions() 同源', () => {
    const provider = new FrostProvider(1);
    const first = provider.describe();
    const second = provider.describe();
    expect(first).toEqual(second);
    expect(first.id).toBe('frost-dash');
    expect(first.ensoVersion).toBe(ENSO_VERSION);
    expect(first.timeModel).toBe('turn-based');
    expect(first.deterministic).toBe(true);
    expect([...first.actionKinds]).toEqual([...ACTION_KINDS]);
    expect(provider.actions().map((action) => action.kind)).toEqual([...ACTION_KINDS]);
  });

  it('actions() 只读、顺序确定，调用不改状态', () => {
    const provider = new FrostProvider(1);
    const before = JSON.stringify(provider.snapshot());
    const actionsA = JSON.stringify(provider.actions());
    const actionsB = JSON.stringify(provider.actions());
    expect(actionsA).toBe(actionsB);
    expect(JSON.stringify(provider.snapshot())).toBe(before);
  });

  it('拒绝未知动作与终局动作，均带标准原因码', () => {
    const provider = new FrostProvider(1);
    expect(provider.act({ kind: 'fly' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    for (let i = 0; i < STEP_LIMIT; i += 1) provider.act({ kind: 'wait' });
    expect(provider.snapshot().status.phase).toBe('lost');
    expect(provider.act({ kind: 'right' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.actions()).toEqual([]);
  });

  it('快照可 JSON 序列化且不含表现字段', () => {
    const provider = new FrostProvider(1);
    const snapshot = provider.snapshot();
    const text = JSON.stringify(snapshot);
    expect(() => JSON.parse(text)).not.toThrow();
    for (const forbidden of ['color', 'sprite', 'camera', 'anim', 'texture', 'pixel']) {
      expect(text).not.toContain(forbidden);
    }
    expect(Number.isFinite(snapshot.frame)).toBe(true);
    expect(snapshot.frame).toBeGreaterThanOrEqual(0);
  });

  it('同 seed reset 复现开局', () => {
    const provider = new FrostProvider(1);
    const initial = JSON.stringify(provider.snapshot());
    provider.act({ kind: 'right' });
    provider.act({ kind: 'right' });
    provider.reset({ seed: 1 });
    expect(JSON.stringify(provider.snapshot())).toBe(initial);
  });

  it('守卫在挂载点接线', () => {
    expect(isGuardedProvider(createFrostProvider(1))).toBe(true);
  });
});
