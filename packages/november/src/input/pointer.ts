/** November Pointer Events 适配器：虚拟摇杆与动作按钮 -> 既有 InputFrame。 */

import { PointerInputController } from '@mildwinter/shared/pointer-input';
import type { PointerEventTarget, PointerInputFrame, VirtualActionButton, VirtualStick } from '@mildwinter/shared/pointer-input';
import type { ButtonName, ButtonState, InputFrame } from '../types';

export type {
  PointerEventLike, PointerEventTarget, PointerInputControllerOptions, PointerInputFrame,
  PointerVec2, VirtualActionButton, VirtualStick,
} from '@mildwinter/shared/pointer-input';

export const NOVEMBER_POINTER_ACTIONS = [
  'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
] as const;
export type NovemberPointerAction = typeof NOVEMBER_POINTER_ACTIONS[number];

const DIRECTIONS = ['left', 'right', 'up', 'down'] as const;
type Direction = typeof DIRECTIONS[number];
const BUTTONS: readonly ButtonName[] = [...DIRECTIONS, ...NOVEMBER_POINTER_ACTIONS];

export interface PointerInputManagerOptions {
  target: PointerEventTarget;
  movement: VirtualStick;
  actions: readonly VirtualActionButton<NovemberPointerAction>[];
  /** 模拟量转方向按钮的阈值；默认 0.3。 */
  digitalThreshold?: number;
}

function copyFrame(frame: InputFrame): InputFrame {
  return {
    frame: frame.frame,
    buttons: Object.fromEntries(BUTTONS.map(name => [name, { ...frame.buttons[name] }])) as Record<ButtonName, ButtonState>,
    stick: { ...frame.stick },
    // W-118：exactOptionalPropertyTypes 下不写 undefined 值，缺省即缺键。
    ...(frame.rawStick ? { rawStick: { ...frame.rawStick } } : {}),
  };
}

/**
 * 可直接传给 GameEngine.setInputManager()。sample() 不吞边沿，engine 每个固定步
 * 调用 consume()；指针 ID、捕获和坐标只存在于本对象，不进入快照或 checksum。
 */
export class PointerInputManager {
  private readonly controller: PointerInputController<NovemberPointerAction>;
  private readonly digitalThreshold: number;
  private readonly heldFrames = new Map<ButtonName, number>(BUTTONS.map(name => [name, 0]));
  private directions = new Set<Direction>();
  private pressedDirections = new Set<Direction>();
  private releasedDirections = new Set<Direction>();
  private target: PointerEventTarget | null;
  private frame = 0;
  private current: InputFrame;

  constructor(options: PointerInputManagerOptions) {
    this.digitalThreshold = options.digitalThreshold ?? 0.3;
    if (!Number.isFinite(this.digitalThreshold) || this.digitalThreshold <= 0 || this.digitalThreshold > 1) {
      throw new Error('digitalThreshold 必须大于 0 且不超过 1');
    }
    this.controller = new PointerInputController({ target: options.target, layout: { movement: options.movement, actions: options.actions } });
    this.target = options.target;
    this.current = this.buildFrame(this.controller.sample());
  }

  attach(target: PointerEventTarget = this.target as PointerEventTarget): void {
    if (!target) return;
    if (target !== this.target) {
      this.controller.attach(target);
      this.target = target;
    } else {
      this.controller.attach(target);
    }
  }

  isAttached(): boolean { return this.controller.isAttached(); }

  sample(): InputFrame {
    const pointer = this.controller.sample();
    const next = new Set<Direction>();
    if (pointer.move.x >= this.digitalThreshold) next.add('right');
    if (pointer.move.x <= -this.digitalThreshold) next.add('left');
    if (pointer.move.y >= this.digitalThreshold) next.add('down');
    if (pointer.move.y <= -this.digitalThreshold) next.add('up');
    for (const direction of next) if (!this.directions.has(direction)) this.pressedDirections.add(direction);
    for (const direction of this.directions) if (!next.has(direction)) this.releasedDirections.add(direction);
    this.directions = next;
    this.current = this.buildFrame(pointer);
    return copyFrame(this.current);
  }

  getCurrentFrame(): InputFrame { return copyFrame(this.current); }

  consume(): void {
    this.controller.consume();
    this.pressedDirections.clear();
    this.releasedDirections.clear();
    this.frame++;
    const pointer = this.controller.getCurrentFrame();
    for (const name of BUTTONS) {
      const held = this.directions.has(name as Direction) || pointer.held.has(name as NovemberPointerAction);
      this.heldFrames.set(name, held ? (this.heldFrames.get(name) ?? 0) + 1 : 0);
    }
    this.current = this.buildFrame(pointer);
  }

  /** 兼容按渲染帧采样的调用方；固定步引擎应使用 sample()/consume()。 */
  poll(): InputFrame {
    const frame = this.sample();
    this.consume();
    return frame;
  }

  clear(): void {
    this.controller.reset();
    this.directions.clear();
    this.pressedDirections.clear();
    this.releasedDirections.clear();
    for (const name of BUTTONS) this.heldFrames.set(name, 0);
    this.current = this.buildFrame(this.controller.getCurrentFrame());
  }

  destroy(): void {
    this.controller.destroy();
    this.target = null;
    this.clear();
  }

  detach(): void { this.destroy(); }

  private buildFrame(pointer: PointerInputFrame<NovemberPointerAction>): InputFrame {
    const buttons = Object.fromEntries(BUTTONS.map(name => {
      const direction = DIRECTIONS.includes(name as Direction);
      const pressed = direction
        ? this.pressedDirections.has(name as Direction)
        : pointer.pressed.has(name as NovemberPointerAction);
      const released = direction
        ? this.releasedDirections.has(name as Direction)
        : pointer.released.has(name as NovemberPointerAction);
      const held = direction
        ? this.directions.has(name as Direction)
        : pointer.held.has(name as NovemberPointerAction);
      const state: ButtonState = {
        pressed, released, held,
        heldFrames: held ? this.heldFrames.get(name) ?? 0 : 0,
      };
      return [name, state];
    })) as Record<ButtonName, ButtonState>;
    return { frame: this.frame, buttons, stick: { ...pointer.move }, rawStick: { ...pointer.move } };
  }
}

export function createPointerInputManager(options: PointerInputManagerOptions): PointerInputManager {
  return new PointerInputManager(options);
}
