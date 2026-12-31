/** January 动画：可序列化预设、确定性事件和攻击命中周期。 */

import { vec3 } from '../types.js';
import type { ActiveHitbox, AnimState, AnimationClip, Entity3D, FrameEvent } from '../types.js';

export type AnimationClips = Record<string, AnimationClip>;

function locations(...names: string[]): string[] {
  return [...names];
}

function movementHitbox(id: string, damage: number, stun: number, flags: ActiveHitbox['flags'] = []): ActiveHitbox {
  return {
    id,
    start: 3,
    end: 7,
    offset: vec3(0, 0, 1.1),
    size: vec3(1.2, 1.3, 1.8),
    damage,
    knockback: vec3(3.5, 2.5, 6),
    hitPause: 3,
    hitStun: Math.max(1, Math.round(stun * 60)),
    guardStun: 10,
    flags,
  };
}

/** 全部为普通数据；playClip 不修改传入实体，预设可 JSON 序列化。 */
export const DEFAULT_CLIPS: AnimationClips = {
  idle: {
    name: 'idle', frames: 4, fps: 8, loop: true,
    events: [{ frame: 0, type: 'sound', data: { sound: 'idle' } }],
    cancelInto: locations('walk', 'run', 'jump', 'fall', 'land', 'attack', 'dash', 'hurt', 'death'),
  },
  walk: {
    name: 'walk', frames: 8, fps: 12, loop: true,
    events: [{ frame: 3, type: 'sound', data: { sound: 'step', foot: 'left' } }, { frame: 7, type: 'sound', data: { sound: 'step', foot: 'right' } }],
    cancelInto: locations('idle', 'run', 'jump', 'fall', 'land', 'attack', 'dash', 'hurt', 'death'),
  },
  run: {
    name: 'run', frames: 6, fps: 15, loop: true,
    events: [{ frame: 2, type: 'sound', data: { sound: 'step', foot: 'left' } }, { frame: 5, type: 'sound', data: { sound: 'step', foot: 'right' } }],
    cancelInto: locations('idle', 'walk', 'jump', 'fall', 'land', 'attack', 'dash', 'hurt', 'death'),
  },
  jump: {
    name: 'jump', frames: 3, fps: 12, loop: false, events: [],
    cancelInto: ['fall', 'attack', 'dash', 'hurt', 'death'],
  },
  fall: {
    name: 'fall', frames: 2, fps: 6, loop: true,
    events: [{ frame: 1, type: 'custom', data: { tag: 'falling' } }],
    cancelInto: locations('land', 'idle', 'walk', 'run', 'attack', 'dash', 'hurt', 'death'),
  },
  land: {
    name: 'land', frames: 5, fps: 18, loop: false,
    events: [{ frame: 0, type: 'sound', data: { sound: 'land' } }, { frame: 2, type: 'particle', data: { tag: 'landing-dust' } }],
    cancelInto: locations('idle', 'walk', 'run', 'jump', 'attack', 'dash', 'hurt', 'death'),
  },
  attack: {
    name: 'attack', frames: 10, fps: 20, loop: false,
    events: [{ frame: 3, type: 'hitbox', data: { hitbox: movementHitbox('basic-attack', 12, 0.22) } }, { frame: 9, type: 'custom', data: { tag: 'attack-recovery' } }],
    cancelInto: ['dash', 'hurt', 'death'],
    hitboxes: [movementHitbox('basic-attack', 12, 0.22)],
  },
  dash: {
    name: 'dash', frames: 7, fps: 28, loop: false,
    events: [{ frame: 1, type: 'sound', data: { sound: 'dash' } }, { frame: 6, type: 'custom', data: { tag: 'dash-end' } }],
    cancelInto: ['idle', 'walk', 'run', 'fall', 'land', 'attack', 'jump', 'hurt', 'death'],
  },
  hurt: {
    name: 'hurt', frames: 4, fps: 12, loop: false, events: [],
    cancelInto: locations('idle', 'death'),
  },
  death: {
    name: 'death', frames: 8, fps: 8, loop: false,
    events: [{ frame: 7, type: 'custom', data: { tag: 'death-complete' } }],
    cancelInto: [],
  },
};

export function createAnimState(clip = 'idle'): AnimState {
  return { currentClip: clip, frame: 0, timer: 0, playing: true, speed: 1, cycle: 0, eventSerial: 0, eventsFired: [], hitTargets: [] };
}

export function canCancel(from: string, to: string, clips: AnimationClips = DEFAULT_CLIPS): boolean {
  if (from === to) return true;
  return clips[from]?.cancelInto?.includes(to) ?? false;
}

function isAttack(name: string): boolean {
  return name === 'attack' || name === 'dash';
}

/** 同Clip强制重播保留命中；离开或进入攻击时开启新的命中周期。 */
function resetHitTargets(from: string, to: string): boolean {
  return from !== to && (isAttack(from) || isAttack(to));
}

/** 支持 (name, clips?, force?)；也兼容 engine 现有的 (clips, name, force?)。 */
export function playClip(entity: Entity3D, ...args: PlayClipArguments): Entity3D {
  let name: string;
  let clips: AnimationClips;
  let force = false;
  if (typeof args[0] === 'string') {
    name = args[0] as string;
    clips = (args[1] ?? DEFAULT_CLIPS) as AnimationClips;
    force = args[2] ?? false;
  } else {
    clips = args[0] as AnimationClips;
    name = args[1] as string;
    force = args[2] ?? false;
  }
  if (!clips[name] || (!force && !canCancel(entity.anim.currentClip, name, clips))) return entity;
  const isNewCycle = !entity.anim.playing || entity.anim.currentClip !== name;
  const anim: AnimState = {
    ...createAnimState(name),
    eventSerial: entity.anim.eventSerial,
    eventsFired: force || isNewCycle ? [] : [...entity.anim.eventsFired],
    hitTargets: resetHitTargets(entity.anim.currentClip, name) ? [] : [...entity.anim.hitTargets],
  };
  return { ...entity, animState: name, animFrame: 0, anim };
}

export type PlayClipArguments = [name: string, clips?: AnimationClips, force?: boolean] | [clips: AnimationClips, name: string, force?: boolean];

/** 受击硬直与冻结/昏迷状态分开处理；后两者不能伪造一次受击动画。 */
export function selectMovementClip(entity: Entity3D): string {
  const combat = entity.combat;
  if (combat && combat.hp > 0 && combat.stunTimer > 0) return 'hurt';
  const body = entity.physics;
  if (!body) return entity.anim?.currentClip || 'idle';
  if (body.controlLockFrames > 0 && entity.anim.currentClip !== 'land' && entity.anim.playing) return entity.anim.currentClip;
  if (!body.grounded) {
    if (entity.anim.playing && body.vel.y <= 0 && ['fall', 'jump', 'attack', 'hurt', 'death'].includes(entity.anim.currentClip)) return entity.anim.currentClip;
    return body.vel.y > 0 ? 'jump' : 'fall';
  }
  const speed = Math.hypot(body.vel.x, body.vel.z);
  if (speed > 4.5) return 'run';
  if (speed > 0.15) return 'walk';
  return 'idle';
}

/** start/end 为包含端点的帧窗口；clip 与事件中的同 ID hitbox 只返回一次。 */
export function collectHitboxesAtFrame(entity: Entity3D, clips: AnimationClips = DEFAULT_CLIPS, frame = entity.anim.frame): ActiveHitbox[] {
  const clip = clips[entity.anim.currentClip];
  if (!clip) return [];
  const boxes: ActiveHitbox[] = [];
  const addBox = (box: ActiveHitbox): void => {
    if (frame < box.start || frame > box.end || boxes.some(existing => existing.id === box.id)) return;
    boxes.push(box);
  };
  for (const box of clip.hitboxes ?? []) addBox(box);
  for (const event of clip.events) {
    if (event.frame !== frame || event.type !== 'hitbox') continue;
    const value = event.data?.hitbox;
    if (value && typeof value === 'object') {
      const box = value as Partial<ActiveHitbox>;
      if (box.id !== undefined && box.start !== undefined && box.end !== undefined) addBox(box as ActiveHitbox);
    }
  }
  return boxes;
}

export function collectActiveHitboxes(entity: Entity3D, clips: AnimationClips = DEFAULT_CLIPS): ActiveHitbox[] {
  return entity.anim.playing ? collectHitboxesAtFrame(entity, clips) : [];
}

export interface AnimationStepResult { entity: Entity3D; events: FrameEvent[]; hitboxes: ActiveHitbox[] }

type AnimationArguments = [dt: number, clips?: AnimationClips] | [clips: AnimationClips, dt: number];

/** 推荐 (dt, clips?)；也兼容 engine 现有的 (clips, dt)。 */
export function stepAnimation(entity: Entity3D, ...args: AnimationArguments): AnimationStepResult {
  let dt: number;
  let clips: AnimationClips;
  if (typeof args[0] === 'number') {
    dt = args[0] as number;
    clips = (args[1] ?? DEFAULT_CLIPS) as AnimationClips;
  } else {
    clips = args[0] as AnimationClips;
    dt = args[1] as number;
  }
  if (!Number.isFinite(dt) || dt < 0) return { entity, events: [], hitboxes: [] };

  let current = entity;
  let remaining = dt;
  const events: FrameEvent[] = [];
  const hitboxes: ActiveHitbox[] = [];
  const capturedHitboxes = new Set<string>();
  for (let transition = 0; transition < 32; transition++) {
    const previous = current.anim.currentClip;
    const desired = selectMovementClip(current);
    const landing = current.anim.playing
      && current.physics?.grounded
      && (previous === 'fall' || previous === 'jump')
      && clips.land !== undefined
      && canCancel(previous, 'land', clips);
    if (landing) {
      current = playClip(current, 'land', clips);
      continue;
    }
    const landingLocked = previous === 'land' && current.anim.playing && desired !== 'hurt' && desired !== 'death';
    if (!landingLocked && desired !== previous && canCancel(previous, desired, clips)) {
      current = playClip(current, desired, clips);
      continue;
    }

    const next: Entity3D = {
      ...current,
      anim: { ...current.anim, eventsFired: [...current.anim.eventsFired], hitTargets: [...current.anim.hitTargets] },
    };
    const clip = clips[next.anim.currentClip];
    if (!clip || !next.anim.playing || !Number.isFinite(next.anim.speed) || next.anim.speed <= 0) return { entity: next, events, hitboxes };

    let frame = next.anim.frame;
    let timer = next.anim.timer + remaining * next.anim.speed;
    let playing = true;
    let cycle = next.anim.cycle;
    let serial = next.anim.eventSerial;
    let hitTargets = next.anim.hitTargets;
    const fired = new Set(next.anim.eventsFired);
    const captureHitboxes = (atFrame: number): void => {
      for (const box of collectHitboxesAtFrame(next, clips, atFrame)) {
        const key = `${clip.name}:${cycle}:${box.id}`;
        if (capturedHitboxes.has(key)) continue;
        capturedHitboxes.add(key);
        hitboxes.push(box);
      }
    };
    const frameTime = 1 / Math.max(1, clip.fps);
    const fireEvents = (atFrame: number): void => {
      clip.events.forEach((event, index) => {
        if (event.frame !== atFrame) return;
        const key = `${next.id}:${clip.name}:${cycle}:${atFrame}:${index}`;
        if (fired.has(key)) return;
        fired.add(key);
        const id = serial++;
        const data: Record<string, unknown> = { ...event.data, eventId: id };
        events.push({ frame: atFrame, id, type: event.type, data });
      });
    };

    fireEvents(frame);
    captureHitboxes(frame);
    while (timer + 1e-12 >= frameTime && playing) {
      timer -= frameTime;
      remaining -= frameTime / next.anim.speed;
      frame++;
      if (!clip.loop && frame >= clip.frames - 1) {
        frame = clip.frames - 1;
        playing = false;
        timer = 0;
        remaining = 0;
      } else if (frame >= clip.frames) {
        frame = 0;
        cycle++;
        if (isAttack(clip.name)) hitTargets = [];
      }
      fireEvents(frame);
      captureHitboxes(frame);
    }

    next.anim = { ...next.anim, frame, timer, playing, cycle, eventSerial: serial, eventsFired: [...fired], hitTargets };
    next.animState = next.anim.currentClip;
    next.animFrame = frame;
    current = next;

    if (!playing && !clip.loop && next.anim.currentClip !== 'death') {
      const exit = selectMovementClip(current);
      if (exit !== current.anim.currentClip) {
        current = playClip(current, exit, clips, true);
        continue;
      }
    }
    return { entity: current, events, hitboxes };
  }
  return { entity: current, events, hitboxes };
}
