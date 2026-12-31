import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENGINE_CONFIG,
  GameEngine,
  PHYSICS_DT,
  PLAYER_FILTER,
  PROJECTILE_FILTER,
  createCombatState,
  createPhysicsBody,
  shouldCollide,
  vec3,
  type AnimationClip,
  type IsoEntity,
} from '../../src';
import { hitbox, input, testLevel } from '../fixtures';

function playerOf(engine: GameEngine): IsoEntity {
  return engine.state.entities.find(entity => entity.id === engine.state.playerId)!;
}

function customClip(name = 'audit-custom'): AnimationClip {
  return {
    name,
    frames: 4,
    fps: 10,
    loop: false,
    events: [{ frame: 0, type: 'custom', data: { audit: true } }],
  };
}

describe('December core regression audit', () => {
  it('restores engine config and registered custom animation clips', () => {
    const config = {
      fixedDt: PHYSICS_DT * 2,
      moveSpeed: DEFAULT_ENGINE_CONFIG.moveSpeed / 2,
      gravity: DEFAULT_ENGINE_CONFIG.gravity / 2,
    };
    const source = new GameEngine(testLevel(), 17, config);
    source.registerAnimation('audit-custom', customClip('audit-custom'));
    playerOf(source).skills = { special: { animation: 'audit-custom', mp: 0, cooldown: 0 } };
    source.step(input());
    const snapshot = source.createSnapshot();

    let customEvents = 0;
    const restored = new GameEngine(
      testLevel(),
      17,
      { fixedDt: PHYSICS_DT / 2, moveSpeed: 999 },
      { onFrameEvent: (_entity, event) => { if (event.type === 'custom') customEvents++; } },
    );
    restored.registerAnimation('target-only', customClip('audit-custom'));
    restored.restoreSnapshot(snapshot);

    expect(restored.createSnapshot()).toEqual(snapshot);
    expect(restored.createSnapshot().config.fixedDt).toBe(PHYSICS_DT * 2);
    expect(restored.createSnapshot().animationClips['audit-custom']).toEqual(customClip('audit-custom'));

    restored.update(PHYSICS_DT);
    expect(restored.state.time).toBeCloseTo(PHYSICS_DT * 2);
    expect(restored.state.accumulator).toBeCloseTo(PHYSICS_DT);
    restored.update(PHYSICS_DT);
    expect(restored.state.time).toBeCloseTo(PHYSICS_DT * 4);

    restored.step(input({ special: true }));
    expect(playerOf(restored).anim.currentClip).toBe('audit-custom');
    expect(customEvents).toBe(1);
  });

  it('rejects mismatched or invalid snapshots without replacing live state', () => {
    const engine = new GameEngine(testLevel(), 5, { fixedDt: PHYSICS_DT * 2 });
    engine.registerAnimation('audit-custom', customClip('audit-custom'));
    engine.step(input());
    const before = engine.createSnapshot();

    const badVersion = structuredClone(before);
    badVersion.version = '0.0.0';
    const badConfig = structuredClone(before);
    badConfig.config.fixedDt = 0;
    const badClip = structuredClone(before);
    badClip.animationClips['audit-custom']!.frames = 0;

    for (const snapshot of [badVersion, badConfig, badClip]) {
      expect(() => engine.restoreSnapshot(snapshot)).toThrow();
      expect(engine.createSnapshot()).toEqual(before);
    }
  });

  it('keeps injected attack and jump edges through hit-pause until a real fixed step', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input());
    const initialTime = engine.state.time;
    engine.state.hitPause = {
      timer: 2,
      totalFrames: 2,
      intensity: 1,
      attackerId: 1,
      defenderId: 1,
    };
    engine.injectInput(input({ attack: true, jump: true }));

    engine.update(PHYSICS_DT);
    expect(engine.state.time).toBeCloseTo(initialTime);
    expect(engine.state.hitPause?.timer).toBe(1);
    expect(playerOf(engine).anim.currentClip).toBe('idle');
    expect(playerOf(engine).physics!.vel.z).toBe(0);

    engine.update(PHYSICS_DT * 2);
    expect(engine.state.time).toBeCloseTo(initialTime + PHYSICS_DT);
    expect(engine.state.hitPause).toBeNull();
    expect(playerOf(engine).anim.currentClip).toBe('attack');
    expect(playerOf(engine).physics!.vel.z).toBeGreaterThan(300);

    engine.update(PHYSICS_DT);
    expect(playerOf(engine).physics!.vel.z).toBeCloseTo(
      DEFAULT_ENGINE_CONFIG.jumpSpeed - DEFAULT_ENGINE_CONFIG.gravity * PHYSICS_DT,
    );
  });

  it('clears leftover accumulator on terminal transition and ignores later updates and steps', () => {
    const engine = new GameEngine(testLevel({
      triggers: [{
        id: 'win',
        bounds: { min: vec3(0, 0, 0), max: vec3(128, 128, 96) },
        type: 'once',
        condition: { type: 'enter', tags: ['player'] },
        actions: [{ type: 'win' }],
        cooldown: 0,
      }],
    }), 1 /* W-138 保原值: 原默认 seed=1 */);

    engine.update(PHYSICS_DT * 4);
    expect(engine.state.status).toBe('won');
    expect(engine.state.accumulator).toBe(0);
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT);
    const terminalTime = engine.state.time;

    for (let i = 0; i < 3; i++) engine.update(1000);
    engine.step(input({ jump: true, attack: true }));
    expect(engine.state.time).toBeCloseTo(terminalTime);
    expect(engine.state.accumulator).toBe(0);
  });

  it('does not repeat dash until its cooldown expires', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const dashStart = { ...playerOf(engine).pos };
    engine.step(input({ dash: true }));
    expect(playerOf(engine).combat!.cooldowns.dash).toBeGreaterThan(0);

    for (let i = 0; i < 20 && playerOf(engine).anim.currentClip === 'dash'; i++) {
      engine.step(input());
    }
    expect(playerOf(engine).anim.currentClip).not.toBe('dash');
    expect(Math.hypot(
      playerOf(engine).pos.x - dashStart.x,
      playerOf(engine).pos.y - dashStart.y,
    )).toBeGreaterThan(70);
    expect(playerOf(engine).combat!.cooldowns.dash).toBeGreaterThan(0);
    const speedBeforeBlockedDash = Math.hypot(
      playerOf(engine).physics!.vel.x,
      playerOf(engine).physics!.vel.y,
    );
    const cooldownBeforeBlockedDash = playerOf(engine).combat!.cooldowns.dash!;

    engine.step(input({ dash: true }));
    expect(playerOf(engine).anim.currentClip).not.toBe('dash');
    expect(playerOf(engine).combat!.cooldowns.dash).toBeCloseTo(cooldownBeforeBlockedDash - PHYSICS_DT);
    expect(Math.hypot(
      playerOf(engine).physics!.vel.x,
      playerOf(engine).physics!.vel.y,
    )).toBeLessThan(speedBeforeBlockedDash);

    for (let i = 0; i < 60 && (playerOf(engine).combat!.cooldowns.dash ?? 0) > 0; i++) {
      engine.step(input());
    }
    expect(playerOf(engine).combat!.cooldowns.dash ?? 0).toBe(0);

    engine.step(input({ dash: true }));
    expect(playerOf(engine).combat!.cooldowns.dash).toBeGreaterThan(0.7);
    expect(Math.hypot(
      playerOf(engine).physics!.vel.x,
      playerOf(engine).physics!.vel.y,
    )).toBeGreaterThan(180);
  });

  it('consumes MP on skill use and blocks reuse until cooldown expires', () => {
    let customEvents = 0;
    const engine = new GameEngine(testLevel(), 1, {}, {
      onFrameEvent: (_entity, event) => { if (event.type === 'custom') customEvents++; },
    });
    engine.registerAnimation('audit-skill', customClip('audit-skill'));
    playerOf(engine).skills = { special: { animation: 'audit-skill', mp: 20, cooldown: 1 } };

    engine.step(input({ special: true }));
    expect(playerOf(engine).combat!.mp).toBe(80);
    expect(playerOf(engine).combat!.cooldowns.special).toBeCloseTo(1 - PHYSICS_DT);
    expect(playerOf(engine).anim.currentClip).toBe('audit-skill');
    expect(customEvents).toBe(1);

    engine.step(input({ special: true }));
    expect(playerOf(engine).combat!.mp).toBe(80);
    expect(playerOf(engine).combat!.cooldowns.special).toBeCloseTo(1 - PHYSICS_DT * 2);
    expect(customEvents).toBe(1);

    for (let i = 0; i < 61; i++) engine.step(input());
    expect(playerOf(engine).combat!.cooldowns.special ?? 0).toBe(0);
    engine.step(input({ special: true }));
    expect(playerOf(engine).combat!.mp).toBe(60);
    expect(playerOf(engine).combat!.cooldowns.special).toBeGreaterThan(0);
    expect(customEvents).toBe(2);
  });

  it('does not start a skill without enough MP', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.registerAnimation('audit-skill', customClip('audit-skill'));
    playerOf(engine).skills = { special: { animation: 'audit-skill', mp: 20, cooldown: 1 } };
    playerOf(engine).combat!.mp = 19;

    engine.step(input({ special: true }));
    expect(playerOf(engine).combat!.mp).toBe(19);
    expect(playerOf(engine).combat!.cooldowns.special ?? 0).toBe(0);
    expect(playerOf(engine).anim.currentClip).not.toBe('audit-skill');
  });

  it.each([
    { friendlyFire: false, expectedHp: 100 },
    { friendlyFire: true, expectedHp: 90 },
  ])('filters same-team projectile hits when friendlyFire=$friendlyFire', ({ friendlyFire, expectedHp }) => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const owner = playerOf(engine);
    owner.friendlyFire = friendlyFire;
    owner.facing8 = 2;

    const targetPos = vec3(80, 64, 32);
    const target = engine.spawnEntity({
      type: 'prop',
      team: owner.team,
      pos: targetPos,
      physics: createPhysicsBody({
        pos: targetPos,
        collisionFilter: { ...PLAYER_FILTER, mask: PROJECTILE_FILTER.category },
      }),
      combat: createCombatState(100),
      hurtboxes: [{
        id: 'body',
        offset: vec3(0, 0, 16),
        size: vec3(24, 24, 32),
        invulnerable: false,
        armor: 0,
        properties: ['body'],
      }],
    });
    const projectile = engine.spawnProjectile(
      owner.id,
      hitbox({ id: 'audit-bolt', offset: vec3(), size: vec3(8, 8, 8), flags: ['projectile'], hitPause: 0 }),
      vec3(300, 0, 0),
    );

    expect(projectile.team).toBe(target.team);
    expect(shouldCollide(
      projectile.physics!.collisionFilter,
      target.physics!.collisionFilter,
    )).toBe(friendlyFire);

    engine.step(input());
    expect(engine.state.entities.find(entity => entity.id === target.id)!.combat!.hp).toBe(expectedHp);
  });

  it.each([
    { label: 'defaults', overrides: {}, mass: 1, invMass: 1 },
    { label: 'custom mass', overrides: { mass: 4 }, mass: 4, invMass: 0.25 },
    { label: 'conflicting inverse mass', overrides: { mass: 4, invMass: 0.5 }, mass: 4, invMass: 0.25 },
    { label: 'zero mass', overrides: { mass: 0 }, mass: 0, invMass: 0 },
    { label: 'custom inverse mass', overrides: { invMass: 0.25 }, mass: 4, invMass: 0.25 },
    { label: 'zero inverse mass', overrides: { invMass: 0 }, mass: 0, invMass: 0 },
  ])('keeps mass and invMass consistent for $label', ({ overrides, mass, invMass }) => {
    const body = createPhysicsBody(overrides);
    expect(body.mass).toBe(mass);
    expect(body.invMass).toBe(invMass);
    if (mass === 0) expect(body.invMass).toBe(0);
    else expect(body.mass * body.invMass).toBeCloseTo(1);
  });
});
