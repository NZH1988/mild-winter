/** January 输入：纯采样状态、可重映射键盘和标准手柄。 */

import { emptyInput } from '../types.js';
import type { InputFrame, MinimalCanvas, MinimalDocument, MinimalElement, MinimalGamepad, MinimalKeyboardEvent, MinimalMouseEvent, MinimalNavigator, MinimalWindow, Vec2 } from '../types.js';

/**
 * headless 下的最小浏览器全局声明（W-120）。
 * 运行期取浏览器全局（浏览器里行为与旧仓完全一致）；
 * headless 下这两个名字不存在 —— 输入层本就是浏览器专属路径，ReferenceError 是诚实失败。
 */
declare const document: MinimalDocument;
declare const navigator: MinimalNavigator;

export type ActionName = 'jump' | 'attack' | 'special' | 'dash' | 'guard' | 'reload';
export type MovementName = 'up' | 'down' | 'left' | 'right';
export type InputBindingName = ActionName | MovementName;
export type KeyboardBindings = Record<InputBindingName, string[]>;
export type GamepadBindings = Record<ActionName, number>;
export interface ButtonState { down: Set<string>; edges: Set<string> }
export interface GamepadState { down: Set<number>; edges: Set<number> }

export const DEFAULT_BINDINGS: KeyboardBindings = {
  up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'],
  jump: ['Space'], attack: ['KeyJ'], special: ['KeyK'],
  dash: ['ShiftLeft', 'ShiftRight'], guard: ['KeyL'], reload: ['KeyR'],
};

export const DEFAULT_GAMEPAD_BINDINGS: GamepadBindings = {
  jump: 0, attack: 2, special: 3, dash: 5, guard: 6, reload: 1,
};

export const DEFAULT_GAMEPAD_AXES = { moveX: 0, moveY: 1, lookX: 2, lookY: 3 } as const;
export const ACTION_NAMES: readonly ActionName[] = ['jump', 'attack', 'special', 'dash', 'guard', 'reload'];

export function createButtonState(): ButtonState {
  return { down: new Set(), edges: new Set() };
}

export function createGamepadState(): GamepadState {
  return { down: new Set(), edges: new Set() };
}

export function keyboardDown(state: ButtonState, code: string): void {
  if (!state.down.has(code)) state.edges.add(code);
  state.down.add(code);
}

export function keyboardUp(state: ButtonState, code: string): void {
  state.down.delete(code);
}

export function consumeKeyboardEdges(state: ButtonState): void {
  state.edges.clear();
}

export function gamepadDown(state: GamepadState, button: number): void {
  if (!state.down.has(button)) state.edges.add(button);
  state.down.add(button);
}

export function gamepadUp(state: GamepadState, button: number): void {
  state.down.delete(button);
}

export function consumeGamepadEdges(state: GamepadState): void {
  state.edges.clear();
}

export function consumeButtonEdges(state: ButtonState | GamepadState): void {
  state.edges.clear();
}

export function normalizeStick(value: number, deadzone = 0.15): number {
  if (!Number.isFinite(value) || Math.abs(value) <= deadzone) return 0;
  const sign = value < 0 ? -1 : 1;
  return sign * Math.min(1, (Math.abs(value) - deadzone) / (1 - deadzone));
}

function clampUnit(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function radialStick(x: number, y: number, deadzone: number): Vec2 {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadzone) return { x: 0, y: 0 };
  const scale = Math.min(1, magnitude) / magnitude;
  return { x: x * scale, y: y * scale };
}

/** 不触碰 DOM；键盘边沿和手柄边沿只在消费时清除。 */
export function sampleInput(
  keyboard: ButtonState,
  gamepad: GamepadState | null = null,
  bindings: KeyboardBindings = DEFAULT_BINDINGS,
  padBindings: GamepadBindings = DEFAULT_GAMEPAD_BINDINGS,
  axes: ReadonlyArray<number> = [],
  timestamp = 0,
): InputFrame {
  const frame = emptyInput();
  frame.timestamp = timestamp;
  frame.move.x = Number(bindings.right.some(code => keyboard.down.has(code))) - Number(bindings.left.some(code => keyboard.down.has(code)));
  frame.move.y = Number(bindings.up.some(code => keyboard.down.has(code))) - Number(bindings.down.some(code => keyboard.down.has(code)));
  for (const action of ACTION_NAMES) {
    const keyEdge = bindings[action].some(code => keyboard.edges.has(code));
    const keyHeld = bindings[action].some(code => keyboard.down.has(code));
    const padEdge = gamepad?.edges.has(padBindings[action]) ?? false;
    const padHeld = gamepad?.down.has(padBindings[action]) ?? false;
    frame[action] = action === 'guard' ? keyHeld || padHeld : keyEdge || padEdge;
  }
  if (gamepad && axes.length > 0) {
    frame.move.x += normalizeStick(axes[DEFAULT_GAMEPAD_AXES.moveX] ?? 0);
    frame.move.y -= normalizeStick(axes[DEFAULT_GAMEPAD_AXES.moveY] ?? 0);
  }
  const length = Math.hypot(frame.move.x, frame.move.y);
  if (length > 1) {
    frame.move.x /= length;
    frame.move.y /= length;
  }
  return frame;
}

export interface GamepadSampleOptions {
  deadzone?: number;
  axes?: typeof DEFAULT_GAMEPAD_AXES;
}

export function sampleGamepadInput(
  state: GamepadState,
  buttons: ArrayLike<{ pressed: boolean; value?: number }>,
  axes: ArrayLike<number>,
  bindings: GamepadBindings = DEFAULT_GAMEPAD_BINDINGS,
  timestamp = 0,
  options: GamepadSampleOptions = {},
): InputFrame {
  const deadzone = clampUnit(options.deadzone ?? 0.15, 0, 0.99);
  const mapping = options.axes ?? DEFAULT_GAMEPAD_AXES;
  const frame = emptyInput();
  frame.timestamp = timestamp;
  const move = radialStick(axes[mapping.moveX] ?? 0, -(axes[mapping.moveY] ?? 0), deadzone);
  frame.move = { x: move.x, y: move.y === 0 ? 0 : move.y };
  frame.look = radialStick(axes[mapping.lookX] ?? 0, axes[mapping.lookY] ?? 0, deadzone);
  for (const action of ACTION_NAMES) {
    const index = bindings[action];
    const held = buttons[index]?.pressed ?? false;
    const edge = state.edges.has(index);
    frame[action] = action === 'guard' ? held : edge;
  }
  return frame;
}

export function mergeInputs(keyboard: InputFrame, gamepad: InputFrame | null, timestamp = keyboard.timestamp): InputFrame {
  if (!gamepad) return { ...keyboard, move: { ...keyboard.move }, look: { ...keyboard.look }, timestamp };
  const moveX = keyboard.move.x + gamepad.move.x;
  const moveY = keyboard.move.y + gamepad.move.y;
  const length = Math.hypot(moveX, moveY);
  const scale = length > 1 ? 1 / length : 1;
  return {
    move: { x: moveX * scale, y: moveY * scale },
    // look also carries raw pointer pixels; only movement is unit-normalized.
    look: { x: keyboard.look.x + gamepad.look.x, y: keyboard.look.y + gamepad.look.y },
    jump: keyboard.jump || gamepad.jump,
    attack: keyboard.attack || gamepad.attack,
    special: keyboard.special || gamepad.special,
    dash: keyboard.dash || gamepad.dash,
    guard: keyboard.guard || gamepad.guard,
    reload: keyboard.reload || gamepad.reload,
    cameraZoom: (keyboard.cameraZoom ?? 0) + (gamepad.cameraZoom ?? 0),
    toggleFirstPerson: Boolean(keyboard.toggleFirstPerson || gamepad.toggleFirstPerson),
    timestamp,
  };
}

export function accumulatePointerLook(current: Vec2, movementX: number, movementY: number, locked: boolean): Vec2 {
  if (!locked) return { ...current };
  return { x: current.x + movementX, y: current.y + movementY };
}

export interface InputManagerOptions {
  /** 不传则构造时只建立状态；必须显式 attach 才安装监听。 */
  target?: MinimalWindow;
  canvas?: MinimalCanvas | null;
  gamepadIndex?: number;
  gamepadProvider?: () => ArrayLike<MinimalGamepad | null>;
  bindings?: Partial<KeyboardBindings>;
  gamepadBindings?: Partial<GamepadBindings>;
  pointerSensitivity?: number;
}

/** MinimalWindow 事件仅在 attach 后存在，销毁时按原函数引用逐项移除。 */
export class InputManager {
  private readonly keyboard = createButtonState();
  private readonly gamepad = createGamepadState();
  private readonly bindings: KeyboardBindings;
  private readonly padBindings: GamepadBindings;
  /**
   * W-120：字段类型显式写成 `| undefined`（不是可选属性 `?:`）——
   * exactOptionalPropertyTypes 只禁「给可选属性写 undefined」，
   * 而这里这个字段确实可能没有提供者（没给就回落到 navigator.getGamepads）。
   */
  private readonly gamepadProvider: (() => ArrayLike<MinimalGamepad | null>) | undefined;
  private target: MinimalWindow | null = null;
  private canvas: MinimalCanvas | null;
  private pointerLockTarget: MinimalElement | null = null;
  private padIndex: number;
  private pointer = { x: 0, y: 0 };
  private pointerSensitivity = 1;
  private frame = emptyInput();
  private injected: InputFrame | null = null;
  private attached = false;

  constructor(options: InputManagerOptions = {}) {
    this.bindings = { ...DEFAULT_BINDINGS, ...options.bindings };
    this.padBindings = { ...DEFAULT_GAMEPAD_BINDINGS, ...options.gamepadBindings };
    // W-120：字段类型显式含 undefined，这里直接赋（等价旧仓行为）
    this.gamepadProvider = options.gamepadProvider;
    this.canvas = options.canvas ?? null;
    this.padIndex = options.gamepadIndex ?? 0;
    this.pointerSensitivity = this.normalizePointerSensitivity(options.pointerSensitivity);
    if (options.target) this.attach(options.target);
  }

  attach(target: MinimalWindow): void {
    if (this.attached) this.destroy();
    this.target = target;
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    target.addEventListener('mousemove', this.onMouseMove);
    this.attached = true;
  }

  destroy(): void {
    if (!this.attached || !this.target) return;
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('mousemove', this.onMouseMove);
    this.target = null;
    this.attached = false;
    this.clear();
  }

  setBinding(action: InputBindingName, code: string): void {
    this.bindings[action] = [code];
  }

  setBindings(bindings: Partial<KeyboardBindings>): void {
    Object.assign(this.bindings, bindings);
  }

  setGamepadIndex(index: number): void {
    this.padIndex = Math.max(0, Math.floor(index));
    this.gamepad.down.clear();
    this.gamepad.edges.clear();
  }

  setPointerSensitivity(value: number): void {
    this.pointerSensitivity = this.normalizePointerSensitivity(value);
  }

  private normalizePointerSensitivity(value: number | undefined): number {
    return value === undefined || !Number.isFinite(value) ? 1 : clampUnit(value, 0.1, 5);
  }

  inject(frame: InputFrame): void {
    this.injected = { ...frame, move: { ...frame.move }, look: { ...frame.look } };
  }

  clearInjected(): void {
    this.injected = null;
  }

  /**
   * W-120（2026-12-13 小美裁定 B）：默认 timestamp 由「墙钟毫秒」改为 0。
   *
   * 【为什么去掉墙钟】
   * ① 语义本就错：timestamp 只写进 frame.timestamp，不参与边沿判定、不参与模拟；
   *    而 ENSO 路径里 timestamp 的语义是**逻辑帧号**，拿墙钟毫秒当帧号是错位。
   * ② 确定性隐患：这个 frame 若进回放，录进去的 timestamp 是墙钟毫秒 → 重放必然不一致。
   * ③ 与模块自身约定一致：sampleInput / sampleGamepadInput / PointerInputManager.sample
   *    的默认值本来就是 0，poll 是唯一例外。
   *
   * 【影响面（有意偏离「逐位不变」，已在自检报告单列）】
   * 仓内 30+ 个 poll() 调用点全部显式传 timestamp（如 poll(1) / poll(123)），
   * 因此仓内运行时行为**零变化**；只有外部调用方「不传参调 poll」时 timestamp 由墙钟毫秒变为 0。
   */
  poll(timestamp = 0): InputFrame {
    this.syncGamepadButtons();
    const keyboard = sampleInput(this.keyboard, null, this.bindings, this.padBindings, [], timestamp);
    const gamepad = this.sampleGamepad(timestamp);
    const sampled = mergeInputs(keyboard, gamepad, timestamp);
    sampled.look.x += this.pointer.x * this.pointerSensitivity;
    sampled.look.y += this.pointer.y * this.pointerSensitivity;
    this.frame = this.injected ? { ...this.injected, timestamp } : sampled;
    const result = { ...this.frame, move: { ...this.frame.move }, look: { ...this.frame.look } };
    this.pointer = { x: 0, y: 0 };
    this.pointerLockTarget = null;
    consumeButtonEdges(this.keyboard);
    consumeButtonEdges(this.gamepad);
    return result;
  }

  getCurrentFrame(): InputFrame {
    return { ...this.frame, move: { ...this.frame.move }, look: { ...this.frame.look } };
  }

  isAttached(): boolean {
    return this.attached;
  }

  private syncGamepadButtons(): void {
    const pad = this.getGamepad();
    const held = new Set<number>();
    if (pad) {
      for (const index of new Set(Object.values(this.padBindings))) {
        if (pad.buttons[index]?.pressed) {
          held.add(index);
          gamepadDown(this.gamepad, index);
        }
      }
    }
    for (const index of this.gamepad.down) if (!held.has(index)) gamepadUp(this.gamepad, index);
  }

  private sampleGamepad(timestamp: number): InputFrame | null {
    const pad = this.getGamepad();
    if (!pad) return null;
    return sampleGamepadInput(this.gamepad, pad.buttons, pad.axes, this.padBindings, timestamp);
  }

  private getGamepad(): MinimalGamepad | null {
    const provider = this.gamepadProvider ?? (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? () => navigator.getGamepads() : undefined);
    return provider?.()[this.padIndex] ?? null;
  }

  private onKeyDown = (event: MinimalKeyboardEvent): void => {
    keyboardDown(this.keyboard, event.code);
    if (Object.values(this.bindings).some(codes => codes.includes(event.code))) event.preventDefault();
  };

  private onKeyUp = (event: MinimalKeyboardEvent): void => {
    keyboardUp(this.keyboard, event.code);
  };

  private onBlur = (): void => {
    this.clear();
  };

  private onMouseMove = (event: MinimalMouseEvent): void => {
    if (typeof document !== 'undefined' && document.pointerLockElement !== null) {
      if (this.canvas && document.pointerLockElement !== this.canvas) return;
      this.pointerLockTarget = document.pointerLockElement;
    }
    const locked = this.pointerLockTarget !== null;
    this.pointer = accumulatePointerLook(this.pointer, event.movementX, event.movementY, locked);
  };

  private clear(): void {
    this.keyboard.down.clear();
    this.keyboard.edges.clear();
    this.gamepad.down.clear();
    this.gamepad.edges.clear();
    this.pointer = { x: 0, y: 0 };
    this.injected = null;
    this.frame = emptyInput();
    this.pointerLockTarget = null;
  }
}

export * from './pointer.js';
