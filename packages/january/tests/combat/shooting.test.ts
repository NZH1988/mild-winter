import { describe, expect, it, vi } from 'vitest';
import { emptyInput, JAN_ENGINE_VERSION, norm3, sub3, vec3, type Entity3D, type GameState, type Vec3 } from '../../src/types.js';
import { canFireWeapon, createCombatState, createHurtbox, createWeaponState, fireHitscan, startReload, tickWeaponState, traceHitscan } from '../../src/combat/index.js';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { makeBox, makeEntity, makeLevel, makeState } from '../helpers.js';
import { payloadOf } from '../envelope-helpers.js';

function setup(overrides: { range?: number; magazineSize?: number; reserveAmmo?: number; fireInterval?: number; reloadFrames?: number; damage?: number } = {}): { state: GameState; shooter: Entity3D; target: Entity3D } {
  const shooter = makeEntity(1, {
    type: 'player', team: 0, pos: vec3(1, 0, 1),
    weapon: createWeaponState({
      damage: overrides.damage ?? 20, range: overrides.range ?? 80,
      magazineSize: overrides.magazineSize ?? 12, reserveAmmo: overrides.reserveAmmo ?? 48,
      fireInterval: overrides.fireInterval ?? 8, reloadFrames: overrides.reloadFrames ?? 60,
      hitPause: 0,
    }),
  });
  const target = makeEntity(2, { pos: vec3(1, 0, 4), team: 1, combat: createCombatState({ hp: 100, maxHp: 100 }) });
  const state = makeState(makeLevel(), [shooter, target], 1);
  return { state, shooter, target };
}

describe('January hitscan', () => {
  it('hits the nearest hurtbox, consumes ammo and applies existing damage rules', () => {
    const { state, shooter, target } = setup();
    const far = makeEntity(3, { pos: vec3(1, 0, 6), team: 1, combat: createCombatState({ hp: 100, maxHp: 100 }) });
    state.entities.push(far);
    const result = fireHitscan(shooter, state)!;
    expect(result.target).toBe(target);
    expect(result.hurtbox).toBeNull();
    expect(result.distance).toBeCloseTo(2.6, 6);
    expect(result.hit?.damage).toBe(20);
    expect(target.combat!.hp).toBe(80);
    expect(far.combat!.hp).toBe(100);
    expect(shooter.weapon!.ammo).toBe(11);
    expect(shooter.weapon!.cooldown).toBe(8);
  });

  it('uses yaw and pitch for a true three-dimensional ray', () => {
    const { state, shooter, target } = setup();
    target.pos = vec3(1, 3, 4);
    target.physics!.pos = { ...target.pos };
    shooter.pitch = Math.atan2(2.75, 3);
    const trace = traceHitscan(shooter, state);
    expect(trace.target).toBe(target);
    expect(trace.origin.y).toBeCloseTo(1.15, 6);
    expect(trace.endpoint.y).toBeGreaterThan(3);
  });

  it('uses a supplied crosshair ray without changing the default shooter ray', () => {
    const { state, shooter, target } = setup();
    target.pos = vec3(0, 0, 2);
    target.physics!.pos = { ...target.pos };
    const aim = { origin: vec3(0, 1.15, 0), direction: norm3(sub3(vec3(0, 0.9, 2), vec3(0, 1.15, 0))) };
    expect(traceHitscan(shooter, state).target).toBeNull();
    expect(traceHitscan(shooter, state, 80, aim).target).toBe(target);
    const result = fireHitscan(shooter, state, {}, aim)!;
    expect(result.target).toBe(target);
    expect(result.origin).toEqual(aim.origin);
    expect(result.muzzleOrigin).not.toEqual(result.origin);
    expect(target.combat!.hp).toBe(80);
  });

  it('keeps cover authoritative when it blocks the supplied crosshair ray', () => {
    const { state, shooter, target } = setup();
    state.level.colliders.push(makeBox(11, vec3(-0.5, 0, 1.5), vec3(0.5, 3, 2.5)));
    const aim = { origin: vec3(0, 1.15, 0), direction: norm3(sub3(vec3(0, 0.9, 4), vec3(0, 1.15, 0))) };
    const result = fireHitscan(shooter, state, {}, aim)!;
    expect(result.worldHit).toBe(true);
    expect(result.target).toBeNull();
    expect(result.endpoint.z).toBeCloseTo(1.5, 6);
    expect(target.combat!.hp).toBe(100);
    expect(shooter.weapon!.ammo).toBe(11);
  });
  it('does not self-block a crosshair ray when the shoulder camera is outside the level bounds', () => {
    const { state, shooter, target } = setup();
    const aim = { origin: vec3(1, 1.15, -2), direction: norm3(sub3(vec3(1, 0.9, 4), vec3(1, 1.15, -2))) };
    const trace = traceHitscan(shooter, state, 80, aim);
    expect(trace.target).toBe(target);
    expect(trace.worldHit).toBe(false);
    expect(trace.endpoint.z).toBeGreaterThan(3);
  });

  it('passes through an outside arena shell while ordinary cover remains authoritative', () => {
    const { state, shooter, target } = setup();
    state.level.colliders.push(makeBox(12, vec3(0, 0, -0.6), vec3(2, 3, 0), 'box'));
    state.level.colliders.at(-1)!.tag = 'boundary';
    const aim = { origin: vec3(1, 1.15, -2), direction: norm3(sub3(vec3(1, 0.9, 4), vec3(1, 1.15, -2))) };
    expect(traceHitscan(shooter, state, 80, aim).target).toBe(target);
    state.level.colliders.push(makeBox(13, vec3(0, 0, 2), vec3(2, 3, 2.2)));
    const blocked = traceHitscan(shooter, state, 80, aim);
    expect(blocked.target).toBeNull();
    expect(blocked.worldHit).toBe(true);
    expect(blocked.endpoint.z).toBeCloseTo(2, 6);
  });

  it('stops on level geometry before a target', () => {
    const { state, shooter, target } = setup();
    state.level.colliders.push(makeBox(10, vec3(0, 0, 2), vec3(2, 3, 2.2)));
    const result = fireHitscan(shooter, state)!;
    expect(result.worldHit).toBe(true);
    expect(result.target).toBeNull();
    expect(result.endpoint.z).toBeCloseTo(2, 6);
    expect(target.combat!.hp).toBe(100);
    expect(shooter.weapon!.ammo).toBe(11);
  });

  it('hits a target before cover and terminates at the level boundary', () => {
    const { state, shooter, target } = setup();
    target.pos.z = 2;
    target.physics!.pos = { ...target.pos };
    state.level.colliders.push(makeBox(10, vec3(0, 0, 3), vec3(2, 3, 3.2)));
    expect(fireHitscan(shooter, state)!.target).toBe(target);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    tickWeaponState(shooter);
    target.pos.z = 5;
    target.physics!.pos = { ...target.pos };
    state.level.bounds.max.z = 3;
    const trace = traceHitscan(shooter, state);
    expect(trace.worldHit).toBe(true);
    expect(trace.endpoint.z).toBeCloseTo(3, 6);
    expect(trace.target).toBeNull();
  });

  it('respects invulnerability, hurtbox immunity, teams and collision masks', () => {
    const { state, shooter, target } = setup();
    target.combat!.invulnTimer = 1;
    expect(fireHitscan(shooter, state)!.target).toBeNull();
    tickWeaponState(shooter, 1 / 60 * 8);
    target.combat!.invulnTimer = 0;
    target.hurtboxes = [createHurtbox({ invulnerable: true })];
    expect(fireHitscan(shooter, state)!.target).toBeNull();
    tickWeaponState(shooter, 1 / 60 * 8);
    target.hurtboxes = [];
    target.team = 0;
    expect(fireHitscan(shooter, state)!.target).toBeNull();
    tickWeaponState(shooter, 1 / 60 * 8);
    shooter.friendlyFire = true;
    expect(fireHitscan(shooter, state)!.target).toBe(target);
    tickWeaponState(shooter, 1 / 60 * 8);
    target.team = 1;
    target.physics!.collisionFilter.mask = 0;
    expect(fireHitscan(shooter, state)!.target).toBeNull();
  });

  it('allows a correctly facing guard to chip a hitscan hit', () => {
    const { state, shooter, target } = setup();
    target.combat!.guarding = true;
    target.facing = Math.PI;
    const result = fireHitscan(shooter, state)!;
    expect(result.hit?.blocked).toBe(true);
    expect(result.hit?.damage).toBe(2);
    expect(target.combat!.hp).toBe(98);
    expect(target.combat!.guard).toBe(80);
  });

  it('calls hit and death hooks exactly once for a lethal shot', () => {
    const { state, shooter, target } = setup({ damage: 100 });
    target.combat!.hp = 10;
    const onHit = vi.fn();
    const onDeath = vi.fn();
    const result = fireHitscan(shooter, state, { onHit, onDeath })!;
    expect(result.hit?.killed).toBe(true);
    expect(onHit).toHaveBeenCalledTimes(1);
    expect(onDeath).toHaveBeenCalledTimes(1);
    expect(state.stats.kills).toBe(1);
    expect(fireHitscan(shooter, state, { onHit, onDeath })).toBeNull();
  });
});

describe('January weapon state', () => {
  it('enforces fire intervals and rejects an empty magazine', () => {
    const { state, shooter } = setup({ magazineSize: 2, reserveAmmo: 3, fireInterval: 3 });
    expect(canFireWeapon(shooter)).toBe(true);
    expect(fireHitscan(shooter, state)).not.toBeNull();
    expect(fireHitscan(shooter, state)).toBeNull();
    tickWeaponState(shooter);
    expect(canFireWeapon(shooter)).toBe(false);
    tickWeaponState(shooter);
    expect(canFireWeapon(shooter)).toBe(false);
    tickWeaponState(shooter);
    expect(fireHitscan(shooter, state)).not.toBeNull();
    expect(shooter.weapon!.ammo).toBe(0);
    expect(fireHitscan(shooter, state)).toBeNull();
  });

  it('reloads only the missing rounds and blocks firing until completion', () => {
    const { state, shooter } = setup({ magazineSize: 2, reserveAmmo: 3, fireInterval: 1, reloadFrames: 2 });
    fireHitscan(shooter, state);
    tickWeaponState(shooter);
    fireHitscan(shooter, state);
    expect(startReload(shooter)).toBe(true);
    expect(startReload(shooter)).toBe(false);
    expect(fireHitscan(shooter, state)).toBeNull();
    expect(tickWeaponState(shooter)).toBe(false);
    expect(shooter.weapon!.reloadTimer).toBe(1);
    expect(tickWeaponState(shooter)).toBe(true);
    expect(shooter.weapon).toMatchObject({ ammo: 2, reserveAmmo: 1, reloadTimer: 0 });
    expect(startReload(shooter)).toBe(false);
    shooter.weapon!.reserveAmmo = 0;
    shooter.weapon!.ammo = 0;
    expect(startReload(shooter)).toBe(false);
  });

  it('rejects fire and reload while stunned or control-locked', () => {
    const { state, shooter } = setup({ magazineSize: 1 });
    fireHitscan(shooter, state);
    shooter.combat!.stunTimer = 2;
    tickWeaponState(shooter, 1 / 60 * 8);
    expect(startReload(shooter)).toBe(false);
    expect(fireHitscan(shooter, state)).toBeNull();
    shooter.combat!.stunTimer = 0;
    shooter.physics!.controlLockFrames = 1;
    expect(startReload(shooter)).toBe(false);
  });

  it('clones and sanitizes weapon definitions at the public boundary', () => {
    const flags: ('launch' | 'burn')[] = ['launch'];
    const weapon = createWeaponState({ damage: Number.NaN, range: Number.POSITIVE_INFINITY, fireInterval: 0, magazineSize: 0, reloadFrames: -2, flags });
    flags.push('burn');
    expect(weapon.definition.damage).toBe(20);
    expect(weapon.definition.range).toBe(80);
    expect(weapon.definition.fireInterval).toBe(1);
    expect(weapon.definition.magazineSize).toBe(1);
    expect(weapon.definition.reloadFrames).toBe(1);
    expect(weapon.definition.flags).toEqual(['launch']);
    expect(weapon.ammo).toBe(1);
  });
});

describe('January shooting runtime and replay', () => {
  function engineWithWeapon(useCameraAim = false) {
    const level = createArenaLevel({ spawnPoints: [
      { id: 'player', pos: vec3(0, 0.01, 0), type: 'player' },
      { id: 'enemy', pos: vec3(0, 0.01, 4), type: 'enemy', enemyId: 'grunt' },
    ] });
    const engine = new GameEngine(level, { seed: level.seed, config: { useCameraAim }, aiBehaviors: [], winWhenEnemiesDefeated: false });
    engine.state.camera.yaw = 0;
    engine.state.camera.pitch = 0;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.combat = createCombatState({ hp: 100, maxHp: 100 });
    engine.player!.weapon = createWeaponState({ damage: 10, magazineSize: 2, reserveAmmo: 2, fireInterval: 1, reloadFrames: 2, hitPause: 0 });
    return engine;
  }

  it('keeps armed aim on the orbit camera while strafing', () => {
    const engine = engineWithWeapon();
    const yaw = 0.25;
    const pitch = 0.4;
    engine.state.camera.yaw = yaw;
    engine.state.camera.pitch = pitch;
    engine.step({ ...emptyInput(), move: { x: 1, y: 0 }, attack: true });
    expect(engine.player!.facing).toBeCloseTo(yaw, 6);
    expect(engine.player!.pitch).toBeCloseTo(-pitch, 6);
    const event = engine.createRenderFrame().events.find(item => item.data.event === 'hitscan')!;
    const direction = norm3(sub3(event.data.endpoint as Vec3, event.data.aimOrigin as Vec3));
    expect(event.data.origin).not.toEqual(event.data.aimOrigin);
    expect(direction.x).toBeCloseTo(Math.sin(yaw) * Math.cos(pitch), 6);
    expect(direction.y).toBeCloseTo(-Math.sin(pitch), 6);
    expect(direction.z).toBeCloseTo(Math.cos(yaw) * Math.cos(pitch), 6);
  });

  it('preserves movement-based facing for unarmed players', () => {
    const engine = engineWithWeapon();
    engine.state.camera.yaw = 0;
    delete engine.player!.weapon;
    engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    expect(engine.player!.facing).toBeCloseTo(-Math.PI / 2, 6);
  });

  it('hits a close enemy under the deterministic shoulder-camera crosshair and emits a muzzle tracer', () => {
    const engine = engineWithWeapon(true);
    engine.state.camera.pitch = 0;
    engine.state.camera.distance = 8;
    engine.refreshCamera();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(-1.4, 0.01, -6.5);
    enemy.physics!.pos = { ...enemy.pos };
    const aim = { origin: engine.state.camera.aimOrigin!, direction: engine.state.camera.aimDirection! };
    const preview = traceHitscan(engine.player!, engine.state, 80, aim);
    expect(preview.target?.id ?? null).toBe(enemy.id);
    engine.step({ ...emptyInput(), attack: true });
    expect(enemy.combat!.hp).toBe(90);
    const event = engine.createRenderFrame().events.find(item => item.data.event === 'hitscan')!;
    expect(event.data.targetId).toBe(enemy.id);
    expect(event.data.aimOrigin).toEqual(aim.origin);
    expect(event.data.origin).not.toEqual(event.data.aimOrigin);
    expect(Math.hypot(
      (event.data.origin as Vec3).x - (event.data.endpoint as Vec3).x,
      (event.data.origin as Vec3).y - (event.data.endpoint as Vec3).y,
      (event.data.origin as Vec3).z - (event.data.endpoint as Vec3).z,
    )).toBeGreaterThan(1);
  });

  it('records deterministic camera zoom and first-person controls in replay', () => {
    const engine = engineWithWeapon(true);
    engine.state.camera.distance = 8;
    engine.refreshCamera();
    engine.startRecording();
    engine.step({ ...emptyInput(), cameraZoom: -400, toggleFirstPerson: true });
    engine.step({ ...emptyInput(), cameraZoom: 10000 });
    engine.step();
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = replay.finalChecksum;
    const verified = payloadOf(engine.replay(envelope));
    expect(verified.finalChecksum).toBe(final);
    expect(engine.state.camera.distance).toBe(3.8);
    expect(engine.state.camera.firstPerson).toBe(true);
    expect(replay.inputs[0]).toMatchObject({ cameraZoom: -400, toggleFirstPerson: true });
  });
  it('routes attack to hitscan, emits a trace and completes reload on a fixed step', () => {
    const engine = engineWithWeapon();
    const onFrameEvent = vi.fn();
    engine.hooks.onFrameEvent = onFrameEvent;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    engine.step({ ...emptyInput(), attack: true });
    expect(enemy.combat!.hp).toBe(90);
    expect(engine.player!.weapon!.ammo).toBe(1);
    expect(engine.createRenderFrame().events.some(event => event.data.event === 'hitscan')).toBe(true);
    expect(onFrameEvent).toHaveBeenCalledWith(expect.objectContaining({ id: engine.state.playerId }), expect.objectContaining({ data: expect.objectContaining({ event: 'hitscan' }) }), engine.state);
    engine.step({ ...emptyInput(), attack: true });
    engine.step({ ...emptyInput(), reload: true });
    expect(engine.player!.weapon!.reloadTimer).toBe(1);
    engine.step();
    expect(engine.player!.weapon).toMatchObject({ ammo: 2, reserveAmmo: 1, reloadTimer: 0 });
    expect(engine.createRenderFrame().events.some(event => event.data.event === 'reload-complete')).toBe(true);
    expect(onFrameEvent).toHaveBeenCalledWith(expect.objectContaining({ id: engine.state.playerId }), expect.objectContaining({ data: expect.objectContaining({ event: 'reload-complete' }) }), engine.state);
  });

  it('restores weapon snapshots and rejects old or malformed snapshots', () => {
    const engine = engineWithWeapon();
    engine.step({ ...emptyInput(), attack: true });
    engine.step({ ...emptyInput(), reload: true });
    const snapshot = engine.getSnapshot();
    const expected = engine.getSnapshot();
    engine.step();
    engine.restoreSnapshot(snapshot);
    expect(engine.getSnapshot()).toEqual(expected);
    expect(snapshot.version).toBe(JAN_ENGINE_VERSION);
    const old = structuredClone(snapshot);
    old.version = '0.1.0';
    expect(() => engine.restoreSnapshot(old)).toThrow(/Invalid January snapshot/);
    const malformed = structuredClone(snapshot);
    malformed.state.entities.find(entity => entity.id === engine.state.playerId)!.weapon!.ammo = 99;
    expect(() => engine.restoreSnapshot(malformed)).toThrow(/entity data/i);
  });

  it('records and verifies firing, cooldown and reload deterministically', () => {
    const engine = engineWithWeapon();
    engine.startRecording();
    engine.step({ ...emptyInput(), attack: true, timestamp: 1 });
    engine.step({ ...emptyInput(), timestamp: 2 });
    engine.step({ ...emptyInput(), attack: true, timestamp: 3 });
    engine.step({ ...emptyInput(), timestamp: 4 });
    engine.step({ ...emptyInput(), reload: true, timestamp: 5 });
    engine.step({ ...emptyInput(), timestamp: 6 });
    engine.step({ ...emptyInput(), attack: true, timestamp: 7 });
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = replay.finalChecksum;
    const verified = payloadOf(engine.replay(envelope));
    expect(verified.finalChecksum).toBe(final);
    expect(engine.player!.weapon).toMatchObject({ ammo: 1, reserveAmmo: 0, cooldown: 0, reloadTimer: 0 });
    expect(engine.state.entities.find(entity => entity.type === 'enemy')!.combat!.hp).toBe(70);
  });
});
