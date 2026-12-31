import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { InputManager } from '../src/input/keyboard';
import { PHYSICS_DT } from '../src/physics';
import type { InputFrame, LevelConfig } from '../src/types';

function makeLevel(): LevelConfig {
  return {
    id: 'input',
    name: 'Input',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'p', pos: { x: 300, y: 496 }, type: 'player' }],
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
    music: 'bgm-input',
  };
}

function input(buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame: 0, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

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
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('InputManager 输入采样', () => {
  it('keyup 不会提前清掉尚未消费的 pressed 边沿', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    environment.emit('keydown', { code: 'KeyJ', preventDefault() {} });
    environment.emit('keyup', { code: 'KeyJ' });

    const frame = manager.getCurrentFrame();
    expect(frame.buttons.jump).toMatchObject({ pressed: true, released: true, held: false });
    manager.consume();
    expect(manager.getCurrentFrame().buttons.jump.pressed).toBe(false);
  });

  it('空闲手柄不会覆盖键盘持续输入，手柄边沿在 sample 后可见', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    environment.emit('keydown', { code: 'KeyD', preventDefault() {} });
    environment.gamepad.buttons[0]!.pressed = true;
    manager.sample();

    expect(manager.getCurrentFrame().buttons.right.held).toBe(true);
    expect(manager.getCurrentFrame().buttons.jump.pressed).toBe(true);
    manager.consume();
    expect(manager.getCurrentFrame().buttons.jump).toMatchObject({ pressed: false, held: true });
  });

  it('引擎在固定步前采样手柄，首个更新即可响应跳跃', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    const engine = new GameEngine({ level: makeLevel(), seed: 42 });
    engine.setInputManager(manager);
    engine.state.entities.get('player')!.physics.grounded = true;
    environment.gamepad.buttons[0]!.pressed = true;

    engine.update(PHYSICS_DT);

    expect(engine.state.entities.get('player')!.physics.vel.y).toBeLessThan(0);
  });

  it('注入输入不会消费掉真实输入尚未处理的边沿', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    const engine = new GameEngine({ level: makeLevel(), seed: 42 });
    engine.setInputManager(manager);
    engine.state.entities.get('player')!.physics.grounded = true;
    environment.emit('keydown', { code: 'KeyK', preventDefault() {} });

    engine.injectInput(input());
    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.anim.current).toBe('idle');

    engine.update(PHYSICS_DT);
    expect(engine.state.entities.get('player')!.anim.current).toBe('attack-light-1');
  });

  it('同一动作的组合键释放一个不会清掉另一个的持续状态', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    environment.emit('keydown', { code: 'ArrowLeft', preventDefault() {} });
    environment.emit('keydown', { code: 'KeyA', preventDefault() {} });
    manager.consume();
    environment.emit('keyup', { code: 'KeyA', preventDefault() {} });

    expect(manager.getCurrentFrame().buttons.left).toMatchObject({ pressed: false, released: false, held: true });
    environment.emit('keyup', { code: 'ArrowLeft', preventDefault() {} });
    expect(manager.getCurrentFrame().buttons.left).toMatchObject({ pressed: false, released: true, held: false });
  });

  it('防御键持续按住时可读，释放后清空持续状态', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    environment.emit('keydown', { code: 'KeyQ', preventDefault() {} });
    expect(manager.getCurrentFrame().buttons.guard).toMatchObject({ pressed: true, held: true });
    manager.consume();
    environment.emit('keyup', { code: 'KeyQ' });
    expect(manager.getCurrentFrame().buttons.guard).toMatchObject({ pressed: false, released: true, held: false });
  });

  it('键盘 R 与手柄 5 都映射到单帧换弹输入', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    environment.emit('keydown', { code: 'KeyR', preventDefault() {} });
    environment.gamepad.buttons[5]!.pressed = true;
    manager.sample();
    expect(manager.getCurrentFrame().buttons.reload).toMatchObject({ pressed: true, held: true });
    manager.consume();
    expect(manager.getCurrentFrame().buttons.reload).toMatchObject({ pressed: false, held: true });
  });

  it('独立录制保留按下与释放边沿', () => {
    const environment = installInputEnvironment();
    const manager = new InputManager();
    manager.startRecording();
    environment.emit('keydown', { code: 'KeyD', preventDefault() {} });
    manager.update();
    environment.emit('keyup', { code: 'KeyD' });
    manager.update();

    const frames = manager.stopRecording();
    expect(frames[0]!.buttons.right).toMatchObject({ pressed: true, held: true });
    expect(frames[1]!.buttons.right).toMatchObject({ pressed: false, released: true, held: false });
  });
});
