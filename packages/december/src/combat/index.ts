/** December 战斗：步前命中收集、统一结算、状态与投射物 */

import type {
  CombatState, DamageType, FrameEvent, GameState, Hitbox, Hurtbox, IsoAABB, IsoEntity,
  StatusEffect, Vec2, Vec3, GameEventHooks,
} from '../types.js';
import { PHYSICS_DT, shouldCollide } from '../types.js';
import { sweepProjectile, sweptAabbOverlap } from '../physics/index.js';
import { playClip } from '../animation/index.js';
import { facing8FromVector } from '../animation/index.js';

export * from './shooting.js';

const DIR8: ReadonlyArray<readonly [number, number]> = [[0, -1], [Math.SQRT1_2, -Math.SQRT1_2], [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2], [-1, 0], [-Math.SQRT1_2, -Math.SQRT1_2]];
const STATUS_PRESETS: Partial<Record<string, Omit<StatusEffect, 'sourceId'>>> = {
  burn: { id: 'burn', type: 'burn', stacks: 1, duration: 120, tickRate: 30 },
  freeze: { id: 'freeze', type: 'freeze', stacks: 1, duration: 45, tickRate: 30 },
  stun: { id: 'stun', type: 'stun', stacks: 1, duration: 30, tickRate: 30 },
};

export type AreaAttackShape =
  | { kind: 'circle'; center: Vec3; radius: number }
  | { kind: 'line'; center: Vec3; direction: Vec2; width: number; length: number };

export interface AreaAttack {
  id: string;
  shape: AreaAttackShape;
  hitbox: Hitbox;
}

export interface CombatAttack {
  attackerId: number;
  hitbox: Hitbox;
  projectileId?: number;
  sourceEvent?: FrameEvent;
  targetId?: number;
  hurtboxId?: string;
  direction?: Vec3;
  point?: Vec3;
  area?: AreaAttack;
}

export interface CombatHit {
  attacker: IsoEntity;
  defender: IsoEntity;
  hurtbox: Hurtbox;
  hitbox: Hitbox;
  projectileId?: number | undefined;
  targetId?: number | undefined;
  direction?: Vec3 | undefined;
  point?: Vec3 | undefined;
}

function offsetAABB(offset: Vec3, size: Vec3, pos: Vec3): IsoAABB {
  return {
    min: { x: pos.x + offset.x - size.x / 2, y: pos.y + offset.y - size.y / 2, z: pos.z + offset.z - size.z / 2 },
    max: { x: pos.x + offset.x + size.x / 2, y: pos.y + offset.y + size.y / 2, z: pos.z + offset.z + size.z / 2 },
  };
}

export function boxesOverlap(a: Pick<Hitbox, 'offset' | 'size'>, b: Pick<Hurtbox, 'offset' | 'size'>, posA: Vec3, posB: Vec3): boolean {
  const aa = offsetAABB(a.offset, a.size, posA);
  const bb = offsetAABB(b.offset, b.size, posB);
  return aa.min.x < bb.max.x && aa.max.x > bb.min.x && aa.min.y < bb.max.y && aa.max.y > bb.min.y && aa.min.z < bb.max.z && aa.max.z > bb.min.z;
}

export function worldHitbox(attacker: IsoEntity, hitbox: Hitbox): IsoAABB {
  const [dx = 1, dy = 0] = DIR8[attacker.facing8]!;
  const rx = -dy;
  const ry = dx;
  const center = {
    x: attacker.pos.x + hitbox.offset.x * dx + hitbox.offset.y * rx,
    y: attacker.pos.y + hitbox.offset.x * dy + hitbox.offset.y * ry,
    z: attacker.pos.z + hitbox.offset.z,
  };
  const hx = (Math.abs(dx) * hitbox.size.x + Math.abs(dy) * hitbox.size.y) / 2;
  const hy = (Math.abs(dy) * hitbox.size.x + Math.abs(dx) * hitbox.size.y) / 2;
  const hz = hitbox.size.z / 2;
  return { min: { x: center.x - hx, y: center.y - hy, z: center.z - hz }, max: { x: center.x + hx, y: center.y + hy, z: center.z + hz } };
}

function aabbOverlap(a: IsoAABB, b: IsoAABB): boolean {
  return a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y && a.min.z < b.max.z && a.max.z > b.min.z;
}

function facesIncoming(attacker: IsoEntity, defender: IsoEntity, projectile?: IsoEntity, direction?: Vec3): boolean {
  const velocity = projectile?.projectile?.velocity;
  const incoming = direction
    ? { x: -direction.x, y: -direction.y }
    : velocity && Math.hypot(velocity.x, velocity.y) > 0
      ? { x: -velocity.x, y: -velocity.y }
      : { x: (projectile ?? attacker).pos.x - defender.pos.x, y: (projectile ?? attacker).pos.y - defender.pos.y };
  const length = Math.hypot(incoming.x, incoming.y);
  if (length === 0) return false;
  const [dx, dy] = DIR8[defender.facing8]!;
  return (incoming.x * dx + incoming.y * dy) / length > 0.15;
}

function areaContains(defender: IsoEntity, hurtbox: Hurtbox, area: AreaAttack): boolean {
  const center = area.shape.center;
  const targetZ = defender.pos.z + hurtbox.offset.z;
  const halfHeight = (area.hitbox.size.z + hurtbox.size.z) / 2;
  if (Math.abs(targetZ - center.z) > halfHeight) return false;
  const dx = defender.pos.x - center.x;
  const dy = defender.pos.y - center.y;
  if (area.shape.kind === 'circle') return Math.hypot(dx, dy) <= area.shape.radius;
  const length = Math.hypot(area.shape.direction.x, area.shape.direction.y);
  if (!Number.isFinite(length) || length === 0) return false;
  const forward = (dx * area.shape.direction.x + dy * area.shape.direction.y) / length;
  const side = Math.abs(dx * -area.shape.direction.y + dy * area.shape.direction.x) / length;
  return forward >= -area.shape.length / 2 && forward <= area.shape.length / 2 && side <= area.shape.width / 2;
}

export function collectCombatHits(state: GameState, attacks: CombatAttack[]): CombatHit[] {
  const hits: CombatHit[] = [];
  const seen = new Set<string>();
  for (const attack of attacks) {
    const attacker = state.entities.find(entity => entity.id === attack.attackerId && entity.active);
    if (!attacker) continue;
    const targeted = attack.targetId !== undefined || attack.area !== undefined;
    const projectileEntity = attack.projectileId === undefined ? undefined : state.entities.find(entity => entity.id === attack.projectileId && entity.active);
    const projectile = projectileEntity?.projectile;
    const hitTargets = targeted ? [] : projectile?.hitTargets ?? attacker.anim.hitTargets;
    const boxEntity = projectileEntity ?? attacker;
    const box = worldHitbox(boxEntity, attack.hitbox);
    const defenders = attack.targetId === undefined ? state.entities : state.entities.filter(entity => entity.id === attack.targetId);
    for (const defender of defenders) {
      if (!defender.active || !defender.combat || defender.id === attacker.id) continue;
      if (attacker.team === defender.team && !attacker.friendlyFire) continue;
      if (!boxEntity.physics || !defender.physics || !shouldCollide(boxEntity.physics.collisionFilter, defender.physics.collisionFilter)) continue;
      if (defender.combat.invulnTimer > 0 || hitTargets.includes(defender.id)) continue;
      const key = `${attack.area?.id ?? attack.projectileId ?? attacker.id}:${attacker.anim.cycle}:${defender.id}:${attack.hitbox.id}`;
      if (seen.has(key)) continue;
      if (attack.area && !defender.hurtboxes.some(hurtbox => !hurtbox.invulnerable && areaContains(defender, hurtbox, attack.area!))) continue;
      for (const hurtbox of defender.hurtboxes) {
        if (targeted && attack.hurtboxId !== undefined && hurtbox.id !== attack.hurtboxId) continue;
        if (hurtbox.invulnerable) continue;
        if (attack.area && !areaContains(defender, hurtbox, attack.area)) continue;
        if (attack.hitbox.flags.includes('projectile') && hurtbox.properties.includes('projectile-immune')) continue;
        const armor = Math.max(0, hurtbox.armor) +
          defender.combat.statusEffects.filter(item => item.type === 'armor').reduce((sum, item) => sum + item.stacks, 0);
        const targetBox = offsetAABB(hurtbox.offset, hurtbox.size, defender.pos);
        const overlaps = targeted || (projectileEntity?.physics?.prevPos
          ? sweptAabbOverlap(worldHitbox({ ...boxEntity, pos: projectileEntity.physics.prevPos }, attack.hitbox), box, targetBox)
          : aabbOverlap(box, targetBox));
        if (!overlaps) continue;
        hits.push({
          attacker, defender, hurtbox: { ...hurtbox, armor }, hitbox: attack.hitbox,
          projectileId: attack.projectileId, targetId: attack.area ? defender.id : attack.targetId,
          direction: attack.direction ?? (attack.area ? {
            x: defender.pos.x - attack.area.shape.center.x,
            y: defender.pos.y - attack.area.shape.center.y,
            z: 0,
          } : undefined),
          point: attack.point ?? attack.area?.shape.center,
        });
        seen.add(key);
        break;
      }
    }
  }
  return hits;
}

function applyStatus(combat: CombatState, effect: Omit<StatusEffect, 'sourceId'>, sourceId: number): CombatState {
  const existing = combat.statusEffects.find(item => item.id === effect.id);
  const statusEffects = existing
    ? combat.statusEffects.map(item => item.id === effect.id ? { ...item, stacks: item.stacks + effect.stacks, duration: Math.max(item.duration, effect.duration) } : item)
    : [...combat.statusEffects, { ...effect, sourceId }];
  return { ...combat, statusEffects };
}

function emitDamageFloat(
  hooks: GameEventHooks | undefined,
  state: GameState,
  defender: IsoEntity,
  value: number,
  type: DamageType,
  critical: boolean,
  attackerId?: number,
  point?: Vec3,
): void {
  if (!hooks?.onFrameEvent || value <= 0) return;
  const position = point ?? {
    x: defender.pos.x,
    y: defender.pos.y,
    z: defender.pos.z + (defender.physics?.aabb.max.z ?? 32),
  };
  const event: FrameEvent = {
    frame: Math.round(state.time / PHYSICS_DT),
    type: 'damage-float',
    data: {
      value,
      type,
      critical,
      target: defender.id,
      attacker: attackerId ?? null,
      position: { ...position },
    },
  };
  hooks.onFrameEvent(defender, event, state);
}

export function resolveCombat(state: GameState, attacks: CombatAttack[], hooks?: GameEventHooks): GameState {
  const hits = collectCombatHits(state, attacks);
  if (hits.length === 0) return state;
  let next: GameState = {
    ...state,
    entities: state.entities.map(entity => ({
      ...entity,
      anim: { ...entity.anim, eventsFired: [...entity.anim.eventsFired], hitTargets: [...entity.anim.hitTargets] },
      projectile: entity.projectile ? { ...entity.projectile, hitTargets: [...entity.projectile.hitTargets] } : undefined,
    })),
    stats: { ...state.stats },
  };
  const resolvedDefenders = new Set<number>();
  for (const hit of hits) {
    const projectileEntity = hit.projectileId === undefined ? undefined : next.entities.find(entity => entity.id === hit.projectileId);
    if (hit.projectileId !== undefined && !projectileEntity?.active) continue;
    if (resolvedDefenders.has(hit.defender.id)) continue;
    resolvedDefenders.add(hit.defender.id);
    const attacker = next.entities.find(entity => entity.id === hit.attacker.id)!;
    const defender = next.entities.find(entity => entity.id === hit.defender.id)!;
    if (!defender.active || !defender.combat) continue;
    const properties = hit.hitbox.flags;
    const unblockable = properties.includes('unblockable');
    const blocked = !unblockable
      && defender.combat.guarding
      && defender.combat.guard > 0
      && defender.combat.guardStunTimer <= 0
      && facesIncoming(attacker, defender, projectileEntity, hit.direction);
    const reductionPercent = Math.min(100, Math.max(0, defender.combat.statusEffects
      .filter(effect => effect.type === 'damage-reduction')
      .reduce((sum, effect) => sum + effect.stacks, 0)));
    const critChance = Math.min(100, Math.max(0, attacker.combat?.critChance ?? 0));
    const frame = Math.max(0, Math.round(state.time / PHYSICS_DT));
    const critRoll = ((Math.imul(attacker.id + 1, 73856093)
      ^ Math.imul(defender.id + 1, 19349663)
      ^ Math.imul(frame + 1, 83492791)) >>> 0) % 10000 / 10000;
    const critical = !blocked && (hit.hitbox.critical === true || (critChance > 0 && critRoll < critChance / 100));
    const criticalDamage = !blocked && critChance > 0 && critRoll < critChance / 100;
    const attackBonus = hit.hitbox.flags.includes('no-attack-bonus') ? 0 : (attacker.combat?.attackBonus ?? 0);
    const rawDamage = blocked
      ? Math.max(1, Math.floor(hit.hitbox.damage * 0.1))
      : Math.max(0, hit.hitbox.damage + attackBonus - hit.hurtbox.armor - (defender.combat.defense ?? 0));
    const damage = blocked ? rawDamage : Math.max(0, Math.floor(rawDamage * (100 - reductionPercent) * (criticalDamage ? 1.5 : 1) / 100));
    const hp = Math.max(0, defender.combat.hp - damage);
    const guard = blocked ? Math.max(0, defender.combat.guard - hit.hitbox.damage) : defender.combat.guard;
    const guardStunTimer = blocked ? Math.max(defender.combat.guardStunTimer, hit.hitbox.guardStun, guard <= 0 ? 30 : 0) : defender.combat.guardStunTimer;
    let combat: CombatState = {
      ...defender.combat,
      hp,
      guard,
      guardStunTimer,
      guarding: blocked && guard > 0 && guardStunTimer <= 0 ? defender.combat.guarding : false,
      stunTimer: Math.max(defender.combat.stunTimer, blocked ? 0 : hit.hitbox.hitStun),
      invulnTimer: Math.max(1, hit.hitbox.hitStun),
      comboCount: defender.combat.comboCount + (blocked ? 0 : 1),
      lastHitBy: attacker.id,
    };
    if (!blocked) {
      for (const property of properties) {
        const preset = STATUS_PRESETS[property];
        if (preset) combat = applyStatus(combat, preset, attacker.id);
      }
    }
    const [dx = 1, dy = 0] = DIR8[attacker.facing8]!;
    const directionLength = hit.direction ? Math.hypot(hit.direction.x, hit.direction.y) : 0;
    const aimed = hit.direction && directionLength > 0
      ? { x: hit.direction.x / directionLength, y: hit.direction.y / directionLength }
      : { x: dx, y: dy };
    const invMass = Math.max(0, defender.physics?.invMass ?? 1);
    const physics = !blocked && defender.physics ? {
      ...defender.physics,
      vel: {
        x: defender.physics.vel.x + (aimed.x * hit.hitbox.knockback.x - aimed.y * hit.hitbox.knockback.y) * invMass,
        y: defender.physics.vel.y + (aimed.y * hit.hitbox.knockback.x + aimed.x * hit.hitbox.knockback.y) * invMass,
        z: defender.physics.vel.z + hit.hitbox.knockback.z * invMass,
      },
      grounded: false,
    } : defender.physics;
    const hurt = blocked
      ? { ...defender, combat, physics }
      : playClip({ ...defender, combat, physics }, 'hurt', undefined, true);
    const damaged: IsoEntity = hp <= 0
      ? { ...defender, combat, physics, anim: { ...defender.anim, currentClip: 'death', playing: false } }
      : hurt;
    next.entities[next.entities.findIndex(entity => entity.id === defender.id)] = damaged;
    const lifestealPercent = Math.min(100, Math.max(0, attacker.combat?.lifestealPercent ?? 0));
    if (!blocked && damage > 0 && lifestealPercent > 0 && attacker.combat) {
      const healed = Math.min(attacker.combat.maxHp, attacker.combat.hp + Math.floor(damage * lifestealPercent / 100));
      const attackerIndex = next.entities.findIndex(entity => entity.id === attacker.id);
      if (attackerIndex >= 0) next.entities[attackerIndex] = {
        ...next.entities[attackerIndex]!,
        combat: { ...next.entities[attackerIndex]!.combat!, hp: healed },
      };
    }
    if (hit.projectileId === undefined && hit.targetId === undefined) {
      attacker.anim.hitTargets.push(defender.id);
    } else if (hit.projectileId !== undefined) {
      const projectile = next.entities.find(entity => entity.id === hit.projectileId)?.projectile;
      if (projectile) projectile.hitTargets.push(defender.id);
    }
    next.stats.damageDealt += damage;
    if (defender.type === 'player') next.stats.damageTaken += damage;
    if (attacker.type === 'player' && defender.type === 'enemy' && hp <= 0) next.stats.kills++;
    if (hit.hitbox.hitPause > 0) next.hitPause = { timer: hit.hitbox.hitPause, totalFrames: hit.hitbox.hitPause, intensity: 1, attackerId: attacker.id, defenderId: defender.id };
    hooks?.onHit?.(attacker, damaged, hit.hitbox, next);
    emitDamageFloat(
      hooks, next, damaged, defender.combat.hp - hp,
      blocked ? 'blocked' : hit.hitbox.damageType ?? 'physical',
      critical, attacker.id, hit.point,
    );
    if (hp <= 0) {
      damaged.active = false;
      hooks?.onDeath?.(damaged, next);
    }
    if (projectileEntity?.projectile) {
      if (projectileEntity.projectile.despawnOnHit) projectileEntity.active = false;
      else if (projectileEntity.projectile.pierce > 0) projectileEntity.projectile.pierce--;
      else projectileEntity.active = false;
    }
  }
  return next;
}

export function updateProjectiles(state: GameState, dt: number): GameState {
  let changed = false;
  const entities = state.entities.map(entity => {
    const p = entity.projectile;
    if (!entity.active || !p) return entity;
    changed = true;
    const lifetime = p.lifetime - 1;
    const velocity = {
      x: p.velocity.x + p.gravity.x * dt,
      y: p.velocity.y + p.gravity.y * dt,
      z: p.velocity.z + p.gravity.z * dt,
    };
    const nextPos = { x: entity.pos.x + velocity.x * dt, y: entity.pos.y + velocity.y * dt, z: entity.pos.z + velocity.z * dt };
    const swept = sweepProjectile(entity.pos, nextPos, { x: p.hitbox.size.x / 2, y: p.hitbox.size.y / 2, z: p.hitbox.size.z / 2 }, state.level.tiles, state.level.width, state.level.height, state.level.tileSize, state.level.covers);
    const facing8 = velocity.x === 0 && velocity.y === 0 ? entity.facing8 : facing8FromVector(velocity);
    return {
      ...entity,
      pos: swept.pos,
      facing8,
      facing: (facing8 <= 3 || facing8 === 7 ? 1 : -1) as -1 | 1,
      physics: entity.physics ? { ...entity.physics, pos: { ...swept.pos }, prevPos: { ...entity.pos }, vel: { ...velocity } } : undefined,
      projectile: { ...p, velocity, lifetime },
      active: lifetime > 0 && !swept.hit,
    };
  });
  return changed ? { ...state, entities } : state;
}

export function projectileAttack(entity: IsoEntity): CombatAttack | null {
  return entity.active && entity.projectile ? { attackerId: entity.projectile.ownerId, projectileId: entity.id, hitbox: entity.projectile.hitbox } : null;
}

export function evaluateCombo(state: GameState): { combo: number; maxCombo: number } {
  let maxCombo = 0;
  for (const entity of state.entities) maxCombo = Math.max(maxCombo, entity.combat?.comboCount ?? 0);
  return { combo: state.entities.find(entity => entity.id === state.playerId)?.combat?.comboCount ?? 0, maxCombo };
}

export function tickCombatState(entity: IsoEntity, dt = PHYSICS_DT, state?: GameState): IsoEntity {
  if (!entity.combat) return entity;
  const statusEffects: StatusEffect[] = [];
  let hp = entity.combat.hp;
  let stunTimer = Math.max(0, entity.combat.stunTimer - 1);
  let guardStunTimer = entity.combat.guardStunTimer;
  let guarding = entity.combat.guarding;
  let guard = guarding && guardStunTimer <= 0
    ? Math.max(0, entity.combat.guard - 0.25)
    : Math.min(entity.combat.maxGuard, entity.combat.guard + 0.5);
  if (guard <= 0) {
    guarding = false;
    guardStunTimer = Math.max(guardStunTimer, 30);
  }
  for (const effect of entity.combat.statusEffects) {
    const duration = effect.duration - 1;
    const tickRate = Math.max(1, Math.floor(effect.tickRate));
    if (duration <= 0 || duration % tickRate === 0) {
      if (effect.type === 'burn' || effect.type === 'poison') {
        const source = state?.entities.find(item => item.id === effect.sourceId);
        const damage = Math.max(0, effect.stacks + (source?.combat?.attackBonus ?? 0) - (entity.combat.defense ?? 0));
        hp = Math.max(0, hp - damage);
      }
      if (effect.type === 'regen') hp = Math.min(entity.combat.maxHp, hp + effect.stacks);
    }
    if (duration > 0) statusEffects.push({ ...effect, duration });
  }
  const cooldowns = Object.fromEntries(Object.entries(entity.combat.cooldowns)
    .map(([name, remaining]) => [name, Math.max(0, remaining - dt)])
    .filter(([, remaining]) => (remaining as number) > 0));
  return {
    ...entity,
    combat: {
      ...entity.combat,
      hp,
      guard,
      guarding,
      cooldowns,
      stunTimer,
      guardStunTimer: Math.max(0, guardStunTimer - 1),
      invulnTimer: Math.max(0, entity.combat.invulnTimer - 1),
      statusEffects,
    },
  };
}

export function tickCombatStates(state: GameState, hooks?: GameEventHooks, dt = PHYSICS_DT): GameState {
  const stats = { ...state.stats };
  const deaths: IsoEntity[] = [];
  const damageFloats: Array<{ entity: IsoEntity; value: number; sourceId?: number | undefined }> = [];
  const entities = state.entities.map(entity => {
    const ticked = tickCombatState(entity, dt, state);
    if (entity.active && entity.combat && ticked.combat && ticked.combat.hp < entity.combat.hp) {
      const sourceId = [...entity.combat.statusEffects].reverse().find(effect => effect.type === 'burn' || effect.type === 'poison')?.sourceId
        ?? entity.combat.lastHitBy;
      damageFloats.push({ entity: ticked, value: entity.combat.hp - ticked.combat.hp, sourceId });
    }
    if (!entity.active || !entity.combat || !ticked.combat || entity.combat.hp <= 0 || ticked.combat.hp > 0) return ticked;
    const damage = entity.combat.hp - ticked.combat.hp;
    const sourceId = [...entity.combat.statusEffects].reverse().find(effect => effect.type === 'burn' || effect.type === 'poison')?.sourceId
      ?? ticked.combat.lastHitBy;
    const source = sourceId === undefined ? undefined : state.entities.find(item => item.id === sourceId);
    if (source?.type === 'player' && entity.type === 'enemy') stats.kills++;
    if (source?.type === 'player') stats.damageDealt += damage;
    if (entity.type === 'player') stats.damageTaken += damage;
    const dead: IsoEntity = { ...ticked, active: false, anim: { ...ticked.anim, currentClip: 'death', playing: false } };
    deaths.push(dead);
    return dead;
  });
  const next = { ...state, entities, stats };
  for (const damage of damageFloats) emitDamageFloat(hooks, next, damage.entity, damage.value, 'dot', false, damage.sourceId);
  for (const dead of deaths) hooks?.onDeath?.(dead, next);
  return next;
}
