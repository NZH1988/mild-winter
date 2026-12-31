import { add3, clamp, DEFAULT_FILTER, DEFAULT_WEAPON, len3, mul3, norm3, PHYSICS_DT, shouldCollide, sub3, vec3 } from '../types.js';
import type { Aabb, ActiveHitbox, AimRay, AnimationClip, CombatState, GameEventHooks, Entity3D, GameState, Hitbox, Hurtbox, StatusEffect, Vec3, WeaponDefinition, WeaponState } from '../types.js';
import { rotateY, rotateYawPitch } from '../math3d.js';
import { aabbFromBody, rayAabb, sweepAabb, sweepObbAabb } from '../physics/index.js';
import { collectActiveHitboxes } from '../animation/index.js';

export interface CombatResult { attacker: Entity3D; defender: Entity3D; hitbox: Hitbox; damage: number; blocked: boolean; killed: boolean }
export interface ActiveAttack { attacker: Entity3D; hitbox: ActiveHitbox; center: Vec3 }

export function createCombatState(overrides: Partial<CombatState> = {}): CombatState {
  const state: CombatState = {
    hp: 100, maxHp: 100, guard: 100, maxGuard: 100, mp: 100, maxMp: 100,
    cooldowns: {}, stunTimer: 0, invulnTimer: 0, guarding: false, comboCount: 0,
    attackBonus: 0, defense: 0, moveSpeedMultiplier: 1,
    statusEffects: [], ...overrides,
  };
  state.cooldowns = { ...(overrides.cooldowns ?? {}) };
  state.statusEffects = overrides.statusEffects?.map(effect => ({ ...effect })) ?? [];
  return state;
}

export function createHurtbox(overrides: Partial<Hurtbox> = {}): Hurtbox {
  const hurtbox: Hurtbox = {
    id: 'body', offset: vec3(0, 0.9, 0), size: vec3(0.85, 1.8, 0.85), invulnerable: false, armor: 0, properties: ['body'],
    ...overrides,
  };
  hurtbox.offset = { ...(overrides.offset ?? vec3(0, 0.9, 0)) };
  hurtbox.size = { ...(overrides.size ?? vec3(0.85, 1.8, 0.85)) };
  hurtbox.properties = [...(overrides.properties ?? ['body'])];
  return hurtbox;
}

function finiteNumber(value: number | undefined, fallback: number, min: number, integer = false): number {
  const number = Number.isFinite(value) ? value! : fallback;
  return Math.max(min, integer ? Math.round(number) : number);
}

function finiteVector(value: Vec3 | undefined, fallback: Vec3): Vec3 {
  return {
    x: finiteNumber(value?.x, fallback.x, 0),
    y: finiteNumber(value?.y, fallback.y, 0),
    z: finiteNumber(value?.z, fallback.z, 0),
  };
}

export function createWeaponState(overrides: Partial<WeaponDefinition> = {}): WeaponState {
  const definition: WeaponDefinition = {
    damage: finiteNumber(overrides.damage, DEFAULT_WEAPON.damage, 0),
    range: finiteNumber(overrides.range, DEFAULT_WEAPON.range, 0.001),
    fireInterval: finiteNumber(overrides.fireInterval, DEFAULT_WEAPON.fireInterval, 1, true),
    magazineSize: finiteNumber(overrides.magazineSize, DEFAULT_WEAPON.magazineSize, 1, true),
    reserveAmmo: finiteNumber(overrides.reserveAmmo, DEFAULT_WEAPON.reserveAmmo, 0, true),
    reloadFrames: finiteNumber(overrides.reloadFrames, DEFAULT_WEAPON.reloadFrames, 1, true),
    knockback: finiteVector(overrides.knockback, DEFAULT_WEAPON.knockback),
    hitPause: finiteNumber(overrides.hitPause, DEFAULT_WEAPON.hitPause, 0, true),
    hitStun: finiteNumber(overrides.hitStun, DEFAULT_WEAPON.hitStun, 0, true),
    guardStun: finiteNumber(overrides.guardStun, DEFAULT_WEAPON.guardStun, 0, true),
    flags: [...(overrides.flags ?? DEFAULT_WEAPON.flags)],
  };
  return { definition, ammo: definition.magazineSize, reserveAmmo: definition.reserveAmmo, cooldown: 0, reloadTimer: 0 };
}

function weaponUsable(entity: Entity3D): boolean {
  return !!entity.active && !!entity.weapon && !!entity.combat && entity.combat.hp > 0
    && entity.combat.stunTimer <= 0
    && !entity.combat.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun')
    && (entity.physics?.controlLockFrames ?? 0) <= 0;
}

export function startReload(entity: Entity3D): boolean {
  if (!weaponUsable(entity) || !entity.weapon) return false;
  const weapon = entity.weapon;
  if (weapon.reloadTimer > 0 || weapon.ammo >= weapon.definition.magazineSize || weapon.reserveAmmo <= 0) return false;
  weapon.reloadTimer = weapon.definition.reloadFrames;
  return true;
}

export function tickWeaponState(entity: Entity3D, dt = PHYSICS_DT): boolean {
  if (!entity.weapon) return false;
  const weapon = entity.weapon;
  const steps = Math.max(1, Math.round(dt / PHYSICS_DT));
  weapon.cooldown = Math.max(0, weapon.cooldown - steps);
  if (weapon.reloadTimer <= 0) return false;
  weapon.reloadTimer = Math.max(0, weapon.reloadTimer - steps);
  if (weapon.reloadTimer > 0) return false;
  const loaded = Math.min(weapon.definition.magazineSize - weapon.ammo, weapon.reserveAmmo);
  weapon.ammo += loaded;
  weapon.reserveAmmo -= loaded;
  return true;
}

export function canFireWeapon(entity: Entity3D): boolean {
  return weaponUsable(entity) && !!entity.weapon && entity.weapon.cooldown <= 0
    && entity.weapon.reloadTimer <= 0 && entity.weapon.ammo > 0;
}

export interface HitscanTrace {
  origin: Vec3;
  muzzleOrigin: Vec3;
  direction: Vec3;
  endpoint: Vec3;
  distance: number;
  target: Entity3D | null;
  hurtbox: Hurtbox | null;
  worldHit: boolean;
}
export interface HitscanResult extends HitscanTrace { attacker: Entity3D; hit: CombatResult | null }

function boundsRayDistance(origin: Vec3, direction: Vec3, bounds: Aabb, maxDistance: number): number | undefined {
  let enter = 0;
  let exit = maxDistance;
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(direction[axis]) < 1e-12) {
      if (origin[axis] < bounds.min[axis] || origin[axis] > bounds.max[axis]) return undefined;
      continue;
    }
    let near = (bounds.min[axis] - origin[axis]) / direction[axis];
    let far = (bounds.max[axis] - origin[axis]) / direction[axis];
    if (near > far) [near, far] = [far, near];
    enter = Math.max(enter, near);
    exit = Math.min(exit, far);
    if (enter > exit) return undefined;
  }
  return clamp(enter > 1e-9 ? enter : exit, 0, maxDistance);
}

export function hitscanMuzzleOrigin(shooter: Entity3D): Vec3 {
  const offset = shooter.type === 'player' ? vec3(0.38, 1.12, 0.48) : vec3(0, 1.05, 0.35);
  return add3(shooter.pos, rotateYawPitch(offset, shooter.facing, shooter.pitch));
}

function normalizeAim(shooter: Entity3D, aim: AimRay | undefined): Required<AimRay> {
  const fallback = { origin: add3(shooter.pos, vec3(0, 1.15, 0)), direction: norm3(rotateYawPitch(vec3(0, 0, 1), shooter.facing, shooter.pitch)) };
  if (!aim || ![aim.origin?.x, aim.origin?.y, aim.origin?.z, aim.direction?.x, aim.direction?.y, aim.direction?.z].every(value => typeof value === 'number' && Number.isFinite(value)) || len3(aim.direction) <= 1e-8) return fallback;
  return { origin: { ...aim.origin }, direction: norm3(aim.direction) };
}

export function traceHitscan(shooter: Entity3D, state: GameState, range = shooter.weapon?.definition.range ?? DEFAULT_WEAPON.range, aim?: AimRay): HitscanTrace {
  const maxDistance = Number.isFinite(range) ? Math.max(0.001, range) : DEFAULT_WEAPON.range;
  const { origin, direction } = normalizeAim(shooter, aim);
  const muzzleOrigin = hitscanMuzzleOrigin(shooter);
  let worldDistance = maxDistance;
  let worldPoint = add3(origin, mul3(direction, maxDistance));
  const bounds = state.level.bounds;
  const originInsideBounds = (['x', 'y', 'z'] as const).every(axis => origin[axis] >= bounds.min[axis] && origin[axis] <= bounds.max[axis]);
  for (const collider of state.level.colliders) {
    // A shoulder camera may cross the arena shell; its center ray must not self-block on that shell.
    if (!originInsideBounds && collider.tag === 'boundary') continue;
    const hit = rayAabb(origin, direction, collider, maxDistance);
    if (hit && hit.time < worldDistance) {
      worldDistance = hit.time;
      worldPoint = hit.point;
    }
  }
  if (originInsideBounds) {
    const boundaryDistance = boundsRayDistance(origin, direction, bounds, maxDistance);
    if (boundaryDistance !== undefined && boundaryDistance < worldDistance) {
      worldDistance = boundaryDistance;
      worldPoint = add3(origin, mul3(direction, boundaryDistance));
    }
  }
  let target: Entity3D | null = null;
  let hurtbox: Hurtbox | null = null;
  let targetDistance = Infinity;
  let targetPoint = worldPoint;
  for (const defender of state.entities) {
    if (!canDamage(shooter, defender) || defender.combat!.invulnTimer > 0) continue;
    for (const box of targetHurtboxes(defender)) {
      if (box?.invulnerable) continue;
      if (box?.properties.includes('grab-immune') && shooter.weapon?.definition.flags.includes('grab')) continue;
      const hit = rayAabb(origin, direction, hurtboxAabb(defender, box), maxDistance);
      if (hit && hit.time < targetDistance) {
        target = defender;
        hurtbox = box ?? null;
        targetDistance = hit.time;
        targetPoint = hit.point;
      }
    }
  }
  if (target && targetDistance < worldDistance - 1e-9) {
    return { origin, muzzleOrigin, direction, endpoint: targetPoint, distance: targetDistance, target, hurtbox, worldHit: false };
  }
  return { origin, muzzleOrigin, direction, endpoint: worldPoint, distance: worldDistance, target: null, hurtbox: null, worldHit: worldDistance < maxDistance - 1e-9 };
}

export function fireHitscan(shooter: Entity3D, state: GameState, hooks: GameEventHooks = {}, aim?: AimRay): HitscanResult | null {
  if (!canFireWeapon(shooter) || !shooter.weapon) return null;
  const weapon = shooter.weapon;
  const trace = traceHitscan(shooter, state, weapon.definition.range, aim);
  weapon.ammo--;
  weapon.cooldown = weapon.definition.fireInterval;
  let hit: CombatResult | null = null;
  if (trace.target) {
    const definition = weapon.definition;
    const hitbox: Hitbox = {
      id: 'hitscan', offset: vec3(), size: vec3(), damage: definition.damage,
      knockback: { ...definition.knockback }, hitPause: definition.hitPause,
      hitStun: definition.hitStun, guardStun: definition.guardStun, flags: [...definition.flags],
    };
    hit = applyDamage(shooter, trace.target, hitbox, trace.hurtbox ?? undefined, state);
    hooks.onHit?.(shooter, trace.target, hitbox, state);
    if (hit.killed) hooks.onDeath?.(trace.target, state);
  }
  return { attacker: shooter, ...trace, hit };
}

export function addStatus(entity: Entity3D, effect: Omit<StatusEffect, 'id'>, suffix = ''): void {
  if (!entity.combat) return;
  const id = `${effect.type}:${effect.sourceId}${suffix}`;
  const existing = entity.combat.statusEffects.find(item => item.id === id);
  if (existing) {
    existing.stacks = Math.min(99, existing.stacks + effect.stacks);
    existing.duration = Math.max(existing.duration, effect.duration);
  } else {
    entity.combat.statusEffects.push({ ...effect, id });
  }
}

export function tickCombatState(entity: Entity3D, dt = PHYSICS_DT, state?: GameState): boolean {
  if (!entity.combat) return false;
  const combat = entity.combat;
  const steps = Math.max(1, Math.round(dt / PHYSICS_DT));
  combat.stunTimer = Math.max(0, combat.stunTimer - steps);
  combat.invulnTimer = Math.max(0, combat.invulnTimer - steps);
  combat.guard = combat.guarding ? Math.max(0, combat.guard - 0.35 * steps) : Math.min(combat.maxGuard, combat.guard + 0.7 * steps);
  for (const key of Object.keys(combat.cooldowns)) combat.cooldowns[key] = Math.max(0, combat.cooldowns[key]! - steps);
  const retained: StatusEffect[] = [];
  let died = false;
  for (const effect of combat.statusEffects) {
    const duration = effect.duration - steps;
    const tickRate = Math.max(1, Math.floor(effect.tickRate));
    if (duration <= 0 || duration % tickRate === 0) {
      let amount = 0;
      if (effect.type === 'burn' || effect.type === 'poison') amount = Math.max(1, effect.stacks);
      if (effect.type === 'regen') amount = -Math.max(1, effect.stacks);
      if (amount !== 0 && combat.hp > 0) {
        const source = state?.entities.find(item => item.id === effect.sourceId);
        const armorStacks = combat.statusEffects.filter(item => item.type === 'armor').reduce((sum, item) => sum + item.stacks, 0);
        const damage = amount > 0
          ? Math.max(1, amount + (source?.combat?.attackBonus ?? 0) - combat.defense - armorStacks)
          : amount;
        const killed = reduceHealth(entity, damage, state);
        if (amount > 0 && killed) died = true;
        combat.lastHitBy = effect.sourceId;
      }
    }
    if (duration > 0) retained.push({ ...effect, duration });
  }
  combat.statusEffects = retained;
  return died;
}

function canDamageRelation(attacker: Entity3D, defender: Entity3D, source: Entity3D): boolean {
  if (attacker.id === defender.id) return false;
  if (attacker.team === defender.team && !attacker.friendlyFire) return false;
  return shouldCollide(
    source.physics?.collisionFilter ?? DEFAULT_FILTER,
    defender.physics?.collisionFilter ?? DEFAULT_FILTER,
  );
}

export function canDamage(attacker: Entity3D, defender: Entity3D, source = attacker): boolean {
  if (!attacker.active || !defender.active || !defender.combat || defender.combat.hp <= 0) return false;
  return canDamageRelation(attacker, defender, source);
}

export function facingDot(defender: Entity3D, incoming: Vec3): number {
  const flat = norm3({ x: incoming.x, y: 0, z: incoming.z });
  const forward = { x: Math.sin(defender.facing), y: 0, z: Math.cos(defender.facing) };
  return flat.x * forward.x + flat.z * forward.z;
}

function reduceHealth(entity: Entity3D, amount: number, state?: GameState): boolean {
  const combat = entity.combat;
  if (!combat) return false;
  const wasAlive = combat.hp > 0;
  if (amount >= 0) {
    if (!wasAlive || amount === 0) return false;
    combat.hp = Math.max(0, combat.hp - amount);
    if (state) {
      state.stats.damageTaken += amount;
      state.stats.damageDealt += amount;
    }
  } else {
    combat.hp = Math.min(combat.maxHp, combat.hp - amount);
  }
  return wasAlive && combat.hp <= 0;
}

function resolveHitDamage(attacker: Entity3D, defender: Entity3D, hitbox: Hitbox, hurtbox?: Hurtbox): number {
  const combat = defender.combat!;
  const armorStacks = combat.statusEffects.filter(effect => effect.type === 'armor').reduce((sum, effect) => sum + effect.stacks, 0);
  return Math.max(1, hitbox.damage + (attacker.combat?.attackBonus ?? 0) - (hurtbox?.armor ?? 0) - armorStacks - combat.defense);
}

export function applyDamage(attacker: Entity3D, defender: Entity3D, hitbox: Hitbox, hurtbox?: Hurtbox, state?: GameState): CombatResult {
  const combat = defender.combat!;
  const wasAlive = combat.hp > 0;
  const incoming = sub3(attacker.pos, defender.pos);
  const unblockable = hitbox.flags.includes('unblockable');
  const blocked = combat.guarding && combat.guard > 0 && !unblockable && facingDot(defender, incoming) > 0.15;
  let damage = resolveHitDamage(attacker, defender, hitbox, hurtbox);
  if (blocked) damage = Math.max(1, Math.floor(damage * 0.1));
  const killed = reduceHealth(defender, damage, state);
  if (blocked) {
    combat.guard = Math.max(0, combat.guard - hitbox.damage);
    combat.stunTimer = Math.max(combat.stunTimer, hitbox.guardStun);
    if (combat.guard <= 0) combat.guarding = false;
  } else {
    combat.stunTimer = Math.max(combat.stunTimer, hitbox.hitStun);
    const launch = hitbox.flags.includes('launch');
    if (defender.physics) {
      const direction = norm3({ x: incoming.x, y: launch ? 0.65 : 0.12, z: incoming.z });
      defender.physics.vel = add3(defender.physics.vel, mul3(direction, Math.max(1, Math.hypot(hitbox.knockback.x, hitbox.knockback.z))));
      defender.physics.controlLockFrames = Math.max(defender.physics.controlLockFrames, hitbox.hitStun);
    }
  }
  combat.invulnTimer = Math.max(combat.invulnTimer, 1);
  combat.lastHitBy = attacker.id;
  combat.comboCount++;
  attacker.combat && (attacker.combat.comboCount++);
  if (state) state.stats.kills += wasAlive && killed ? 1 : 0;
  if (hitbox.flags.includes('freeze')) addStatus(defender, { type: 'freeze', stacks: 1, duration: 45, tickRate: 60, sourceId: attacker.id });
  if (hitbox.flags.includes('burn')) addStatus(defender, { type: 'burn', stacks: Math.max(2, Math.floor(damage / 2)), duration: 120, tickRate: 60, sourceId: attacker.id });
  if (state) {
    const pause = Math.max(1, hitbox.hitPause);
    state.hitPause = !state.hitPause || state.hitPause.timer < pause ? { timer: pause, totalFrames: pause, intensity: pause, attackerId: attacker.id, defenderId: defender.id } : state.hitPause;
  }
  return { attacker, defender, hitbox, damage, blocked, killed };
}

export function applyEnvironmentalDamage(entity: Entity3D, state?: GameState): boolean {
  if (!entity.combat || entity.combat.hp <= 0) return false;
  return reduceHealth(entity, entity.combat.hp, state);
}

export function activeAttackHitboxes(entity: Entity3D, clips: Record<string, AnimationClip>): ActiveHitbox[] {
  return collectActiveHitboxes(entity, clips).map(box => ({ ...box, offset: { ...box.offset } }));
}

export function collectActiveAttacks(entities: Entity3D[], clips: Record<string, AnimationClip>, traversed: ActiveAttack[] = []): ActiveAttack[] {
  const attacks: ActiveAttack[] = [...traversed];
  for (const entity of entities) {
    for (const hitbox of activeAttackHitboxes(entity, clips)) {
      const center = add3(entity.pos, rotateYawPitch(add3(vec3(0, 0.9, 0), hitbox.offset), entity.facing, entity.pitch));
      if (!attacks.some(attack => attack.attacker.id === entity.id && attack.hitbox.id === hitbox.id)) {
        attacks.push({ attacker: entity, hitbox, center });
      }
    }
  }
  for (const entity of entities) {
    if (entity.type === 'projectile' && entity.projectile && entity.active) {
      const hitbox = { ...entity.projectile.hitbox, start: 0, end: 1 };
      const center = add3(entity.pos, rotateYawPitch(hitbox.offset, entity.facing, entity.pitch));
      attacks.push({ attacker: entity, hitbox, center });
    }
  }
  return attacks;
}

function targetHurtboxes(target: Entity3D): Array<Hurtbox | undefined> {
  return target.hurtboxes.length > 0 ? target.hurtboxes : [undefined];
}

function hurtboxAabb(target: Entity3D, hurtbox: Hurtbox | undefined): Aabb {
  if (hurtbox) {
    const center = add3(target.pos, rotateY(hurtbox.offset, target.facing));
    const half = mul3(hurtbox.size, 0.5);
    return { min: sub3(center, half), max: add3(center, half) };
  }
  return target.physics ? aabbFromBody(target.physics) : { min: sub3(target.pos, vec3(0.4, 0.9, 0.4)), max: add3(target.pos, vec3(0.4, 0.9, 0.4)) };
}

function projectileOwner(state: GameState, projectile: Entity3D): Entity3D {
  return state.entities.find(entity => entity.id === projectile.projectile?.ownerId) ?? projectile;
}

function recordProjectileHit(attack: ActiveAttack, target: Entity3D): void {
  if (attack.attacker.type !== 'projectile' || !attack.attacker.projectile) return;
  attack.attacker.projectile.hitTargets.push(target.id);
  attack.attacker.projectile.pierce--;
  if (attack.attacker.projectile.pierce < 0 && attack.attacker.projectile.despawnOnHit) attack.attacker.active = false;
}

export function resolveCombat(state: GameState, clips: Record<string, AnimationClip>, hooks: GameEventHooks = {}, traversed: ActiveAttack[] = []): CombatResult[] {
  const attacks = collectActiveAttacks(state.entities, clips, traversed);
  const results: CombatResult[] = [];
  const preStepTargets = new Set(state.entities
    .filter(entity => entity.active && entity.combat && entity.combat.hp > 0 && entity.combat.invulnTimer <= 0)
    .map(entity => entity.id));
  for (const attack of attacks) {
    if (!attack.attacker.active) continue;
    const owner = projectileOwner(state, attack.attacker);
    const attackerAnim = attack.attacker.type === 'projectile' ? undefined : attack.attacker.anim;
    const previous = attack.attacker.physics?.prevPos ?? attack.attacker.pos;
    const previousCenter = add3(previous, sub3(attack.center, attack.attacker.pos));
    for (const defender of state.entities) {
      if (!preStepTargets.has(defender.id) || !canDamageRelation(owner, defender, attack.attacker)) continue;
      if (attackerAnim?.hitTargets.includes(defender.id)) continue;
      if (attack.attacker.projectile?.hitTargets.includes(defender.id)) continue;
      let matched = false;
      for (const hurtbox of targetHurtboxes(defender)) {
        if (hurtbox?.invulnerable) continue;
        if (hurtbox?.properties.includes('projectile-immune') && attack.attacker.type === 'projectile') continue;
        if (hurtbox?.properties.includes('grab-immune') && attack.hitbox.flags.includes('grab')) continue;
        const box = hurtboxAabb(defender, hurtbox);
        const half = mul3(attack.hitbox.size, 0.5);
        const swept = attack.attacker.type === 'projectile'
          ? sweepAabb(previousCenter, attack.center, { min: sub3(box.min, half), max: add3(box.max, half) })
          : sweepObbAabb(previousCenter, attack.center, half, attack.attacker.facing, attack.attacker.pitch, box);
        if (!swept) continue;
        const worldHitTime = attack.attacker.projectile?.worldHitTime;
        if (worldHitTime !== undefined && swept.time > worldHitTime + 1e-9) continue;
        const result = applyDamage(owner, defender, attack.hitbox, hurtbox, state);
        results.push(result);
        attackerAnim?.hitTargets.push(defender.id);
        recordProjectileHit(attack, defender);
        hooks.onHit?.(owner, defender, attack.hitbox, state);
        if (result.killed) hooks.onDeath?.(defender, state);
        matched = true;
        break;
      }
      if (matched && !attack.attacker.active) break;
    }
  }
  for (const entity of state.entities) {
    if (entity.type === 'projectile' && entity.active && entity.projectile?.worldHitTime !== undefined) {
      entity.active = false;
      delete entity.projectile.worldHitTime;
    }
  }
  return results;
}

export function tryUseSkill(entity: Entity3D, name: string): boolean {
  if (!entity.combat || !entity.skills?.[name]) return false;
  const skill = entity.skills[name]!;
  const mp = skill.mp ?? 0;
  if (entity.combat.cooldowns[name]! > 0 || entity.combat.mp < mp || entity.combat.stunTimer > 0) return false;
  entity.combat.mp -= mp;
  entity.combat.cooldowns[name] = skill.cooldown ?? 0;
  return true;
}

function boundsExitTime(start: Vec3, end: Vec3, bounds: Aabb, half: Vec3): number | undefined {
  const min = sub3(bounds.min, half);
  const max = add3(bounds.max, half);
  min.y -= 8;
  max.y += 8;
  const delta = sub3(end, start);
  let enter = 0;
  let exit = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(delta[axis]) < 1e-12) {
      if (start[axis] < min[axis] || start[axis] > max[axis]) return 0;
      continue;
    }
    let near = (min[axis] - start[axis]) / delta[axis];
    let far = (max[axis] - start[axis]) / delta[axis];
    if (near > far) [near, far] = [far, near];
    enter = Math.max(enter, near);
    exit = Math.min(exit, far);
    if (enter > exit) return 0;
  }
  return exit < 1 ? clamp(exit, 0, 1) : undefined;
}

export function updateProjectiles(state: GameState, dt = PHYSICS_DT): void {
  for (const entity of state.entities) {
    if (entity.type !== 'projectile' || !entity.projectile || !entity.active) continue;
    const projectile = entity.projectile;
    // W-120：不写 undefined 值（D-025 采甲：赋值型改删键；读法均为真值判断）
    delete projectile.worldHitTime;
    projectile.lifetime -= dt / PHYSICS_DT;
    if (projectile.lifetime <= 0) { entity.active = false; continue; }
    const start = { ...entity.pos };
    const offset = rotateYawPitch(projectile.hitbox.offset, entity.facing, entity.pitch);
    const startCenter = add3(start, offset);
    projectile.velocity = add3(projectile.velocity, mul3(projectile.gravity, dt));
    entity.pos = add3(entity.pos, mul3(projectile.velocity, dt));
    const endCenter = add3(entity.pos, offset);
    if (entity.physics) { entity.physics.pos = { ...entity.pos }; entity.physics.prevPos = start; entity.physics.vel = { ...projectile.velocity }; }
    const half = mul3(projectile.hitbox.size, 0.5);
    let worldHitTime: number | undefined;
    for (const collider of state.level.colliders) {
      const hit = sweepAabb(startCenter, endCenter, { min: sub3(collider.min, half), max: add3(collider.max, half) });
      if (hit && (worldHitTime === undefined || hit.time < worldHitTime)) worldHitTime = hit.time;
    }
    const boundaryHit = boundsExitTime(startCenter, endCenter, state.level.bounds, half);
    if (boundaryHit !== undefined && (worldHitTime === undefined || boundaryHit < worldHitTime)) worldHitTime = boundaryHit;
    if (worldHitTime !== undefined) projectile.worldHitTime = worldHitTime;
  }
}
