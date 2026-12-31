import type {
  HitProperty, Hurtbox, HurtProperty, GameState, IsoAABB, IsoEntity, IsoLevelConfig, Vec3,
  WeaponDefinition, WeaponState,
} from '../types.js';
import { shouldCollide } from '../types.js';
import { tileAABB } from '../physics/index.js';

export interface RayBoxHit {
  distance: number;
  point: Vec3;
}

export interface HitscanTarget {
  id: number;
  pos: Vec3;
  hurtboxes: ReadonlyArray<Hurtbox>;
}

export interface HitscanHit {
  defenderId: number;
  hurtboxId: string;
  damage: number;
  knockback: Vec3;
  hitPause: number;
  hitStun: number;
  guardStun: number;
  properties: HitProperty[];
  hurtboxProperties: HurtProperty[];
  armor: number;
  distance: number;
  point: Vec3;
}

export interface HitscanResult {
  hit: HitscanHit | null;
  distance: number;
  point: Vec3;
}

function pointAt(origin: Vec3, direction: Vec3, distance: number): Vec3 {
  return {
    x: origin.x + direction.x * distance,
    y: origin.y + direction.y * distance,
    z: origin.z + direction.z * distance,
  };
}

export function rayAabbEntry(
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
  bounds: IsoAABB,
  insideReturnsExit = false,
): RayBoxHit | null {
  if (![origin.x, origin.y, origin.z, direction.x, direction.y, direction.z, maxDistance].every(Number.isFinite) || maxDistance < 0) {
    throw new Error('射线参数无效');
  }
  let near = 0;
  let far = maxDistance;
  let inside = true;
  for (const axis of ['x', 'y', 'z'] as const) {
    const o = origin[axis];
    const d = direction[axis];
    const min = bounds.min[axis];
    const max = bounds.max[axis];
    if (o < min || o > max) inside = false;
    if (Math.abs(d) < 1e-12) {
      if (o < min || o > max) return null;
      continue;
    }
    const first = (min - o) / d;
    const second = (max - o) / d;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (near > far) return null;
  }
  if (inside && !insideReturnsExit) {
    return { distance: 0, point: { ...origin } };
  }
  if (far < 0) return null;
  const distance = Math.max(0, inside ? far : near);
  return { distance, point: pointAt(origin, direction, distance) };
}

function offsetAabb(offset: Vec3, size: Vec3, pos: Vec3): IsoAABB {
  return {
    min: { x: pos.x + offset.x - size.x / 2, y: pos.y + offset.y - size.y / 2, z: pos.z + offset.z - size.z / 2 },
    max: { x: pos.x + offset.x + size.x / 2, y: pos.y + offset.y + size.y / 2, z: pos.z + offset.z + size.z / 2 },
  };
}

export function castHitscan(input: {
  origin: Vec3;
  direction: Vec3;
  range: number;
  bounds: IsoAABB;
  occluders: ReadonlyArray<IsoAABB>;
  targets: ReadonlyArray<HitscanTarget>;
  weapon: WeaponDefinition;
}): HitscanResult {
  const length = Math.hypot(input.direction.x, input.direction.y, input.direction.z);
  if (!Number.isFinite(length) || length === 0 || !Number.isFinite(input.range) || input.range <= 0) {
    throw new Error('hitscan 方向或射程无效');
  }
  const direction = { x: input.direction.x / length, y: input.direction.y / length, z: input.direction.z / length };
  let nearestOcclusion = input.range;
  for (const occluder of input.occluders) {
    const entry = rayAabbEntry(input.origin, direction, input.range, occluder);
    if (entry && entry.distance < nearestOcclusion) nearestOcclusion = entry.distance;
  }
  const boundary = rayAabbEntry(input.origin, direction, input.range, input.bounds, true);
  if (boundary && boundary.distance < nearestOcclusion) nearestOcclusion = boundary.distance;

  let hit: HitscanHit | null = null;
  for (const target of input.targets) {
    for (const hurtbox of target.hurtboxes) {
      if (hurtbox.invulnerable) continue;
      if (input.weapon.flags.includes('projectile') && hurtbox.properties.includes('projectile-immune')) continue;
      const entry = rayAabbEntry(input.origin, direction, nearestOcclusion, offsetAabb(hurtbox.offset, hurtbox.size, target.pos));
      if (!entry || entry.distance >= nearestOcclusion - 1e-9) continue;
      if (hit && entry.distance >= hit.distance - 1e-9) continue;
      hit = {
        defenderId: target.id,
        hurtboxId: hurtbox.id,
        damage: input.weapon.damage,
        knockback: { ...input.weapon.knockback },
        hitPause: input.weapon.hitPause,
        hitStun: input.weapon.hitStun,
        guardStun: input.weapon.guardStun,
        properties: [...input.weapon.flags],
        hurtboxProperties: [...hurtbox.properties],
        armor: hurtbox.armor,
        distance: entry.distance,
        point: entry.point,
      };
    }
  }
  const distance = hit?.distance ?? nearestOcclusion;
  return { hit, distance, point: hit?.point ?? pointAt(input.origin, direction, distance) };
}

export function levelHitscanBounds(level: IsoLevelConfig): IsoAABB {
  let maxZ = 0;
  for (let ty = 0; ty < level.height; ty++) {
    for (let tx = 0; tx < level.width; tx++) {
      const tile = level.tiles[ty * level.width + tx];
      if (tile) maxZ = Math.max(maxZ, tileAABB(tx, ty, tile, level.tileSize).max.z);
    }
  }
  return {
    min: { x: 0, y: 0, z: 0 },
    max: { x: level.width * level.tileSize, y: level.height * level.tileSize, z: Math.max(32, maxZ) },
  };
}

export function levelHitscanOccluders(level: IsoLevelConfig): IsoAABB[] {
  const occluders: IsoAABB[] = [];
  for (let ty = 0; ty < level.height; ty++) {
    for (let tx = 0; tx < level.width; tx++) {
      const tile = level.tiles[ty * level.width + tx];
      if (tile?.type === 'wall') occluders.push(tileAABB(tx, ty, tile, level.tileSize));
    }
  }
  return occluders;
}

export function castWeaponHitscan(attacker: IsoEntity, state: GameState, direction: Vec3, weapon: WeaponState): HitscanResult {
  const targets: HitscanTarget[] = [];
  for (const defender of state.entities) {
    if (!defender.active || !defender.combat || !defender.physics || !attacker.physics || defender.id === attacker.id) continue;
    if (attacker.team === defender.team && !attacker.friendlyFire) continue;
    if (defender.combat.invulnTimer > 0) continue;
    if (!shouldCollide(attacker.physics.collisionFilter, defender.physics.collisionFilter)) continue;
    targets.push({ id: defender.id, pos: defender.pos, hurtboxes: defender.hurtboxes });
  }
  const bounds = levelHitscanBounds(state.level);
  for (const target of targets) {
    bounds.min.z = Math.min(bounds.min.z, target.pos.z);
    for (const hurtbox of target.hurtboxes) {
      bounds.min.z = Math.min(bounds.min.z, target.pos.z + hurtbox.offset.z - hurtbox.size.z / 2);
      bounds.max.z = Math.max(bounds.max.z, target.pos.z + hurtbox.offset.z + hurtbox.size.z / 2);
    }
  }
  bounds.max.z = Math.max(bounds.max.z, attacker.pos.z + 16);
  return castHitscan({
    origin: { x: attacker.pos.x, y: attacker.pos.y, z: attacker.pos.z + 16 },
    direction,
    range: weapon.definition.range,
    bounds,
    occluders: levelHitscanOccluders(state.level),
    targets,
    weapon: weapon.definition,
  });
}
