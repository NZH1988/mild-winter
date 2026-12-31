/**
 * 输入系统：键盘、手柄、录制/回放
 *
 * W-183（E-16）：补**显式、每实例**的输入改键能力（对齐 December `setKeymap`／January
 * `DEFAULT_BINDINGS` 先例）。默认表 `KEY_MAP` 是模块级只读基线，**逐键等价**——
 * 无参 `new InputManager()`／`createInputManager()` 的行为与改键能力之前完全一致；
 * 改键只写实例状态（`keymapOverrides`），不改模块级表、不污染其它实例。
 */

import type { InputFrame, ButtonState, ButtonName, MinimalBlurEvent, MinimalGamepad, MinimalGamepadEvent, MinimalKeyboardEvent, MinimalWindow, MinimalWindowEventMap } from '../types';

/**
 * headless 下的最小浏览器全局声明（W-118）。
 * 运行期取浏览器全局（浏览器里行为与旧仓完全一致）；headless 下这两个名字不存在，
 * 键盘/手柄输入本就是浏览器专属路径 —— ReferenceError 是诚实失败，不塞假实现。
 */
declare const window: MinimalWindow;
declare const navigator: { getGamepads(): ArrayLike<MinimalGamepad | null> };

const BUTTONS: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

/**
 * 合法动作名全集（`BUTTONS` 是权威源——改键只允许绑到这些动作，不自枚举）。
 */
const BUTTON_NAMES: ReadonlySet<string> = new Set<string>(BUTTONS);

/**
 * 键位改写表：键盘 `code` → 动作名。
 *
 * - 只覆盖**列出的** `code`；未列出的键沿用默认 `KEY_MAP`。
 * - 同一个 `code` 一次只对应一个动作（后写覆盖前写，见 `InputManager.setKeymap`）。
 * - 一个动作可以被多个 `code` 触发（与默认表一致）。
 */
export type KeymapOverrides = Readonly<Record<string, ButtonName>>;

/**
 * `InputManager` 构造选项（缺省＝完全默认，与旧调用方逐键等价）。
 *
 * W-272（HB-11）：新增 `target`（可注入事件目标）与 `autoAttach`（显式生命周期 opt-out）。
 * 旧默认（无参构造）行为不变：auto-attach 到全局 `window`。
 */
export interface InputManagerOptions {
  /** 每实例的键位改写；缺省或空＝不改键。 */
  readonly keymap?: KeymapOverrides;
  /**
   * W-272：事件目标（实现 `addEventListener`/`removeEventListener` 的最小接口，见
   * `MinimalWindow`）。缺省＝继续用全局 `window`（旧默认路径，既有调用零改即工作）；
   * 显式传入（如测试假 target / canvas 容器）则所有监听只绑它，**不触碰全局 window**。
   * 仅在 `autoAttach: true`（或未传）时于构造期绑定；`autoAttach: false` 时留待显式
   * `attach(target)`。
   */
  readonly target?: MinimalWindow;
  /**
   * W-272：是否在构造期自动绑定事件（旧默认 `true`，与旧行为一致）。
   * `false`＝**显式生命周期**：构造不绑任何事件（headless 下构造完全不触碰
   * target/global），由调用方在时机成熟时调 `attach(target?)`，结束调 `destroy()`。
   */
  readonly autoAttach?: boolean;
}

export const KEY_MAP: Record<string, ButtonName> = {
  'ArrowLeft': 'left', 'KeyA': 'left',
  'ArrowRight': 'right', 'KeyD': 'right',
  'ArrowUp': 'up', 'KeyW': 'up', 'Space': 'up',
  'ArrowDown': 'down', 'KeyS': 'down',
  'KeyJ': 'jump', 'KeyK': 'attack', 'KeyL': 'heavy', 'KeyQ': 'guard', 'KeyR': 'reload',
  'ShiftLeft': 'dash', 'KeyH': 'skill1', 'KeyU': 'skill2',
  'Escape': 'pause', 'Tab': 'menu',
};

export const GAMEPAD_MAP: Record<number, ButtonName> = {
  14: 'left', 15: 'right', 12: 'up', 13: 'down',
  0: 'jump', 1: 'attack', 2: 'heavy', 3: 'skill1', 4: 'guard', 5: 'reload',
  9: 'dash', 8: 'menu',
};

function createButtonStates(): Map<ButtonName, ButtonState> {
  return new Map(BUTTONS.map(name => [name, {
    pressed: false,
    released: false,
    held: false,
    heldFrames: 0,
  }]));
}

export class InputManager {
  private buttonStates = createButtonStates();
  /**
   * 当前按住的键 → **按下时**解析出的动作。
   * 记动作而不是只记 code：改键只影响之后新按下的键；已按住的键按其按下时的绑定释放（不会卡键）。
   */
  private pressedKeys = new Map<string, ButtonName>();
  /**
   * 每实例的键位改写（实例状态）。
   * 模块级 `KEY_MAP` 是默认表，**永不被本类改写**——每实例隔离，不污染其它实例。
   */
  private readonly keymapOverrides = new Map<string, ButtonName>();
  private gamepadStates = createButtonStates();
  private stick = { x: 0, y: 0 };
  private rawStick = { x: 0, y: 0 };
  private frame = 0;
  private recording = false;
  private recordedFrames: InputFrame[] = [];
  private gamepadIndex = 0;
  // W-272：生命周期状态。`attachedTarget` 非空＝已绑定且持有监听器引用；`destroyed` 后不可再 attach。
  private attachedTarget: MinimalWindow | null = null;
  /** W-272：构造期注入的 target（attach() 无参时的缺省绑定对象）。 */
  private attachedTargetDefault: MinimalWindow | null = null;
  private listeners: Array<{ type: keyof MinimalWindowEventMap; listener: (event: MinimalKeyboardEvent & MinimalGamepadEvent & MinimalBlurEvent) => void }> = [];
  private destroyed = false;

  constructor(options: InputManagerOptions = {}) {
    if (options.keymap) this.setKeymap(options.keymap);
    // W-272：attach 前构造不触碰 target/global——bindEvents 是唯一触点，按 opt-in/out 执行。
    this.attachedTargetDefault = options.target ?? null;
    if (options.autoAttach === false) {
      // 显式生命周期：不绑任何事件；target 留给 attach()（缺省用构造注入的 target）。
    } else {
      this.bindEvents(options.target ?? window);
    }
    this.sample();
  }

  /**
   * 改键（每实例）：按键盘 `code` 改动作绑定。
   *
   * - **替换语义**：同一 `code` 后写覆盖前写——冲突时只有最后一个动作生效（确定策略，非叠加）。
   * - **一动作多 code 允许**：与默认表一致（`ArrowLeft`/`KeyA` 同为 `left`）。
   * - **每实例隔离**：只改本实例；不改模块级 `KEY_MAP`、不影响其它实例。
   * - **显式失败**：非法动作名（不在 `BUTTONS` 全集内）或空 `code` → 抛 `RangeError`；
   *   校验在写入之前完成——一条非法即整批不生效（不半改）。
   * - **只影响之后新按下的键**：已按住的键按其按下时的绑定释放。
   */
  setKeymap(overrides: KeymapOverrides): void {
    const entries = Object.entries(overrides);
    for (const [code, button] of entries) {
      if (typeof code !== 'string' || code.length === 0) {
        throw new RangeError(`InputManager.setKeymap：code 必须是非空字符串，收到 ${JSON.stringify(code)}`);
      }
      if (!BUTTON_NAMES.has(button)) {
        throw new RangeError(
          `InputManager.setKeymap：code "${code}" 的动作 "${String(button)}" 不在合法动作全集内`,
        );
      }
    }
    for (const [code, button] of entries) this.keymapOverrides.set(code, button);
  }

  /** 恢复默认键位：清空本实例的改写，回到模块级 `KEY_MAP`（不影响其它实例）。 */
  resetKeymap(): void {
    this.keymapOverrides.clear();
  }

  /**
   * 当前生效的键位（默认表 ＋ 本实例改写的合并结果）。
   * 返回副本——外部改它不影响本实例。
   */
  getKeymap(): Record<string, ButtonName> {
    return { ...KEY_MAP, ...Object.fromEntries(this.keymapOverrides) };
  }

  /** 解析某个键盘 `code` 的动作：实例改写优先，其次模块级默认表。 */
  private resolveButton(code: string): ButtonName | undefined {
    return this.keymapOverrides.get(code) ?? KEY_MAP[code];
  }

  /**
   * W-272：绑定全部事件到目标。
   *
   * - target 缺省＝全局 `window`（旧默认路径，行为不变）；
   * - 记录 `(type, listener)` 引用，`destroy()` 据此逐一 `removeEventListener`；
   * - 已 attach／已 destroy 时调用：幂等不重复绑定（不叠加 listener、不抛）。
   * - **所有权**：监听器由本实例注册、由本实例 `destroy()` 移除；target 只需实现
   *   `MinimalWindow` 最小接口（addEventListener/removeEventListener）。
   */
  attach(target?: MinimalWindow): void {
    if (this.destroyed) return; // 幂等：destroy 后 attach 不复活、不抛
    if (this.attachedTarget) return; // 幂等：重复 attach 不叠加绑定
    const resolved = target ?? this.attachedTargetDefault ?? window;
    this.bindEvents(resolved);
  }

  /** W-272：当前绑定的目标（未绑定返回 null；观测口，不改绑定状态）。 */
  getAttachedTarget(): MinimalWindow | null {
    return this.attachedTarget;
  }

  /**
   * W-272：解除全部监听（按 attach 时记录的引用逐一摘除），并清空按键状态。
   *
   * - 幂等：未 attach 或已 destroy 时调用为无害空操作；
   * - destroy 后本实例不可再 attach（防复活）；按钮状态归零（不再收事件）；
   * - 不抛错——生命周期收口不因重复调用而失败。
   */
  destroy(): void {
    if (this.attachedTarget) {
      for (const { type, listener } of this.listeners) {
        this.attachedTarget.removeEventListener(type, listener as Parameters<MinimalWindow['removeEventListener']>[1]);
      }
      this.attachedTarget = null;
    }
    this.listeners = [];
    this.destroyed = true;
    this.resetAll();
  }

  private bindEvents(target: MinimalWindow) {
    if (this.attachedTarget) return; // 幂等保护
    this.listeners = [
      { type: 'keydown', listener: (e: MinimalKeyboardEvent) => this.onKeyDown(e) },
      { type: 'keyup', listener: (e: MinimalKeyboardEvent) => this.onKeyUp(e) },
      { type: 'blur', listener: () => this.resetAll() },
      { type: 'gamepadconnected', listener: (e: MinimalGamepadEvent) => this.onGamepadConnected(e) },
      { type: 'gamepaddisconnected', listener: (e: MinimalGamepadEvent) => this.onGamepadDisconnected(e) },
    ];
    for (const { type, listener } of this.listeners) {
      target.addEventListener(type, listener as Parameters<MinimalWindow['addEventListener']>[1]);
    }
    this.attachedTarget = target;
  }

  private onKeyDown(e: MinimalKeyboardEvent) {
    const button = this.resolveButton(e.code);
    if (!button) return;
    const state = this.buttonStates.get(button)!;
    this.pressedKeys.set(e.code, button);
    if (!state.held) state.pressed = true;
    state.held = true;
    state.released = false;
    e.preventDefault();
  }

  private onKeyUp(e: MinimalKeyboardEvent) {
    // 按下时解析的动作优先（改键中途发生时按旧绑定释放，不卡键）；没按过的键沿用当前解析。
    const pressed = this.pressedKeys.get(e.code);
    const button = pressed ?? this.resolveButton(e.code);
    if (!button) return;
    this.pressedKeys.delete(e.code);
    const state = this.buttonStates.get(button)!;
    const held = Array.from(this.pressedKeys.values()).some((heldButton) => heldButton === button);
    if (held) return;
    state.released = state.held;
    state.held = false;
    state.heldFrames = 0;
  }

  private onGamepadConnected(e: MinimalGamepadEvent) {
    this.gamepadIndex = e.gamepad.index;
  }

  private onGamepadDisconnected(e: MinimalGamepadEvent) {
    if (e.gamepad.index === this.gamepadIndex) this.gamepadIndex = -1;
  }

  private pollGamepad(): void {
    const gamepads = navigator.getGamepads();
    const gamepad = gamepads[this.gamepadIndex];
    if (!gamepad) {
      this.stick = { x: 0, y: 0 };
      this.rawStick = { x: 0, y: 0 };
      for (const state of this.gamepadStates.values()) {
        if (state.held) state.released = true;
        state.held = false;
        state.heldFrames = 0;
      }
      return;
    }

    this.rawStick = { x: gamepad.axes[0] ?? 0, y: gamepad.axes[1] ?? 0 };
    const deadzone = 0.15;
    this.stick = {
      x: Math.abs(this.rawStick.x) > deadzone ? this.rawStick.x : 0,
      y: Math.abs(this.rawStick.y) > deadzone ? this.rawStick.y : 0,
    };

    for (const [index, button] of Object.entries(GAMEPAD_MAP)) {
      const state = this.gamepadStates.get(button)!;
      const held = gamepad.buttons[Number(index)]?.pressed ?? false;
      if (held && !state.held) state.pressed = true;
      state.released = !held && state.held;
      state.held = held;
      if (!held) state.heldFrames = 0;
    }
  }

  private mergeButton(name: ButtonName): ButtonState {
    const keyboard = this.buttonStates.get(name)!;
    const gamepad = this.gamepadStates.get(name)!;
    const held = keyboard.held || gamepad.held;
    return {
      pressed: keyboard.pressed || gamepad.pressed,
      released: !held && ((keyboard.released && !gamepad.held) || (gamepad.released && !keyboard.held)),
      held,
      heldFrames: Math.max(keyboard.heldFrames, gamepad.heldFrames),
    };
  }

  /** 在每个渲染帧采样手柄，早于固定步读取输入。 */
  sample(): void {
    this.pollGamepad();
  }

  /** 固定步消费边沿并累计持续帧数。 */
  consume(): void {
    if (this.recording) this.recordedFrames.push(this.getCurrentFrame());
    this.frame++;
    for (const states of [this.buttonStates, this.gamepadStates]) {
      for (const state of states.values()) {
        if (state.held) state.heldFrames++;
        else state.heldFrames = 0;
        state.pressed = false;
        state.released = false;
      }
    }
  }

  /** 兼容独立调用方：采样并消费一帧。 */
  update(): void {
    this.sample();
    this.consume();
  }

  getCurrentFrame(): InputFrame {
    const buttons = Object.fromEntries(
      BUTTONS.map(name => [name, this.mergeButton(name)])
    ) as Record<ButtonName, ButtonState>;
    return {
      frame: this.frame,
      buttons,
      stick: { ...this.stick },
      rawStick: { ...this.rawStick },
    };
  }

  getButton(name: ButtonName): ButtonState {
    return this.mergeButton(name);
  }

  getStick(): { x: number; y: number } {
    return { ...this.stick };
  }

  startRecording(): void {
    this.recording = true;
    this.recordedFrames = [];
  }

  stopRecording(): InputFrame[] {
    this.recording = false;
    return this.recordedFrames;
  }

  replay(frames: InputFrame[]): InputFrame {
    return frames[this.frame] ?? {
      frame: this.frame,
      buttons: {} as Record<ButtonName, ButtonState>,
      stick: { x: 0, y: 0 },
    };
  }

  resetAll(): void {
    this.pressedKeys.clear();
    for (const states of [this.buttonStates, this.gamepadStates]) {
      for (const state of states.values()) {
        state.pressed = false;
        state.released = false;
        state.held = false;
        state.heldFrames = 0;
      }
    }
    this.stick = { x: 0, y: 0 };
    this.rawStick = { x: 0, y: 0 };
  }

  serializeRecording(): string {
    return JSON.stringify(this.recordedFrames.map(frame => ({
      f: frame.frame,
      b: Object.fromEntries(
        Object.entries(frame.buttons)
          .filter(([, state]) => state.pressed || state.held || state.released)
          .map(([name, state]) => [name, {
            p: state.pressed,
            h: state.held,
            r: state.released,
            hf: state.heldFrames,
          }])
      ),
      s: frame.stick,
      rs: frame.rawStick,
    })));
  }

  static deserializeRecording(json: string): InputFrame[] {
    const data = JSON.parse(json);
    return data.map((frame: any) => ({
      frame: frame.f,
      buttons: Object.fromEntries(
        Object.entries(frame.b).map(([name, state]: [string, any]) => [name, {
          pressed: state.p,
          held: state.h,
          released: state.r ?? false,
          heldFrames: state.hf,
        }])
      ),
      stick: frame.s,
      rawStick: frame.rs,
    }));
  }
}

/** 创建输入管理器（无参＝默认键位；传 `keymap` 即为该实例改键——每实例隔离）。 */
export function createInputManager(options?: InputManagerOptions): InputManager {
  return new InputManager(options);
}
