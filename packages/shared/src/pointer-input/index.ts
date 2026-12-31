/** DOM Pointer Events 控件状态机；不依赖 document，也不进入任何引擎快照。 */

export interface PointerVec2 { x: number; y: number }

/** 只读取 PointerEvent 的这些字段，测试可直接注入普通对象。 */
export interface PointerEventLike {
  pointerId: number;
  pointerType?: string;
  clientX: number;
  clientY: number;
  button?: number;
  isPrimary?: boolean;
  preventDefault(): void;
}

/**
 * headless 环境下的最小事件形状：只用到 type 与 preventDefault 两个成员。
 * 不依赖 DOM lib，也不引入 Node 的全局 Event —— 共享层只声明自己真正用到的字段。
 */
export interface PointerEventBase {
  readonly type: string;
  preventDefault(): void;
}

/** 最小监听器签名：语义等价于 DOM 的 EventListener，但不带任何 DOM 类型。 */
export type PointerEventListener = (event: PointerEventBase) => void;

/** Element/Window 可直接传入；测试也可用仅实现 add/remove 的假目标。 */
export interface PointerEventTarget {
  addEventListener(type: string, listener: PointerEventListener, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: PointerEventListener, options?: { passive?: boolean }): void;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  hasPointerCapture?(pointerId: number): boolean;
}

export interface VirtualStick {
  center: PointerVec2;
  radius: number;
  deadzone?: number;
}

export interface VirtualActionButton<Action extends string> {
  action: Action;
  center: PointerVec2;
  radius: number;
}

export interface PointerControlLayout<Action extends string> {
  movement: VirtualStick;
  actions: readonly VirtualActionButton<Action>[];
  look?: VirtualStick;
}

export interface PointerInputFrame<Action extends string> {
  move: PointerVec2;
  look: PointerVec2;
  pressed: ReadonlySet<Action>;
  released: ReadonlySet<Action>;
  held: ReadonlySet<Action>;
  activePointers: number;
}

export interface PointerInputControllerOptions<Action extends string> {
  target: PointerEventTarget;
  layout: PointerControlLayout<Action>;
}

type Role<Action extends string> =
  | { kind: 'movement' | 'look' }
  | { kind: 'action'; action: Action };

const POINTER_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const;
const LISTENER_OPTIONS: { passive: boolean } = { passive: false };
const ZERO: PointerVec2 = { x: 0, y: 0 };

function copyVec(value: PointerVec2): PointerVec2 { return { x: value.x, y: value.y }; }

function stickValue(stick: VirtualStick, point: PointerVec2): PointerVec2 {
  const dx = point.x - stick.center.x;
  const dy = point.y - stick.center.y;
  const magnitude = Math.hypot(dx, dy);
  const deadzone = stick.deadzone ?? 0;
  if (magnitude <= deadzone || magnitude === 0) return { ...ZERO };
  const scale = Math.min(1, magnitude / stick.radius) / magnitude;
  return { x: dx * scale, y: dy * scale };
}

function validateStick(stick: VirtualStick, name: string): void {
  if (!Number.isFinite(stick.center.x) || !Number.isFinite(stick.center.y)
    || !Number.isFinite(stick.radius) || stick.radius <= 0
    || !Number.isFinite(stick.deadzone ?? 0) || (stick.deadzone ?? 0) < 0 || (stick.deadzone ?? 0) >= stick.radius) {
    throw new Error(`${name} 必须具有有限中心、正半径和小于半径的死区`);
  }
}

/**
 * 多指针控件适配器。按下边沿 latch 到 consume()；同一动作由多个指针按住时，
 * 只有首个指针按下和最后一个指针释放才产生动作边沿。
 */
export class PointerInputController<Action extends string = string> {
  private target: PointerEventTarget | null = null;
  private readonly layout: PointerControlLayout<Action>;
  private readonly roles = new Map<number, Role<Action>>();
  private readonly actionPointers = new Map<Action, Set<number>>();
  private readonly pressed = new Set<Action>();
  private readonly released = new Set<Action>();
  private readonly held = new Set<Action>();
  private movementPoint: PointerVec2 = { ...ZERO };
  private lookPoint: PointerVec2 = { ...ZERO };
  private current: PointerInputFrame<Action> = this.buildFrame();
  private attached = false;

  constructor(options: PointerInputControllerOptions<Action>) {
    validateStick(options.layout.movement, 'movement');
    if (options.layout.look) validateStick(options.layout.look, 'look');
    for (const button of options.layout.actions) {
      if (!button.action || !Number.isFinite(button.center.x) || !Number.isFinite(button.center.y)
        || !Number.isFinite(button.radius) || button.radius <= 0) {
        throw new Error('动作按钮必须具有有效 action、有限中心和正半径');
      }
    }
    this.layout = {
      movement: { ...options.layout.movement, center: copyVec(options.layout.movement.center) },
      actions: options.layout.actions.map(button => ({ ...button, center: copyVec(button.center) })),
      // 修法 A（exactOptionalPropertyTypes）：look 缺席时根本不写这个键，
      // 而不是显式塞 undefined —— 不污染类型声明，运行时也不再产生「键存在但值为 undefined」的歧义。
      ...(options.layout.look ? { look: { ...options.layout.look, center: copyVec(options.layout.look.center) } } : {}),
    };
    this.attach(options.target);
  }

  attach(target: PointerEventTarget = this.target as PointerEventTarget): void {
    if (!target) return;
    if (this.attached && this.target === target) return;
    if (this.attached) this.destroy();
    this.target = target;
    for (const type of POINTER_EVENTS) target.addEventListener(type, this.onPointerEvent, LISTENER_OPTIONS);
    target.addEventListener('blur', this.onBlur);
    this.attached = true;
  }

  isAttached(): boolean { return this.attached; }

  /** 失焦、 destroy 或控件重置时丢弃所有指针，不留下按住状态。 */
  reset(): void {
    const pointerIds = [...this.roles.keys()];
    this.roles.clear();
    this.actionPointers.clear();
    this.pressed.clear();
    this.released.clear();
    this.held.clear();
    this.movementPoint = { ...ZERO };
    this.lookPoint = { ...ZERO };
    for (const pointerId of pointerIds) this.releaseCapture(pointerId);
    this.current = this.buildFrame();
  }

  destroy(): void {
    const target = this.target;
    this.reset();
    if (target) {
      for (const type of POINTER_EVENTS) target.removeEventListener(type, this.onPointerEvent, LISTENER_OPTIONS);
      target.removeEventListener('blur', this.onBlur);
    }
    this.target = null;
    this.attached = false;
  }

  /** detach 是 destroy 的语义别名，便于接入既有 InputManager 生命周期。 */
  detach(): void { this.destroy(); }

  sample(): PointerInputFrame<Action> {
    this.current = this.buildFrame();
    return this.copyFrame(this.current);
  }

  getCurrentFrame(): PointerInputFrame<Action> { return this.copyFrame(this.current); }

  /** 只在固定步消费时调用；不会清掉 held，也不会吞掉按下后立即抬起的事件。 */
  consume(): void {
    this.pressed.clear();
    this.released.clear();
    this.current = this.buildFrame();
  }

  private buildFrame(): PointerInputFrame<Action> {
    const movement = [...this.roles.values()].some(role => role.kind === 'movement');
    const look = [...this.roles.values()].some(role => role.kind === 'look');
    return {
      move: movement ? stickValue(this.layout.movement, this.movementPoint) : { ...ZERO },
      look: look && this.layout.look ? stickValue(this.layout.look, this.lookPoint) : { ...ZERO },
      pressed: new Set(this.pressed),
      released: new Set(this.released),
      held: new Set(this.held),
      activePointers: this.roles.size,
    };
  }

  private copyFrame(frame: PointerInputFrame<Action>): PointerInputFrame<Action> {
    return {
      move: copyVec(frame.move), look: copyVec(frame.look),
      pressed: new Set(frame.pressed), released: new Set(frame.released), held: new Set(frame.held),
      activePointers: frame.activePointers,
    };
  }

  private onPointerEvent = (event: PointerEventBase): void => {
    event.preventDefault();
    const pointer = event as unknown as PointerEventLike;
    if (!Number.isFinite(pointer.pointerId)) return;
    switch (event.type) {
      case 'pointerdown': this.onPointerDown(pointer); break;
      case 'pointermove': this.onPointerMove(pointer); break;
      case 'pointerup': this.finishPointer(pointer.pointerId, false); break;
      case 'pointercancel': this.finishPointer(pointer.pointerId, true); break;
      case 'lostpointercapture': this.finishPointer(pointer.pointerId, true); break;
    }
  };

  private onBlur = (): void => { this.reset(); };

  private onPointerDown(pointer: PointerEventLike): void {
    if (pointer.button !== undefined && pointer.button !== 0) return;
    if (this.roles.has(pointer.pointerId) || !Number.isFinite(pointer.clientX) || !Number.isFinite(pointer.clientY)) return;
    const role = this.hitTest(pointer.clientX, pointer.clientY);
    if (!role) return;
    this.roles.set(pointer.pointerId, role);
    if (role.kind === 'movement') this.movementPoint = { x: pointer.clientX, y: pointer.clientY };
    if (role.kind === 'look') this.lookPoint = { x: pointer.clientX, y: pointer.clientY };
    if (role.kind === 'action') {
      let pointers = this.actionPointers.get(role.action);
      if (!pointers) {
        pointers = new Set();
        this.actionPointers.set(role.action, pointers);
      }
      if (pointers.size === 0) {
        this.pressed.add(role.action);
        this.released.delete(role.action);
        this.held.add(role.action);
      }
      pointers.add(pointer.pointerId);
    }
    this.capture(pointer.pointerId);
    this.current = this.buildFrame();
  }

  private onPointerMove(pointer: PointerEventLike): void {
    const role = this.roles.get(pointer.pointerId);
    if (!role || !Number.isFinite(pointer.clientX) || !Number.isFinite(pointer.clientY)) return;
    if (role.kind === 'movement') this.movementPoint = { x: pointer.clientX, y: pointer.clientY };
    if (role.kind === 'look') this.lookPoint = { x: pointer.clientX, y: pointer.clientY };
    this.current = this.buildFrame();
  }

  private finishPointer(pointerId: number, cancelled: boolean): void {
    const role = this.roles.get(pointerId);
    if (!role) return;
    this.roles.delete(pointerId);
    this.releaseCapture(pointerId);
    if (role.kind === 'movement') this.movementPoint = { ...ZERO };
    if (role.kind === 'look') this.lookPoint = { ...ZERO };
    if (role.kind === 'action') {
      const pointers = this.actionPointers.get(role.action);
      pointers?.delete(pointerId);
      if (pointers?.size === 0) {
        this.actionPointers.delete(role.action);
        if (cancelled) {
          const discardedPress = this.pressed.delete(role.action);
          if (!discardedPress && this.held.has(role.action)) this.released.add(role.action);
        } else if (this.held.has(role.action)) {
          this.released.add(role.action);
        }
        this.held.delete(role.action);
      }
    }
    this.current = this.buildFrame();
  }

  private hitTest(x: number, y: number): Role<Action> | null {
    const hasRole = (kind: 'movement' | 'look'): boolean => [...this.roles.values()].some(role => role.kind === kind);
    const candidates: Array<{ role: Role<Action>; distance: number }> = [];
    const consider = (role: Role<Action>, center: PointerVec2, radius: number): void => {
      const distance = Math.hypot(x - center.x, y - center.y);
      if (distance <= radius) candidates.push({ role, distance });
    };
    if (!hasRole('movement')) consider({ kind: 'movement' }, this.layout.movement.center, this.layout.movement.radius);
    if (this.layout.look && !hasRole('look')) consider({ kind: 'look' }, this.layout.look.center, this.layout.look.radius);
    for (const button of this.layout.actions) consider({ kind: 'action', action: button.action }, button.center, button.radius);
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates[0]?.role ?? null;
  }

  private capture(pointerId: number): void {
    try { this.target?.setPointerCapture?.(pointerId); } catch { /* 指针可能已在浏览器派发事件前结束 */ }
  }

  private releaseCapture(pointerId: number): void {
    try {
      if (this.target?.hasPointerCapture?.(pointerId)) this.target.releasePointerCapture?.(pointerId);
      else if (!this.target?.hasPointerCapture) this.target?.releasePointerCapture?.(pointerId);
    } catch { /* cancel 后浏览器可能已经自动释放 */ }
  }
}
