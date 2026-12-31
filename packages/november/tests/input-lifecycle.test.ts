/**
 * W-272（HB-11）· November InputManager 生命周期 · 测试
 *
 * 覆盖工单验收：
 *   1. 可注入 target：构造/attach 只绑该 target，不触碰全局 window；
 *   2. 显式 attach/destroy 生命周期对称：destroy 后不再收事件、二次 destroy 幂等、
 *      destroy 后 attach 不复活；
 *   3. autoAttach:false（headless）：构造不触碰 window/global、不抛；attach 前不绑；
 *   4. 旧默认路径兼容：无参构造仍 auto-attach 到 stub 的 window（既有调用零改即工作）；
 *   5. listener 全部可移除：destroy 后 target 上无残留监听（emit 无效果）。
 *
 * 真实测试：不 mock InputManager 本身——真实事件驱动；只注入假 target / stub 全局，
 * 测试后 unstubAllGlobals 防泄漏（不加依赖）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputManager, createInputManager } from '../src/input/keyboard';
import type { MinimalKeyboardEvent, MinimalWindow } from '../src/types';

/** 可断言的假事件 target（实现 MinimalWindow 最小接口，记录全部注册/移除）。 */
function makeFakeTarget() {
  const bound = new Map<string, Array<(event: never) => void>>();
  const removed: Array<{ type: string; listener: unknown }> = [];
  const target: MinimalWindow & {
    __bound: Map<string, Array<(event: never) => void>>;
    __removed: Array<{ type: string; listener: unknown }>;
    emit(type: string, event: { code?: string; preventDefault?(): void }): void;
  } = {
    addEventListener(type: string, listener: (event: never) => void) {
      bound.set(type, [...(bound.get(type) ?? []), listener]);
    },
    removeEventListener(type: string, listener: (event: never) => void) {
      removed.push({ type, listener });
      const list = bound.get(type) ?? [];
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    },
    emit(type: string, event: { code?: string; preventDefault?(): void }) {
      for (const listener of bound.get(type) ?? []) {
        listener({ code: '', preventDefault() {}, ...event } as never);
      }
    },
    __bound: bound,
    __removed: removed,
  };
  return target;
}

function keyEvt(code: string): MinimalKeyboardEvent {
  return { code, preventDefault() {} } as MinimalKeyboardEvent;
}

// navigator（手柄轮询）不属于 W-272 生命周期面：统一 stub 空手柄，构造期 sample 不抛
beforeEach(() => {
  vi.stubGlobal('navigator', { getGamepads: () => [] });
});

afterEach(() => vi.unstubAllGlobals());

describe('W-272 · 可注入 target', () => {
  it('构造传 target：只绑该 target 的五类事件，不触碰全局 window', () => {
    const target = makeFakeTarget();
    const globalWindow = makeFakeTarget();
    vi.stubGlobal('window', globalWindow);
    const manager = new InputManager({ target });
    expect(target.__bound.size).toBe(5);
    expect(target.__bound.has('keydown')).toBe(true);
    expect(target.__bound.has('keyup')).toBe(true);
    expect(target.__bound.has('blur')).toBe(true);
    expect(target.__bound.has('gamepadconnected')).toBe(true);
    expect(target.__bound.has('gamepaddisconnected')).toBe(true);
    expect(globalWindow.__bound.size).toBe(0); // 全局零触碰
    expect(manager.getAttachedTarget()).toBe(target);
    manager.destroy();
  });

  it('事件只走注入 target：keydown/keyup 驱动真实按键状态', () => {
    const target = makeFakeTarget();
    const manager = new InputManager({ target });
    target.emit('keydown', { code: 'KeyA' });
    expect(manager.getButton('left').held).toBe(true);
    target.emit('keyup', { code: 'KeyA' });
    expect(manager.getButton('left').held).toBe(false);
    manager.consume();
    expect(manager.getButton('left').pressed).toBe(false); // 边沿已消费
    manager.destroy();
  });
});

describe('W-272 · 显式 attach/destroy 生命周期对称', () => {
  it('autoAttach:false：构造不绑任何事件、不触碰 window/global、不抛；attach 后才绑定', () => {
    const globalWindow = makeFakeTarget();
    vi.stubGlobal('window', globalWindow);
    const target = makeFakeTarget();
    const manager = new InputManager({ autoAttach: false, target });
    expect(target.__bound.size).toBe(0); // attach 前不绑
    expect(globalWindow.__bound.size).toBe(0); // headless 构造不碰 window
    manager.attach();
    expect(target.__bound.size).toBe(5); // attach(target) 缺省用构造时注入的 target
    manager.destroy();
  });

  it('destroy 后不再收事件；二次 destroy 幂等；destroy 后 attach 不复活', () => {
    const target = makeFakeTarget();
    const manager = new InputManager({ target });
    manager.destroy();
    expect(target.__removed.length).toBe(5); // 五个 listener 全部摘除
    target.emit('keydown', { code: 'KeyA' }); // 已摘除，emit 无效果
    expect(manager.getButton('left').held).toBe(false);
    expect(() => manager.destroy()).not.toThrow(); // 二次 destroy 幂等
    expect(() => manager.attach(target)).not.toThrow(); // 不复活、不抛
    target.emit('keydown', { code: 'KeyA' });
    expect(manager.getButton('left').held).toBe(false); // 仍未复活
  });

  it('重复 attach 幂等：不叠加绑定（listener 不翻倍）', () => {
    const target = makeFakeTarget();
    const manager = new InputManager({ autoAttach: false });
    manager.attach(target);
    manager.attach(target);
    manager.attach(target);
    expect(target.__bound.get('keydown')).toHaveLength(1);
    manager.destroy();
  });

  it('destroy 摘除的引用与注册的是同一批（removeEventListener 可配对）', () => {
    const target = makeFakeTarget();
    const manager = new InputManager({ target });
    const boundKeydown = target.__bound.get('keydown')![0];
    manager.destroy();
    const removedTypes = target.__removed.map((r) => r.type);
    expect(removedTypes).toEqual(['keydown', 'keyup', 'blur', 'gamepadconnected', 'gamepaddisconnected']);
    expect(target.__removed.some((r) => r.listener === boundKeydown)).toBe(true);
    expect(target.__bound.get('keydown')).toHaveLength(0);
  });
});

describe('W-272 · 旧默认路径兼容（既有调用零改即工作）', () => {
  it('无参构造仍 auto-attach 到全局 window（stub），行为不变', () => {
    const globalWindow = makeFakeTarget();
    vi.stubGlobal('window', globalWindow);
    vi.stubGlobal('navigator', { getGamepads: () => [] });
    const manager = createInputManager();
    expect(globalWindow.__bound.size).toBe(5);
    globalWindow.emit('keydown', { code: 'KeyW' });
    expect(manager.getButton('up').held).toBe(true);
    manager.destroy();
    expect(globalWindow.__removed.length).toBe(5);
  });

  it('blur 失焦清状态（新路径同样生效）', () => {
    const target = makeFakeTarget();
    const manager = new InputManager({ target });
    target.emit('keydown', { code: 'KeyA' });
    expect(manager.getButton('left').held).toBe(true);
    target.emit('blur', {});
    expect(manager.getButton('left').held).toBe(false);
    manager.destroy();
  });
});
