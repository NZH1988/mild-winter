import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  GameEngine,
  PHYSICS_DT,
  PointerInputManager,
  createArenaLevel,
  createPointerInputManager,
  emptyInput,
  type PointerEventLike,
} from '../../src/index.js';
import { checksum } from '../../src/prng.js';
import { payloadOf } from '../envelope-helpers.js';

/**
 * W-120：仓内 tsconfig 的 lib 不含 DOM（工单验收 2）。@types/node 把 Event / EventTarget
 * 提到了全局，但没把 EventListener / AddEventListenerOptions 提到全局 ——
 * 故这两个名字在测试文件内自备最小局部类型，形状与 DOM 等价。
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
  releasePointerCapture(pointerId: number): void { this.captures.delete(pointerId); }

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
    look: { center: { x: 450, y: 50 }, radius: 40, deadzone: 5 },
    actions,
  });
  return { target, manager };
}

function createEngine() {
  return new GameEngine(createArenaLevel({
    spawnPoints: [{ id: 'player', pos: { x: 0, y: 0.01, z: 0 }, type: 'player' }],
  }), { seed: 42, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

describe('January PointerInputManager', () => {
  it('从公共入口映射移动、look 与六个动作，poll 消费一次动作边沿', () => {
    const { target, manager } = setup();
    expect(manager).toBeInstanceOf(PointerInputManager);
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    target.emit('pointerdown', 2, { clientX: 450, clientY: 10 });
    actions.forEach((button, index) => target.emit('pointerdown', index + 3, at(button.center)));

    const polled = manager.poll(123);
    expect(polled).toMatchObject({ move: { x: 1, y: 0 }, look: { x: 0, y: -1 }, timestamp: 123 });
    for (const action of ACTION_NAMES) expect(polled[action]).toBe(true);
    const held = manager.poll(124);
    expect(held.move).toEqual({ x: 1, y: 0 });
    for (const action of ACTION_NAMES) expect(held[action]).toBe(action === 'guard');
    target.emit('pointermove', 1, { clientX: 50, clientY: 10 });
    expect(manager.poll(125).move).toEqual({ x: 0, y: 1 });
    target.emit('pointermove', 1, { clientX: 50, clientY: 90 });
    expect(manager.poll(126).move).toEqual({ x: 0, y: -1 });

    actions.forEach((button, index) => target.emit('pointerup', index + 3, at(button.center)));
    target.emit('pointerup', 1, { clientX: 90, clientY: 90 });
    target.emit('pointerup', 2, { clientX: 450, clientY: 10 });
    expect(manager.poll(127)).toMatchObject({ move: { x: 0, y: 0 }, look: { x: 0, y: 0 }, guard: false });
    manager.destroy();
  });

  it('按下后立即抬起仍保留一次 poll 边沿，cancel/lostpointercapture 不遗留 held', () => {
    const { target, manager } = setup();
    const attack = actions.find(button => button.action === 'attack')!;
    target.emit('pointerdown', 1, at(attack.center));
    target.emit('pointerup', 1, at(attack.center));
    expect(manager.poll(1).attack).toBe(true);
    expect(manager.poll(2).attack).toBe(false);

    const guard = actions.find(button => button.action === 'guard')!;
    const special = actions.find(button => button.action === 'special')!;
    target.emit('pointerdown', 2, at(guard.center));
    target.emit('pointerdown', 3, at(special.center));
    manager.consume();
    target.emit('lostpointercapture', 3, at(special.center));
    expect(manager.sample(3)).toMatchObject({ guard: true, special: false });
    target.emit('pointercancel', 2, at(guard.center));
    expect(manager.sample(4).guard).toBe(false);
    expect(target.captures.size).toBe(0);
    manager.destroy();
    expect(target.count()).toBe(0);
    expect(manager.isAttached()).toBe(false);
    manager.destroy();
    expect(target.emit('pointerdown', 4, at(attack.center)).defaultPrevented).toBe(false);
  });

  it('指针状态不进入快照，恢复后与无控制器的引擎继续确定性模拟', () => {
    const { target, manager } = setup();
    const engine = createEngine();
    const before = checksum(engine.state);
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    target.emit('pointerdown', 2, { clientX: 450, clientY: 50 });
    target.emit('pointermove', 2, { clientX: 490, clientY: 50 });
    expect(checksum(engine.state)).toBe(before);

    const snapshot = engine.getSnapshot();
    expect(JSON.stringify(snapshot)).not.toMatch(/pointerId|activePointers|pointerType/);
    const restored = createEngine();
    restored.restoreSnapshot(snapshot);
    engine.step(emptyInput());
    restored.step(emptyInput());
    expect(checksum(restored.state)).toBe(checksum(engine.state));
    manager.destroy();
  });

  it('poll -> queueInput -> advance 保持既有回放格式并逐帧复现', () => {
    const { target, manager } = setup();
    const engine = createEngine();
    for (let frame = 0; frame < 30; frame++) engine.step(emptyInput());
    const attack = actions.find(button => button.action === 'attack')!;
    engine.startRecording();
    target.emit('pointerdown', 1, { clientX: 50, clientY: 50 });
    target.emit('pointermove', 1, { clientX: 90, clientY: 50 });
    target.emit('pointerdown', 2, at(attack.center));
    engine.queueInput(manager.poll(1));
    expect(engine.advance(PHYSICS_DT)).toBe(1);
    engine.queueInput(manager.poll(2));
    expect(engine.advance(PHYSICS_DT)).toBe(1);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = checksum(engine.state);

    expect(engine.player!.anim.currentClip).toBe('attack');
    expect(replay.inputs).toHaveLength(2);
    expect(replay.inputs[0]).toMatchObject({ move: { x: 1, y: 0 }, attack: true });
    expect(replay.inputs[1]).toMatchObject({ move: { x: 1, y: 0 }, attack: false });
    expect(JSON.stringify(replay)).not.toMatch(/pointerId|activePointers|pointerType/);
    expect(payloadOf(engine.replay(envelope)).finalChecksum).toBe(final);
    manager.destroy();
  });
});
