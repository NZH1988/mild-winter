/** 帧数据结构与标准动画预设 */

import type { AnimData, FrameData, Hitbox, Hurtbox, Pushbox, FrameEvent } from '../types';

/** 标准帧率：60 FPS */
export const FRAME_RATE = 60;
export const FRAME_DT = 1 / FRAME_RATE;

/** 创建帧数据 */
export function frame(
  duration: number,
  hitboxes: Hitbox[] = [],
  hurtboxes: Hurtbox[] = [],
  pushboxes: Pushbox[] = [],
  events: FrameEvent[] = [],
  cancelable = false
): FrameData {
  return { duration: duration / FRAME_RATE, hitboxes, hurtboxes, pushboxes, events, cancelable };
}

/** 创建动画数据 */
export function anim(
  name: string,
  frames: FrameData[],
  loop = false,
  speed = 1,
  events: Record<string, FrameEvent[]> = {}
): AnimData {
  return { name, frames, loop, speed, events };
}

/** 常用攻击盒预设 */
export const HITBOX_PRESETS = {
  /** 轻攻击：小范围、低击退 */
  light: (offset: Partial<{ x: number; y: number }> = {}): Hitbox => ({
    id: 'light',
    shape: 'aabb',
    offset: { x: 20, y: -10, ...offset },
    size: { x: 30, y: 20 },
    damage: 10,
    knockback: { x: 150, y: -50 },
    hitstun: 8,
    hitpause: 4,
    properties: [],
  }),

  /** 重攻击：大范围、高击退、破甲 */
  heavy: (offset: Partial<{ x: number; y: number }> = {}): Hitbox => ({
    id: 'heavy',
    shape: 'aabb',
    offset: { x: 35, y: -15, ...offset },
    size: { x: 50, y: 35 },
    damage: 25,
    knockback: { x: 300, y: -100 },
    hitstun: 16,
    hitpause: 8,
    properties: ['armor-break'],
  }),

  /** 空中攻击：向下判定 */
  air: (offset: Partial<{ x: number; y: number }> = {}): Hitbox => ({
    id: 'air',
    shape: 'aabb',
    offset: { x: 15, y: 10, ...offset },
    size: { x: 25, y: 30 },
    damage: 15,
    knockback: { x: 100, y: 200 },
    hitstun: 12,
    hitpause: 6,
    properties: ['launch'],
  }),

  /** 冲刺攻击：前向长条 */
  dash: (offset: Partial<{ x: number; y: number }> = {}): Hitbox => ({
    id: 'dash',
    shape: 'aabb',
    offset: { x: 40, y: -5, ...offset },
    size: { x: 45, y: 20 },
    damage: 18,
    knockback: { x: 200, y: -30 },
    hitstun: 10,
    hitpause: 5,
    properties: ['slide'],
  }),
};

/** 常用受击盒预设 */
export const HURTBOX_PRESETS = {
  body: (offset: Partial<{ x: number; y: number }> = {}): Hurtbox => ({
    id: 'body',
    shape: 'aabb',
    offset: { x: 0, y: -10, ...offset },
    size: { x: 20, y: 35 },
    invulnerable: false,
    armor: 0,
    properties: ['body'],
  }),
  head: (offset: Partial<{ x: number; y: number }> = {}): Hurtbox => ({
    id: 'head',
    shape: 'aabb',
    offset: { x: 0, y: -35, ...offset },
    size: { x: 18, y: 18 },
    invulnerable: false,
    armor: 0,
    properties: ['head'],
  }),
  foot: (offset: Partial<{ x: number; y: number }> = {}): Hurtbox => ({
    id: 'foot',
    shape: 'aabb',
    offset: { x: 0, y: 25, ...offset },
    size: { x: 15, y: 10 },
    invulnerable: false,
    armor: 0,
    properties: ['foot'],
  }),
  invulnerable: (): Hurtbox => ({
    id: 'invuln',
    shape: 'aabb',
    offset: { x: 0, y: 0 },
    size: { x: 30, y: 50 },
    invulnerable: true,
    armor: 999,
    properties: [],
  }),
};

/** 常用推挤盒 */
export const PUSHBOX_PRESETS = {
  body: (): Pushbox => ({
    id: 'push',
    shape: 'aabb',
    offset: { x: 0, y: -10 },
    size: { x: 18, y: 35 },
  }),
};

/** 标准事件帧 */
export const EVENT_PRESETS = {
  sfx: (name: string, volume = 1): FrameEvent => ({
    type: 'sfx',
    data: { name, volume },
    once: true,
  }),
  vfx: (name: string, offset: { x: number; y: number } = { x: 0, y: 0 }): FrameEvent => ({
    type: 'vfx',
    data: { name, offset },
    once: true,
  }),
  shake: (intensity: number, duration: number): FrameEvent => ({
    type: 'shake',
    data: { intensity, duration },
    once: true,
  }),
  spawn: (entityId: string, offset: { x: number; y: number }): FrameEvent => ({
    type: 'spawn',
    data: { entityId, offset },
    once: true,
  }),
  cancelWindow: (start: number, end: number): FrameEvent => ({
    type: 'cancel-window',
    data: { start, end },
    once: false,
  }),
  invincStart: (): FrameEvent => ({
    type: 'invinc-start',
    data: {},
    once: true,
  }),
  invincEnd: (): FrameEvent => ({
    type: 'invinc-end',
    data: {},
    once: true,
  }),
};

/** 标准动画预设（60 FPS） */
export const ANIM_PRESETS = {
  /** 待机：循环、2 帧呼吸 */
  idle: anim('idle', [
    frame(30, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(30, [], [HURTBOX_PRESETS.body({ y: -11 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], true),
  
  /** 行走：6 帧循环 */
  walk: anim('walk', [
    frame(5, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(5, [], [HURTBOX_PRESETS.body({ y: -9 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(5, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(5, [], [HURTBOX_PRESETS.body({ y: -11 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(5, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(5, [], [HURTBOX_PRESETS.body({ y: -9 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], true),
  
  /** 跑步：4 帧循环、更快 */
  run: anim('run', [
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(3, [], [HURTBOX_PRESETS.body({ y: -8 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(3, [], [HURTBOX_PRESETS.body({ y: -10 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], true, 1.5),
  
  /** 跳跃起跳：单次 */
  'jump-start': anim('jump-start', [
    frame(2, [], [HURTBOX_PRESETS.body({ y: -15 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('jump')]),
    frame(2, [], [HURTBOX_PRESETS.body({ y: -20 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  /** 上升：循环直到速度向下 */
  'jump-rise': anim('jump-rise', [
    frame(4, [], [HURTBOX_PRESETS.body({ y: -18 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body({ y: -16 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], true),
  
  /** 下落：循环直到着地 */
  'jump-fall': anim('jump-fall', [
    frame(4, [], [HURTBOX_PRESETS.body({ y: -12 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body({ y: -10 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], true),
  
  /** 落地缓冲：单次、可取消 */
  'jump-land': anim('jump-land', [
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('land'), EVENT_PRESETS.shake(2, 4)]),
    frame(4, [], [HURTBOX_PRESETS.body({ y: -5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.cancelWindow(2, 8)]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  /** 冲刺：单次、无敌帧 */
  dash: anim('dash', [
    frame(1, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincStart(), EVENT_PRESETS.sfx('dash'), EVENT_PRESETS.vfx('dash-trail')]),
    frame(6, [HITBOX_PRESETS.dash()], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()]),
    frame(3, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincEnd()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.cancelWindow(2, 6)]),
  ], false),
  
  /** 轻攻击：3 段连击 */
  'attack-light-1': anim('attack-light-1', [
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(2, [HITBOX_PRESETS.light()], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('slash'), EVENT_PRESETS.cancelWindow(2, 6)]),
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  'attack-light-2': anim('attack-light-2', [
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(2, [HITBOX_PRESETS.light({ x: 25, y: -5 })], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('slash'), EVENT_PRESETS.cancelWindow(2, 6)]),
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  'attack-light-3': anim('attack-light-3', [
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(2, [HITBOX_PRESETS.light({ x: 30, y: 0 })], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('slash-heavy'), EVENT_PRESETS.shake(3, 6)]),
    frame(5, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(6, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  /** 重攻击：蓄力、破甲 */
  'attack-heavy': anim('attack-heavy', [
    frame(8, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.vfx('charge')]),
    frame(2, [HITBOX_PRESETS.heavy()], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('heavy-hit'), EVENT_PRESETS.shake(6, 10)]),
    frame(10, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  /** 空中攻击 */
  'attack-air': anim('attack-air', [
    frame(2, [], [HURTBOX_PRESETS.body({ y: -5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(3, [HITBOX_PRESETS.air()], [HURTBOX_PRESETS.body({ y: 5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('air-slash'), EVENT_PRESETS.cancelWindow(2, 4)]),
    frame(4, [], [HURTBOX_PRESETS.body({ y: -5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body({ y: -5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
  
  /** 射击：单次动作，实际命中由固定步 hitscan 结算 */
  shoot: anim('shoot', [
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('shot'), EVENT_PRESETS.vfx('muzzle-flash')]),
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(3, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),

  /** 精准格挡成功：表现状态，实际时长由 CombatState.counterWindowFrames 与 hit-pause 驱动。 */
  'parry-success': anim('parry-success', [
    frame(2, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('parry'), EVENT_PRESETS.sfx('parry-counter', 0.8), EVENT_PRESETS.vfx('parry-success')], true),
    frame(20, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [], true),
  ], false),

  /** 格挡破碎：表现状态，实际硬直时长由 CombatState.parryFailFrames/hitstunFrames 驱动。 */
  'parry-fail': anim('parry-fail', [
    frame(1, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.sfx('guard-break'), EVENT_PRESETS.vfx('parry-fail')]),
    frame(14, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),

  /** 受击：硬直、闪白 */
  hurt: anim('hurt', [
    frame(1, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincStart(), EVENT_PRESETS.sfx('hurt'), EVENT_PRESETS.vfx('hit-flash')]),
    frame(8, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincEnd(), EVENT_PRESETS.cancelWindow(2, 8)]),
  ], false),
  
  /** 击飞：空中无法操作 */
  launch: anim('launch', [
    frame(1, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincStart()]),
    frame(20, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()]),
    frame(6, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincEnd()]),
  ], false),
  
  /** 倒地：不可取消 */
  down: anim('down', [
    frame(1, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincStart(), EVENT_PRESETS.sfx('down')]),
    frame(30, [], [HURTBOX_PRESETS.invulnerable()], [PUSHBOX_PRESETS.body()]),
    frame(10, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(10, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()], [EVENT_PRESETS.invincEnd()]),
  ], false),
  
  /** 起身：单次 */
  getup: anim('getup', [
    frame(4, [], [HURTBOX_PRESETS.body({ y: -5 }), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
    frame(4, [], [HURTBOX_PRESETS.body(), HURTBOX_PRESETS.head()], [PUSHBOX_PRESETS.body()]),
  ], false),
};

/** 按角色定制的动画表 */
export interface CharacterAnimTable {
  [animName: string]: AnimData;
}

export function createCharacterAnimTable(overrides: Partial<CharacterAnimTable> = {}): CharacterAnimTable {
  return { ...ANIM_PRESETS, ...overrides };
}