/**
 * W-183（E-16）· November 每实例输入改键 · 测试
 *
 * 覆盖工单验收：默认映射逐键等价（所有原键位/动作）／显式改键后新键触发·旧键不再触发·恢复默认／
 * 两实例互不污染／按下·长按·释放不退化／API 类型与文档可读。
 *
 * 真实测试：不 mock 被测类本身——用真实的 DOM 事件（keydown/keyup）驱动真实的 `InputManager`；
 * 只 stub 浏览器全局（window/navigator），与 `input-manager.test.ts` 同一路子。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputManager, KEY_MAP, createInputManager } from '../src/input/keyboard';
import type { ButtonName } from '../src/types';

const ALL_BUTTONS: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

function installInputEnvironment() {
  const listeners = new Map<string, Array<(event: any) => void>>();
  const gamepad = {
    index: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false })),
  };
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: any) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  });
  vi.stubGlobal('navigator', { getGamepads: () => [gamepad] });
  return {
    gamepad,
    emit: (type: string, event: any) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    press: (code: string) => {
      for (const listener of listeners.get('keydown') ?? []) listener({ code, preventDefault() {} });
    },
    release: (code: string) => {
      for (const listener of listeners.get('keyup') ?? []) listener({ code, preventDefault() {} });
    },
  };
}

/** 当前有边沿或持续状态的动作名（用于「只触发该动作、没误触别的」断言）。 */
function touchedButtons(manager: InputManager): ButtonName[] {
  const frame = manager.getCurrentFrame();
  return ALL_BUTTONS.filter((name) => {
    const state = frame.buttons[name];
    return state.pressed || state.held || state.released;
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('W-183 · November 每实例输入改键', () => {
  it('默认映射逐键等价：KEY_MAP 每个原键位只触发自己的动作、不误触其它动作', () => {
    for (const [code, button] of Object.entries(KEY_MAP)) {
      const environment = installInputEnvironment();
      const manager = new InputManager();

      environment.press(code);

      expect(manager.getButton(button)).toMatchObject({ pressed: true, held: true });
      expect(touchedButtons(manager)).toEqual([button]);
    }
  });

  it('无参构造与工厂的默认键位与 KEY_MAP 逐键一致（改键能力之前的老调用方行为不变）', () => {
    installInputEnvironment();
    const manager = createInputManager();

    expect(manager.getKeymap()).toEqual({ ...KEY_MAP });
  });

  it('显式改键后：新键触发新动作、原键不再触发原动作', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyK: 'heavy' }); // KeyK 默认 → attack

    environment.press('KeyK');

    expect(manager.getButton('heavy')).toMatchObject({ pressed: true, held: true });
    expect(manager.getButton('attack')).toMatchObject({ pressed: false, held: false });
    expect(touchedButtons(manager)).toEqual(['heavy']);
  });

  it('恢复默认：resetKeymap 后原键位回到默认动作', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyK: 'heavy' });
    manager.resetKeymap();

    environment.press('KeyK');

    expect(manager.getButton('attack')).toMatchObject({ pressed: true, held: true });
    expect(manager.getButton('heavy')).toMatchObject({ pressed: false, held: false });
    expect(manager.getKeymap()['KeyK']).toBe('attack');
  });

  it('每实例隔离：改 A 不改 B，也不改模块级 KEY_MAP', () => {
    const environment = installInputEnvironment();
    const a = new InputManager();
    const b = new InputManager();

    a.setKeymap({ KeyJ: 'heavy' });

    expect(KEY_MAP['KeyJ']).toBe('jump');       // 模块级默认表未被改写
    expect(b.getKeymap()['KeyJ']).toBe('jump'); // 另一实例未被污染

    environment.press('KeyJ'); // 同一 window 广播给两个实例

    expect(a.getButton('heavy')).toMatchObject({ pressed: true, held: true });
    expect(a.getButton('jump')).toMatchObject({ pressed: false, held: false });
    expect(b.getButton('jump')).toMatchObject({ pressed: true, held: true });
    expect(b.getButton('heavy')).toMatchObject({ pressed: false, held: false });
  });

  it('改键后按下/长按/释放不退化：heldFrames 累计、释放边沿保留', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyK: 'heavy' });

    environment.press('KeyK');
    manager.consume();
    expect(manager.getButton('heavy')).toMatchObject({ pressed: false, held: true, heldFrames: 1 });
    manager.consume();
    expect(manager.getButton('heavy').heldFrames).toBe(2);

    environment.release('KeyK');
    expect(manager.getButton('heavy')).toMatchObject({
      pressed: false, released: true, held: false, heldFrames: 0,
    });
  });

  it('同帧两个键映到同一动作：pressed 只置一次，释放其中一个不影响另一个的持续', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyK: 'left' }); // ArrowLeft 默认 left，KeyK 现在也是 left

    environment.press('ArrowLeft');
    environment.press('KeyK');
    manager.consume();
    expect(manager.getButton('left')).toMatchObject({ pressed: false, held: true });

    environment.release('KeyK');
    expect(manager.getButton('left')).toMatchObject({ released: false, held: true });

    environment.release('ArrowLeft');
    expect(manager.getButton('left')).toMatchObject({ released: true, held: false });
  });

  it('冲突重绑有确定策略：同一 code 后写覆盖前写，只触发最后一个动作', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyJ: 'heavy' });
    manager.setKeymap({ KeyJ: 'guard' });

    environment.press('KeyJ');

    expect(manager.getButton('guard')).toMatchObject({ pressed: true, held: true });
    expect(manager.getButton('heavy')).toMatchObject({ pressed: false, held: false });
    expect(manager.getButton('jump')).toMatchObject({ pressed: false, held: false });
    expect(touchedButtons(manager)).toEqual(['guard']);
  });

  it('非法动作名显式失败（RangeError），且整批改键不生效', () => {
    installInputEnvironment();
    const manager = new InputManager();

    expect(() => manager.setKeymap({ KeyJ: 'nope' as ButtonName })).toThrow(RangeError);
    expect(manager.getKeymap()['KeyJ']).toBe('jump');

    expect(() => manager.setKeymap({ KeyK: 'heavy', KeyJ: 'nope' as ButtonName })).toThrow(RangeError);
    expect(manager.getKeymap()['KeyK']).toBe('attack'); // 整批未生效（原子）
  });

  it('构造参数形态：new InputManager({ keymap }) 与工厂同样生效', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager({ keymap: { KeyJ: 'heavy' } });

    environment.press('KeyJ');

    expect(manager.getButton('heavy')).toMatchObject({ pressed: true, held: true });
    expect(manager.getButton('jump')).toMatchObject({ pressed: false, held: false });
  });

  it('改键时已按住的键按按下时的绑定释放，不会卡住', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();

    environment.press('KeyJ');        // 默认 jump
    manager.setKeymap({ KeyJ: 'heavy' });
    environment.release('KeyJ');

    expect(manager.getButton('jump')).toMatchObject({ released: true, held: false });
    expect(manager.getButton('heavy')).toMatchObject({ pressed: false, released: false, held: false });
  });

  it('改键不影响手柄映射：手柄按钮仍按 GAMEPAD_MAP 走', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.setKeymap({ KeyJ: 'heavy' });

    environment.gamepad.buttons[0]!.pressed = true; // GAMEPAD_MAP[0] → jump
    manager.sample();

    expect(manager.getButton('jump')).toMatchObject({ pressed: true, held: true });
    expect(manager.getButton('heavy')).toMatchObject({ pressed: false, held: false });
  });

  it('getKeymap 返回副本：外部改它不影响本实例', () => {
    installInputEnvironment();
    const manager = new InputManager();

    const view = manager.getKeymap();
    view['KeyJ'] = 'heavy';

    expect(manager.getKeymap()['KeyJ']).toBe('jump');
  });
});
