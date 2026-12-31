/**
 * W-111 M2 · 待消费意图 / 输入源恢复点通道 —— 四条验收 + 三源走查
 *
 * 依据：工单 §M2 六条前提（小美 2026-12-11 定死，`d4b602f` + `1c27ff6`）
 *
 * 关键约束（写进断言，防后人改坏）：
 *   · 队列消费后**不得裁剪**——consumedIntentCount 是下标
 *   · 恢复时 count **不 +1 也不 -1**
 *   · 越界返回 {ok:false, reason:'invalid-snapshot'}，不抛
 *   · 无意图时快照与旧格式逐字节相同
 */

import { describe, expect, it } from 'vitest';
import {
  RunLoop,
  captureRuntimeSnapshot,
  checkRuntimeSnapshot,
  type PendingIntent,
  type RuntimeSnapshot,
} from '../src/index.js';

const intent = (sourceId: string, frame: number, action: unknown): PendingIntent => ({
  sourceId,
  acceptedAtFrame: frame,
  action,
});

const makeLoop = (): RunLoop => new RunLoop({ step: () => {} });

describe('M2 验收 1 · 受理意图后立即快照 → 恢复 → 续跑，该意图仍被消费', () => {
  it('恢复后下一个帧边界消费到同一条意图（不重投、不漏投）', () => {
    const loop = makeLoop();
    loop.enqueueIntent(intent('p1', 10, { kind: 'jump' }));

    // 立即快照（尚未消费）
    const snapshot = captureRuntimeSnapshot(loop, { hp: 1 }, 42);
    expect(snapshot.pendingIntents?.length).toBe(1);
    // count=0 时不写键（与旧格式一致），读取侧按默认 0 兜底
    expect(snapshot.consumedIntentCount ?? 0).toBe(0);

    // 恢复到一个新运行时
    const resumed = makeLoop();
    resumed.restore({
      frame: snapshot.frame,
      accumulator: snapshot.accumulator,
      pendingIntents: snapshot.pendingIntents,
      consumedIntentCount: snapshot.consumedIntentCount,
      inputCursors: snapshot.inputCursors,
    });

    // 非空跑前置：恢复后队列确实还在
    expect(resumed.pendingIntents.length).toBe(1);
    expect(resumed.consumedIntentCount).toBe(0);

    // 模拟"下一个帧边界消费"
    const taken = resumed.takeNextIntent();
    expect(taken).toEqual(intent('p1', 10, { kind: 'jump' }));
    expect(resumed.consumedIntentCount).toBe(1);

    // 再取一次：没有了（不漏投也不重复）
    expect(resumed.takeNextIntent()).toBeUndefined();
  });

  it('恢复时 count 原样写回：预加会漏投、回退会重投', () => {
    const loop = makeLoop();
    loop.enqueueIntent(intent('p1', 0, 'A'));
    loop.enqueueIntent(intent('p1', 1, 'B'));
    loop.takeNextIntent(); // 消费 A，count=1

    const snapshot = captureRuntimeSnapshot(loop, null, 0);
    expect(snapshot.consumedIntentCount ?? 0).toBe(1);

    const resumed = makeLoop();
    resumed.restore({
      frame: 0,
      accumulator: 0,
      pendingIntents: snapshot.pendingIntents,
      consumedIntentCount: snapshot.consumedIntentCount,
    });

    // 不重投：A 不会被再取出
    expect(resumed.takeNextIntent()?.action).toBe('B');
    expect(resumed.takeNextIntent()).toBeUndefined();
  });
});

describe('M2 验收 2 · 无意图时快照与旧格式逐字节相同', () => {
  it('不传任何 M2 字段时，JSON.stringify 与显式空队列/空游标一致', () => {
    const loop = makeLoop();
    loop.advance(1 / 60);

    const bare = captureRuntimeSnapshot(loop, { a: 1 }, 7);
    // 旧格式：只有五个字段
    const legacy = {
      state: { a: 1 },
      frame: bare.frame,
      rngState: 7,
      accumulator: bare.accumulator,
      config: { ...loop.config },
    };

    expect(JSON.stringify(bare)).toBe(JSON.stringify(legacy));
    expect('pendingIntents' in bare).toBe(false);
    expect('consumedIntentCount' in bare).toBe(false);
    expect('inputCursors' in bare).toBe(false);
  });

  it('显式空队列/零进度/空游标同样不写键（与旧格式逐键相同）', () => {
    const loop = makeLoop();
    const withEmpty = captureRuntimeSnapshot(
      {
        frame: loop.frame,
        accumulator: loop.accumulator,
        config: loop.config,
        pendingIntents: [],
        consumedIntentCount: 0,
        inputCursors: {},
      },
      { a: 1 },
      7,
    );
    expect('pendingIntents' in withEmpty).toBe(false);
    expect('consumedIntentCount' in withEmpty).toBe(false);
    expect('inputCursors' in withEmpty).toBe(false);
    // 默认值由读取侧兜底：空队列等价于缺失
    expect(withEmpty.pendingIntents ?? []).toEqual([]);
    expect(withEmpty.consumedIntentCount ?? 0).toBe(0);
  });
});

describe('M2 验收 3 · 多输入源两个游标各自独立恢复', () => {
  it('两个 sourceId 的游标互不覆盖', () => {
    const loop = makeLoop();
    loop.setInputCursor('replay-1', { index: 12, offset: 3 });
    loop.setInputCursor('replay-2', 'chapter-4');

    const snapshot = captureRuntimeSnapshot(loop, null, 0);
    expect(snapshot.inputCursors).toEqual({
      'replay-1': { index: 12, offset: 3 },
      'replay-2': 'chapter-4',
    });

    const resumed = makeLoop();
    resumed.restore({
      frame: 0,
      accumulator: 0,
      inputCursors: snapshot.inputCursors,
    });
    expect(resumed.inputCursors['replay-1']).toEqual({ index: 12, offset: 3 });
    expect(resumed.inputCursors['replay-2']).toBe('chapter-4');

    // 改其中一个不影响另一个
    resumed.setInputCursor('replay-2', 'chapter-5');
    expect(resumed.inputCursors['replay-1']).toEqual({ index: 12, offset: 3 });
  });

  it('opaque：运行时不解包游标内容（非数字也可存）', () => {
    const loop = makeLoop();
    loop.setInputCursor('r', [1, 'two', { three: 3 }]);
    expect(loop.inputCursors['r']).toEqual([1, 'two', { three: 3 }]);
  });
});

describe('M2 验收 4 · 同 seed 双跑 + 恢复续跑，快照逐字段一致', () => {
  /**
   * A-1 修正（小美 2026-12-11 23:22 令）：
   * 原实现写 `const run = (withRestore: boolean) => { void withRestore; ... }`，
   * 两次都传 false —— **恢复分支从未执行，而自检记为已测**。
   * 空跑的测试比没有测试更坏：它产生虚假安全感，并让自检表述变成错的。
   *
   * 本版真跑「中途快照 → 新实例 restore → 续跑」，并加一条**只有恢复分支才会产生**
   * 的可观察结果（新实例默认 0 条 / count 0；restore 后必须是 3 / 3），
   * 防止再次在不走那条路的情况下"看起来测了"。
   */
  it('中途快照 → 新运行时 restore → 续跑，与不中断跑逐字段一致（恢复分支真被执行）', () => {
    const buildIntent = (f: number): PendingIntent =>
      intent(f % 2 === 0 ? 'p1' : 'ai', f, { kind: `k${f}` });

    const runRange = (loop: RunLoop, from: number, to: number, out: RuntimeSnapshot[]): void => {
      for (let f = from; f < to; f += 1) {
        loop.enqueueIntent(buildIntent(f));
        loop.takeNextIntent();
        loop.advance(1 / 60);
        out.push(captureRuntimeSnapshot(loop, { f }, 99));
      }
    };

    // ── 不中断：0→6 一口气跑 ──
    const continuous: RuntimeSnapshot[] = [];
    const straight = makeLoop();
    runRange(straight, 0, 6, continuous);
    expect(continuous.length).toBe(6); // 非空跑前置

    // ── 中断：0→3，快照，换新实例 restore，3→6 ──
    const interrupted: RuntimeSnapshot[] = [];
    const firstHalf = makeLoop();
    runRange(firstHalf, 0, 3, interrupted);
    expect(interrupted.length).toBe(3); // 前置：前半段确实跑了

    const mid = interrupted[interrupted.length - 1]!;
    expect(mid.pendingIntents?.length).toBe(3); // 前置：快照里确实带走了队列
    expect(mid.consumedIntentCount ?? 0).toBe(3); // 前置：快照里确实带走了进度

    const resumed = makeLoop();
    resumed.restore({
      frame: mid.frame,
      accumulator: mid.accumulator,
      pendingIntents: mid.pendingIntents,
      consumedIntentCount: mid.consumedIntentCount,
      inputCursors: mid.inputCursors,
    });

    // ★ 只有「恢复分支」才会产生的可观察结果：
    //   新建实例默认是「0 条队列 / count 0 / frame 0」；
    //   若这一步没真执行（空跑），下面三条立刻红。
    expect(resumed.frame).toBe(mid.frame);
    expect(resumed.pendingIntents.length).toBe(3);
    expect(resumed.consumedIntentCount).toBe(3);

    runRange(resumed, 3, 6, interrupted);

    // 逐字段比对：不只比最终状态，整条序列都要一致
    expect(interrupted.length).toBe(6);
    for (let i = 0; i < continuous.length; i += 1) {
      expect(JSON.stringify(interrupted[i])).toBe(JSON.stringify(continuous[i]));
    }
  });
});

describe('M2 · 三源走查（前提 5 逐帧复现）', () => {
  it('tick10/11 消费 → 快照仍 3 条 count=2 → 恢复 → tick12/13', () => {
    const loop = makeLoop();
    loop.enqueueIntent(intent('p1', 10, 'A1'));
    loop.enqueueIntent(intent('ai', 10, 'A2'));
    loop.enqueueIntent(intent('p1', 11, 'A3'));

    expect(loop.takeNextIntent()?.action).toBe('A1'); // tick10 边界
    expect(loop.takeNextIntent()?.action).toBe('A2'); // tick11 边界

    const snapshot = captureRuntimeSnapshot(loop, null, 0);
    // 前提 5：pendingIntents 仍 3 条（index2 未消费），count=2
    expect(snapshot.pendingIntents?.length).toBe(3);
    expect(snapshot.consumedIntentCount ?? 0).toBe(2);

    const resumed = makeLoop();
    resumed.restore({
      frame: snapshot.frame,
      accumulator: snapshot.accumulator,
      pendingIntents: snapshot.pendingIntents,
      consumedIntentCount: snapshot.consumedIntentCount,
    });

    expect(resumed.takeNextIntent()?.action).toBe('A3'); // tick12 边界
    expect(resumed.takeNextIntent()).toBeUndefined(); // tick13：3 >= 3
    expect(resumed.consumedIntentCount).toBe(3);
  });

  it('队列不裁剪：消费两条后 length 仍为 3', () => {
    const loop = makeLoop();
    loop.enqueueIntent(intent('p1', 0, 'A'));
    loop.enqueueIntent(intent('p1', 1, 'B'));
    loop.enqueueIntent(intent('p1', 2, 'C'));
    loop.takeNextIntent();
    loop.takeNextIntent();
    expect(loop.pendingIntents.length).toBe(3);
    expect(loop.consumedIntentCount).toBe(2);
  });
});

describe('M2 · 越界与非法快照：返回结果对象，不抛异常', () => {
  const base = (): RuntimeSnapshot => ({
    state: null,
    frame: 0,
    rngState: 0,
    accumulator: 0,
    config: { ...makeLoop().config },
  });

  it('consumedIntentCount 越界 → {ok:false, reason:invalid-snapshot}', () => {
    const snapshot: RuntimeSnapshot = {
      ...base(),
      pendingIntents: [intent('p1', 0, 'A')],
      consumedIntentCount: 2,
    };
    let result: ReturnType<typeof checkRuntimeSnapshot> | null = null;
    expect(() => {
      result = checkRuntimeSnapshot(makeLoop().config, snapshot);
    }).not.toThrow();
    expect(result).toEqual({
      ok: false,
      reason: 'invalid-snapshot',
      detail: expect.stringContaining('consumedIntentCount=2'),
    });
  });

  it('consumedIntentCount 非整数 / 负数 → 拒绝', () => {
    const loop = makeLoop();
    for (const bad of [1.5, -1]) {
      const r = checkRuntimeSnapshot(loop.config, {
        ...base(),
        pendingIntents: [],
        consumedIntentCount: bad,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('invalid-snapshot');
    }
  });

  it('pendingIntents 项缺 sourceId / acceptedAtFrame 非整数 → 拒绝', () => {
    const loop = makeLoop();
    const bad1 = checkRuntimeSnapshot(loop.config, {
      ...base(),
      pendingIntents: [{ acceptedAtFrame: 0, action: 1 } as unknown as PendingIntent],
    });
    expect(bad1.ok).toBe(false);

    const bad2 = checkRuntimeSnapshot(loop.config, {
      ...base(),
      pendingIntents: [{ sourceId: 'p', acceptedAtFrame: 0.5, action: 1 }],
    });
    expect(bad2.ok).toBe(false);
  });

  it('config 不一致仍然拒绝（既有契约保留）', () => {
    const loop = makeLoop();
    const other = new RunLoop({ step: () => {} }, { tickRate: 30 });
    const r = checkRuntimeSnapshot(other.config, base());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('config-mismatch');
  });

  it('合法快照 → {ok:true}', () => {
    const loop = makeLoop();
    const r = checkRuntimeSnapshot(loop.config, {
      ...base(),
      pendingIntents: [intent('p1', 0, 'A')],
      consumedIntentCount: 0,
      inputCursors: { r: { index: 1 } },
    });
    expect(r).toEqual({ ok: true });
  });
});
