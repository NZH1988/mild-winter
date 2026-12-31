/** 二维确定性 hitscan：最近墙體/边界遮挡与最近有效受击盒求交 */

import type { AABB, HitProperty, Hurtbox, HurtProperty, Vec2, WeaponDefinition } from '../types';

export interface HitscanTarget {
  id: string;
  pos: Vec2;
  facing: number;
  hurtboxes: ReadonlyArray<Hurtbox>;
}

export interface HitscanHit {
  defenderId: string;
  hurtboxId: string;
  damage: number;
  knockback: Vec2;
  hitstun: number;
  hitpause: number;
  properties: HitProperty[];
  hurtboxProperties: HurtProperty[];
  armor: number;
  distance: number;
  point: Vec2;
}

export interface HitscanResult {
  hit: HitscanHit | null;
  distance: number;
  point: Vec2;
}

const EPSILON = 1e-9;

function rayAABB(origin: Vec2, direction: Vec2, box: AABB, maxDistance: number, insideReturnsExit = false): number | null {
  let near = 0;
  let far = maxDistance;
  for (const axis of ['x', 'y'] as const) {
    if (Math.abs(direction[axis]) < EPSILON) {
      if (origin[axis] < box.min[axis] || origin[axis] > box.max[axis]) return null;
      continue;
    }
    const first = (box.min[axis] - origin[axis]) / direction[axis];
    const second = (box.max[axis] - origin[axis]) / direction[axis];
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (near > far) return null;
  }
  return insideReturnsExit && near === 0 ? far : near;
}

function rayCircle(origin: Vec2, direction: Vec2, center: Vec2, radius: number, maxDistance: number): number | null {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const b = ox * direction.x + oy * direction.y;
  const c = ox * ox + oy * oy - radius * radius;
  const discriminant = b * b - c;
  if (discriminant < 0) return null;
  const root = Math.sqrt(discriminant);
  const near = -b - root;
  const far = -b + root;
  if (far < 0 || near > maxDistance) return null;
  return Math.max(0, near);
}

function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

function rayPolygon(origin: Vec2, direction: Vec2, points: Vec2[], maxDistance: number): number | null {
  let sign = 0;
  let inside = true;
  for (let index = 0; index < points.length; index++) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    const edge = { x: end.x - start.x, y: end.y - start.y };
    const relative = { x: origin.x - start.x, y: origin.y - start.y };
    const side = cross(edge, relative);
    if (Math.abs(side) > EPSILON) {
      const nextSign = Math.sign(side);
      if (sign !== 0 && nextSign !== sign) inside = false;
      sign = nextSign;
    }
  }
  if (inside && points.length >= 3) return 0;

  let nearest: number | null = null;
  for (let index = 0; index < points.length; index++) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    const edge = { x: end.x - start.x, y: end.y - start.y };
    const denominator = cross(direction, edge);
    if (Math.abs(denominator) < EPSILON) continue;
    const relative = { x: start.x - origin.x, y: start.y - origin.y };
    const distance = cross(relative, edge) / denominator;
    const alongEdge = cross(relative, direction) / denominator;
    if (distance >= 0 && distance <= maxDistance && alongEdge >= 0 && alongEdge <= 1) {
      nearest = nearest === null ? distance : Math.min(nearest, distance);
    }
  }
  return nearest;
}

function hurtboxDistance(
  origin: Vec2,
  direction: Vec2,
  pos: Vec2,
  facing: number,
  hurtbox: Hurtbox,
  maxDistance: number,
): number | null {
  const center = {
    x: pos.x + hurtbox.offset.x * facing,
    y: pos.y + hurtbox.offset.y,
  };
  const size = hurtbox.size as Vec2 | Vec2[];
  if (Array.isArray(size)) {
    if (hurtbox.shape !== 'polygon') return null;
    return rayPolygon(origin, direction, size.map(point => ({
      x: center.x + point.x * facing,
      y: center.y + point.y,
    })), maxDistance);
  }
  if (hurtbox.shape === 'circle') return rayCircle(origin, direction, center, size.x, maxDistance);
  if (hurtbox.shape === 'polygon') return null;
  return rayAABB(origin, direction, {
    min: { x: center.x - size.x, y: center.y - size.y },
    max: { x: center.x + size.x, y: center.y + size.y },
  }, maxDistance);
}

export function castHitscan(input: {
  origin: Vec2;
  direction: Vec2;
  range: number;
  bounds: AABB;
  occluders: ReadonlyArray<AABB>;
  targets: ReadonlyArray<HitscanTarget>;
  damage: number;
  knockback: Vec2;
  hitstun: number;
  hitpause: number;
  properties: HitProperty[];
}): HitscanResult {
  const length = Math.hypot(input.direction.x, input.direction.y);
  if (!Number.isFinite(length) || length === 0) throw new Error('hitscan 方向必须是非零有限向量');
  const direction = { x: input.direction.x / length, y: input.direction.y / length };
  let nearestDistance = rayAABB(input.origin, direction, input.bounds, input.range, true) ?? input.range;
  for (const occluder of input.occluders) {
    const distance = rayAABB(input.origin, direction, occluder, nearestDistance);
    if (distance !== null && distance < nearestDistance) nearestDistance = distance;
  }

  let nearestHit: HitscanHit | null = null;
  for (const target of input.targets) {
    for (const hurtbox of target.hurtboxes) {
      if (hurtbox.invulnerable) continue;
      if (input.properties.includes('projectile') && hurtbox.properties.includes('projectile-immune')) continue;
      const distance = hurtboxDistance(input.origin, direction, target.pos, target.facing, hurtbox, nearestDistance);
      if (distance === null || distance >= nearestDistance) continue;
      nearestDistance = distance;
      nearestHit = {
        defenderId: target.id,
        hurtboxId: hurtbox.id,
        damage: input.damage,
        knockback: { ...input.knockback },
        hitstun: input.hitstun,
        hitpause: input.hitpause,
        properties: [...input.properties],
        hurtboxProperties: [...hurtbox.properties],
        armor: hurtbox.armor,
        distance,
        point: { x: input.origin.x + direction.x * distance, y: input.origin.y + direction.y * distance },
      };
    }
  }

  return {
    hit: nearestHit,
    distance: nearestDistance,
    point: { x: input.origin.x + direction.x * nearestDistance, y: input.origin.y + direction.y * nearestDistance },
  };
}

export function hitscanFromWeapon(
  weapon: WeaponDefinition,
  input: Omit<Parameters<typeof castHitscan>[0], 'range' | 'damage' | 'knockback' | 'hitstun' | 'hitpause' | 'properties'>,
): HitscanResult {
  return castHitscan({
    ...input,
    range: weapon.range,
    damage: weapon.damage,
    knockback: weapon.knockback,
    hitstun: weapon.hitstun,
    hitpause: weapon.hitpause,
    properties: weapon.properties,
  });
}
