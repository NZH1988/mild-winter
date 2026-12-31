/** January Pointer Events 适配器：移动/视角虚拟摇杆与动作按钮 -> 既有 InputFrame。 */

import { PointerInputController } from '@mildwinter/shared/pointer-input';
import type { PointerEventTarget, PointerInputFrame, VirtualActionButton, VirtualStick } from '@mildwinter/shared/pointer-input';
import { emptyInput } from '../types.js';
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
  /** 可选第二摇杆；直接采样为 InputFrame.look，不修改相机或模拟状态。 */
  look?: VirtualStick;
}

/**
 * 与既有 InputManager 一样在渲染帧 poll()，由游戏层 queueInput() 送入固定步。
 * poll() 消费一次动作边沿；指针 ID、捕获和坐标不进入快照、回放或 checksum。
 */
export class PointerInputManager {
  private readonly controller: PointerInputController<ActionName>;
  private target: PointerEventTarget | null;
  private current: InputFrame = emptyInput();

  constructor(options: PointerInputManagerOptions) {
    this.controller = new PointerInputController({
      target: options.target,
      // W-120：不写 undefined 值（D-025 采甲：构造点条件展开，缺省即缺键）
      layout: {
        movement: options.movement,
        actions: options.actions,
        ...(options.look !== undefined ? { look: options.look } : {}),
      },
    });
    this.target = options.target;
  }

  attach(target: PointerEventTarget = this.target as PointerEventTarget): void {
    if (!target) return;
    this.controller.attach(target);
    this.target = target;
  }

  isAttached(): boolean { return this.controller.isAttached(); }

  sample(timestamp = 0): InputFrame {
    this.current = this.buildFrame(this.controller.sample(), timestamp);
    return structuredClone(this.current);
  }

  getCurrentFrame(): InputFrame { return structuredClone(this.current); }

  consume(): void {
    this.controller.consume();
    this.current = this.buildFrame(this.controller.getCurrentFrame(), this.current.timestamp);
  }

  /**
   * W-120（2026-12-13 小美裁定 B）：默认 timestamp 由「墙钟毫秒」改为 0。
   * 理由与 InputManager.poll 同款：timestamp 语义是逻辑帧号而非墙钟毫秒；
   * 墙钟进回放会导致重放不一致；本模块其余采样函数默认值本就是 0。
   * 仓内调用点全部显式传值（运行时零变化），只有外部「不传参调 poll」时变为 0。
   */
  poll(timestamp = 0): InputFrame {
    const frame = this.sample(timestamp);
    this.consume();
    return frame;
  }

  clear(): void {
    this.controller.reset();
    this.current = emptyInput();
  }

  destroy(): void {
    this.controller.destroy();
    this.target = null;
    this.clear();
  }

  detach(): void { this.destroy(); }

  private buildFrame(pointer: PointerInputFrame<ActionName>, timestamp: number): InputFrame {
    return {
      move: { x: pointer.move.x, y: pointer.move.y === 0 ? 0 : -pointer.move.y },
      look: { ...pointer.look },
      jump: pointer.pressed.has('jump'),
      attack: pointer.pressed.has('attack'),
      special: pointer.pressed.has('special'),
      dash: pointer.pressed.has('dash'),
      guard: pointer.held.has('guard'),
      reload: pointer.pressed.has('reload'),
      timestamp,
    };
  }
}

export function createPointerInputManager(options: PointerInputManagerOptions): PointerInputManager {
  return new PointerInputManager(options);
}
