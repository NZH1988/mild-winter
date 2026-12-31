/**
 * January Provider 模板 · 最小验证测试（W-287 · SB-04）
 *
 * 只验证「接线对不对」：守卫挂载、五方法齐全、受理/拒绝、固定步推进、同 seed 复位。
 * 玩法断言由游戏作者自己写。
 */

import { describe, expect, it } from 'vitest';
import { isGuardedProvider, validateProvider } from '@mildwinter/enso';
import { createPlaceholderEngine } from '../../src/placeholder-scene.js';
import { createGameProvider } from '../../src/provider.js';
import { DEFAULT_STEP_SECONDS, createGameRuntime } from '../../src/runtime.js';

describe('January Provider 模板 · ENSO 五方法接线', () => {
  it('挂载前 validateProvider 零违规，且快照出口守卫已接线', () => {
    const runtime = createGameRuntime({ seed: 7 });
    const result = validateProvider(runtime.provider);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    // 快照出口守卫在 createGameProvider 装配点包住（运行时外层是生命周期代理，故单独验装配对象）
    const engine = createPlaceholderEngine(7);
    expect(isGuardedProvider(createGameProvider(engine, { seed: 7 }))).toBe(true);
  });

  it('describe 五字段齐备，actions() 与 actionKinds 同源', () => {
    const runtime = createGameRuntime({ seed: 7, stepSeconds: DEFAULT_STEP_SECONDS });
    const descriptor = runtime.provider.describe();
    expect(descriptor.id).toBe('january');
    expect(descriptor.ensoVersion).toBe('1.0');
    expect(descriptor.timeModel).toBe('realtime');
    expect(descriptor.deterministic).toBe(true);
    expect(descriptor.actionKinds).toEqual(expect.arrayContaining(['wait', 'left', 'right', 'jump', 'attack']));
    const actions = runtime.provider.actions();
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(descriptor.actionKinds).toContain(action.kind);
    }
  });

  it('act 受理合法动作、拒绝未知动作带原因码', () => {
    const runtime = createGameRuntime({ seed: 7 });
    expect(runtime.provider.act({ kind: 'wait' }).ok).toBe(true);
    const rejected = runtime.provider.act({ kind: 'not-a-real-action' });
    expect(rejected.ok).toBe(false);
    expect(rejected.rejected).toBe('unknown-kind');
  });

  it('固定步推进后 snapshot 帧号递增且可 JSON 序列化', () => {
    const runtime = createGameRuntime({ seed: 7 });
    const before = runtime.provider.snapshot();
    expect(JSON.parse(JSON.stringify(before))).toEqual(before);
    runtime.loop.stepOnce();
    const after = runtime.provider.snapshot();
    expect(after.frame).toBe(before.frame + 1);
    expect(after.state).not.toEqual(before.state);
  });

  it('同 seed 同动作序列得到同一快照；reset 回到初始快照', () => {
    const left = createGameRuntime({ seed: 7 });
    const right = createGameRuntime({ seed: 7 });
    const initial = left.provider.snapshot();
    for (const runtime of [left, right]) {
      runtime.provider.act({ kind: 'right' });
      for (let index = 0; index < 5; index += 1) runtime.loop.stepOnce();
    }
    expect(left.provider.snapshot()).toEqual(right.provider.snapshot());
    expect(left.provider.snapshot()).not.toEqual(initial);

    left.provider.reset({ seed: 7 });
    expect(left.provider.snapshot()).toEqual(initial);
  });

  it('reset 非法种子原子失败（不改状态）', () => {
    const runtime = createGameRuntime({ seed: 7 });
    runtime.loop.stepOnce();
    const before = runtime.provider.snapshot();
    expect(() => runtime.provider.reset({ seed: -1 })).toThrow();
    expect(runtime.provider.snapshot()).toEqual(before);
  });
});
