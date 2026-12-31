/** December 动画：显式帧状态、确定性事件与攻击生命周期 */

import type { AnimState, AnimationClip, FrameEvent, Hitbox, IsoEntity, Vec2 } from '../types.js';

export const ANIMATION_PRESETS: Record<string, AnimationClip> = {
  idle: { name: 'idle', frames: 4, fps: 8, loop: true, events: [], cancelInto: ['walk', 'run', 'jump', 'fall', 'attack', 'dash', 'hurt', 'death'] },
  walk: { name: 'walk', frames: 8, fps: 12, loop: true, events: [], cancelInto: ['idle', 'run', 'jump', 'fall', 'attack', 'dash', 'hurt', 'death'] },
  run: { name: 'run', frames: 6, fps: 14, loop: true, events: [], cancelInto: ['idle', 'walk', 'jump', 'fall', 'attack', 'dash', 'hurt', 'death'] },
  jump: { name: 'jump', frames: 3, fps: 10, loop: false, events: [], cancelInto: ['fall', 'attack', 'dash'] },
  fall: { name: 'fall', frames: 2, fps: 6, loop: true, events: [], cancelInto: ['idle', 'walk', 'run', 'land', 'attack', 'dash'] },
  land: { name: 'land', frames: 4, fps: 15, loop: false, events: [], cancelInto: ['idle', 'walk', 'run', 'jump', 'attack'] },
  attack: {
    name: 'attack', frames: 6, fps: 20, loop: false,
    events: [{ frame: 2, type: 'hitbox', data: { id: 'basic-attack', offset: { x: 20, y: 0, z: 12 }, size: { x: 28, y: 20, z: 24 }, damage: 15, knockback: { x: 120, y: 0, z: 90 }, hitPause: 3, hitStun: 7, guardStun: 6, flags: [] } }],
    cancelInto: ['dash', 'hurt', 'death'],
  },
  shoot: {
    name: 'shoot', frames: 3, fps: 24, loop: false,
    events: [
      { frame: 0, type: 'custom', data: { shot: true } },
      { frame: 0, type: 'particle', data: { kind: 'muzzle-flash' } },
    ],
    cancelInto: ['dash', 'hurt', 'death'],
  },
  dash: {
    name: 'dash', frames: 9, fps: 30, loop: false,
    events: [{ frame: 1, type: 'hitbox', data: { id: 'dash-attack', offset: { x: 16, y: 0, z: 12 }, size: { x: 36, y: 24, z: 24 }, damage: 20, knockback: { x: 220, y: 0, z: 60 }, hitPause: 5, hitStun: 10, guardStun: 5, flags: ['dash'] } }],
    cancelInto: ['idle', 'walk', 'run', 'attack', 'hurt', 'death'],
  },
  hurt: { name: 'hurt', frames: 4, fps: 12, loop: false, events: [], cancelInto: ['idle', 'death'] },
  death: { name: 'death', frames: 8, fps: 8, loop: false, events: [], cancelInto: [] },
};

export function emptyAnimState(clip = 'idle'): AnimState {
  return { currentClip: clip, frame: 0, timer: 0, playing: true, speed: 1, cycle: 0, eventSerial: 0, eventsFired: [], hitTargets: [] };
}

export function selectClip(entity: IsoEntity): string {
  if (entity.combat && entity.combat.stunTimer > 0) return 'hurt';
  if (entity.anim.currentClip === 'dash' && entity.anim.playing) return 'dash';
  if (!entity.physics || entity.type === 'projectile') return entity.anim.currentClip || 'idle';
  const speed = Math.hypot(entity.physics.vel.x, entity.physics.vel.y);
  if (!entity.physics.grounded) return entity.physics.vel.z > 0 ? 'jump' : 'fall';
  if (speed > 80) return 'run';
  if (speed > 10) return 'walk';
  return 'idle';
}

export function canCancel(from: string, to: string, clips: Record<string, AnimationClip> = ANIMATION_PRESETS): boolean {
  if (from === to) return true;
  if (to === 'hurt' || to === 'death') return true;
  return clips[from]?.cancelInto?.includes(to) ?? false;
}

export function playClip(entity: IsoEntity, name: string, clips: Record<string, AnimationClip> = ANIMATION_PRESETS, force = false): IsoEntity {
  if (!clips[name] || (!force && !canCancel(entity.anim.currentClip, name, clips))) return entity;
  const anim = emptyAnimState(name);
  anim.eventSerial = entity.anim.eventSerial;
  return { ...entity, animState: name, animFrame: 0, anim };
}

export interface AnimationStepResult { entity: IsoEntity; events: FrameEvent[] }

export function stepAnimation(entity: IsoEntity, dt: number, clips: Record<string, AnimationClip> = ANIMATION_PRESETS): AnimationStepResult {
  const next: IsoEntity = { ...entity, anim: { ...entity.anim, eventsFired: [...entity.anim.eventsFired], hitTargets: [...entity.anim.hitTargets] } };
  const desired = selectClip(next);
  if (desired !== next.anim.currentClip && canCancel(next.anim.currentClip, desired, clips)) {
    return stepAnimation(playClip(next, desired, clips), dt, clips);
  }
  const clip = clips[next.anim.currentClip];
  if (!clip || !next.anim.playing || next.anim.speed <= 0) return { entity: next, events: [] };

  let frame = next.anim.frame;
  let timer = next.anim.timer + dt * next.anim.speed;
  let playing = true;
  let cycle = next.anim.cycle;
  let serial = next.anim.eventSerial;
  const fired = [...next.anim.eventsFired];
  const events: FrameEvent[] = [];
  const frameTime = 1 / Math.max(1, clip.fps);
  const fireEvents = (atFrame: number): void => {
    clip.events.forEach((event, index) => {
      if (event.frame !== atFrame) return;
      const key = `${entity.id}:${clip.name}:${cycle}:${atFrame}:${index}`;
      if (fired.includes(key)) return;
      fired.push(key);
      const id = `${key}:${serial++}`;
      const data: Record<string, unknown> = { ...event.data, eventId: id };
      if (event.type === 'hitbox' && data.id === undefined) data.id = id;
      events.push({ frame: atFrame, type: event.type, data });
    });
  };
  fireEvents(frame);
  while (timer >= frameTime && playing) {
    timer -= frameTime;
    frame++;
    if (frame >= clip.frames) {
      if (clip.loop) {
        frame = 0;
        cycle++;
        next.anim.hitTargets = [];
      } else {
        frame = clip.frames - 1;
        playing = false;
        timer = 0;
      }
    }
    fireEvents(frame);
  }
  next.anim = { ...next.anim, frame, timer, playing, cycle, eventSerial: serial, eventsFired: fired };
  next.animState = next.anim.currentClip;
  next.animFrame = frame;
  if (!playing && !clip.loop && next.anim.currentClip !== 'death') {
    const exit = selectClip(next);
    if (exit !== next.anim.currentClip) {
      const exited = stepAnimation(playClip(next, exit, clips, true), dt, clips);
      return { entity: exited.entity, events: [...events, ...exited.events] };
    }
  }
  return { entity: next, events };
}

const DIR8_OFFSETS: ReadonlyArray<readonly [number, number]> = [[0, -1], [Math.SQRT1_2, -Math.SQRT1_2], [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2], [-1, 0], [-Math.SQRT1_2, -Math.SQRT1_2]];

export function facing8FromVector(v: Vec2): 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  const length = Math.hypot(v.x, v.y);
  if (length === 0) return 0;
  const x = v.x / length;
  const y = v.y / length;
  let best: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 = 0;
  let bestDot = -Infinity;
  DIR8_OFFSETS.forEach(([dx, dy], index) => {
    const dot = x * dx + y * dy;
    if (dot > bestDot) { bestDot = dot; best = index as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7; }
  });
  return best;
}

export function updateFacing8(entity: IsoEntity, direction?: Vec2): IsoEntity {
  const v = direction ?? entity.physics?.moveInput;
  if (!v || (v.x === 0 && v.y === 0)) return entity;
  const facing8 = facing8FromVector(v);
  return { ...entity, facing8, facing: facing8 <= 3 || facing8 === 7 ? 1 : -1 };
}

export function hitboxFromEvent(event: FrameEvent): Hitbox | null {
  return event.type === 'hitbox' ? event.data as unknown as Hitbox : null;
}
