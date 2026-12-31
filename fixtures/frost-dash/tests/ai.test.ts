import { describe, it, expect } from 'vitest';
import type { EnsoProvider } from '@mildwinter/enso';
import { createFrostProvider } from '../src/provider.js';
import { driveToEnd, chooseAction } from '../src/ai.js';
import type { FrostView } from '../src/game.js';

describe('最小 AI · 只经 ENSO 到终局', () => {
  it('仅用 describe/snapshot/actions/act/reset 走到 won', () => {
    // 参数静态类型是 EnsoProvider：无从读取隐藏状态、无从走 UI 私有通道。
    const provider: EnsoProvider = createFrostProvider(7);
    const descriptor = provider.describe();
    expect(descriptor.id).toBe('frost-dash');
    const log = driveToEnd(provider, 7);
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((entry) => entry.accepted)).toBe(true);
    const final = provider.snapshot();
    expect(final.status.phase).toBe('won');
    const finalState = final.state as unknown as FrostView;
    expect(finalState.collectedCount).toBe(finalState.totalBeacons);
    // 状态可通过快照 diff 观察：帧号递增、收集数单调不减。
    expect(log[log.length - 1]?.frame).toBeGreaterThan(log[0]?.frame ?? 0);
    console.log(`[AI] 走到终局：${log.length} 步，帧=${final.frame}，收集=${finalState.collectedCount}/${finalState.totalBeacons}`);
    console.log(`[AI] 末 5 步：${JSON.stringify(log.slice(-5))}`);
  });

  it('同 seed 两次驱动的快照序列逐字段一致', () => {
    const run = () => {
      const provider: EnsoProvider = createFrostProvider(7);
      const log = driveToEnd(provider, 7);
      return { log, snapshot: provider.snapshot() };
    };
    const a = run();
    const b = run();
    expect(a.log).toEqual(b.log);
    expect(a.snapshot).toEqual(b.snapshot);
  });

  it('chooseAction 是纯函数：同一快照必得同一动作', () => {
    const provider = createFrostProvider(7);
    const view = provider.snapshot().state as unknown as FrostView;
    expect(chooseAction(view)).toEqual(chooseAction(view));
  });
});
