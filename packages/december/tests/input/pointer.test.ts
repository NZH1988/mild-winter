import { describe, expect, it } from 'vitest';
import {
  GameEngine,
  PHYSICS_DT,
  PointerInputManager,
  createPointerInputManager,
  type ActionName,
  type PointerEventLike,
} from '../../src/index.js';
import type { PointerEventListener, PointerEventTarget } from '@mildwinter/shared/pointer-input';
import { testLevel } from '../fixtures.js';
import { payloadOf } from '../envelope-helpers.js';

const ACTION_NAMES = ['jump', 'attack', 'special', 'dash', 'guard', 'reload'] as const satisfies readonly ActionName[];

/**
 * 假事件目标：**不 extends EventTarget**。
 *
 * 原版继承 `EventTarget` 并把回调标成 DOM 的 `EventListener`，但本仓 `lib` 里没有 DOM
 * （`@mildwinter/shared/pointer-input` 明确「不依赖 DOM lib，也不引入 Node 的全局 Event」）。
 * 这里按 `PointerEventTarget` 的结构实现——管理器真正用到的只有 add/remove/capture 三件事。
 */
class PointerTarget implements PointerEventTarget {
  readonly listeners = new Map<string, Set<PointerEventListener>>();
  readonly captures = new Set<number>();

  addEventListener(type: string, listener: PointerEventListener, options?: { passive?: boolean }): void {
    void options;
    const listeners = this.listeners.get(type) ?? new Set<PointerEventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: PointerEventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  setPointerCapture(pointerId: number): void { this.captures.add(pointerId); }
  hasPointerCapture(pointerId: number): boolean { return this.captures.has(pointerId); }
  releasePointerCapture(pointerId: number): void { this.captures.delete(pointerId); }

  /** 派发给已注册的监听器（等价原版的 dispatchEvent + preventDefault 语义）。 */
  emit(type: string, pointerId: number, patch: Partial<PointerEventLike> = {}): PointerEventLike & { defaultPrevented: boolean } {
    const event: PointerEventLike & { defaultPrevented: boolean; type: string } = {
      pointerId,
      type,
      pointerType: 'touch',
      clientX: 0,
      clientY: 0,
      button: 0,
      defaultPrevented: false,
      preventDefault(): void { event.defaultPrevented = true; },
      ...patch,
    };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }

  count(): number { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}

function at(center: { x: number; y: number }): Partial<PointerEventLike> {
  return { clientX: center.x, clientY: center.y };
}

const actions = ACTION_NAMES.map((action, index) => ({
  action,
  center: { x: 150 + (index % 3) * 100, y: 50 + Math.floor(index / 3) * 60 },
  radius: 20,
}));

function setup() {
  const target = new PointerTarget();
  const manager = createPointerInputManager({
    target,
    movement: { center: { x: 50, y: 50 }, radius: 40, deadzone: 5 },
    actions,
  });
  return { target, manager };
}

describe('December PointerInputManager', () => {
  it('从公共入口映射六个动作，guard 保持 held 而其它动作只消费一次', () => {
    const { target, manager } = setup();
    expect(manager).toBeInstanceOf(PointerInputManager);
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    actions.forEach((button, index) => target.emit('pointerdown', index + 2, at(button.center)));

    const pressed = manager.sample(123);
    expect(pressed).toMatchObject({ move: { x: 1, y: 0 }, timestamp: 123 });
    for (const action of ACTION_NAMES) expect(pressed[action]).toBe(true);
    manager.consume();
    const held = manager.sample(124);
    for (const action of ACTION_NAMES) expect(held[action]).toBe(action === 'guard');

    actions.forEach((button, index) => target.emit('pointerup', index + 2, at(button.center)));
    target.emit('pointerup', 1, { clientX: 90, clientY: 50 });
    expect(manager.sample(125)).toMatchObject({ move: { x: 0, y: 0 }, guard: false, timestamp: 125 });
    manager.destroy();
  });

  it('轻点边沿跨重复采样保留，cancel 清理 held 与捕获', () => {
    const { target, manager } = setup();
    const attack = actions.find(button => button.action === 'attack')!;
    target.emit('pointerdown', 1, at(attack.center));
    target.emit('pointerup', 1, at(attack.center));
    expect(manager.sample(1).attack).toBe(true);
    expect(manager.sample(2).attack).toBe(true);
    manager.consume();
    expect(manager.sample(3).attack).toBe(false);

    const guard = actions.find(button => button.action === 'guard')!;
    target.emit('pointerdown', 2, at(guard.center));
    manager.consume();
    expect(manager.sample(4).guard).toBe(true);
    target.emit('pointercancel', 2, at(guard.center));
    expect(manager.sample(5).guard).toBe(false);
    expect(target.captures.size).toBe(0);
    manager.destroy();
    expect(target.count()).toBe(0);
    expect(manager.isAttached()).toBe(false);
    manager.destroy();
    expect(target.emit('pointerdown', 3, at(attack.center)).defaultPrevented).toBe(false);
  });

  it('sample 返回防御性副本，外部修改不会污染固定步当前帧', () => {
    const { target, manager } = setup();
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    const sampled = manager.sample(9);
    sampled.move.x = -1;
    expect(manager.getCurrentFrame()).toMatchObject({ move: { x: 1, y: 0 }, timestamp: 9 });
    manager.destroy();
  });

  it('可直接接入 GameEngine，多固定步只触发一次攻击且回放格式不变', () => {
    const { target, manager } = setup();
    const engine = new GameEngine(testLevel(), 42);
    engine.setInputManager(manager);
    const attack = actions.find(button => button.action === 'attack')!;
    engine.startReplayRecording();
    target.emit('pointerdown', 1, at(attack.center));
    engine.update(PHYSICS_DT * 4);
    target.emit('pointerup', 1, at(attack.center));
    engine.update(PHYSICS_DT);
    const replay = engine.stopRecording();
    const data = payloadOf(replay);

    expect(engine.state.entities[0]!.anim.currentClip).toBe('attack');
    expect(data.inputs).toHaveLength(5);
    expect(data.inputs[0]!.attack).toBe(true);
    expect(data.inputs.slice(1).every(frame => !frame.attack)).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/pointerId|activePointers|pointerType/);

    const restored = new GameEngine(testLevel(), 42);
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
    manager.destroy();
  });
});
