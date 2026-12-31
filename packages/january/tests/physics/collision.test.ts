import { describe, expect, it } from 'vitest';
import { emptyInput, vec3, type Aabb, type Collider } from '../../src/types.js';
import { aabbOverlap, createPhysicsBody, integrateBody, obbAabbOverlap, resolveBodyColliders, resolvePenetration, separateEntities, sweepAabb, sweepObbAabb } from '../../src/physics/index.js';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { createEntity } from '../../src/engine/core.js';

const ground: Collider = { id: 1, kind: 'box', min: vec3(-20, -1, -20), max: vec3(20, 0, 20) };
const tuning = { moveSpeed: 6, acceleration: 60, airAcceleration: 20, gravity: 24, terminalVelocity: 55, jumpSpeed: 9, coyoteFrames: 6, jumpBufferFrames: 6 };
const dt = 1 / 60;

describe('3D AABB and continuous collision', () => {
  it('reports entry time and outward normal', () => {
    const box: Aabb = { min: vec3(1, -1, -1), max: vec3(2, 1, 1) };
    const hit = sweepAabb(vec3(), vec3(5, 0, 0), box);
    expect(hit?.time).toBeCloseTo(0.2);
    expect(hit?.normal).toEqual(vec3(-1, 0, 0));
    expect(hit?.point.x).toBeCloseTo(1);
  });

  it('does not report a miss when a parallel axis is outside', () => {
    expect(sweepAabb(vec3(0, 3, 0), vec3(5, 3, 0), { min: vec3(1, -1, -1), max: vec3(2, 1, 1) })).toBeNull();
  });

  it('detects a fast projectile crossing a thin wall', () => {
    const wall: Aabb = { min: vec3(4, -2, -2), max: vec3(4.1, 2, 2) };
    expect(sweepAabb(vec3(), vec3(20, 0, 0), wall)?.time).toBeCloseTo(0.2);
  });

  it('resolves a body touching the floor while falling', () => {
    const body = createPhysicsBody({ pos: vec3(0, 0, 0), vel: vec3(0, -1, 0) });
    integrateBody(body, [ground], tuning, dt);
    expect(body.grounded).toBe(true);
    expect(body.pos.y).toBeCloseTo(0);
    expect(body.vel.y).toBe(0);
  });

  it('pushes a shallow floor overlap upward instead of deeper into the floor', () => {
    const body = createPhysicsBody({ pos: vec3(0, -1e-12, 0), grounded: true });
    resolveBodyColliders(body, [ground]);
    expect(body.pos.y).toBeCloseTo(0, 12);
    expect(body.grounded).toBe(true);
  });

  it('chooses the penetration side from relative center positions', () => {
    const solid: Aabb = { min: vec3(0, 0, 0), max: vec3(2, 2, 2) };
    expect(resolvePenetration({ min: vec3(1.99, 0.2, 0.2), max: vec3(3, 1.8, 1.8) }, solid).x).toBeCloseTo(0.01);
    expect(resolvePenetration({ min: vec3(-1, 0.2, 0.2), max: vec3(0.01, 1.8, 1.8) }, solid).x).toBeCloseTo(-0.01);
    expect(resolvePenetration({ min: vec3(0.2, 1.99, 0.2), max: vec3(1.8, 3, 1.8) }, solid).y).toBeCloseTo(0.01);
  });

  it('clones nested physics constructor inputs', () => {
    const aabb = { min: vec3(-1, 0, -1), max: vec3(1, 2, 1) };
    const collisionFilter = { category: 2, mask: 3, group: 4 };
    const vel = vec3(1, 2, 3);
    const moveInput = vec3(4, 5, 6);
    const body = createPhysicsBody({ aabb, collisionFilter, vel, moveInput });
    aabb.min.x = -99;
    collisionFilter.mask = 0;
    vel.x = 99;
    moveInput.x = 99;
    expect(body.aabb.min.x).toBe(-1);
    expect(body.collisionFilter.mask).toBe(3);
    expect(body.vel.x).toBe(1);
    expect(body.moveInput.x).toBe(4);
  });
});

describe('character motion', () => {
  it('moves on XZ and remains grounded', () => {
    const body = createPhysicsBody({ pos: vec3(0, 0.01, 0) });
    for (let i = 0; i < 30; i++) {
      body.moveInput = vec3(1, 0, 0);
      integrateBody(body, [ground], tuning, dt);
    }
    expect(body.pos.x).toBeGreaterThan(1.5);
    expect(body.pos.z).toBeCloseTo(0);
    expect(body.grounded).toBe(true);
  });

  it('clamps the body AABB to bounds without position-dependent drift', () => {
    const bounds = { min: vec3(-10, -2, -10), max: vec3(10, 8, 10) };
    const body = createPhysicsBody({ pos: vec3(0, 0, -12), moveInput: vec3(0, 0, -1) });
    integrateBody(body, [ground], tuning, dt, bounds);
    expect(body.pos.z).toBeCloseTo(-9.6);
    expect(body.pos.x).toBeCloseTo(0);
    body.pos.x = 12;
    integrateBody(body, [ground], tuning, dt, bounds);
    expect(body.pos.x).toBeCloseTo(9.6);
  });

  it('consumes a buffered jump once and lands again', () => {
    const body = createPhysicsBody({ pos: vec3(0, 0, 0), grounded: true });
    body.jumpBufferFrames = 6;
    integrateBody(body, [ground], tuning, dt);
    expect(body.vel.y).toBeGreaterThan(8);
    expect(body.jumpBufferFrames).toBe(0);
    let peak = body.pos.y;
    for (let i = 0; i < 120; i++) {
      integrateBody(body, [ground], tuning, dt);
      peak = Math.max(peak, body.pos.y);
    }
    expect(peak).toBeGreaterThan(1.4);
    expect(body.grounded).toBe(true);
    expect(body.pos.y).toBeCloseTo(0);
  });

  it('stops at a wall instead of tunneling', () => {
    const wall: Collider = { id: 2, kind: 'box', min: vec3(2, 0, -3), max: vec3(2.2, 4, 3) };
    const body = createPhysicsBody({ pos: vec3(0, 0.01, 0), vel: vec3(100, 0, 0) });
    body.moveInput = vec3(1, 0, 0);
    integrateBody(body, [ground, wall], { ...tuning, moveSpeed: 100, acceleration: 1000 }, dt);
    expect(body.pos.x).toBeLessThanOrEqual(1.60001);
    expect(body.vel.x).toBe(0);
  });

  it('passes upward through a one-way platform and lands on top', () => {
    const platform: Collider = { id: 2, kind: 'platform', min: vec3(-2, 1.2, -2), max: vec3(2, 1.4, 2), oneway: true };
    const body = createPhysicsBody({ pos: vec3(0, 0, 0), grounded: true, jumpBufferFrames: 6 });
    let passed = false;
    for (let i = 0; i < 120; i++) {
      integrateBody(body, [ground, platform], tuning, dt);
      if (body.pos.y > 1.4) passed = true;
    }
    expect(passed).toBe(true);
    expect(body.grounded).toBe(true);
    expect(body.pos.y).toBeCloseTo(1.4);
  });

  it('does not push a body sideways out of a one-way platform approached from below', () => {
    const platform: Collider = { id: 2, kind: 'platform', min: vec3(-2, 1.2, -2), max: vec3(2, 1.4, 2), oneway: true };
    const body = createPhysicsBody({ pos: vec3(0, 0.5, 0), vel: vec3(0, -1, 0) });
    resolveBodyColliders(body, [platform]);
    expect(body.pos).toEqual(vec3(0, 0.5, 0));
  });
});

describe('oriented melee and entity separation', () => {
  it('detects a rotated OBB that an unrotated box would miss', () => {
    const target: Aabb = { min: vec3(0.95, 0.4, 0.75), max: vec3(1.25, 1.4, 1.05) };
    const obb = { center: vec3(0, 0.9, 0), halfExtents: vec3(0.3, 0.5, 1.4), yaw: Math.PI / 4, pitch: 0 };
    expect(obbAabbOverlap(obb, target)).toBe(true);
    expect(obbAabbOverlap({ ...obb, yaw: 0 }, target)).toBe(false);
  });

  it('sweeps an oriented hitbox through a target', () => {
    const target: Aabb = { min: vec3(2, 0.4, -0.5), max: vec3(3, 1.4, 0.5) };
    expect(sweepObbAabb(vec3(), vec3(5, 0.9, 0), vec3(0.2, 0.4, 0.4), 0, 0, target)?.time).toBeLessThan(1);
  });

  it('continuously sweeps a thin target that falls between sampled positions', () => {
    const target: Aabb = { min: vec3(50.09, 0.4, -0.1), max: vec3(50.11, 1.4, 0.1) };
    const hit = sweepObbAabb(vec3(), vec3(100, 0.9, 0), vec3(0.01, 0.4, 0.4), 0, 0, target);
    expect(hit?.time).toBeCloseTo(0.5008, 6);
    expect(hit?.point.x).toBeCloseTo(50.08, 6);
  });

  it('resolves the minimum horizontal penetration axis with a stable gap', () => {
    const a = createEntity(1, 'prop', vec3(0.4, 0, 0.1));
    const b = createEntity(2, 'prop', vec3(0, 0, 0));
    expect(separateEntities(a, b)).toBe(true);
    expect(a.pos.x).toBeCloseTo(0.60005, 6);
    expect(b.pos.x).toBeCloseTo(-0.20005, 6);
    expect(a.pos.z).toBe(0.1);
    expect(b.pos.z).toBe(0);
  });

  it('ignores entity overlap below the separation epsilon', () => {
    const a = createEntity(1, 'prop', vec3(0, 0, 0));
    const b = createEntity(2, 'prop', vec3(0.7999995, 0, 0));
    expect(separateEntities(a, b)).toBe(false);
    expect(a.pos).toEqual(vec3(0, 0, 0));
    expect(b.pos).toEqual(vec3(0.7999995, 0, 0));
  });

  it('keeps sustained player pushing moving and finite for more than sixty frames', () => {
    const level = createArenaLevel({ spawnPoints: [
      { id: 'player', pos: vec3(0, 0.01, 0), type: 'player' },
      { id: 'enemy', pos: vec3(0, 0.01, 1.1), type: 'enemy', enemyId: 'grunt' },
    ] });
    const engine = new GameEngine(level, { seed: level.seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    delete enemy.weapon;
    for (let frame = 0; frame < 90; frame++) engine.step({ ...emptyInput(), move: { x: 0, y: 1 } });
    expect(engine.player!.pos.z).toBeGreaterThan(1);
    const pushedEnemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    expect(engine.player!.pos.z).toBeGreaterThan(1);
    expect(pushedEnemy.pos.z).toBeGreaterThan(engine.player!.pos.z);
    expect(pushedEnemy.pos.z - engine.player!.pos.z).toBeGreaterThanOrEqual(0.80005);
    expect(pushedEnemy.pos.z - engine.player!.pos.z).toBeLessThan(0.801);
    expect([engine.player!.pos, pushedEnemy.pos].every(position => [position.x, position.y, position.z].every(Number.isFinite))).toBe(true);
    const x = engine.player!.pos.x;
    for (let frame = 0; frame < 30; frame++) engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    expect(engine.player!.pos.x).toBeLessThan(x - 1);
  });
  it('separates bodies according to inverse mass', () => {
    const a = createEntity(1, 'prop', vec3(0.4, 0, 0));
    const b = createEntity(2, 'prop', vec3(0, 0, 0));
    a.physics!.mass = 3;
    a.physics!.invMass = 1 / 3;
    expect(separateEntities(a, b)).toBe(true);
    expect(a.pos.x - 0.4).toBeCloseTo(0.100025, 6);
    expect(b.pos.x).toBeCloseTo(-0.300075, 6);
    expect(aabbOverlap({ min: vec3(a.pos.x - 0.4, 0, -0.4), max: vec3(a.pos.x + 0.4, 1.8, 0.4) }, { min: vec3(b.pos.x - 0.4, 0, -0.4), max: vec3(b.pos.x + 0.4, 1.8, 0.4) })).toBe(false);
  });
});
