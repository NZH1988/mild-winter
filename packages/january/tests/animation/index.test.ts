import { describe, expect, it } from 'vitest';
import { collectActiveHitboxes, createAnimState, DEFAULT_CLIPS, playClip, selectMovementClip, stepAnimation } from '../../src/animation/index.js';
import { createPhysicsBody } from '../../src/physics/index.js';
import { PHYSICS_DT, vec3, type AnimationClip, type Entity3D } from '../../src/types.js';

function entity(overrides: Partial<Entity3D> = {}): Entity3D {
  const anim = overrides.anim ? structuredClone(overrides.anim) : createAnimState();
  return {
    id: 1, type: 'player', pos: vec3(), facing: 0, pitch: 0,
    visual: { color: [1, 1, 1, 1], emissive: [0, 0, 0, 1], scale: vec3(1, 1, 1), model: 'box', visible: true },
    animState: anim.currentClip, animFrame: anim.frame, anim,
    meta: {}, hurtboxes: [], team: 0, friendlyFire: false, tags: [], active: true,
    physics: createPhysicsBody({ grounded: true }),
    ...overrides,
  };
}

function advance(e: Entity3D, frames: number, clips: Record<string, AnimationClip> = DEFAULT_CLIPS): { entity: Entity3D; events: ReturnType<typeof stepAnimation>['events'] } {
  let current = e;
  const events: ReturnType<typeof stepAnimation>['events'] = [];
  for (let i = 0; i < frames; i++) {
    const result = stepAnimation(current, PHYSICS_DT, clips);
    current = result.entity;
    events.push(...result.events);
  }
  return { entity: current, events };
}

describe('January animation', () => {
  it('serializes all ten presets and exposes an attack window', () => {
    expect(Object.keys(DEFAULT_CLIPS)).toEqual(['idle', 'walk', 'run', 'jump', 'fall', 'land', 'attack', 'dash', 'hurt', 'death']);
    const copy = JSON.parse(JSON.stringify(DEFAULT_CLIPS)) as Record<string, AnimationClip>;
    expect(copy).toEqual(DEFAULT_CLIPS);
    for (const clip of Object.values(copy)) {
      expect(clip.frames).toBeGreaterThan(0);
      expect(clip.events.every(event => event.frame >= 0 && event.frame < clip.frames)).toBe(true);
    }
    expect(DEFAULT_CLIPS.fall?.cancelInto).toEqual(expect.arrayContaining(['idle', 'walk', 'run', 'land']));    const attacking = playClip(entity(), 'attack');
    const active = { ...attacking, anim: { ...attacking.anim, frame: 3 } };
    expect(collectActiveHitboxes(active)).toHaveLength(1);
    expect(DEFAULT_CLIPS.attack?.hitboxes?.some(box => box.start <= 3 && box.end >= 3)).toBe(true);
  });

  it('recovers from fall to the appropriate grounded movement clip', () => {
    for (const [x, expected] of [[0, 'idle'], [2, 'walk'], [6, 'run']] as const) {
      const falling = playClip(entity({ physics: createPhysicsBody({ grounded: false, vel: vec3(x, -3, 0) }) }), 'fall', DEFAULT_CLIPS, true);
      const landed = { ...falling, physics: { ...falling.physics!, grounded: true, vel: vec3(x, 0, 0) } };
      expect(stepAnimation(landed, PHYSICS_DT).entity.anim.currentClip).toBe('land');
      const recovered = advance(stepAnimation(landed, PHYSICS_DT).entity, 30).entity;
      expect(recovered.anim.currentClip).toBe(expected);
    }
  });

  it('honors cancelInto and rejects forced status interruptions implicitly', () => {
    const clips: Record<string, AnimationClip> = {
      locked: { name: 'locked', frames: 2, fps: 10, loop: false, events: [], cancelInto: [] },
      next: { name: 'next', frames: 2, fps: 10, loop: false, events: [] },
    };
    const locked = playClip(entity({ physics: createPhysicsBody({ grounded: true, controlLockFrames: 20 }) }), 'locked', clips, true);
    expect(playClip(locked, 'next', clips)).toBe(locked);
    expect(selectMovementClip(locked)).toBe('locked');
    expect(playClip(locked, 'next', clips, true).anim.currentClip).toBe('next');
    const attack = playClip(entity(), 'attack');
    expect(playClip(attack, 'run').anim.currentClip).toBe('attack');
    expect(selectMovementClip({ ...attack, physics: createPhysicsBody({ grounded: true, controlLockFrames: 2, vel: vec3(8, 0, 0) }) })).toBe('attack');
  });

  it('deduplicates events, keeps numeric IDs monotonic across replay, and fires the exit frame first', () => {
    const clips: Record<string, AnimationClip> = {
      once: { name: 'once', frames: 2, fps: 1, loop: false, events: [{ frame: 0, type: 'custom', data: { tag: 'start' } }, { frame: 1, type: 'custom', data: { tag: 'finish' } }] },
      idle: { name: 'idle', frames: 1, fps: 1, loop: true, events: [] },
    };
    const start = playClip(entity(), 'once', clips, true);
    const first = stepAnimation(start, 0.5, clips);
    expect(first.events).toHaveLength(1);
    expect(first.events[0]?.frame).toBe(0);
    expect(stepAnimation(first.entity, 0, clips).events).toHaveLength(0);
    const finish = stepAnimation(first.entity, 0.5, clips);
    expect(finish.events.map(event => event.data.tag)).toEqual(['finish']);
    expect(finish.entity.anim.currentClip).toBe('idle');
    expect(finish.events[0]?.id).toBeGreaterThan(first.events[0]!.id);
    expect(first.entity.anim.eventSerial).toBe(1);
    expect(finish.entity.anim.eventSerial).toBe(2);
    expect(playClip(start, 'once', clips, true).anim.eventSerial).toBe(0);
    const replay = stepAnimation(playClip(finish.entity, 'once', clips, true), 0.5, clips);
    expect(replay.events[0]?.id).toBe(2);
    expect(replay.events[0]?.data.eventId).toBe(2);
    expect(replay.events[0]?.id).toBe(replay.events[0]?.data.eventId);
  });

  it('resets hit targets only for a new combat cycle and retains them through ordinary replay', () => {
    const clips: Record<string, AnimationClip> = {
      attack: { ...DEFAULT_CLIPS.attack!, loop: true, cancelInto: [] },
    };
    const attacked = playClip(entity(), 'attack', clips, true);
    const hit = { ...attacked, anim: { ...attacked.anim, frame: 3, hitTargets: [42] } };
    const ticked = stepAnimation(hit, 0, clips).entity;
    expect(ticked.anim.hitTargets).toEqual([42]);
    const replay = playClip(ticked, 'attack', clips, true);
    expect(replay.anim.currentClip).toBe('attack');
    expect(replay.anim.hitTargets).toEqual([42]);
    const newCycle = playClip(replay, 'idle', { ...clips, idle: { name: 'idle', frames: 1, fps: 1, loop: true, events: [] } }, true);
    expect(newCycle.anim.hitTargets).toEqual([]);
    const nextAttack = playClip(newCycle, 'attack', clips);
    expect(nextAttack.anim.hitTargets).toEqual([]);
    const looped = advance({ ...hit, anim: { ...hit.anim, frame: 9, timer: 0.999 / 20 } }, 1, clips).entity;
    expect(looped.anim.cycle).toBe(1);
    expect(looped.anim.hitTargets).toEqual([]);
  });

  it('refires clip events after leaving and re-entering the clip', () => {
    const clips: Record<string, AnimationClip> = {
      attack: { name: 'attack', frames: 2, fps: 10, loop: false, events: [{ frame: 0, type: 'custom', data: { tag: 'swing' } }], cancelInto: [] },
      idle: { name: 'idle', frames: 1, fps: 1, loop: true, events: [] },
    };
    const first = stepAnimation(playClip(entity(), 'attack', clips, true), 0, clips);
    const exited = stepAnimation(first.entity, 1, clips).entity;
    expect(exited.anim.currentClip).toBe('idle');
    const replay = stepAnimation(playClip(exited, 'attack', clips, true), 0, clips);
    expect(replay.events).toHaveLength(1);
    expect(replay.events[0]?.id).toBe(first.events[0]!.id + 1);
  });

  it('transitions a completed jump to fall instead of preserving a stopped clip', () => {
    const jumped = playClip(entity({ physics: createPhysicsBody({ grounded: false, vel: vec3(0, -1, 0) }) }), 'jump', DEFAULT_CLIPS, true);
    const stopped = { ...jumped, anim: { ...jumped.anim, frame: 2, playing: false } };
    expect(stepAnimation(stopped, 0).entity.anim.currentClip).toBe('fall');
  });

  it('freeze and stun status effects do not fabricate combat stun', () => {
    const combat = (type: 'freeze' | 'stun') => ({
      hp: 100, maxHp: 100, guard: 50, maxGuard: 50, mp: 100, maxMp: 100,
      attackBonus: 0, defense: 0, moveSpeedMultiplier: 1,
      cooldowns: {}, stunTimer: 0, invulnTimer: 0, guarding: false, comboCount: 0,
      statusEffects: [{ id: type, type, stacks: 1, duration: 3, tickRate: 1, sourceId: 2 }],
    });
    expect(selectMovementClip(entity({ combat: combat('freeze') }))).toBe('idle');
    expect(selectMovementClip(entity({ combat: combat('stun') }))).toBe('idle');
    expect(selectMovementClip(entity({ combat: { ...combat('freeze'), stunTimer: 0.2 } }))).toBe('hurt');
    const original = entity({ combat: combat('freeze') });
    const stepped = stepAnimation(original, 0);
    expect(stepped.entity).not.toBe(original);
    expect(stepped.entity.anim).not.toBe(original.anim);
    expect(original.anim.eventsFired).toEqual([]);
  });
});
