import { describe, expect, it } from 'vitest';
import {
  boxesOverlap,
  collectCombatHits,
  projectileAttack,
  resolveCombat,
  tickCombatState,
  tickCombatStates,
  updateProjectiles,
  type CombatAttack,
} from '../../src/combat';
import { GameEngine, createCombatState, createEntity, createPhysicsBody } from '../../src/engine/core';
import {
  ENEMY_FILTER,
  PHYSICS_DT,
  PLAYER_FILTER,
  vec3,
  type GameStats,
  type Hitbox,
  type Hurtbox,
  type IsoEntity,
  type StatusEffect,
} from '../../src/types';
import { hitbox, input, testLevel } from '../fixtures';

function bodyHurtbox(armor = 0): Hurtbox {
  return {
    id: 'body',
    offset: vec3(0, 0, 16),
    size: vec3(24, 24, 32),
    invulnerable: false,
    armor,
    properties: ['body'],
  };
}

function fighter(id: number, pos = vec3(64, 64, 32)): IsoEntity {
  return createEntity(id, {
    type: id === 1 ? 'player' : 'enemy',
    pos,
    team: id === 1 ? 0 : 1,
    facing8: 2,
    physics: createPhysicsBody({
      pos,
      collisionFilter: { ...(id === 1 ? PLAYER_FILTER : ENEMY_FILTER) },
    }),
    combat: createCombatState(100),
    hurtboxes: [bodyHurtbox()],
  });
}

function stateWith(entities: IsoEntity[]) {
  const engine = new GameEngine(testLevel(), 1);
  engine.state.entities = entities;
  return engine.state;
}

function attack(attackerId: number, patch: Partial<Hitbox> = {}): CombatAttack {
  return {
    attackerId,
    hitbox: hitbox({
      id: `attack-${attackerId}`,
      offset: vec3(),
      size: vec3(48, 48, 48),
      damage: 10,
      knockback: vec3(),
      hitPause: 0,
      hitStun: 0,
      guardStun: 0,
      ...patch,
    }),
  };
}

function status(type: StatusEffect['type'], patch: Partial<StatusEffect> = {}): StatusEffect {
  return {
    id: type,
    type,
    stacks: 1,
    duration: 30,
    tickRate: 30,
    sourceId: 2,
    ...patch,
  };
}

function withStatuses(entity: IsoEntity, statusEffects: StatusEffect[]): IsoEntity {
  return { ...entity, combat: { ...entity.combat!, statusEffects } };
}

function engineWithPlayer(statusEffects: StatusEffect[] = []): GameEngine {
  const engine = new GameEngine(testLevel(), 1);
  engine.state.entities = [withStatuses(fighter(1), statusEffects)];
  return engine;
}

describe('December combat audit regressions', () => {
  describe('swept projectile collision', () => {
    it('hits a target crossed completely between two fixed-step positions', () => {
      const engine = new GameEngine(testLevel(), 1);
      const owner = engine.spawnEntity(fighter(1));
      engine.state.entities = [owner];
      const boltBox = hitbox({
        id: 'fast-bolt',
        offset: vec3(),
        size: vec3(8, 8, 8),
        damage: 10,
        knockback: vec3(),
        hitStun: 0,
        flags: ['projectile'],
      });
      const projectile = engine.spawnProjectile(owner.id, boltBox, vec3(12_000, 0, 0), { lifetime: 10 });
      const defender = fighter(projectile.id + 1, vec3(160, 64, 32));
      engine.state.entities.push(defender);

      engine.state = updateProjectiles(engine.state, PHYSICS_DT);
      const moved = engine.state.entities.find(entity => entity.id === projectile.id)!;
      const projectileStrike = projectileAttack(moved)!;

      expect(moved.physics!.prevPos.x).toBeCloseTo(64);
      expect(moved.pos.x).toBeCloseTo(264);
      expect(boxesOverlap(boltBox, defender.hurtboxes[0]!, moved.physics!.prevPos, defender.pos)).toBe(false);
      expect(boxesOverlap(boltBox, defender.hurtboxes[0]!, moved.pos, defender.pos)).toBe(false);

      const hits = collectCombatHits(engine.state, [projectileStrike]);
      expect(hits.map(hit => hit.defender.id)).toEqual([defender.id]);

      const next = resolveCombat(engine.state, [projectileStrike]);
      expect(next.entities.find(entity => entity.id === defender.id)?.combat?.hp).toBe(90);
      expect(next.entities.find(entity => entity.id === projectile.id)?.active).toBe(false);
      expect(next.entities.find(entity => entity.id === projectile.id)?.projectile?.hitTargets).toEqual([defender.id]);
    });
    it('despawnOnHit 投射物同帧只结算第一个目标', () => {
      const engine = new GameEngine(testLevel(), 1);
      const owner = engine.spawnEntity(fighter(1));
      engine.state.entities = [owner];
      const projectile = engine.spawnProjectile(owner.id, hitbox({
        id: 'single-hit', offset: vec3(), size: vec3(48, 48, 48), damage: 10,
        knockback: vec3(), hitStun: 0, flags: ['projectile'],
      }), vec3(), { despawnOnHit: true, pierce: 0 });
      const first = fighter(projectile.id + 1);
      const second = fighter(projectile.id + 2);
      engine.state.entities.push(first, second);
      const strike = projectileAttack(projectile)!;

      expect(collectCombatHits(engine.state, [strike])).toHaveLength(2);
      const next = resolveCombat(engine.state, [strike]);
      expect(next.entities.find(entity => entity.id === first.id)?.combat?.hp).toBe(90);
      expect(next.entities.find(entity => entity.id === second.id)?.combat?.hp).toBe(100);
      expect(next.entities.find(entity => entity.id === projectile.id)?.active).toBe(false);
    });
  });

  describe('pre-collected mutually lethal attacks', () => {
    it.each([
      { label: 'player attack first', order: [1, 2] },
      { label: 'enemy attack first', order: [2, 1] },
    ])('$label: both collected attacks still resolve', ({ order }) => {
      const player = fighter(1);
      const enemy = fighter(2);
      player.combat!.hp = 10;
      enemy.combat!.hp = 10;
      const state = stateWith([player, enemy]);
      const attacks = order.map(attackerId => attack(attackerId, { id: `lethal-${attackerId}` }));

      const collected = collectCombatHits(state, attacks);
      expect(collected).toHaveLength(2);
      expect(collected.map(hit => `${hit.attacker.id}->${hit.defender.id}`)).toEqual(
        order.map(attackerId => `${attackerId}->${attackerId === 1 ? 2 : 1}`),
      );

      const hitDefenders: number[] = [];
      const deaths: number[] = [];
      const next = resolveCombat(state, attacks, {
        onHit: (_attacker, defender) => { hitDefenders.push(defender.id); },
        onDeath: entity => { deaths.push(entity.id); },
      });

      for (const [id, killerId] of [[1, 2], [2, 1]] as const) {
        expect(next.entities.find(entity => entity.id === id)).toMatchObject({
          active: false,
          combat: { hp: 0, lastHitBy: killerId },
          anim: { currentClip: 'death', playing: false },
        });
        expect(state.entities.find(entity => entity.id === id)).toMatchObject({
          active: true,
          combat: { hp: 10 },
        });
      }
      expect(next.stats).toMatchObject({ kills: 1, damageTaken: 10 });
      expect(hitDefenders.slice().sort((a, b) => a - b)).toEqual([1, 2]);
      expect(deaths.slice().sort((a, b) => a - b)).toEqual([1, 2]);
    });
  });

  describe('status cadence and behavior', () => {
    it.each([
      { type: 'burn' as const, stacks: 2, startHp: 20, expected: [20, 20, 20, 18, 18, 18, 16] },
      { type: 'poison' as const, stacks: 3, startHp: 20, expected: [20, 20, 20, 17, 17, 17, 14] },
      { type: 'regen' as const, stacks: 4, startHp: 92, expected: [92, 92, 92, 96, 96, 96, 100] },
    ])('$type applies stacks every three frames, not every frame', ({ type, stacks, startHp, expected }) => {
      let entity = fighter(1);
      entity.combat!.hp = startHp;
      entity.combat!.statusEffects = [status(type, { stacks, duration: 6, tickRate: 3 })];

      const observed = [startHp];
      for (let frame = 1; frame <= 6; frame++) {
        entity = tickCombatState(entity);
        observed.push(entity.combat!.hp);
        expect(entity.combat!.statusEffects).toHaveLength(frame < 6 ? 1 : 0);
      }

      expect(observed).toEqual(expected);
      expect(entity.combat!.statusEffects).toEqual([]);
    });

    it.each([100, 37])('never heals or exceeds max HP when defense absorbs DOT at HP %i', startHp => {
      const level = testLevel({ spawnPoints: [
        { id: 'player', type: 'player', pos: vec3(64, 64, 32) },
        { id: 'enemy', type: 'enemy', pos: vec3(128, 64, 32) },
      ] });
      const engine = new GameEngine(level, 1, {}, {}, { baseStats: { attack: 2 } });
      const player = engine.state.entities.find(entity => entity.type === 'player')!;
      const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
      enemy.ai = undefined;
      enemy.combat = createCombatState(100);
      enemy.combat.defense = 10;
      enemy.combat.hp = startHp;
      enemy.combat!.statusEffects = [status('burn', {
        stacks: 3, duration: 31, tickRate: 30, sourceId: player.id,
      })];

      engine.step(input());

      expect(enemy.combat!.hp).toBe(startHp);
      expect(enemy.combat!.hp).toBeLessThanOrEqual(enemy.combat!.maxHp);
      const snapshot = engine.createSnapshot();
      const restored = new GameEngine(level, 1);
      restored.restoreSnapshot(snapshot);
      expect(restored.state.entities.find(entity => entity.id === enemy.id)!.combat!.hp).toBe(startHp);
      expect(restored.createSnapshot()).toEqual(snapshot);
    });

    it.each([
      { label: 'stun', type: 'stun' as const },
      { label: 'freeze', type: 'freeze' as const },
    ])('$label blocks movement and attacks for its whole active duration', ({ type }) => {
      const engine = engineWithPlayer([status(type, { duration: 3 })]);
      const start = vec3(64, 64, 32);
      const controlledInput = input({ move: { x: 1, y: 0 }, attack: true });

      for (let frame = 1; frame <= 3; frame++) {
        engine.step(controlledInput);
        const player = engine.state.entities[0]!;
        expect(player.pos.x).toBeCloseTo(start.x, 10);
        expect(player.pos.y).toBeCloseTo(start.y, 10);
        expect(player.physics?.vel.x).toBe(0);
        expect(player.physics?.vel.y).toBe(0);
        expect(player.anim.currentClip).toBe('idle');
        if (frame < 3) {
          expect(player.combat?.statusEffects[0]?.duration).toBe(3 - frame);
        } else {
          expect(player.combat?.statusEffects).toEqual([]);
        }
      }

      engine.step(controlledInput);
      const recovered = engine.state.entities[0]!;
      expect(recovered.pos.x).toBeGreaterThan(start.x);
      expect(recovered.anim.currentClip).toBe('attack');
    });

    it('slow halves movement while its status remains active', () => {
      const normal = engineWithPlayer();
      const slowed = engineWithPlayer([status('slow', { duration: 12, tickRate: 3 })]);
      const moveInput = input({ move: { x: 1, y: 0 } });
      const startX = normal.state.entities[0]!.pos.x;

      for (let frame = 0; frame < 4; frame++) {
        normal.step(moveInput);
        slowed.step(moveInput);
      }

      const normalDistance = normal.state.entities[0]!.pos.x - startX;
      const slowedDistance = slowed.state.entities[0]!.pos.x - startX;
      expect(normalDistance).toBeGreaterThan(0);
      expect(slowedDistance).toBeCloseTo(normalDistance / 2, 10);
      expect(slowed.state.entities[0]!.combat?.statusEffects[0]?.duration).toBe(8);
    });

    it.each([
      {
        label: 'enemy poison death credits the player',
        targetId: 2,
        sourceId: 1,
        type: 'poison' as const,
        hp: 2,
        expected: { kills: 1, damageDealt: 2, damageTaken: 0 },
      },
      {
        label: 'player burn death records damage taken',
        targetId: 1,
        sourceId: 2,
        type: 'burn' as const,
        hp: 2,
        expected: { kills: 0, damageDealt: 0, damageTaken: 2 },
      },
    ])('$label and publishes the dead state to onDeath', ({ targetId, sourceId, type, hp, expected }) => {
      const source = fighter(sourceId);
      const target = fighter(targetId, vec3(96, 64, 32));
      target.combat!.hp = hp;
      target.combat!.statusEffects = [status(type, { stacks: 5, duration: 1, tickRate: 1, sourceId })];
      const state = stateWith([source, target]);
      const deaths: Array<{ entity: IsoEntity; stats: GameStats; stateTarget: IsoEntity | undefined }> = [];

      const next = tickCombatStates(state, {
        onDeath: (entity, stateAtDeath) => {
          deaths.push({
            entity,
            stats: { ...stateAtDeath.stats },
            stateTarget: stateAtDeath.entities.find(item => item.id === targetId),
          });
        },
      });

      expect(next.stats).toMatchObject(expected);
      expect(next.entities.find(entity => entity.id === targetId)).toMatchObject({
        active: false,
        combat: { hp: 0, statusEffects: [] },
        anim: { currentClip: 'death', playing: false },
      });
      expect(deaths).toHaveLength(1);
      expect(deaths[0]!.entity).toMatchObject({
        id: targetId,
        active: false,
        combat: { hp: 0 },
        anim: { currentClip: 'death', playing: false },
      });
      expect(deaths[0]!.stats).toMatchObject(expected);
      expect(deaths[0]!.stateTarget).toMatchObject({
        active: false,
        combat: { hp: 0 },
        anim: { currentClip: 'death', playing: false },
      });
    });
  });

  describe('armor status', () => {
    it('adds every armor-status stack to the struck hurtbox', () => {
      const defender = fighter(2);
      defender.hurtboxes = [bodyHurtbox(4)];
      defender.combat!.statusEffects = [
        status('armor', { id: 'armor-a', stacks: 2 }),
        status('armor', { id: 'armor-b', stacks: 3 }),
      ];
      const state = stateWith([fighter(1), defender]);
      const strike = attack(1, {
        id: 'armor-strike',
        offset: vec3(0, 0, 16),
        size: vec3(8, 8, 8),
        damage: 20,
      });

      const [hit] = collectCombatHits(state, [strike]);
      expect(hit?.hurtbox).toMatchObject({ id: 'body', armor: 9 });

      const next = resolveCombat(state, [strike]);
      expect(next.entities.find(entity => entity.id === defender.id)?.combat?.hp).toBe(89);
      expect(next.stats.damageDealt).toBe(11);
    });

    it('does not borrow armor from a hurtbox that was not struck', () => {
      const defender = fighter(2);
      defender.hurtboxes = [
        bodyHurtbox(1),
        {
          ...bodyHurtbox(8),
          id: 'head',
          offset: vec3(0, 0, 48),
          size: vec3(12, 12, 12),
        },
      ];
      defender.combat!.statusEffects = [status('armor', { stacks: 2 })];
      const state = stateWith([fighter(1), defender]);
      const strike = attack(1, {
        id: 'body-strike',
        offset: vec3(0, 0, 16),
        size: vec3(8, 8, 8),
        damage: 20,
      });

      const [hit] = collectCombatHits(state, [strike]);
      expect(hit?.hurtbox).toMatchObject({ id: 'body', armor: 3 });

      const next = resolveCombat(state, [strike]);
      expect(next.entities.find(entity => entity.id === defender.id)?.combat?.hp).toBe(83);
      expect(next.stats.damageDealt).toBe(17);
    });
  });
});
