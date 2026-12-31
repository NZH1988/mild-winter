/**
 * W-002 验收 #1/#2/#6 与协议口径 · provider 合规测试
 * 参照 `packages/enso/tests/protocol.test.ts` 断言写法（尤其「受理≠生效」）。
 */

import { describe, expect, it } from 'vitest';
import {
  checkSerializable,
  validateProvider,
} from '../../../src/validate.js';
import type { EnsoSnapshot } from '../../../src/types.js';
import { BouncingBallProvider } from '../src/provider.js';

describe('验收 #1 · validateProvider 通过且 violations 为空', () => {
  it('新建 Provider 挂载前校验零违规', () => {
    const p = new BouncingBallProvider(1);
    const result = validateProvider(p);
    expect(result.violations).toEqual([]); // 非空跑前置：violation 列表本身可为空
    expect(result.ok).toBe(true);
  });

  it('reset 后再校验仍零违规（状态重置不破坏协议）', () => {
    const p = new BouncingBallProvider(7);
    p.act({ kind: 'move-left' });
    p.stepFrame();
    p.reset({ seed: 3 });
    const result = validateProvider(p);
    expect(result.ok).toBe(true);
  });
});

describe('验收 #2 · timeModel === realtime', () => {
  it('describe().timeModel 声明为 realtime', () => {
    const p = new BouncingBallProvider(1);
    expect(p.describe().timeModel).toBe('realtime');
    expect(p.describe().deterministic).toBe(true);
  });
});

describe('协议口径 1 · act 只受理不生效', () => {
  it('act 后 snapshot 不变，下一帧 stepFrame 后才生效', () => {
    const p = new BouncingBallProvider(1);
    p.stepFrame(); // 先推进一帧，消除初始静止
    const before = p.snapshot();

    const accepted = p.act({ kind: 'move-right' });
    expect(accepted.ok).toBe(true);
    // 受理≠生效：挡板 x 未动
    expect(p.snapshot().state).toEqual(before.state);

    p.stepFrame();
    const after = p.snapshot();
    const paddleBefore = (before.state as { paddle: { x: number } }).paddle.x;
    const paddleAfter = (after.state as { paddle: { x: number } }).paddle.x;
    expect(paddleAfter).toBeGreaterThan(paddleBefore); // 消费后才移动
  });

  it('未知 kind 被拒 unknown-kind', () => {
    const p = new BouncingBallProvider(1);
    const r = p.act({ kind: 'jump' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('unknown-kind');
  });

  it('lost 后 act 被拒 not-playing', () => {
    const p = new BouncingBallProvider(1);
    // 不接球直到落地
    for (let i = 0; i < 60 * 30 && p.snapshot().status.phase === 'playing'; i++) p.stepFrame();
    expect(p.snapshot().status.phase).toBe('lost');
    const r = p.act({ kind: 'hold' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('not-playing');
  });
});

describe('验收 #6 · snapshot.state 不含渲染数据', () => {
  it('全帧扫描：无颜色/纹理/动画/精灵/透明度类字段', () => {
    const p = new BouncingBallProvider(11);
    const banned = /color|colour|texture|sprite|anim|opacity|alpha|gradient|shadow/i;

    const keys: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (node === null || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        keys.push(`${path}.${k}`);
        walk(v, `${path}.${k}`);
      }
    };

    for (let f = 0; f < 120; f++) {
      const snap = p.snapshot();
      walk(snap.state, '$');
      expect(checkSerializable(snap).ok).toBe(true);
      p.act({ kind: f % 2 === 0 ? 'move-left' : 'move-right' });
      p.stepFrame();
    }
    const hits = keys.filter((k) => banned.test(k));
    expect(hits).toEqual([]); // 空命中
    expect(keys.length).toBeGreaterThan(20); // 非空跑前置：确实扫到了字段
  });

  it('字段集合恰为 {ball, paddle, score}（不许多不许少）', () => {
    const p = new BouncingBallProvider(1);
    const state = p.snapshot().state as Record<string, unknown>;
    expect(Object.keys(state).sort()).toEqual(['ball', 'paddle', 'score']);
  });
});

describe('snapshot 形状', () => {
  it('frame 为整数且随步进递增', () => {
    const p = new BouncingBallProvider(1);
    const f0 = p.snapshot().frame;
    p.stepFrame();
    const f1 = p.snapshot().frame;
    expect(Number.isInteger(f1)).toBe(true);
    expect(f1).toBe(f0 + 1);
  });

  it('snapshot 是独立副本：改它不影响内部状态', () => {
    const p = new BouncingBallProvider(1);
    const snap: EnsoSnapshot = p.snapshot();
    (snap.state as { score: number }).score = 999;
    expect((p.snapshot().state as { score: number }).score).toBe(0);
  });
});

// ============================================================
// W-002-P1 修复回归 · 高速碰撞穿透（小浣熊审计发现，灵犀修复）
// 复验标准（审计报告 §九 转达）：score>=3 / 穿透=0 / 不早丢
// ============================================================

import { BALL_RADIUS, PADDLE_Y, PADDLE_WIDTH } from '../src/level.js';
import { createBallAi } from '../src/ai.js';
import type { BallSave } from '../src/world.js';

interface FrameFact {
  y: number;
  x: number;
  score: number;
  phase: string;
}

const drive = (seed: number, frames: number): FrameFact[] => {
  const p = new BouncingBallProvider(seed);
  const ai = createBallAi();
  const out: FrameFact[] = [];
  for (let f = 0; f < frames; f++) {
    const action = ai.sample(f, p.snapshot());
    if (action !== null) p.act(action);
    p.stepFrame();
    const s = p.snapshot();
    out.push({
      y: (s.state as { ball: { y: number } }).ball.y,
      x: (s.state as { ball: { x: number } }).ball.x,
      score: (s.state as { score: number }).score,
      phase: s.status.phase,
    });
  }
  return out;
};

describe('W-002-P1 · 高速碰撞穿透回归', () => {
  it('20 seed × 600 帧 AI 驱动：每 seed score >= 3 且 600 帧内不 lost（复验标准 1/3）', () => {
    const scores: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const facts = drive(seed, 600);
      expect(facts.length).toBe(600); // 非空跑前置
      const last = facts[599]!;
      expect(last.score).toBeGreaterThanOrEqual(3);
      expect(last.phase).toBe('playing'); // 不早丢：600 帧内不得进入 lost
      scores.push(last.score);
    }
    // 复验数据（供小浣熊对齐）：20 seed 的得分分布
    console.log(`[P1 复验数据] 20 seeds score: min=${Math.min(...scores)} avg=${(scores.reduce((a, b) => a + b, 0) / 20).toFixed(2)} max=${Math.max(...scores)} lostSeeds=0`);
  });

  it('穿透计数 = 0：球底跨过挡板顶面且 x 在范围内，当帧必得分（复验标准 2）', () => {
    let penetrations = 0;
    let crossings = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const p = new BouncingBallProvider(seed);
      const ai = createBallAi();
      let prevY = (p.snapshot().state as { ball: { y: number } }).ball.y;
      let prevScore = 0;
      for (let f = 0; f < 600; f++) {
        const action = ai.sample(f, p.snapshot());
        if (action !== null) p.act(action);
        p.stepFrame();
        const s = p.snapshot();
        const st = s.state as { ball: { x: number; y: number }; paddle: { x: number }; score: number };
        const prevBottom = prevY + BALL_RADIUS;
        const bottom = st.ball.y + BALL_RADIUS;
        const within =
          st.ball.x >= st.paddle.x - PADDLE_WIDTH / 2 &&
          st.ball.x <= st.paddle.x + PADDLE_WIDTH / 2;
        if (prevBottom < PADDLE_Y && bottom >= PADDLE_Y && within) {
          crossings++;
          if (st.score <= prevScore) penetrations++;
        }
        prevY = st.ball.y;
        prevScore = st.score;
      }
    }
    expect(crossings).toBeGreaterThan(20); // 非空跑前置：确实发生了大量跨面事件
    expect(penetrations).toBe(0);
    console.log(`[P1 复验数据] crossings=${crossings} penetrations=${penetrations}`);
  });

  it('K-001 边界反向断言：扫掠判定的边界与拒绝面', () => {
    const base = (over: Partial<BallSave['ball']>): BallSave => ({
      frame: 10,
      phase: 'playing',
      ball: { x: 320, y: 400, vx: 0, vy: 500, ...over },
      paddle: { x: 320 },
      score: 0,
      rngState: 1,
      intent: null,
    });

    // ① 球底恰好跨面（prevBottom < 456 <= bottom）→ 必反弹得分
    const hit = new BouncingBallProvider(1);
    hit.restore(base({ y: PADDLE_Y - BALL_RADIUS - 0.5 })); // 球底 455.5 < 456
    hit.stepFrame(); // vy=500 → Δy≈8.33+，球底跨过 456
    expect((hit.snapshot().state as { score: number }).score).toBe(1);

    // ② 反向：球已在顶面之下起算（prevBottom >= 456）→ 不再补判（不穿模反弹）
    const under = new BouncingBallProvider(1);
    under.restore(base({ y: PADDLE_Y + 4, vy: 500 }));
    under.stepFrame();
    expect((under.snapshot().state as { score: number }).score).toBe(0);

    // ③ 反向：x 不在挡板范围 → 跨面也不反弹
    const miss = new BouncingBallProvider(1);
    miss.restore(base({ x: 10, y: PADDLE_Y - BALL_RADIUS - 0.5, vy: 500 }));
    miss.stepFrame();
    expect((miss.snapshot().state as { score: number }).score).toBe(0);

    // ④ 反向：上升期（vy<0）跨面不反弹
    const up = new BouncingBallProvider(1);
    up.restore(base({ y: PADDLE_Y + 2, vy: -500 }));
    up.stepFrame();
    expect((up.snapshot().state as { score: number }).score).toBe(0);
  });

  it('反弹位置贴顶面：反弹后球底恰在顶面（无陷落无浮空）', () => {
    const p = new BouncingBallProvider(1);
    p.restore({
      frame: 0,
      phase: 'playing',
      ball: { x: 320, y: PADDLE_Y - BALL_RADIUS - 0.5, vx: 0, vy: 500 },
      paddle: { x: 320 },
      score: 0,
      rngState: 1,
      intent: null,
    });
    p.stepFrame();
    const ball = (p.snapshot().state as { ball: { y: number; vy: number } }).ball;
    expect(ball.y).toBe(PADDLE_Y - BALL_RADIUS);
    expect(ball.vy).toBeLessThan(0);
  });

  it('边界断言（小美裁定 <=）：球底恰好压在顶面（prevBottom == PADDLE_Y）必判击中', () => {
    const p = new BouncingBallProvider(1);
    p.restore({
      frame: 0,
      phase: 'playing',
      ball: { x: 320, y: PADDLE_Y - BALL_RADIUS, vx: 0, vy: 500 }, // 球底恰 456，下帧继续下穿
      paddle: { x: 320 },
      score: 0,
      rngState: 1,
      intent: null,
    });
    p.stepFrame();
    expect((p.snapshot().state as { score: number }).score).toBe(1);
  });
});
