/**
 * W-002 验收 #3/#4/#5 · 确定性与 AI 测试
 *
 * 工单硬要求：断言 3/4 必须有「确实跑了 600 帧且帧号递增」的非空跑前置。
 * K-001 教训：确定性断言配反向断言（不同 seed 必须不同），防空跑假绿。
 */

import { describe, expect, it } from 'vitest';
import type { EnsoSnapshot } from '../../../src/types.js';
import { BouncingBallProvider } from '../src/provider.js';
import { createBallAi } from '../src/ai.js';

const runFrames = (p: BouncingBallProvider, n: number): EnsoSnapshot[] => {
  const out: EnsoSnapshot[] = [];
  for (let i = 0; i < n; i++) {
    p.stepFrame();
    out.push(p.snapshot());
  }
  return out;
};

const assertNonEmptyRun = (frames: EnsoSnapshot[]): void => {
  // 非空跑前置：帧数足额 + 帧号严格递增
  expect(frames.length).toBe(600);
  expect(frames[0]!.frame).toBeGreaterThan(0);
  expect(frames[599]!.frame).toBe(600);
  for (let i = 1; i < frames.length; i++) {
    expect(frames[i]!.frame).toBeGreaterThan(frames[i - 1]!.frame);
  }
};

describe('验收 #3 · 同 seed 双跑 600 帧逐字段相等', () => {
  it('seed=42 两次运行 snapshot 序列完全一致', () => {
    const a = runFrames(new BouncingBallProvider(42), 600);
    const b = runFrames(new BouncingBallProvider(42), 600);

    assertNonEmptyRun(a); // 非空跑前置（工单 §七 前置）
    assertNonEmptyRun(b);

    for (let i = 0; i < a.length; i++) {
      expect(a[i]).toEqual(b[i]); // 逐字段：frame / status / state 全量
    }
  });

  it('反向断言：不同 seed 必须产出不同序列（防双空跑假绿）', () => {
    const a = runFrames(new BouncingBallProvider(42), 60);
    const b = runFrames(new BouncingBallProvider(43), 60);
    const same = a.every((snap, i) => JSON.stringify(snap) === JSON.stringify(b[i]));
    expect(same).toBe(false);
  });

  it('每帧都用同一物理步长：两跑的 score/phase 逐帧同步', () => {
    const a = runFrames(new BouncingBallProvider(7), 600);
    const b = runFrames(new BouncingBallProvider(7), 600);
    const pick = (f: EnsoSnapshot[]) =>
      f.map((s) => `${s.frame}:${s.status.phase}:${(s.state as { score: number }).score}`);
    expect(pick(a)).toEqual(pick(b));
  });
});

describe('验收 #4 · 存档 → 恢复 → 续跑 300 帧与不中断一致', () => {
  it('第 300 帧存档，恢复后续跑 300 帧 = 不中断 600 帧的后 300 帧', () => {
    // 不中断参照
    const reference = new BouncingBallProvider(9);
    const all = runFrames(reference, 600);

    // 中断版：跑 300 帧存档 → 装进全新实例 → 续跑 300 帧
    const interrupted = new BouncingBallProvider(9);
    const first = runFrames(interrupted, 300);
    const save = interrupted.save();

    const resumed = new BouncingBallProvider(999); // 故意不同 seed：restore 必须完全覆盖
    resumed.restore(save);
    const second = runFrames(resumed, 300);

    // 非空跑前置：各 300 帧 + 合计 600 帧 + 帧号递增
    expect(first.length).toBe(300);
    expect(second.length).toBe(300);
    expect(first[299]!.frame).toBe(300);
    expect(second[0]!.frame).toBe(301);
    expect(second[299]!.frame).toBe(600);

    for (let i = 0; i < 300; i++) {
      expect(first[i]).toEqual(all[i]);
      expect(second[i]).toEqual(all[300 + i]); // 续跑逐字段 = 不中断
    }
  });

  it('反向断言：存档损坏（ball 状态被改）时续跑必然偏离（证明逐字段比对真能红）', () => {
    const reference = new BouncingBallProvider(5);
    const all = runFrames(reference, 400);

    const broken = new BouncingBallProvider(5);
    runFrames(broken, 200);
    const save = broken.save();
    save.ball.vx += 1; // 模拟漏存/错存模拟状态

    const resumed = new BouncingBallProvider(1);
    resumed.restore(save);
    const second = runFrames(resumed, 200);

    const diverged = second.some((s, i) => JSON.stringify(s) !== JSON.stringify(all[200 + i]));
    expect(diverged).toBe(true);
    expect(second[199]!.frame).toBe(400);
  });

  it('rngState 必须随存档携带：reset 依赖它，restore 后 reset(seed) 行为可复现', () => {
    const p = new BouncingBallProvider(8);
    runFrames(p, 50);
    const save = p.save();
    const q = new BouncingBallProvider(8);
    q.restore(save);
    q.reset({ seed: 12 });
    const r = new BouncingBallProvider(8);
    r.reset({ seed: 12 });
    expect(q.snapshot().state).toEqual(r.snapshot().state);
    expect(save.rngState).toBeGreaterThan(0);
  });
});

describe('验收 #5 · AI 在 600 帧内至少接到 1 次球', () => {
  it('AI 只读 snapshot 驱动，score > 0', () => {
    const p = new BouncingBallProvider(42);
    const ai = createBallAi();

    for (let f = 0; f < 600; f++) {
      const snap = p.snapshot();
      const action = ai.sample(snap.frame, snap);
      if (action !== null) p.act(action);
      p.stepFrame();
    }

    const final = p.snapshot();
    expect(final.frame).toBe(600); // 非空跑前置
    const score = (final.state as { score: number }).score;
    expect(score).toBeGreaterThan(0);
  });

  it('采样节奏可配：sampleEveryNthTick=10 时 AI 每 10 帧才出招', () => {
    const ai = createBallAi({ sampleEveryNthTick: 10 });
    const p = new BouncingBallProvider(1);
    const snap = p.snapshot();
    expect(ai.sample(3, snap)).toBeNull();
    expect(ai.sample(10, snap)).not.toBeNull();
    expect(() => createBallAi({ sampleEveryNthTick: 0 })).toThrow();
  });

  it('AI 不使用 Math.random（打桩核验）', () => {
    const original = Math.random;
    const calls: number[] = [];
    Math.random = () => {
      calls.push(1);
      return original();
    };
    try {
      const p = new BouncingBallProvider(2);
      const ai = createBallAi();
      for (let f = 0; f < 120; f++) {
        const snap = p.snapshot();
        const action = ai.sample(snap.frame, snap);
        if (action !== null) p.act(action);
        p.stepFrame();
      }
    } finally {
      Math.random = original;
    }
    expect(calls.length).toBe(0);
  });
});
