import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYMAP, InputManager, emptyInput, mergeInputs } from '../../src/input';
import type { InputFrame, MinimalGamepad, MinimalKeyboardEvent, MinimalWindow } from '../../src/types';

/** 假 window：引擎只当事件目标用（MinimalWindow），测试还要能派发，所以并上一个 dispatchEvent。 */
type FakeWindow = MinimalWindow & { dispatchEvent(event: unknown): void };

function key(code: string, type = 'keydown'): MinimalKeyboardEvent {
  return Object.assign(new Event(type, { cancelable: true }), { code }) as unknown as MinimalKeyboardEvent;
}

describe('输入边沿与合并', () => {
  it('空输入与斜向合并保持单位长度', () => {
    expect(emptyInput()).toEqual({ move: { x: 0, y: 0 }, jump: false, attack: false, special: false, dash: false, guard: false, reload: false, interact: false, timestamp: 0 });
    const merged = mergeInputs({ ...emptyInput(), move: { x: 1, y: 1 }, jump: true }, { ...emptyInput(), dash: true });
    expect(Math.hypot(merged.move.x, merged.move.y)).toBeCloseTo(1);
    expect(merged.jump).toBe(true); expect(merged.dash).toBe(true);
  });

  it('合并动作输入时保留宿主扩展字段', () => {
    const merged = mergeInputs(
      { ...emptyInput(), moveTarget: { x: 120, y: 80 }, aimActive: true } as InputFrame & { moveTarget: { x: number; y: number }; aimActive: boolean },
      { ...emptyInput(), attack: true },
    );
    expect(merged).toMatchObject({ attack: true, moveTarget: { x: 120, y: 80 }, aimActive: true });
  });

  it('同帧按下再抬起仍保留一次动作边沿', () => {
    const target = new EventTarget() as unknown as FakeWindow;
    const manager = new InputManager({ target });
    manager.attach();
    target.dispatchEvent(key('Space'));
    target.dispatchEvent(key('Space', 'keyup'));
    expect(manager.isKeyDown('Space')).toBe(false);
    expect(manager.isKeyPressed('Space')).toBe(true);
    expect(manager.sample(1).jump).toBe(true);
    expect(manager.sample(2).jump).toBe(true);
    manager.consume();
    expect(manager.isKeyPressed('Space')).toBe(false);
    expect(manager.sample(3).jump).toBe(false);
    manager.detach();
  });

  it('实例隔离、键盘手柄合并与失焦清理', () => {
    const pad = { axes: [1, 0], buttons: Array.from({ length: 4 }, () => ({ pressed: false })) };
    const targetA = new EventTarget() as unknown as FakeWindow;
    const a = new InputManager({ target: targetA, gamepadProvider: () => [pad as unknown as MinimalGamepad] });
    const b = new InputManager({ target: new EventTarget() as unknown as FakeWindow });
    a.attach(); b.attach();
    targetA.dispatchEvent(key('KeyW'));
    pad.buttons[0] = { pressed: true };
    const sampled = a.sample(3);
    expect(sampled.move.x).toBeCloseTo(Math.SQRT1_2);
    expect(sampled.move.y).toBeCloseTo(-Math.SQRT1_2);
    expect(sampled.jump).toBe(true);
    expect(b.sample(3).move).toEqual({ x: 0, y: 0 });
    targetA.dispatchEvent(new Event('blur'));
    expect(a.getCurrentFrame()).toEqual(emptyInput());
    a.detach(); b.detach();
  });

  it('手柄按住的动作边沿不会因固定步消费而重复', () => {
    const pad = { axes: [0, 0], buttons: Array.from({ length: 5 }, () => ({ pressed: false })) };
    const manager = new InputManager({ gamepadProvider: () => [pad as unknown as MinimalGamepad] });
    pad.buttons[2] = { pressed: true };
    pad.buttons[4] = { pressed: true };
    expect(manager.sample(1).attack).toBe(true);
    expect(manager.sample(2).attack).toBe(true);
    manager.consume();
    expect(manager.sample(3)).toMatchObject({ attack: false, guard: true });
    pad.buttons[2] = { pressed: false };
    manager.sample(4);
    pad.buttons[2] = { pressed: true };
    expect(manager.sample(5).attack).toBe(true);
  });

  it('断开手柄会清掉尚未消费的攻击边沿', () => {
    const pad = { axes: [0, 0], buttons: Array.from({ length: 6 }, () => ({ pressed: false })) };
    let connected = true;
    const manager = new InputManager({ gamepadProvider: () => connected ? [pad as unknown as MinimalGamepad] : [] });
    pad.buttons[2] = { pressed: true };
    expect(manager.sample(1).attack).toBe(true);
    connected = false;
    expect(manager.sample(2).attack).toBe(false);
    pad.buttons[2] = { pressed: false };
    connected = true;
    expect(manager.sample(3).attack).toBe(false);
  });

  it('键位可重映射且保留默认映射', () => {
    const target = new EventTarget() as unknown as FakeWindow;
    const manager = new InputManager({ target });
    manager.setKeymap({ jump: ['Enter'] });
    expect(DEFAULT_KEYMAP.jump).toContain('Space');
    manager.attach();
    target.dispatchEvent(key('Enter'));
    expect(manager.sample(1).jump).toBe(true);
    manager.detach();
  });

  it('键盘 R 与手柄按钮 5 走同一换弹边沿', () => {
    const target = new EventTarget() as unknown as FakeWindow;
    const manager = new InputManager({ target });
    manager.attach();
    target.dispatchEvent(key('KeyR'));
    expect(manager.sample(1).reload).toBe(true);
    manager.consume();
    expect(manager.sample(2).reload).toBe(false);
    manager.detach();

    const pad = { axes: [0, 0], buttons: Array.from({ length: 6 }, () => ({ pressed: false })) };
    const gamepad = new InputManager({ gamepadProvider: () => [pad as unknown as MinimalGamepad] });
    pad.buttons[5] = { pressed: true };
    expect(gamepad.sample(3).reload).toBe(true);
    gamepad.consume();
    expect(gamepad.sample(4).reload).toBe(false);
  });
});
