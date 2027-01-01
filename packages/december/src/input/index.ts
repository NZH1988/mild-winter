/** December 输入：实例隔离、边沿锁存、键盘与手柄合并 */

import type { InputFrame, MinimalGamepad, MinimalKeyboardEvent, MinimalWindow, Vec2 } from '../types.js';

/**
 * headless 下的最小浏览器全局声明（W-115）。
 * 运行期取浏览器全局；headless 下 `typeof x !== 'undefined'` 为假，走空实现分支。
 * 不给 tsconfig 加 DOM、不引 jsdom、不用 as any。
 */
declare const window: MinimalWindow | undefined;
declare const navigator: { getGamepads?: () => ArrayLike<MinimalGamepad | null> } | undefined;

export type ActionName = 'jump' | 'attack' | 'special' | 'dash' | 'guard' | 'reload' | 'interact';
export type Keymap = Record<ActionName | 'up' | 'down' | 'left' | 'right', readonly string[]>;

export const DEFAULT_KEYMAP: Keymap = {
  up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'],
  jump: ['Space', 'KeyK'], attack: ['KeyJ', 'KeyZ'],
  special: ['KeyL', 'KeyX'], dash: ['ShiftLeft', 'KeyC'], guard: ['KeyG', 'KeyU'], reload: ['KeyR'], interact: ['KeyE'],
};

export function emptyInput(timestamp = 0): InputFrame {
  return { move: { x: 0, y: 0 }, jump: false, attack: false, special: false, dash: false, guard: false, reload: false, interact: false, timestamp };
}

/** 剔除值为 undefined 的可选键：键在值为 undefined 会被 tagged-codec 按 W-108 口径拒收（假成功）。 */
function withoutUndefinedOptionals(frame: InputFrame): InputFrame {
  if (frame.interact === undefined) delete frame.interact;
  if (frame.look === undefined) delete frame.look;
  if (frame.skillId === undefined) delete frame.skillId;
  return frame;
}

export function mergeInputs(a: InputFrame, b: InputFrame | null, timestamp = a.timestamp): InputFrame {
  if (!b) return withoutUndefinedOptionals(structuredClone(a));
  const x = Math.max(-1, Math.min(1, a.move.x + b.move.x));
  const y = Math.max(-1, Math.min(1, a.move.y + b.move.y));
  const length = Math.hypot(x, y);
  const scale = length > 1 ? 1 / length : 1;
  // W-126-A 1d（D-025 采甲）：`...a, ...b` 与显式赋值都可能带出 undefined 键（a/b 自身带脏键时
  // 展开会复制，`a.skillId ?? b.skillId` 两边都空时也会无条件写键）——统一在出口剔除。
  return withoutUndefinedOptionals({
    ...a,
    ...b,
    move: { x: x * scale, y: y * scale },
    jump: a.jump || b.jump, attack: a.attack || b.attack,
    special: a.special || b.special, dash: a.dash || b.dash,
    guard: a.guard || b.guard, reload: a.reload || b.reload, interact: a.interact || b.interact,
    skillId: a.skillId ?? b.skillId, look: a.look ?? b.look, timestamp,
  });
}

interface InputManagerOptions {
  target?: MinimalWindow;
  gamepadProvider?: () => ArrayLike<MinimalGamepad | null>;
}

export class InputManager {
  private readonly target: MinimalWindow | null;
  private readonly gamepadProvider?: (() => ArrayLike<MinimalGamepad | null>) | undefined;
  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly padDown = new Map<number, boolean>();
  private readonly padPressed = new Set<number>();
  private keymap: Keymap = { ...DEFAULT_KEYMAP };
  private frame = emptyInput();
  private attached = false;

  constructor(options: InputManagerOptions = {}) {
    this.target = options.target ?? (typeof window === 'undefined' ? null : window);
    this.gamepadProvider = options.gamepadProvider;
  }

  attach(): void {
    if (this.attached || !this.target) return;
    this.target.addEventListener('keydown', this.onKeyDown);
    this.target.addEventListener('keyup', this.onKeyUp);
    this.target.addEventListener('blur', this.clear);
    this.attached = true;
  }

  detach(): void {
    if (!this.attached || !this.target) return;
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.clear);
    this.attached = false;
    this.clear();
  }

  setKeymap(partial: Partial<Keymap>): void { this.keymap = { ...this.keymap, ...partial }; }
  isKeyDown(code: string): boolean { return this.down.has(code); }
  isKeyPressed(code: string): boolean { return this.pressed.has(code); }
  clear = (): void => { this.down.clear(); this.pressed.clear(); this.padDown.clear(); this.padPressed.clear(); this.frame = emptyInput(); };

  private onKeyDown = (event: MinimalKeyboardEvent): void => {
    if (!this.down.has(event.code)) this.pressed.add(event.code);
    this.down.add(event.code);
    if (this.keymap.jump.includes(event.code) || this.keymap.dash.includes(event.code)) event.preventDefault();
  };

  private onKeyUp = (event: MinimalKeyboardEvent): void => { this.down.delete(event.code); };

  private anyDown(codes: readonly string[]): boolean { return codes.some(code => this.down.has(code)); }
  private anyPressed(codes: readonly string[]): boolean { return codes.some(code => this.pressed.has(code)); }

  sample(timestamp: number): InputFrame {
    let x = Number(this.anyDown(this.keymap.right)) - Number(this.anyDown(this.keymap.left));
    let y = Number(this.anyDown(this.keymap.down)) - Number(this.anyDown(this.keymap.up));
    const keyboard: InputFrame = {
      move: { x, y },
      jump: this.anyPressed(this.keymap.jump), attack: this.anyPressed(this.keymap.attack),
      special: this.anyPressed(this.keymap.special), dash: this.anyPressed(this.keymap.dash),
      guard: this.anyDown(this.keymap.guard), reload: this.anyPressed(this.keymap.reload),
      interact: this.anyPressed(this.keymap.interact), timestamp,
    };
    const gamepad = this.sampleGamepad(timestamp);
    this.frame = mergeInputs(keyboard, gamepad, timestamp);
    return this.getCurrentFrame();
  }

  private sampleGamepad(timestamp: number): InputFrame | null {
    // `navigator.getGamepads` 在最小声明里是可选成员，闭包内 TS 无法保留外层的 typeof 收窄，
    // 故此处用一次非空断言（不是 as any）：上面的 `typeof … === 'function'` 已经保证了它可调用。
    const provider = this.gamepadProvider ?? (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? () => navigator.getGamepads!() : undefined);
    const pad = provider?.()[0];
    if (!pad) { this.padDown.clear(); this.padPressed.clear(); return null; }
    const axis = (index: number): number => {
      const value = pad.axes[index] ?? 0;
      return Math.abs(value) > 0.15 ? value : 0;
    };
    const action = (index: number): boolean => {
      const held = pad.buttons[index]?.pressed ?? false;
      if (held && this.padDown.get(index) !== true) this.padPressed.add(index);
      this.padDown.set(index, held);
      return this.padPressed.has(index);
    };
    const move: Vec2 = { x: axis(0), y: axis(1) };
    const length = Math.hypot(move.x, move.y);
    if (length > 1) { move.x /= length; move.y /= length; }
    return { move, jump: action(0), attack: action(2), special: action(3), dash: action(1), guard: pad.buttons[4]?.pressed ?? false, reload: action(5), interact: action(7), timestamp };
  }

  getCurrentFrame(): InputFrame { return structuredClone(this.frame); }
  consume(): void { this.pressed.clear(); this.padPressed.clear(); }
}

export * from './pointer.js';
