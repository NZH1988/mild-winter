import { describe, expect, it, vi } from 'vitest';
import {
  PointerInputController,
  type PointerControlLayout,
  type PointerEventBase,
  type PointerEventLike,
  type PointerEventListener,
  type PointerEventTarget,
} from '../../src/pointer-input/index';

class FakePointerTarget implements PointerEventTarget {
  readonly listeners = new Map<string, Set<PointerEventListener>>();
  readonly options = new Map<string, { passive?: boolean }>();
  readonly captures = new Set<number>();
  readonly released: number[] = [];

  addEventListener(type: string, listener: PointerEventListener, options?: { passive?: boolean }): void {
    const listeners = this.listeners.get(type) ?? new Set<PointerEventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
    if (options) this.options.set(type, options);
  }

  removeEventListener(type: string, listener: PointerEventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  setPointerCapture(pointerId: number): void { this.captures.add(pointerId); }
  hasPointerCapture(pointerId: number): boolean { return this.captures.has(pointerId); }
  releasePointerCapture(pointerId: number): void {
    this.captures.delete(pointerId);
    this.released.push(pointerId);
  }

  emit(type: string, pointerId: number, patch: Partial<PointerEventLike> = {}) {
    const event = {
      type, pointerId, pointerType: 'touch', clientX: 0, clientY: 0, button: 0,
      preventDefault: vi.fn(), ...patch,
    };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event as unknown as PointerEventBase);
    return event;
  }

  count(): number { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}

function layout(): PointerControlLayout<'attack' | 'jump'> {
  return {
    movement: { center: { x: 50, y: 50 }, radius: 40, deadzone: 5 },
    look: { center: { x: 250, y: 50 }, radius: 40, deadzone: 5 },
    actions: [
      { action: 'attack', center: { x: 150, y: 50 }, radius: 20 },
      { action: 'jump', center: { x: 150, y: 110 }, radius: 20 },
    ],
  };
}

function setup() {
  const target = new FakePointerTarget();
  const controller = new PointerInputController({ target, layout: layout() });
  return { target, controller };
}

describe('PointerInputController', () => {
  it.each(['mouse', 'pen', 'touch'])('%s 与其它指针类型走同一控件管线', pointerType => {
    const { target, controller } = setup();
    target.emit('pointerdown', 7, { pointerType, clientX: 150, clientY: 50 });
    expect(controller.sample().pressed.has('attack')).toBe(true);
    expect(target.captures.has(7)).toBe(true);
    controller.destroy();
  });

  it('多指针分别控制移动与多个动作，同动作只在最后一个指针释放时释放', () => {
    const { target, controller } = setup();
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointerdown', 2, { clientX: 150, clientY: 50 });
    target.emit('pointerdown', 3, { clientX: 150, clientY: 50 });
    target.emit('pointerdown', 4, { clientX: 150, clientY: 110 });
    expect(controller.sample()).toMatchObject({ activePointers: 4, move: { x: 0, y: 0 } });
    expect(controller.getCurrentFrame().pressed).toEqual(new Set(['attack', 'jump']));

    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    expect(controller.sample().move).toEqual({ x: 1, y: 0 });
    controller.consume();
    expect(controller.getCurrentFrame().pressed.size).toBe(0);
    expect(controller.getCurrentFrame().held).toEqual(new Set(['attack', 'jump']));

    target.emit('pointerup', 2, { clientX: 150, clientY: 50 });
    expect(controller.sample().held.has('attack')).toBe(true);
    expect(controller.sample().released.has('attack')).toBe(false);
    target.emit('pointerup', 3, { clientX: 150, clientY: 50 });
    expect(controller.sample().released.has('attack')).toBe(true);
    expect(controller.sample().held.has('attack')).toBe(false);

    target.emit('pointerup', 4, { clientX: 150, clientY: 110 });
    target.emit('pointerup', 1, { clientX: 90, clientY: 50 });
    expect(controller.sample()).toMatchObject({ activePointers: 0, move: { x: 0, y: 0 } });
    expect(target.captures.size).toBe(0);
    controller.destroy();
  });

  it('按下后立即抬起仍保留一次边沿，consume 后重复采样不会再次触发', () => {
    const { target, controller } = setup();
    target.emit('pointerdown', 10, { clientX: 150, clientY: 50 });
    target.emit('pointerup', 10, { clientX: 150, clientY: 50 });
    expect(controller.sample()).toMatchObject({ pressed: new Set(['attack']), released: new Set(['attack']), held: new Set() });
    expect(controller.sample().pressed.has('attack')).toBe(true);
    controller.consume();
    expect(controller.sample().pressed.size).toBe(0);
    expect(controller.sample().released.size).toBe(0);

    target.emit('pointerdown', 11, { clientX: 150, clientY: 50 });
    controller.consume();
    expect(controller.sample().held.has('attack')).toBe(true);
    expect(controller.sample().pressed.has('attack')).toBe(false);
    target.emit('pointerup', 11, { clientX: 150, clientY: 50 });
    expect(controller.sample().released.has('attack')).toBe(true);
    target.emit('pointerdown', 12, { clientX: 150, clientY: 50 });
    expect(controller.sample()).toMatchObject({
      pressed: new Set(['attack']), released: new Set(), held: new Set(['attack']),
    });
    controller.destroy();
  });

  it('pointercancel 与 lostpointercapture 清理角色、捕获和未消费按下边沿', () => {
    const { target, controller } = setup();
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointerdown', 2, { clientX: 150, clientY: 50 });
    controller.consume();
    target.emit('pointercancel', 1, { clientX: 50, clientY: 50 });
    expect(controller.sample()).toMatchObject({ activePointers: 1, move: { x: 0, y: 0 } });
    expect(target.captures).toEqual(new Set([2]));

    target.emit('lostpointercapture', 2, { clientX: 150, clientY: 50 });
    expect(controller.sample().released.has('attack')).toBe(true);
    expect(controller.sample().held.size).toBe(0);
    expect(controller.sample().activePointers).toBe(0);

    target.emit('pointerdown', 3, { clientX: 150, clientY: 50 });
    target.emit('pointercancel', 3, { clientX: 150, clientY: 50 });
    expect(controller.sample().pressed.size).toBe(0);
    expect(controller.sample().held.size).toBe(0);
    controller.destroy();
  });

  it('监听使用 passive:false、preventDefault，destroy 幂等并释放全部捕获', () => {
    const { target, controller } = setup();
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      expect(target.options.get(type)).toEqual({ passive: false });
    }
    const down = target.emit('pointerdown', 1, { clientX: 150, clientY: 50 });
    expect(down.preventDefault).toHaveBeenCalledOnce();
    expect(target.captures).toEqual(new Set([1]));
    controller.destroy();
    expect(controller.isAttached()).toBe(false);
    expect(target.count()).toBe(0);
    expect(target.captures.size).toBe(0);
    expect(target.released).toEqual([1]);
    expect(controller.sample()).toMatchObject({ activePointers: 0, pressed: new Set(), held: new Set() });
    controller.destroy();
    const afterDestroy = target.emit('pointerdown', 2, { clientX: 150, clientY: 50 });
    expect(afterDestroy.preventDefault).not.toHaveBeenCalled();
  });

  it('摇杆应用死区、半径归一化和可选 look 采样', () => {
    const { target, controller } = setup();
    target.emit('pointerdown', 1, { clientX: 52, clientY: 50 });
    expect(controller.sample().move).toEqual({ x: 0, y: 0 });
    target.emit('pointermove', 1, { clientX: 80, clientY: 80 });
    target.emit('pointerdown', 2, { clientX: 290, clientY: 50 });
    const sampled = controller.sample();
    expect(sampled.move.x).toBeCloseTo(Math.SQRT1_2);
    expect(sampled.move.y).toBeCloseTo(Math.SQRT1_2);
    expect(sampled.look).toEqual({ x: 1, y: 0 });
    target.emit('pointerup', 2, { clientX: 290, clientY: 50 });
    expect(controller.sample().look).toEqual({ x: 0, y: 0 });
    controller.destroy();
  });
});
