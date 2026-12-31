import { describe, expect, it, vi } from 'vitest';
import { vec3, type AnimationClip, type Entity3D, type Hitbox, type Hurtbox, type SpawnPoint } from '../../src/types.js';
import { addStatus, applyDamage, createCombatState, createHurtbox, resolveCombat, tickCombatState, tryUseSkill, updateProjectiles } from '../../src/combat/index.js';
import { createArenaLevel, createEntity, GameEngine } from '../../src/engine/core.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';

const hitbox: Hitbox = { id: 'slash', offset: vec3(), size: vec3(1, 1, 1), damage: 20, knockback: vec3(4, 1, 0), hitPause: 3, hitStun: 10, guardStun: 12, flags: [] };
const attackClip: AnimationClip = { name: 'attack', frames: 4, fps: 12, loop: false, events: [], hitboxes: [{ ...hitbox, offset: vec3(0, 0, 1), size: vec3(1.2, 1.5, 1.6), start: 1, end: 2 }] };

function setup(enemies = 1) {
  const spawnPoints: SpawnPoint[] = [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }];
  for (let i = 0; i < enemies; i++) spawnPoints.push({ id: `enemy-${i}`, pos: vec3(0, 0.01, 2 + i), type: 'enemy' as const, enemyId: 'grunt' });
  const engine = new GameEngine(createArenaLevel({ spawnPoints }), { seed: createArenaLevel({ spawnPoints }).seed, clips: { ...DEFAULT_CLIPS, attack: attackClip }, winWhenEnemiesDefeated: false });
  engine.state.entities = engine.state.entities.map(entity => {
    if (entity.type === 'enemy') { delete entity.ai; entity.combat = createCombatState({ hp: 100, maxHp: 100 }); }
    return entity;
  });
  return engine;
}

function readyAttack(entity: Entity3D): void {
  entity.anim.currentClip = 'attack';
  entity.anim.frame = 1;
  entity.anim.playing = true;
  entity.anim.hitTargets = [];
}

describe('damage, guard and statuses', () => {
  it('applies directional guard chip and guard stun', () => {
    const attacker = createEntity(1, 'player', vec3(0, 0, 2), { combat: createCombatState() });
    const defender = createEntity(2, 'enemy', vec3(0, 0, 1), { facing: 0, combat: createCombatState({ guarding: true }) });
    const result = applyDamage(attacker, defender, hitbox);
    expect(result.blocked).toBe(true);
    expect(defender.combat!.hp).toBe(98);
    expect(defender.combat!.guard).toBe(80);
    expect(defender.combat!.stunTimer).toBe(12);
  });

  it('does not guard an attack from behind', () => {
    const attacker = createEntity(1, 'player', vec3(0, 0, -1), { combat: createCombatState() });
    const defender = createEntity(2, 'enemy', vec3(0, 0, 0), { facing: 0, combat: createCombatState({ guarding: true }) });
    expect(applyDamage(attacker, defender, hitbox).blocked).toBe(false);
    expect(defender.combat!.hp).toBe(80);
  });

  it('uses hurtbox armor and armor status stacks', () => {
    const attacker = createEntity(1, 'player', vec3(), { combat: createCombatState() });
    const defender = createEntity(2, 'enemy', vec3(0, 0, 1), { combat: createCombatState(), hurtboxes: [createHurtbox({ armor: 4 })] });
    addStatus(defender, { type: 'armor', stacks: 3, duration: 60, tickRate: 60, sourceId: 1 });
    expect(applyDamage(attacker, defender, hitbox, defender.hurtboxes[0]).damage).toBe(13);
  });

  it('ticks DOT/HOT without converting status stun into hit stun', () => {
    const entity = createEntity(1, 'enemy', vec3(), { combat: createCombatState() });
    addStatus(entity, { type: 'burn', stacks: 4, duration: 3, tickRate: 1, sourceId: 2 });
    addStatus(entity, { type: 'regen', stacks: 1, duration: 3, tickRate: 1, sourceId: 2 });
    addStatus(entity, { type: 'stun', stacks: 1, duration: 30, tickRate: 60, sourceId: 2 });
    expect(tickCombatState(entity)).toBe(false);
    expect(entity.combat!.hp).toBe(97);
    expect(entity.combat!.stunTimer).toBe(0);
    expect(entity.combat!.statusEffects.some(effect => effect.type === 'stun')).toBe(true);
  });

  it('attributes a DOT death to its source', () => {
    const entity = createEntity(1, 'enemy', vec3(), { combat: createCombatState({ hp: 3 }) });
    addStatus(entity, { type: 'poison', stacks: 5, duration: 2, tickRate: 1, sourceId: 9 });
    expect(tickCombatState(entity)).toBe(true);
    expect(entity.combat!.lastHitBy).toBe(9);
  });

  it('clones nested combat and hurtbox constructor inputs', () => {
    const cooldowns = { fire: 3 };
    const statusEffects = [{ id: 'burn:1', type: 'burn' as const, stacks: 1, duration: 10, tickRate: 60, sourceId: 1 }];
    const combat = createCombatState({ cooldowns, statusEffects });
    cooldowns.fire = 99;
    statusEffects[0]!.stacks = 9;
    expect(combat.cooldowns.fire).toBe(3);
    expect(combat.statusEffects[0]!.stacks).toBe(1);
    const offset = vec3(1, 2, 3);
    const size = vec3(2, 3, 4);
    const properties: Hurtbox['properties'] = ['projectile-immune'];
    const hurtbox = createHurtbox({ offset, size, properties });
    offset.x = 99;
    size.y = 99;
    properties.push('grab-immune');
    expect(hurtbox.offset.x).toBe(1);
    expect(hurtbox.size.y).toBe(3);
    expect(hurtbox.properties).toEqual(['projectile-immune']);
  });

  it('consumes skill MP and cooldown only on success', () => {
    const entity = createEntity(1, 'player', vec3(), { combat: createCombatState({ mp: 10 }), skills: { fire: { animation: 'attack', mp: 20, cooldown: 30 } } });
    expect(tryUseSkill(entity, 'fire')).toBe(false);
    expect(entity.combat!.mp).toBe(10);
    entity.combat!.mp = 30;
    expect(tryUseSkill(entity, 'fire')).toBe(true);
    expect(entity.combat!.mp).toBe(10);
    expect(entity.combat!.cooldowns.fire).toBe(30);
    expect(tryUseSkill(entity, 'fire')).toBe(false);
  });
});

describe('combat resolution', () => {
  it('hits a target only once during an attack cycle', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    readyAttack(player);
    resolveCombat(engine.state, engine.clips);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(80);
    expect(player.anim.hitTargets).toEqual([enemy.id]);
  });

  it('resolves simultaneous lethal attacks from the pre-step attack set', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    player.combat!.hp = 5;
    enemy.combat!.hp = 5;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.facing = Math.PI;
    readyAttack(player);
    readyAttack(enemy);
    const onDeath = vi.fn();
    const results = resolveCombat(engine.state, engine.clips, { onDeath });
    expect(results).toHaveLength(2);
    expect(player.combat!.hp).toBe(0);
    expect(enemy.combat!.hp).toBe(0);
    expect(onDeath).toHaveBeenCalledTimes(2);
  });

  it('counts one death when two allies lethally hit the same target in one step', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    const ally = createEntity(50, 'enemy', vec3(0, 0.01, 1.2), { team: 0, combat: createCombatState() });
    engine.state.entities.push(ally);
    enemy.combat!.hp = 5;
    readyAttack(player);
    readyAttack(ally);
    const onDeath = vi.fn();
    const results = resolveCombat(engine.state, engine.clips, { onDeath });
    expect(results).toHaveLength(2);
    expect(results.filter(result => result.killed)).toHaveLength(1);
    expect(engine.state.stats.kills).toBe(1);
    expect(onDeath).toHaveBeenCalledTimes(1);
  });

  it('keeps one-frame invulnerability active through the next combat resolution', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    applyDamage(player, enemy, hitbox);
    expect(enemy.combat!.invulnTimer).toBe(1);
    readyAttack(player);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(80);
    tickCombatState(enemy);
    expect(enemy.combat!.invulnTimer).toBe(0);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(60);
  });

  it('respects collision masks when deciding damage eligibility', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.physics!.collisionFilter.mask = 0;
    readyAttack(player);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(100);
    expect(player.anim.hitTargets).toEqual([]);
  });

  it('respects teams and friendly-fire settings', () => {
    const engine = setup();
    const player = engine.player!;
    const ally = createEntity(50, 'enemy', vec3(0, 0, 1.2), { team: 0, combat: createCombatState() });
    engine.state.entities.push(ally);
    readyAttack(player);
    resolveCombat(engine.state, engine.clips);
    expect(ally.combat!.hp).toBe(100);
    player.friendlyFire = true;
    player.anim.hitTargets = [];
    resolveCombat(engine.state, engine.clips);
    expect(ally.combat!.hp).toBe(80);
  });

  it('lets a projectile pierce each target once and despawns after its allowance', () => {
    const engine = setup(2);
    const owner = engine.player!;
    const projectile = createEntity(80, 'projectile', vec3(0, 1, 4), {
      team: 0,
      projectile: { ownerId: owner.id, hitbox: { ...hitbox, flags: ['projectile'] }, velocity: vec3(0, 0, 10), gravity: vec3(), lifetime: 60, hitTargets: [], despawnOnHit: true, pierce: 1 },
    });
    projectile.physics!.prevPos = vec3(0, 1, 0);
    engine.state.entities.push(projectile);
    resolveCombat(engine.state, engine.clips);
    expect(projectile.projectile!.hitTargets).toHaveLength(2);
    expect(projectile.active).toBe(false);
  });

  it('sweeps the full projectile volume and honors its hitbox offset', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos.x = 0.75;
    enemy.physics!.pos.x = 0.75;
    enemy.hurtboxes = [createHurtbox({ size: vec3(0.2, 1.8, 0.2) })];
    const projectile = createEntity(80, 'projectile', vec3(0, 1, 0), {
      team: 0,
      projectile: { ownerId: engine.player!.id, hitbox: { ...hitbox, offset: vec3(1, 0, 0), size: vec3(1, 1, 1), flags: ['projectile'] }, velocity: vec3(0, 0, 20), gravity: vec3(), lifetime: 60, hitTargets: [], despawnOnHit: true, pierce: 0 },
    });
    projectile.pos = vec3(0, 1, 2);
    projectile.physics!.pos = { ...projectile.pos };
    projectile.physics!.prevPos = vec3(0, 1, 0);
    engine.state.entities.push(projectile);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(80);
    expect(projectile.active).toBe(false);
  });

  it('honors projectile and grab hurtbox immunities', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.hurtboxes = [createHurtbox({ properties: ['projectile-immune', 'grab-immune'] })];
    const projectile = createEntity(80, 'projectile', vec3(0, 1, 0), {
      team: 0,
      projectile: { ownerId: engine.player!.id, hitbox: { ...hitbox, flags: ['projectile'] }, velocity: vec3(0, 0, 20), gravity: vec3(), lifetime: 60, hitTargets: [], despawnOnHit: true, pierce: 0 },
    });
    projectile.pos = vec3(0, 1, 2);
    projectile.physics!.pos = { ...projectile.pos };
    projectile.physics!.prevPos = vec3(0, 1, 0);
    engine.state.entities.push(projectile);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(100);
    projectile.active = false;
    enemy.hurtboxes = [createHurtbox({ properties: ['grab-immune'] })];
    const grabber = createEntity(60, 'player', vec3(0, 0, 0), { team: 0, combat: createCombatState() });
    grabber.anim.currentClip = 'grab';
    engine.state.entities.push(grabber);
    const attacks = [{ attacker: grabber, hitbox: { ...hitbox, flags: ['grab' as const], start: 0, end: 1 }, center: vec3(0, 0.9, 1) }];
    resolveCombat(engine.state, engine.clips, {}, attacks);
    expect(enemy.combat!.hp).toBe(100);
  });

  it('damages a target before a wall but not one behind it', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(0, 0.01, 0.5);
    enemy.physics!.pos = { ...enemy.pos };
    engine.state.level.colliders.push({ id: 99, kind: 'box', min: vec3(-2, 0, 1.2), max: vec3(2, 3, 1.4) });
    const projectile = createEntity(80, 'projectile', vec3(0, 1, 0), {
      team: 0,
      projectile: { ownerId: engine.player!.id, hitbox: { ...hitbox, flags: ['projectile'] }, velocity: vec3(0, 0, 100), gravity: vec3(), lifetime: 60, hitTargets: [], despawnOnHit: true, pierce: 0 },
    });
    engine.state.entities.push(projectile);
    updateProjectiles(engine.state);
    resolveCombat(engine.state, engine.clips);
    expect(enemy.combat!.hp).toBe(80);
    expect(projectile.active).toBe(false);
  });

  it('stops a projectile on world geometry before its target', () => {
    const engine = setup();
    const wall = { id: 99, kind: 'box' as const, min: vec3(-2, 0, 1), max: vec3(2, 3, 1.2) };
    engine.state.level.colliders.push(wall);
    const projectile = createEntity(80, 'projectile', vec3(0, 1, 0), {
      projectile: { ownerId: engine.player!.id, hitbox, velocity: vec3(0, 0, 100), gravity: vec3(), lifetime: 60, hitTargets: [], despawnOnHit: true, pierce: 0 },
    });
    engine.state.entities.push(projectile);
    updateProjectiles(engine.state);
    expect(projectile.projectile!.worldHitTime).toBeDefined();
    expect(projectile.active).toBe(true);
    resolveCombat(engine.state, engine.clips);
    expect(projectile.active).toBe(false);
    expect(engine.state.entities.find(entity => entity.type === 'enemy')!.combat!.hp).toBe(100);
  });
});
