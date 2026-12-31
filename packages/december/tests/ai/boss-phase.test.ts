import { describe, expect, it } from 'vitest';
import {
  AI_PRESETS, GameEngine, ENEMY_FILTER, DEFAULT_BOSS_PHASE_THRESHOLD,
  createBlackboard, createCombatState, createPhysicsBody, updateAI,
  type BossPhase, type BossPhaseOptions, type GameEventHooks, type IsoEntity,
} from '../../src/index.js';
import { input, testLevel } from '../fixtures.js';
import { vec3 } from '../../src/types.js';
import { payloadOf } from '../envelope-helpers.js';

function bossLevel() {
  return testLevel({ spawnPoints: [
    { id: 'player', type: 'player', pos: vec3(64, 64, 32) },
    { id: 'boss', type: 'enemy', pos: vec3(128, 64, 32), enemyId: 'guardian' },
  ] });
}

function bossEntity(engine: GameEngine): IsoEntity {
  return engine.state.entities.find(entity => entity.type === 'enemy')!;
}

function configureBoss(engine: GameEngine, options?: BossPhaseOptions): IsoEntity {
  const boss = bossEntity(engine);
  boss.combat = createCombatState(100);
  boss.skills = { special: { animation: 'attack', mp: 0, cooldown: 60 } };
  boss.physics = createPhysicsBody({ pos: boss.pos, collisionFilter: { ...ENEMY_FILTER } });
  boss.ai = { ...createBlackboard(), targetId: engine.state.playerId, attackRange: 42, aggroRange: 240 };
  return engine.configureBoss(boss.id, options);
}

describe('December C4 boss phases', () => {
  it('exposes explicit blackboard phase and serializable meta configuration', () => {
    const engine = new GameEngine(bossLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const boss = configureBoss(engine);
    expect(DEFAULT_BOSS_PHASE_THRESHOLD).toBe(0.5);
    expect(boss.ai?.bossPhase).toEqual({ phase: 1, threshold: 0.5 });
    expect(boss.meta).toMatchObject({ aiType: 'boss', enemyId: 'guardian', boss: { phase2Threshold: 0.5 } });
    expect(JSON.parse(JSON.stringify(boss.meta.boss))).toEqual(boss.meta.boss);
    expect(AI_PRESETS.boss!.map(behavior => behavior.name)).toEqual(['detect', 'boss-melee', 'boss-special-wave', 'chase']);
  });

  it('switches exactly once at the default 50% threshold and never regresses after healing', () => {
    const changes: Array<{ previous: BossPhase; phase: BossPhase }> = [];
    const engine = new GameEngine(bossLevel(), 42, {}, {
      onBossPhaseChange: (entity, previous, phase, state) => {
        changes.push({ previous, phase });
        expect(entity.ai?.bossPhase?.phase).toBe(phase);
        expect(state.entities.find(item => item.id === entity.id)?.ai?.bossPhase?.phase).toBe(phase);
      },
    });
    configureBoss(engine);
    engine.step(input());
    expect(changes).toEqual([]);
    let current = bossEntity(engine);
    current.combat!.hp = 51;
    engine.step(input());
    current = bossEntity(engine);
    expect(current.ai?.bossPhase?.phase).toBe(1);
    expect(changes).toEqual([]);
    current.combat!.hp = 50;
    engine.step(input());
    current = bossEntity(engine);
    expect(current.ai?.bossPhase).toEqual({ phase: 2, threshold: 0.5 });
    expect(changes).toEqual([{ previous: 1, phase: 2 }]);
    engine.step(input());
    bossEntity(engine).combat!.hp = 100;
    engine.step(input());
    expect(bossEntity(engine).ai?.bossPhase?.phase).toBe(2);
    expect(changes).toHaveLength(1);
  });

  it('uses P1 melee and P2 special-wave weights without spawning adds', () => {
    const engine = new GameEngine(bossLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const boss = configureBoss(engine);
    const initialCount = engine.state.entities.length;
    let state = updateAI(engine.state, 1 / 60);
    let actor = state.entities.find(entity => entity.id === boss.id)!;
    expect(actor.aiInput?.attack).toBe(true);
    expect(actor.aiInput?.special).toBe(false);

    boss.combat!.hp = 50;
    state = engine.state = updateAI(engine.state, 1 / 60);
    actor = state.entities.find(entity => entity.id === boss.id)!;
    expect(actor.ai?.bossPhase?.phase).toBe(2);
    expect(actor.aiInput?.special).toBe(true);
    expect(actor.aiInput?.attack).toBe(false);
    engine.step(input());
    expect(engine.state.entities).toHaveLength(initialCount);
  });

  it('honors custom thresholds and phase weights and validates configuration', () => {
    const engine = new GameEngine(bossLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const boss = configureBoss(engine, {
      phase2Threshold: 0.25,
      phase2Weights: { 'boss-melee': 200, 'boss-special-wave': 0 },
    });
    boss.combat!.hp = 24;
    expect(boss.ai?.bossPhase?.phase).toBe(1);
    boss.combat!.hp = 25;
    engine.step(input());
    const current = bossEntity(engine);
    expect(current.ai?.bossPhase).toEqual({ phase: 2, threshold: 0.25 });
    expect(current.aiInput?.attack).toBe(true);
    expect(current.aiInput?.special).toBe(false);
    expect(() => engine.configureBoss(boss.id, { phase2Threshold: 0 })).toThrow(/阈值/);
    expect(() => engine.configureBoss(boss.id, { phase2Threshold: 1.1 })).toThrow(/阈值/);
    expect(() => engine.configureBoss(boss.id, { phase1Weights: { attack: -1 } })).toThrow(/权重/);
  });

  it('restores and replays phase state deterministically with one transition hook', () => {
    const changes: BossPhase[] = [];
    const options: GameEventHooks = { onBossPhaseChange: (_entity, _previous, phase) => { changes.push(phase); } };
    const engine = new GameEngine(bossLevel(), 42, {}, options);
    configureBoss(engine);
    bossEntity(engine).combat!.hp = 50;
    engine.startReplayRecording();
    engine.step(input());
    engine.step(input());
    const replay = engine.stopRecording();
    const restoredChanges: BossPhase[] = [];
    const restored = new GameEngine(bossLevel(), 42, {}, {
      onBossPhaseChange: (_entity, _previous, phase) => { restoredChanges.push(phase); },
    });
    restored.replay(replay);
    expect(changes).toEqual([2]);
    expect(restoredChanges).toEqual([2]);
    expect(bossEntity(restored).ai?.bossPhase).toEqual({ phase: 2, threshold: 0.5 });
    expect(restored.computeChecksum()).toBe(payloadOf(replay).finalChecksum);
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
  });
});
