/**
 * W-249 B4 · checkpoint 动作日志游标包装测试
 *
 * 覆盖：capture 游标形状、分支回放 A/B（恢复后日志/seq/回放一致）、
 * 重复恢复幂等、日志更短/不一致/坏 checkpoint 拒绝、恢复失败零半更新、
 * 待消费队列清理与派生 seq 重置、宿主预检先于任何写操作。
 */
import { describe, expect, it } from 'vitest';
import {
  ActionCursorError,
  createActionCursor,
  type ActionCursorCheckpoint,
  type ActionLogEntry,
} from '../../src/host/action-cursor.js';

interface Entry extends ActionLogEntry {
  readonly action: string;
}

interface State {
  frame: number;
  value: number;
}

function createFakeHost() {
  const host = {
    entries: [] as Entry[],
    pending: [] as string[],
    seqCounter: 0,
    state: { frame: 0, value: 0 } as State,
    failRestore: false,
    calls: { restore: 0, clear: 0, reset: 0, truncate: 0 },
    records(): readonly Entry[] {
      return host.entries;
    },
    truncate(length: number): void {
      host.calls.truncate += 1;
      host.entries.length = length;
    },
    clearPending(): void {
      host.calls.clear += 1;
      host.pending = [];
    },
    resetDerived(lastSeq: number): void {
      host.calls.reset += 1;
      host.seqCounter = lastSeq + 1;
    },
    captureState(): State {
      return { frame: host.state.frame, value: host.state.value };
    },
    restoreState(state: State): void {
      host.calls.restore += 1;
      if (host.failRestore) throw new Error('注入：状态恢复失败');
      host.state = { frame: state.frame, value: state.value };
    },
    /** 推进一帧：消费 pending 中的动作并记录日志（模拟游戏帧边界）。 */
    step(): void {
      host.state.frame += 1;
      for (const action of host.pending) {
        host.entries.push({ frame: host.state.frame, seq: host.seqCounter, action });
        host.seqCounter += 1;
        host.state.value += action === 'a' ? 1 : action === 'b' ? 10 : 100;
      }
      host.pending = [];
    },
    enqueue(action: string): void {
      host.pending.push(action);
    },
  };
  return host;
}

/** 从给定状态开始，重放一串动作（独立参照实现，用于分支回放对照）。 */
function replayFrom(state: State, actions: readonly string[]): State {
  const next = { frame: state.frame, value: state.value };
  for (const action of actions) {
    next.frame += 1;
    next.value += action === 'a' ? 1 : action === 'b' ? 10 : 100;
  }
  return next;
}

describe('W-249 B4 · createActionCursor', () => {
  it('capture 返回日志最后帧/长度/最后 seq 与状态快照', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 10; i++) {
      host.enqueue(i % 2 === 0 ? 'a' : 'b');
      host.step();
    }
    const cp = cursor.capture();
    expect(cp.cursorVersion).toBe(1);
    expect(cp.frame).toBe(10);
    expect(cp.logLength).toBe(10);
    expect(cp.lastSeq).toBe(9);
    expect(cp.state).toEqual({ frame: 10, value: 5 * 1 + 5 * 10 });
  });

  it('空日志 capture：frame=0、logLength=0、lastSeq=-1', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    const cp = cursor.capture();
    expect(cp).toMatchObject({ frame: 0, logLength: 0, lastSeq: -1 });
  });

  it('分支回放 A/B：恢复后日志截断、seq 重置、与独立重放状态一致；重复恢复幂等', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 20; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();

    // 分支 A：继续 10 帧后回档
    for (let i = 0; i < 10; i++) { host.enqueue('b'); host.step(); }
    expect(host.entries.length).toBe(30);

    const restored = cursor.restore(cp);
    expect(restored).toMatchObject({ removed: 10, frame: 20, lastSeq: 19, logLength: 20 });
    expect(host.entries.length).toBe(20);
    expect(host.seqCounter).toBe(20);
    expect(host.state).toEqual(cp.state);

    // 连续重复恢复同一 checkpoint：幂等（removed=0，日志/seq/状态不变）
    const again = cursor.restore(cp);
    expect(again.removed).toBe(0);
    expect(host.entries.length).toBe(20);
    expect(host.seqCounter).toBe(20);
    expect(host.state).toEqual(cp.state);

    // 分支 B：不同动作序列
    const branchB = ['b', 'a', 'b', 'b', 'a'];
    for (const action of branchB) { host.enqueue(action); host.step(); }
    expect(host.entries.map((e) => e.seq)).toEqual([...Array(20).keys(), 20, 21, 22, 23, 24]);
    expect(host.entries.slice(20).map((e) => e.frame)).toEqual([21, 22, 23, 24, 25]);
    expect(host.state).toEqual(replayFrom(cp.state, branchB));

    // 再次回档到同一 checkpoint（从新分支再倒回）也精确截断
    const third = cursor.restore(cp);
    expect(third.removed).toBe(5);
    expect(host.entries.length).toBe(20);
    expect(host.state).toEqual(cp.state);
  });

  it('当前日志比 checkpoint 短：拒绝（log-shorter）且零改动', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 5; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();

    const shortHost = createFakeHost();
    const shortCursor = createActionCursor(shortHost);
    for (let i = 0; i < 2; i++) { shortHost.enqueue('a'); shortHost.step(); }
    const beforeState = shortHost.captureState();
    expect(() => shortCursor.restore(cp as ActionCursorCheckpoint<State>)).toThrowError(ActionCursorError);
    try {
      shortCursor.restore(cp as ActionCursorCheckpoint<State>);
    } catch (error) {
      expect((error as ActionCursorError).reason).toBe('log-shorter');
    }
    expect(shortHost.captureState()).toEqual(beforeState);
    expect(shortHost.calls.clear).toBe(0);
    expect(shortHost.calls.truncate).toBe(0);
  });

  it('日志与 checkpoint 游标不一致：拒绝（log-mismatch）且零改动', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 6; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();
    const tampered = { ...cp, frame: cp.frame - 1 } as ActionCursorCheckpoint<State>;
    expect(() => cursor.restore(tampered)).toThrowError(ActionCursorError);
    expect(host.entries.length).toBe(6);
    expect(host.calls.clear).toBe(0);
    expect(host.calls.truncate).toBe(0);
  });

  it('坏 checkpoint 形状：invalid-checkpoint，且不调用任何写钩子', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 3; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();
    const bads: unknown[] = [
      { ...cp, cursorVersion: 2 },
      { ...cp, logLength: -1 },
      { ...cp, frame: 1.5 },
      { ...cp, lastSeq: 2, logLength: 0 },
      { ...cp, logLength: 3, lastSeq: 5 },
      { ...cp, state: undefined },
    ];
    for (const bad of bads) {
      expect(() => cursor.restore(bad as ActionCursorCheckpoint<State>)).toThrowError(ActionCursorError);
    }
    expect(host.calls.restore).toBe(0);
    expect(host.calls.clear).toBe(0);
    expect(host.calls.reset).toBe(0);
    expect(host.calls.truncate).toBe(0);
  });

  it('capture 遇到坏日志（frame 倒退 / seq 重复）报 invalid-log', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    host.entries.push({ frame: 3, seq: 0, action: 'a' });
    host.entries.push({ frame: 2, seq: 1, action: 'b' });
    expect(() => cursor.capture()).toThrowError(ActionCursorError);
    host.entries[1] = { frame: 3, seq: 0, action: 'b' };
    expect(() => cursor.capture()).toThrowError(ActionCursorError);
  });

  it('恢复失败（restoreState 抛错）：日志/队列/seq 零半更新', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 4; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();
    for (let i = 0; i < 3; i++) { host.enqueue('b'); host.step(); }
    host.enqueue('a');
    const before = {
      length: host.entries.length,
      pending: [...host.pending],
      seq: host.seqCounter,
      state: host.captureState(),
    };
    host.failRestore = true;
    try {
      cursor.restore(cp);
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as ActionCursorError).reason).toBe('restore-failed');
    }
    expect(host.entries.length).toBe(before.length);
    expect(host.pending).toEqual(before.pending);
    expect(host.seqCounter).toBe(before.seq);
    expect(host.captureState()).toEqual(before.state);
    expect(host.calls.clear).toBe(0);
    expect(host.calls.truncate).toBe(0);
  });

  it('成功恢复会清待消费队列并重置派生 seq；新动作接着存档点继续', () => {
    const host = createFakeHost();
    const cursor = createActionCursor(host);
    for (let i = 0; i < 5; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();
    for (let i = 0; i < 2; i++) { host.enqueue('b'); host.step(); }
    host.enqueue('a'); // 未消费的待办
    expect(host.pending.length).toBe(1);
    cursor.restore(cp);
    expect(host.pending).toEqual([]);
    expect(host.seqCounter).toBe(cp.lastSeq + 1);
    host.enqueue('b');
    host.step();
    expect(host.entries.at(-1)!.seq).toBe(cp.lastSeq + 1);
    expect(host.entries.at(-1)!.frame).toBe(cp.frame + 1);
  });

  it('宿主 validateCheckpoint 在写操作前执行：抛错即中止且零改动', () => {
    const host = createFakeHost();
    const cursor = createActionCursor({
      ...host,
      records: () => host.records(),
      truncate: (len) => host.truncate(len),
      clearPending: () => host.clearPending(),
      resetDerived: (seq) => host.resetDerived(seq),
      captureState: () => host.captureState(),
      restoreState: (state) => host.restoreState(state),
      validateCheckpoint: (cp) => {
        if (cp.state.frame !== cp.frame) throw new Error('状态帧与游标帧不一致');
      },
    });
    for (let i = 0; i < 4; i++) { host.enqueue('a'); host.step(); }
    const cp = cursor.capture();
    for (let i = 0; i < 2; i++) { host.enqueue('b'); host.step(); }
    const tampered = { ...cp, frame: cp.frame - 1 } as ActionCursorCheckpoint<State>;
    // 先绕过 log-mismatch：把游标换回真实值但状态帧对不上
    const inconsistent = { ...cp, state: { frame: cp.frame + 3, value: 0 } } as ActionCursorCheckpoint<State>;
    expect(() => cursor.restore(inconsistent)).toThrowError('状态帧与游标帧不一致');
    void tampered;
    expect(host.entries.length).toBe(6);
    expect(host.calls.restore).toBe(0);
    expect(host.calls.clear).toBe(0);
    expect(host.calls.truncate).toBe(0);
  });
});
