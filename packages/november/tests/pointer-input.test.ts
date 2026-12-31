import { describe, expect, it } from 'vitest';
import { GameEngine, NOVEMBER_POINTER_ACTIONS, PHYSICS_DT, PointerInputManager, createPointerInputManager } from '../index';
import type { LevelConfig, PointerEventLike } from '../index';
import { payloadOf } from './envelope-helpers.js';

/**
 * W-132：仓内 tsconfig 的 lib 不含 DOM（工单边界：不引 jsdom、不用 as any）。
 * @types/node 把 Event / EventTarget 提到了全局，但没把 EventListener / AddEventListenerOptions
 * 提到全局 —— 故这两个名字在测试文件内自备最小局部类型，形状与 DOM 等价。
 */
type TestEventListener = (event: Event) => void;
interface TestAddEventListenerOptions {
  capture?: boolean;
  once?: boolean;
  passive?: boolean;
  signal?: AbortSignal;
}

class PointerTarget extends EventTarget {
  readonly listeners = new Map<string, Set<TestEventListener>>();
  readonly captures = new Set<number>();
  readonly released: number[] = [];

  override addEventListener(type: string, listener: TestEventListener, options?: TestAddEventListenerOptions): void {
    const listeners = this.listeners.get(type) ?? new Set<TestEventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
    super.addEventListener(type, listener, options);
  }

  override removeEventListener(type: string, listener: TestEventListener): void {
    this.listeners.get(type)?.delete(listener);
    super.removeEventListener(type, listener);
  }

  setPointerCapture(pointerId: number): void { this.captures.add(pointerId); }
  hasPointerCapture(pointerId: number): boolean { return this.captures.has(pointerId); }
  releasePointerCapture(pointerId: number): void {
    this.captures.delete(pointerId);
    this.released.push(pointerId);
  }

  emit(type: string, pointerId: number, patch: Partial<PointerEventLike> = {}): Event & PointerEventLike {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      pointerId,
      pointerType: 'touch',
      clientX: 0,
      clientY: 0,
      button: 0,
      ...patch,
    }) as Event & PointerEventLike;
    this.dispatchEvent(event);
    return event;
  }

  count(): number { return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0); }
}

function at(center: { x: number; y: number }): Partial<PointerEventLike> {
  return { clientX: center.x, clientY: center.y };
}

const actions = NOVEMBER_POINTER_ACTIONS.map((action, index) => ({
  action,
  center: { x: 150 + (index % 4) * 100, y: 50 + Math.floor(index / 4) * 60 },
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

function makeLevel(): LevelConfig {
  return {
    id: 'pointer-input',
    name: 'Pointer Input',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 496 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 1200, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-pointer',
  };
}

describe('November PointerInputManager', () => {
  it('从公共入口映射全部动作，并在固定步消费边沿与累计 heldFrames', () => {
    const { target, manager } = setup();
    expect(manager).toBeInstanceOf(PointerInputManager);
    actions.forEach((button, index) => target.emit('pointerdown', index + 1, at(button.center)));

    const pressed = manager.sample();
    for (const action of NOVEMBER_POINTER_ACTIONS) {
      expect(pressed.buttons[action]).toMatchObject({ pressed: true, released: false, held: true, heldFrames: 0 });
    }
    manager.consume();
    for (const action of NOVEMBER_POINTER_ACTIONS) {
      expect(manager.getCurrentFrame().buttons[action]).toMatchObject({ pressed: false, held: true, heldFrames: 1 });
    }
    manager.consume();
    expect(manager.getCurrentFrame().buttons.guard.heldFrames).toBe(2);

    actions.forEach((button, index) => target.emit('pointerup', index + 1, at(button.center)));
    const released = manager.sample();
    for (const action of NOVEMBER_POINTER_ACTIONS) {
      expect(released.buttons[action]).toMatchObject({ pressed: false, released: true, held: false, heldFrames: 0 });
    }
    manager.destroy();
  });

  it('模拟摇杆同时输出 stick/rawStick 与数字方向边沿', () => {
    const { target, manager } = setup();
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    expect(manager.sample()).toMatchObject({
      stick: { x: 1, y: 0 },
      rawStick: { x: 1, y: 0 },
      buttons: { right: { pressed: true, held: true }, left: { held: false } },
    });
    manager.consume();

    target.emit('pointermove', 1, { clientX: 50, clientY: 90 });
    expect(manager.sample().buttons).toMatchObject({
      right: { pressed: false, released: true, held: false },
      down: { pressed: true, held: true },
    });
    manager.consume();
    target.emit('pointermove', 1, { clientX: 50, clientY: 10 });
    expect(manager.sample().buttons).toMatchObject({
      down: { released: true, held: false },
      up: { pressed: true, held: true },
    });
    target.emit('pointerup', 1, { clientX: 50, clientY: 10 });
    expect(manager.sample()).toMatchObject({ stick: { x: 0, y: 0 }, buttons: { up: { released: true, held: false } } });
    manager.destroy();
  });

  it('轻点边沿锁存到消费，cancel/destroy 清理捕获和监听', () => {
    const { target, manager } = setup();
    const jump = actions.find(button => button.action === 'jump')!;
    const down = target.emit('pointerdown', 7, at(jump.center));
    target.emit('pointerup', 7, at(jump.center));
    expect(down.defaultPrevented).toBe(true);
    expect(manager.sample().buttons.jump).toMatchObject({ pressed: true, released: true, held: false });
    expect(manager.sample().buttons.jump.pressed).toBe(true);
    manager.consume();
    expect(manager.getCurrentFrame().buttons.jump.pressed).toBe(false);

    const guard = actions.find(button => button.action === 'guard')!;
    target.emit('pointerdown', 8, at(guard.center));
    manager.consume();
    target.emit('pointercancel', 8, at(guard.center));
    expect(manager.sample().buttons.guard).toMatchObject({ pressed: false, released: true, held: false });
    expect(target.captures.size).toBe(0);
    manager.destroy();
    expect(target.count()).toBe(0);
    expect(manager.isAttached()).toBe(false);
    manager.destroy();
    const afterDestroy = target.emit('pointerdown', 9, at(jump.center));
    expect(afterDestroy.defaultPrevented).toBe(false);
  });

  it('可直接接入 GameEngine，回放只含既有 InputFrame 且校验一致', () => {
    const { target, manager } = setup();
    const engine = new GameEngine({ level: makeLevel(), seed: 42 });
    engine.setInputManager(manager);
    engine.state.entities.get('player')!.physics.grounded = true;
    const jump = actions.find(button => button.action === 'jump')!;
    engine.startReplayRecording();
    target.emit('pointerdown', 1, at(jump.center));
    engine.update(PHYSICS_DT * 6);
    target.emit('pointerup', 1, at(jump.center));
    engine.update(PHYSICS_DT);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);

    expect(engine.state.entities.get('player')!.physics.vel.y).toBeLessThan(0);
    expect(replay.inputs).toHaveLength(7);
    expect(replay.inputs[0]!.buttons.jump.pressed).toBe(true);
    expect(replay.inputs.slice(1).every(frame => !frame.buttons.jump.pressed)).toBe(true);
    expect(JSON.stringify(replay)).not.toMatch(/pointerId|activePointers|pointerType/);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(envelope);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
    manager.destroy();
  });
});
