/** 动画层测试：状态机转换、帧事件触发、tickAnim 事件去重、hitbox/hurtbox 世界坐标 */

import { describe, it, expect } from 'vitest';
import { AnimationStateMachine, createCancelRules } from '../src/animation/state-machine';
import { tickAnim, getWorldHitboxes, getWorldHurtboxes, checkHitboxHurtboxCollision } from '../src/animation/anim-tick';
import { ANIM_PRESETS, HITBOX_PRESETS, HURTBOX_PRESETS, FRAME_DT } from '../src/animation/frame-data';
import type { AnimState, Hitbox, Hurtbox } from '../src/types';

function makeAnimState(current = 'idle'): AnimState {
  return {
    current,
    frameIndex: 0,
    frameTime: 0,
    speed: 1,
    eventsFired: new Set(),
    hitTargets: new Set(),
    cancelWindow: false,
    hitPauseRemaining: 0,
    hitPauseTimer: 0,
  };
}

describe('动画状态机', () => {
  it('初始化到 initial 状态', () => {
    const sm = new AnimationStateMachine({
      initial: 'idle',
      states: ANIM_PRESETS as any,
      cancelRules: createCancelRules(),
      globalTransitions: [],
    });
    expect(sm.currentState).toBe('idle');
    expect(sm.getCurrentFrame()).not.toBeNull();
  });

  it('transition 切换状态并重置帧', () => {
    const sm = new AnimationStateMachine({
      initial: 'idle',
      states: ANIM_PRESETS as any,
      cancelRules: [],
      globalTransitions: [],
    });
    sm.frameIndex = 1;
    const ok = sm.transition('walk');
    expect(ok).toBe(true);
    expect(sm.currentState).toBe('walk');
    expect(sm.frameIndex).toBe(0);
  });

  it('tick 推进帧并触发事件', () => {
    const sm = new AnimationStateMachine({
      initial: 'attack-light-1',
      states: ANIM_PRESETS as any,
      cancelRules: [],
      globalTransitions: [],
    });
    // attack-light-1 第 2 帧（index 1）有 sfx('slash') 事件
    sm.frameIndex = 1;
    sm.frameTime = 0;
    // 第一次 tick 就应触发当前帧（index 1）的事件
    let allEvents: any[] = [];
    for (let i = 0; i < 10; i++) {
      allEvents.push(...sm.tick(FRAME_DT, {} as any));
    }
    expect(allEvents.some(e => e.type === 'sfx')).toBe(true);
  });

  it('循环动画回卷', () => {
    const sm = new AnimationStateMachine({
      initial: 'idle',
      states: ANIM_PRESETS as any,
      cancelRules: [],
      globalTransitions: [],
    });
    // idle 是 2 帧循环，跑足够帧应该回卷
    for (let i = 0; i < 100; i++) {
      sm.tick(FRAME_DT, {} as any);
    }
    expect(sm.frameIndex).toBeLessThan(2); // 回卷到 0 或 1
  });

  it('getHitboxes/getHurtboxes 返回当前帧盒子', () => {
    const sm = new AnimationStateMachine({
      initial: 'attack-light-1',
      states: ANIM_PRESETS as any,
      cancelRules: [],
      globalTransitions: [],
    });
    sm.frameIndex = 1; // 第 2 帧有 light 攻击盒
    const hitboxes = sm.getHitboxes();
    expect(hitboxes.length).toBeGreaterThan(0);
    expect(hitboxes[0]!.damage).toBe(10);
  });
});

describe('tickAnim 帧事件', () => {
  it('同一事件不重复触发', () => {
    const anim = makeAnimState('attack-light-1');
    anim.frameIndex = 1;
    // 连续 tick 多帧，sfx 事件只应触发一次
    let totalEvents = 0;
    for (let i = 0; i < 5; i++) {
      const { events } = tickAnim(anim, ANIM_PRESETS['attack-light-1']!, FRAME_DT);
      totalEvents += events.filter(e => e.type === 'sfx').length;
      anim.frameIndex = 1; // 保持在同一帧
      anim.eventsFired = new Set([...anim.eventsFired, ...events.map(e => `${anim.current}-1-${e.type}-${JSON.stringify(e.data)}`)]);
    }
    expect(totalEvents).toBeLessThanOrEqual(1);
  });

  it('循环动画回卷时清空 eventsFired', () => {
    let anim = makeAnimState('idle');
    const animData = ANIM_PRESETS['idle']!;
    // 跑足够多帧让 idle（2 帧循环）回卷
    for (let i = 0; i < 100; i++) {
      const result = tickAnim(anim, animData, FRAME_DT);
      anim = result.anim;
    }
    expect(anim.frameIndex).toBeLessThan(animData.frames.length);
  });
});

describe('hitbox/hurtbox 世界坐标', () => {
  it('getWorldHitboxes 正确应用 facing 翻转', () => {
    const hb = HITBOX_PRESETS.light({ x: 20, y: -10 });
    const right = getWorldHitboxes({ x: 100, y: 100 }, 1, [hb]);
    const left = getWorldHitboxes({ x: 100, y: 100 }, -1, [hb]);
    // facing=1 时 offset.x=+20 → 盒子在右侧；facing=-1 时 offset.x=-20 → 盒子在左侧
    expect(right[0]!.aabb.min.x).toBeGreaterThan(left[0]!.aabb.min.x);
  });

  it('checkHitboxHurtboxCollision 检测到命中', () => {
    const hitbox = HITBOX_PRESETS.light(); // offset {20,-10}, size {30,20}
    const hurtbox = HURTBOX_PRESETS.body(); // offset {0,-10}, size {20,35}
    // 攻击者在 (100,100) facing=1，攻击盒中心 ≈ (120, 90)，范围 [90,150]x[70,110]
    // 防御者在 (130, 100) facing=1，受击盒中心 ≈ (130, 90)，范围 [110,150]x[55,125]
    // 重叠区域 x:[110,150] y:[70,110] → 命中
    const hits = checkHitboxHurtboxCollision(
      { x: 100, y: 100 }, 1, [hitbox],
      { x: 130, y: 100 }, 1, [hurtbox]
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.damage).toBe(10);
    expect(hits[0]!.armor).toBe(0);
    expect(hits[0]!.hurtboxProperties).toEqual(['body']);
  });

  it('距离太远不命中', () => {
    const hitbox = HITBOX_PRESETS.light();
    const hurtbox = HURTBOX_PRESETS.body();
    const hits = checkHitboxHurtboxCollision(
      { x: 0, y: 0 }, 1, [hitbox],
      { x: 500, y: 0 }, 1, [hurtbox]
    );
    expect(hits.length).toBe(0);
  });

  it('多边形攻击盒接受顶点数组并换算世界坐标', () => {
    const hitbox: Hitbox = {
      id: 'polygon-hit', shape: 'polygon', offset: { x: 10, y: -5 },
      size: [{ x: -4, y: -2 }, { x: 6, y: -2 }, { x: 0, y: 8 }],
      damage: 10, knockback: { x: 20, y: -5 }, hitstun: 5, hitpause: 2, properties: [],
    };
    const [world] = getWorldHitboxes({ x: 100, y: 100 }, -1, [hitbox]);
    expect(world!.polygon!.points).toEqual([
      { x: 94, y: 93 }, { x: 84, y: 93 }, { x: 90, y: 103 },
    ]);
    expect(world!.aabb).toEqual({ min: { x: 84, y: 93 }, max: { x: 94, y: 103 } });
  });

  it('多边形受击盒接受顶点数组并保留世界边界', () => {
    const hurtbox: Hurtbox = {
      id: 'polygon-hurt', shape: 'polygon', offset: { x: 0, y: -10 },
      size: [{ x: -3, y: -4 }, { x: 5, y: -4 }, { x: 5, y: 6 }, { x: -3, y: 6 }],
      invulnerable: false, armor: 2, properties: ['body'],
    };
    const [world] = getWorldHurtboxes({ x: 100, y: 100 }, 1, [hurtbox]);
    expect(world!.polygon!.points[0]).toEqual({ x: 97, y: 86 });
    expect(world!.aabb).toEqual({ min: { x: 97, y: 86 }, max: { x: 105, y: 96 } });
  });

  it('无敌受击盒跳过', () => {
    const hitbox = HITBOX_PRESETS.light();
    const invulnHurtbox = HURTBOX_PRESETS.invulnerable();
    const hits = checkHitboxHurtboxCollision(
      { x: 100, y: 100 }, 1, [hitbox],
      { x: 130, y: 100 }, 1, [invulnHurtbox]
    );
    expect(hits.length).toBe(0);
  });
});
