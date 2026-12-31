import { describe, expect, it } from 'vitest';
import {
  GameEngine, ENEMY_FILTER, PHYSICS_DT, createCombatState, createEntity, createPhysicsBody,
  createGoldParticleEvent, createLevelUpParticleEvent, resolveCombat, tickCombatStates,
  type GameEventHooks, type FrameEvent, type RpgConfigOptions,
} from '../../src/index.js';
import { hitbox, input, testLevel } from '../fixtures.js';
import { vec3 } from '../../src/types.js';

function setup(hooks: GameEventHooks = {}, options: RpgConfigOptions = {}): GameEngine {
  return new GameEngine(testLevel(), 42, {}, hooks, options);
}

function addEnemy(engine: GameEngine, hp = 100) {
  const enemy = engine.spawnEntity({
    type: 'enemy', pos: vec3(90, 64, 32), team: 1, facing8: 6,
    physics: createPhysicsBody({ pos: vec3(90, 64, 32), collisionFilter: { ...ENEMY_FILTER } }),
    combat: createCombatState(hp),
    hurtboxes: [{ id: 'body', offset: vec3(0, 0, 16), size: vec3(24, 24, 32), invulnerable: false, armor: 2, properties: ['body'] }],
  });
  enemy.ai = undefined;
  return enemy;
}

function attack(enemyId: number, patch: Partial<ReturnType<typeof hitbox>> = {}) {
  return {
    attackerId: 1, targetId: enemyId, hurtboxId: 'body',
    hitbox: hitbox({ damage: 10, offset: vec3(), size: vec3(1, 1, 1), knockback: vec3(), hitStun: 0, critical: true, damageType: 'magical', ...patch }),
  };
}

function actor(engine: GameEngine, id: number) {
  return engine.state.entities.find(entity => entity.id === id)!;
}

describe('December C3 damage floats', () => {
  it('emits value/type/critical/target/position from actual mitigated damage only', () => {
    const events: FrameEvent[] = [];
    const engine = setup({ onFrameEvent: (_entity, event) => { events.push(event); } });
    const enemy = addEnemy(engine);
    engine.state.entities[0]!.combat!.attackBonus = 3;
    enemy.combat!.defense = 1;
    engine.state = resolveCombat(engine.state, [attack(enemy.id)], { onFrameEvent: (_entity, event) => { events.push(event); } });

    expect(actor(engine, enemy.id).combat!.hp).toBe(90);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      frame: 0, type: 'damage-float',
      data: { value: 10, type: 'magical', critical: true, target: enemy.id, attacker: 1, position: { x: 90, y: 64, z: 64 } },
    });

    events.length = 0;
    actor(engine, enemy.id).combat!.invulnTimer = 1;
    engine.state = resolveCombat(engine.state, [attack(enemy.id)], { onFrameEvent: (_entity, event) => { events.push(event); } });
    expect(events).toEqual([]);
  });

  it('reports chip damage as blocked and caps overkill at actual HP lost', () => {
    const events: FrameEvent[] = [];
    const engine = setup();
    const enemy = addEnemy(engine, 5);
    actor(engine, enemy.id).combat!.guarding = true;
    const hooks = { onFrameEvent: (_entity: ReturnType<typeof createEntity>, event: FrameEvent) => { events.push(event); } };
    engine.state = resolveCombat(engine.state, [attack(enemy.id)], hooks);
    expect(events[0]?.data).toMatchObject({ value: 1, type: 'blocked', critical: false });

    events.length = 0;
    actor(engine, enemy.id).combat!.guarding = false;
    actor(engine, enemy.id).combat!.invulnTimer = 0;
    engine.state = resolveCombat(engine.state, [attack(enemy.id), attack(enemy.id, { id: 'duplicate' })], hooks);
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ value: 4, type: 'magical', critical: true });
  });

  it('emits DOT floats from real status damage and keeps events outside snapshots', () => {
    const events: FrameEvent[] = [];
    const engine = setup();
    const enemy = addEnemy(engine, 10);
    enemy.combat!.statusEffects.push({ id: 'poison', type: 'poison', stacks: 4, duration: 1, tickRate: 1, sourceId: 1 });
    const next = tickCombatStates(engine.state, { onFrameEvent: (_entity, event) => { events.push(event); } });
    expect(next.entities.find(entity => entity.id === enemy.id)?.combat?.hp).toBe(6);
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ value: 4, type: 'dot', critical: false, target: enemy.id });
    expect(JSON.stringify(next)).not.toContain('damage-float');
  });

  it('cannot change replay checksums merely by observing presentation events', () => {
    const observed: FrameEvent[] = [];
    const a = setup({ onFrameEvent: (_entity, event) => { observed.push(event); } });
    const b = setup();
    const enemyA = addEnemy(a);
    const enemyB = addEnemy(b);
    const observedHooks = { onFrameEvent: (_entity: ReturnType<typeof createEntity>, event: FrameEvent) => { observed.push(event); } };
    a.state = resolveCombat(a.state, [attack(enemyA.id)], observedHooks);
    b.state = resolveCombat(b.state, [attack(enemyB.id)]);
    expect(observed).toHaveLength(1);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(a.createSnapshot()).toEqual(b.createSnapshot());
  });
});

describe('December C5 deterministic particles', () => {
  it('builds repeatable gold-ring and seeded gold-sparkle FrameEvents', () => {
    const position = vec3(10, 20, 30);
    const ring = createLevelUpParticleEvent(12, position, { levels: 2 });
    expect(ring).toEqual(createLevelUpParticleEvent(12, position, { levels: 2 }));
    expect(ring).toMatchObject({ frame: 12, type: 'particle', data: { kind: 'levelup', effect: 'gold-ring', levels: 2, color: '#facc15' } });
    const gold = createGoldParticleEvent(13, position, { count: 5, seed: 99 });
    expect(gold).toEqual(createGoldParticleEvent(13, position, { count: 5, seed: 99 }));
    expect(gold.data).toMatchObject({ kind: 'gold', effect: 'sparkle', seed: 99 });
    expect((gold.data.particles as unknown[])).toHaveLength(5);
    expect(createGoldParticleEvent(13, position, { count: 5, seed: 100 })).not.toEqual(gold);
    expect(() => JSON.stringify([ring, gold])).not.toThrow();
    expect(() => createGoldParticleEvent(Number.NaN, position)).toThrow(/参数/);
  });

  it('emits levelup rings only for real accepted level gains, including replay', () => {
    const events: FrameEvent[] = [];
    const options: RpgConfigOptions = { maxLevel: 5, xpBase: 100, xpGrowth: 1 };
    const engine = setup({ onFrameEvent: (_entity, event) => { events.push(event); } }, options);
    expect(engine.gainExperience(99).levelsGained).toBe(0);
    expect(events).toEqual([]);
    expect(engine.gainExperience(1).levelsGained).toBe(1);
    expect(engine.gainExperience(200).levelsGained).toBe(2);
    expect(events.map(event => event.data)).toEqual([
      expect.objectContaining({ kind: 'levelup', effect: 'gold-ring', levels: 1 }),
      expect.objectContaining({ kind: 'levelup', effect: 'gold-ring', levels: 2 }),
    ]);
    expect(events[0]?.data.position).toEqual(engine.state.entities[0]!.pos);

    engine.startReplayRecording();
    engine.gainExperience(100);
    const replay = engine.stopRecording();
    const restoredEvents: FrameEvent[] = [];
    const restored = setup({ onFrameEvent: (_entity, event) => { restoredEvents.push(event); } }, options);
    restored.replay(replay);
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]).toMatchObject({ frame: 0, type: 'particle' });
    expect(restoredEvents[0]?.data).toMatchObject({ kind: 'levelup', levels: 1 });
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
  });

  it('emits gold sparkles only after an accepted gold pickup', () => {
    const events: FrameEvent[] = [];
    const engine = setup({ onFrameEvent: (_entity, event) => { events.push(event); } }, { startingCurrency: 5 });
    engine.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 6 });
    engine.step(input());
    expect(events).toEqual([]);
    engine.step(input({ interact: true }));
    expect(engine.progression.state.currency).toBe(11);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ frame: 2, type: 'particle', data: { kind: 'gold', effect: 'sparkle' } });
    expect(JSON.stringify(engine.createSnapshot())).not.toContain('gold-sparkle');
    expect(PHYSICS_DT).toBeGreaterThan(0);
  });
});
