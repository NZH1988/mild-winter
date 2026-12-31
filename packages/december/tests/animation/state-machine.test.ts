import { describe, expect, it } from 'vitest';
import { canCancel, emptyAnimState, facing8FromVector, playClip, selectClip, stepAnimation } from '../../src/animation';
import { createEntity, createPhysicsBody } from '../../src/engine/core';
import { PHYSICS_DT, type AnimationClip } from '../../src/types';
import { hitbox } from '../fixtures';

describe('动画状态机', () => {
  it('按速度与 grounded 选择移动片段', () => {
    const entity = createEntity(1, { physics: createPhysicsBody({ grounded: true }) });
    expect(selectClip(entity)).toBe('idle');
    expect(selectClip({ ...entity, physics: { ...entity.physics!, vel: { x: 20, y: 0, z: 0 } } })).toBe('walk');
    expect(selectClip({ ...entity, physics: { ...entity.physics!, vel: { x: 100, y: 0, z: 0 } } })).toBe('run');
    expect(selectClip({ ...entity, physics: { ...entity.physics!, grounded: false, vel: { x: 0, y: 0, z: 10 } } })).toBe('jump');
    expect(selectClip({ ...entity, physics: { ...entity.physics!, grounded: false, vel: { x: 0, y: 0, z: -10 } } })).toBe('fall');
  });

  it.each([
    { speed: 0, expected: 'idle' },
    { speed: 20, expected: 'walk' },
    { speed: 100, expected: 'run' },
  ])('落地后从 fall 退出到 $expected', ({ speed, expected }) => {
    const falling = playClip(createEntity(1), 'fall', undefined, true);
    const landed = {
      ...falling,
      physics: { ...falling.physics!, grounded: true, vel: { x: speed, y: 0, z: 0 } },
    };
    expect(stepAnimation(landed, PHYSICS_DT).entity.anim.currentClip).toBe(expected);
  });

  it('攻击不会被普通移动取消，受击可强制打断', () => {
    expect(canCancel('attack', 'run')).toBe(false);
    expect(canCancel('attack', 'hurt')).toBe(true);
    const attacked = playClip(createEntity(1), 'attack');
    expect(playClip(attacked, 'run').anim.currentClip).toBe('attack');
    expect(playClip(attacked, 'hurt', undefined, true).anim.currentClip).toBe('hurt');
  });

  it('八向量化使用未归一化对角向量', () => {
    expect(facing8FromVector({ x: 0, y: -1 })).toBe(0);
    expect(facing8FromVector({ x: 1, y: -1 })).toBe(1);
    expect(facing8FromVector({ x: 1, y: 0 })).toBe(2);
    expect(facing8FromVector({ x: 0, y: 1 })).toBe(4);
    expect(facing8FromVector({ x: -1, y: 1 })).toBe(5);
    expect(facing8FromVector({ x: 0, y: 0 })).toBe(0);
  });

  it('帧事件只触发一次并在循环换轮后允许再次触发', () => {
    const clip: AnimationClip = { name: 'spin', frames: 2, fps: 60, loop: true, events: [{ frame: 0, type: 'hitbox', data: { ...hitbox() } }] };
    const first = stepAnimation(playClip(createEntity(1), 'spin', { spin: clip }, true), PHYSICS_DT, { spin: clip });
    expect(first.events).toHaveLength(1);
    let current = first.entity;
    for (let i = 0; i < 6 && current.anim.cycle === 0; i++) current = stepAnimation(current, PHYSICS_DT, { spin: clip }).entity;
    expect(current.anim.cycle).toBe(1);
  });

  it('非循环片段结束后退出且事件只触发一次', () => {
    const entity = createEntity(1, { physics: createPhysicsBody({ grounded: true }), anim: emptyAnimState('attack') });
    let current = entity;
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const result = stepAnimation(current, PHYSICS_DT);
      current = result.entity;
      ids.push(...result.events.map(event => `${event.type}:${event.frame}:${event.data.id}`));
    }
    expect(current.anim.currentClip).toBe('idle');
    expect(current.anim.playing).toBe(true);
    expect(ids).toEqual(['hitbox:2:basic-attack']);
  });

  it('事件 ID 包含实体且重播后仍单调递增', () => {
    const clip: AnimationClip = { name: 'spin', frames: 1, fps: 60, loop: false, events: [{ frame: 0, type: 'custom', data: {} }] };
    const first = stepAnimation(playClip(createEntity(1), 'spin', { spin: clip }, true), PHYSICS_DT, { spin: clip });
    const second = stepAnimation(playClip(createEntity(2), 'spin', { spin: clip }, true), PHYSICS_DT, { spin: clip });
    const replay = stepAnimation(playClip(first.entity, 'spin', { spin: clip }, true), PHYSICS_DT, { spin: clip });
    expect(first.events[0]!.data.eventId).not.toBe(second.events[0]!.data.eventId);
    expect(replay.events[0]!.data.eventId).not.toBe(first.events[0]!.data.eventId);
  });

  it('非循环末帧事件不会因同步退出动作而丢失', () => {
    const clip: AnimationClip = { name: 'finish', frames: 1, fps: 60, loop: false, events: [{ frame: 0, type: 'custom', data: { tag: 'last' } }] };
    const clips = { finish: clip, idle: { name: 'idle', frames: 1, fps: 60, loop: true, events: [] } };
    const entity = createEntity(1, { physics: createPhysicsBody({ grounded: true }) });
    const result = stepAnimation(playClip(entity, 'finish', clips, true), PHYSICS_DT, clips);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.data.tag).toBe('last');
    expect(result.entity.anim.currentClip).toBe('idle');
  });
});
