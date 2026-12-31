import { afterEach, describe, expect, it } from 'vitest';
import {
  accumulatePointerLook, consumeButtonEdges, createButtonState, createGamepadState,
  DEFAULT_BINDINGS, gamepadDown, gamepadUp, InputManager, keyboardDown, keyboardUp,
  mergeInputs, sampleGamepadInput, sampleInput,
} from '../../src/input/index.js';
import { emptyInput, type InputFrame, type MinimalCanvas, type MinimalDocument, type MinimalGamepad, type MinimalWindow } from '../../src/types.js';

/**
 * W-120：仓内 tsconfig 的 lib 不含 DOM（工单验收 2），Node 的 @types 也没把
 * DOM 的 EventListener 提到全局 —— 测试自备最小事件/监听器形状，语义与 DOM 等价。
 */
interface TestEvent {
  code: string;
  movementX: number;
  movementY: number;
  preventDefault(): void;
}
type TestEventListener = (event: TestEvent) => void;

function pad(buttons: boolean[] = [], axes: number[] = []): MinimalGamepad {
  const values = new Array<number>(4).fill(0);
  axes.forEach((value, index) => { values[index] = value; });
  return {
    axes: values,
    buttons: buttons.map(pressed => ({ pressed })),
  };
}

function listenerSpy() {
  const listeners = new Map<string, Set<TestEventListener>>();
  return {
    listeners,
    addEventListener: (type: string, listener: TestEventListener): void => {
      const set = listeners.get(type) ?? new Set<TestEventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: TestEventListener): void => {
      listeners.get(type)?.delete(listener);
    },
    count: (): number => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

function dispatch(target: ReturnType<typeof listenerSpy>, type: string, patch: Record<string, unknown> = {}): void {
  const event = { code: '', movementX: 0, movementY: 0, preventDefault: () => {}, ...patch } as unknown as TestEvent;
  for (const listener of target.listeners.get(type) ?? []) listener(event);
}

afterEach(() => {
  delete (globalThis as { document?: MinimalDocument }).document;
  delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
});

describe('January input', () => {
  it('latches one action edge across repeats and consumes it separately from held state', () => {
    const state = createButtonState();
    keyboardDown(state, 'Space');
    keyboardDown(state, 'Space');
    keyboardDown(state, 'Space');
    expect(sampleInput(state).jump).toBe(true);
    expect(state.edges.has('Space')).toBe(true);
    consumeButtonEdges(state);
    const held = sampleInput(state);
    expect(held.jump).toBe(false);
    expect(held.guard).toBe(false);
    keyboardUp(state, 'Space');
    keyboardDown(state, 'Space');
    expect(sampleInput(state).jump).toBe(true);
  });

  it('samples held movement with remapping and normalizes diagonals', () => {
    const state = createButtonState();
    const bindings = { ...DEFAULT_BINDINGS, right: ['KeyD'], left: ['KeyA'], up: ['KeyW'], down: ['KeyS'] };
    keyboardDown(state, 'KeyW');
    keyboardDown(state, 'KeyD');
    expect(sampleInput(state, null, bindings).move.x).toBeCloseTo(Math.SQRT1_2);
    expect(sampleInput(state, null, bindings).move.y).toBeCloseTo(Math.SQRT1_2);
    keyboardDown(state, 'KeyA');
    expect(sampleInput(state, null, bindings).move).toEqual({ x: 0, y: 1 });
    keyboardUp(state, 'KeyW');
    keyboardUp(state, 'KeyD');
    keyboardUp(state, 'KeyA');
    keyboardDown(state, 'KeyS');
    expect(sampleInput(state, null, bindings).move).toEqual({ x: 0, y: -1 });
    keyboardDown(state, 'KeyA');
    expect(sampleInput(state, null, bindings).move.x).toBeCloseTo(-Math.SQRT1_2);
    expect(sampleInput(state, null, bindings).move.y).toBeCloseTo(-Math.SQRT1_2);
    keyboardUp(state, 'KeyS');
    keyboardUp(state, 'KeyA');
    expect(sampleInput(state, null, bindings).move).toEqual({ x: 0, y: 0 });
  });

  it('converts gamepad screen-down Y into engine-positive forward movement', () => {
    const state = createGamepadState();
    expect(sampleGamepadInput(state, [], [0, 1]).move).toEqual({ x: 0, y: -1 });
    expect(sampleGamepadInput(state, [], [0, -1]).move).toEqual({ x: 0, y: 1 });
    const diagonal = sampleGamepadInput(state, [], [1, 1]).move;
    expect(diagonal.x).toBeCloseTo(Math.SQRT1_2);
    expect(diagonal.y).toBeCloseTo(-Math.SQRT1_2);
  });

  it('keeps guard held while other gamepad action edges are consumed once', () => {
    const state = createGamepadState();
    gamepadDown(state, 0);
    gamepadDown(state, 0);
    gamepadDown(state, 6);
    const buttons = Array.from({ length: 7 }, (_, index) => ({ pressed: index === 0 || index === 6 }));
    const first = sampleGamepadInput(state, buttons, [], undefined, 12);
    expect(first.jump).toBe(true);
    expect(first.guard).toBe(true);
    consumeButtonEdges(state);
    const held = sampleGamepadInput(state, buttons, [], undefined, 13);
    expect(held.jump).toBe(false);
    expect(held.guard).toBe(true);
    gamepadUp(state, 0);
    gamepadDown(state, 0);
    expect(sampleGamepadInput(state, buttons, []).jump).toBe(true);
  });

  it('samples and merges reload as a one-step keyboard or gamepad edge', () => {
    const keyboard = createButtonState();
    keyboardDown(keyboard, 'KeyR');
    keyboardDown(keyboard, 'KeyR');
    expect(sampleInput(keyboard).reload).toBe(true);
    consumeButtonEdges(keyboard);
    expect(sampleInput(keyboard).reload).toBe(false);
    const gamepad = createGamepadState();
    gamepadDown(gamepad, 1);
    const buttons = Array.from({ length: 2 }, (_, index) => ({ pressed: index === 1 }));
    expect(sampleGamepadInput(gamepad, buttons, []).reload).toBe(true);
    consumeButtonEdges(gamepad);
    expect(sampleGamepadInput(gamepad, buttons, []).reload).toBe(false);
    expect(mergeInputs({ ...emptyInput(), reload: true }, emptyInput()).reload).toBe(true);
    expect(DEFAULT_BINDINGS.reload).toEqual(['KeyR']);
  });

  it('merges keyboard and standard gamepad movement without exceeding unit length', () => {
    const keyboard = { ...emptyInput(), move: { x: 1, y: 1 }, attack: true };
    const gamepad = { ...emptyInput(), move: { x: -0.5, y: 0.5 }, look: { x: 0.8, y: -0.4 }, jump: true };
    const merged = mergeInputs(keyboard, gamepad, 99);
    expect(Math.hypot(merged.move.x, merged.move.y)).toBeCloseTo(1);
    expect(merged.look).toEqual({ x: 0.8, y: -0.4 });
    expect(merged.attack && merged.jump).toBe(true);
    expect(merged.timestamp).toBe(99);
  });

  it('accumulates pointer look only while locked and consumes it once', () => {
    expect(accumulatePointerLook({ x: 1, y: 2 }, 3, -1, false)).toEqual({ x: 1, y: 2 });
    expect(accumulatePointerLook({ x: 1, y: 2 }, 3, -1, true)).toEqual({ x: 4, y: 1 });
    const target = listenerSpy();
    const manager = new InputManager({ gamepadProvider: () => [] });
    manager.attach(target as unknown as MinimalWindow);
    dispatch(target, 'mousemove', { movementX: 5, movementY: 7 });
    expect(manager.poll(10).look).toEqual({ x: 0, y: 0 });
    (globalThis as { document?: MinimalDocument }).document = { pointerLockElement: {} };
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = class {};
    dispatch(target, 'mousemove', { movementX: 5, movementY: 7 });
    dispatch(target, 'mousemove', { movementX: -2, movementY: 1 });
    expect(manager.poll(11).look).toEqual({ x: 3, y: 8 });
    expect(manager.poll(12).look).toEqual({ x: 0, y: 0 });
    manager.destroy();
  });

  it('delivers Pointer Lock movement through the configured canvas at base sensitivity', () => {
    const target = listenerSpy();
    const canvas = {};
    const manager = new InputManager({ target: target as unknown as MinimalWindow, canvas: canvas as unknown as MinimalCanvas, gamepadProvider: () => [] });
    (globalThis as { document?: MinimalDocument }).document = { pointerLockElement: canvas };
    dispatch(target, 'mousemove', { movementX: 100, movementY: -40 });
    expect(manager.poll(1).look).toEqual({ x: 100, y: -40 });
    manager.destroy();
  });

  it('applies 2x Pointer Lock sensitivity before consuming the movement once', () => {
    const target = listenerSpy();
    const canvas = {};
    const manager = new InputManager({ target: target as unknown as MinimalWindow, canvas: canvas as unknown as MinimalCanvas, gamepadProvider: () => [] });
    (globalThis as { document?: MinimalDocument }).document = { pointerLockElement: canvas };
    manager.setPointerSensitivity(2);
    dispatch(target, 'mousemove', { movementX: 100, movementY: -40 });
    expect(manager.poll(1).look).toEqual({ x: 200, y: -80 });
    expect(manager.poll(2).look).toEqual({ x: 0, y: 0 });
    manager.destroy();
  });

  it('preserves raw pointer deltas when merging another input source', () => {
    const pointer = { ...emptyInput(), look: { x: 125, y: -40 } };
    expect(mergeInputs(pointer, emptyInput(), 7).look).toEqual({ x: 125, y: -40 });
  });

  it('scales only Pointer Lock look and applies sensitivity changes immediately', () => {
    const target = listenerSpy();
    const manager = new InputManager({ gamepadProvider: () => [pad([], [0, 0, 0.4, -0.2])], pointerSensitivity: 1.5 });
    manager.attach(target as unknown as MinimalWindow);
    expect(manager.poll(1).look).toEqual({ x: 0.4, y: -0.2 });
    (globalThis as { document?: MinimalDocument }).document = { pointerLockElement: {} };
    dispatch(target, 'mousemove', { movementX: 4, movementY: 2 });
    expect(manager.poll(2).look).toEqual({ x: 6.4, y: 2.8 });
    manager.setPointerSensitivity(2);
    dispatch(target, 'mousemove', { movementX: 3, movementY: -1 });
    expect(manager.poll(3).look).toEqual({ x: 6.4, y: -2.2 });
    manager.destroy();
  });

  it('installs no listeners until attach, remaps actions, and removes exactly its listeners', () => {
    const target = listenerSpy();
    const manager = new InputManager({ gamepadProvider: () => [] });
    expect(manager.isAttached()).toBe(false);
    expect(target.count()).toBe(0);
    manager.attach(target as unknown as MinimalWindow);
    expect(target.count()).toBe(4);
    manager.setBinding('jump', 'KeyQ');
    dispatch(target, 'keydown', { code: 'KeyQ' });
    dispatch(target, 'keydown', { code: 'KeyQ' });
    expect(manager.poll(1).jump).toBe(true);
    expect(manager.poll(2).jump).toBe(false);
    dispatch(target, 'keyup', { code: 'KeyQ' });
    manager.destroy();
    expect(target.count()).toBe(0);
    expect(manager.isAttached()).toBe(false);
    manager.destroy();
    expect(target.count()).toBe(0);
  });

  it('injects defensive copies and consumes both injected and sampled frames on poll', () => {
    const target = listenerSpy();
    const manager = new InputManager({ gamepadProvider: () => [] });
    manager.attach(target as unknown as MinimalWindow);
    const injected: InputFrame = { ...emptyInput(), move: { x: 0.5, y: -0.5 }, look: { x: 2, y: 3 }, jump: true, dash: true, timestamp: 99 };
    manager.inject(injected);
    injected.move.x = 1;
    const polled = manager.poll(7);
    expect(polled).toMatchObject({ move: { x: 0.5, y: -0.5 }, look: { x: 2, y: 3 }, jump: true, dash: true, timestamp: 7 });
    polled.move.x = -1;
    expect(manager.getCurrentFrame().move.x).toBe(0.5);
    expect(manager.poll(8).move.x).toBe(0.5);
    manager.clearInjected();
    expect(manager.poll(9)).toEqual({ ...emptyInput(), timestamp: 9 });
    manager.destroy();
  });

  it('uses the selected gamepad and only raises an edge on a new press', () => {
    const provider = () => [pad([true, false, true], [0.8, -0.5, 0.6, 0.2]), pad([true])];
    const manager = new InputManager({ gamepadProvider: provider, gamepadIndex: 0 });
    const first = manager.poll(1);
    expect(first.jump).toBe(true);
    expect(first.attack).toBe(true);
    expect(first.move).toEqual({ x: 0.8, y: 0.5 });
    expect(first.look).toEqual({ x: 0.6, y: 0.2 });
    expect(manager.poll(2).jump).toBe(false);
    manager.setGamepadIndex(1);
    expect(manager.poll(3).jump).toBe(true);
    expect(manager.poll(4).jump).toBe(false);
    expect(manager.poll(5).special).toBe(false);
  });
});
