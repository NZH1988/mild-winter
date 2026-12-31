/** December Pointer Events 适配器：虚拟摇杆与动作按钮 -> 既有 InputFrame。 */

import {
  PointerInputController,
  type PointerEventTarget,
  type PointerInputFrame,
  type VirtualActionButton,
  type VirtualStick,
} from '@mildwinter/shared/pointer-input';
import type { InputFrame } from '../types.js';
import type { ActionName } from './index.js';

export type {
  PointerEventLike, PointerEventTarget, PointerInputControllerOptions, PointerInputFrame,
  PointerVec2, VirtualActionButton, VirtualStick,
} from '@mildwinter/shared/pointer-input';

export interface PointerInputManagerOptions {
  target: PointerEventTarget;
  movement: VirtualStick;
  actions: readonly VirtualActionButton<ActionName>[];
}

function emptyFrame(timestamp = 0): InputFrame {
  return { move: { x: 0, y: 0 }, jump: false, attack: false, special: false, dash: false, guard: false, reload: false, interact: false, timestamp };
}

/**
 * 可直接传给 GameEngine.setInputManager()。sample()  latch 动作边沿，固定步后由
 * consume() 清除；guard 使用 held。指针状态不进入引擎快照、回放或 checksum。
 */
export class PointerInputManager {
  private readonly controller: PointerInputController<ActionName>;
  private target: PointerEventTarget | null;
  private current = emptyFrame();

  constructor(options: PointerInputManagerOptions) {
    this.controller = new PointerInputController({ target: options.target, layout: { movement: options.movement, actions: options.actions } });
    this.target = options.target;
  }

  attach(target: PointerEventTarget = this.target as PointerEventTarget): void {
    if (!target) return;
    this.controller.attach(target);
    this.target = target;
  }

  isAttached(): boolean { return this.controller.isAttached(); }

  sample(timestamp = 0): InputFrame {
    const pointer = this.controller.sample();
    this.current = this.buildFrame(pointer, timestamp);
    return structuredClone(this.current);
  }

  getCurrentFrame(): InputFrame { return structuredClone(this.current); }

  consume(): void {
    this.controller.consume();
    this.current = this.buildFrame(this.controller.getCurrentFrame(), this.current.timestamp);
  }

  poll(timestamp = 0): InputFrame {
    const frame = this.sample(timestamp);
    this.consume();
    return frame;
  }

  clear(): void {
    this.controller.reset();
    this.current = emptyFrame(this.current.timestamp);
  }

  destroy(): void {
    this.controller.destroy();
    this.target = null;
    this.clear();
  }

  detach(): void { this.destroy(); }

  private buildFrame(pointer: PointerInputFrame<ActionName>, timestamp: number): InputFrame {
    return {
      move: { ...pointer.move },
      jump: pointer.pressed.has('jump'), attack: pointer.pressed.has('attack'),
      special: pointer.pressed.has('special'), dash: pointer.pressed.has('dash'),
      guard: pointer.held.has('guard'), reload: pointer.pressed.has('reload'),
      interact: pointer.pressed.has('interact'), timestamp,
    };
  }
}

export function createPointerInputManager(options: PointerInputManagerOptions): PointerInputManager {
  return new PointerInputManager(options);
}
