/** 动画状态机定义 */

import type { AnimState, AnimData, FrameData, CancelRule, CancelCondition, FrameEvent } from '../types';

/** 预定义动画状态（通用） */
export const COMMON_STATES = {
  IDLE: 'idle',
  WALK: 'walk',
  RUN: 'run',
  JUMP_START: 'jump-start',
  JUMP_RISE: 'jump-rise',
  JUMP_FALL: 'jump-fall',
  JUMP_LAND: 'jump-land',
  DASH: 'dash',
  ATTACK_LIGHT: 'attack-light',
  ATTACK_HEAVY: 'attack-heavy',
  ATTACK_AIR: 'attack-air',
  PARRY_SUCCESS: 'parry-success',
  PARRY_FAIL: 'parry-fail',
  SKILL_1: 'skill-1',
  SKILL_2: 'skill-2',
  HURT: 'hurt',
  HURT_AIR: 'hurt-air',
  KNOCKBACK: 'knockback',
  LAUNCH: 'launch',
  DOWN: 'down',
  GETUP: 'getup',
  DEATH: 'death',
  CLIMB: 'climb',
  SWIM: 'swim',
  CROUCH: 'crouch',
  CRAWL: 'crawl',
} as const;

/** 状态机配置 */
export interface StateMachineConfig {
  initial: string;
  states: Record<string, AnimData>;
  cancelRules: CancelRule[];
  globalTransitions: GlobalTransition[];
}

export interface GlobalTransition {
  from: string | '*';
  to: string;
  condition: TransitionCondition;
  priority: number;
}

export type TransitionCondition =
  | { type: 'input', button: string, state: 'pressed' | 'released' | 'held' }
  | { type: 'physics', property: 'grounded' | 'velY' | 'speed', operator: '>' | '<' | '=' | '!=', value: number }
  | { type: 'combat', property: 'hp' | 'meter' | 'hitstun' | 'invinc', operator: '>' | '<' | '=' | '!=', value: number }
  | { type: 'animation', property: 'frame' | 'event', operator: '=' | '>', value: string | number }
  | { type: 'custom', fn: (ctx: AnimContext) => boolean };

export interface AnimContext {
  state: AnimState;
  input: any;           // InputFrame
  physics: any;         // PhysicsBody
  combat: any;          // CombatState
  frame: number;
  rng: any;
}

/** 状态机实例 */
export class AnimationStateMachine {
  config: StateMachineConfig;
  currentState: string;
  stateData: AnimData;
  frameIndex: number;
  frameTime: number;
  eventsFired: Set<string>;
  cancelWindow: boolean;
  
  constructor(config: StateMachineConfig) {
    this.config = config;
    this.currentState = config.initial;
    this.stateData = config.states[config.initial]!;
    this.frameIndex = 0;
    this.frameTime = 0;
    this.eventsFired = new Set();
    this.cancelWindow = false;
  }
  
  /** 切换状态 */
  transition(to: string, resetFrame = true): boolean {
    if (!this.config.states[to]) return false;
    if (this.currentState === to && !resetFrame) return true;
    
    // 检查取消规则
    if (!resetFrame && !this.canCancel(to)) return false;
    
    this.currentState = to;
    this.stateData = this.config.states[to];
    if (resetFrame) {
      this.frameIndex = 0;
      this.frameTime = 0;
    }
    this.eventsFired.clear();
    this.updateCancelWindow();
    return true;
  }
  
  /** 检查是否可取消到目标状态 */
  canCancel(to: string, ctx?: AnimContext): boolean {
    for (const rule of this.config.cancelRules) {
      if (rule.from === this.currentState && rule.to.includes(to)) {
        const [start, end] = rule.window;
        if (this.frameIndex >= start && this.frameIndex <= end) {
          return !rule.conditions || rule.conditions.every(c => this.checkCondition(c, ctx));
        }
      }
    }
    return false;
  }

  checkCondition(cond: CancelCondition, ctx?: AnimContext): boolean {
    switch (cond.type) {
      case 'on-hit': return ctx?.state.lastAttackResult === 'hit';
      case 'on-block': return ctx?.state.lastAttackResult === 'block';
      case 'on-whiff': return ctx?.state.lastAttackResult === 'whiff';
      case 'meter': return (ctx?.combat?.meter ?? 0) >= cond.min;
      default: return false;
    }
  }
  
  /** 逐帧推进 */
  tick(dt: number, ctx: AnimContext): FrameEvent[] {
    if (!this.stateData) return [];
    
    const frame = this.stateData.frames[this.frameIndex];
    if (!frame) {
      // 动画结束
      if (this.stateData.loop) {
        this.frameIndex = 0;
        this.frameTime = 0;
        this.eventsFired.clear();
        return this.tick(dt, ctx);
      }
      return [];
    }
    
    this.frameTime += dt * this.stateData.speed;
    const fired: FrameEvent[] = [];
    
    // 检查事件帧
    for (const event of frame.events) {
      const eventId = `${this.currentState}-${this.frameIndex}-${event.type}`;
      if (!this.eventsFired.has(eventId)) {
        if (!event.once || !this.eventsFired.has(eventId)) {
          this.eventsFired.add(eventId);
          fired.push(event);
        }
      }
    }
    
    // 全局事件
    for (const [key, events] of Object.entries(this.stateData.events)) {
      if (key === this.frameIndex.toString()) {
        for (const event of events) {
          const eventId = `${this.currentState}-global-${event.type}`;
          if (!this.eventsFired.has(eventId)) {
            fired.push(event);
            this.eventsFired.add(eventId);
          }
        }
      }
    }
    
    // 推进帧
    if (this.frameTime >= frame.duration) {
      this.frameTime -= frame.duration;
      this.frameIndex++;
      this.updateCancelWindow();
    }
    
    return fired;
  }
  
  updateCancelWindow() {
    const frame = this.stateData.frames[this.frameIndex];
    this.cancelWindow = frame?.cancelable || false;
  }
  
  /** 获取当前帧数据 */
  getCurrentFrame(): FrameData | null {
    return this.stateData.frames[this.frameIndex] || null;
  }
  
  /** 获取当前攻击盒 */
  getHitboxes() {
    return this.getCurrentFrame()?.hitboxes || [];
  }
  
  /** 获取当前受击盒 */
  getHurtboxes() {
    return this.getCurrentFrame()?.hurtboxes || [];
  }
  
  /** 重置到初始状态 */
  reset() {
    this.currentState = this.config.initial;
    this.stateData = this.config.states[this.config.initial]!;
    this.frameIndex = 0;
    this.frameTime = 0;
    this.eventsFired.clear();
    this.updateCancelWindow();
  }
}

/** 创建通用取消规则 */
export function createCancelRules(): CancelRule[] {
  return [
    // 普攻取消
    { from: 'attack-light', to: ['attack-light', 'attack-heavy', 'dash', 'jump-start'], window: [3, 8], conditions: [{ type: 'on-hit' }] },
    { from: 'attack-heavy', to: ['dash', 'jump-start'], window: [8, 15], conditions: [{ type: 'on-hit' }] },
    // 跳跃取消
    { from: 'jump-start', to: ['dash', 'attack-air'], window: [0, 4] },
    // 冲刺取消
    { from: 'dash', to: ['attack-light', 'jump-start'], window: [5, 12] },
    // 受击取消（击飞/倒地不可取消）
    { from: 'hurt', to: ['dash', 'jump-start'], window: [6, 20] },
  ];
}