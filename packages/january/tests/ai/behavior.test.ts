import { describe, expect, it } from 'vitest';
import { attack, chase, flee, idle, patrol, createBlackboard, updateAI } from '../../src/ai/index.js';
import { movementToWorld } from '../../src/math3d.js';
import { vec3, type AIBehavior } from '../../src/types.js';
import { makeBox, makeEntity, makeLevel, makeState, playerInput } from '../helpers.js';

const standardBehaviors = [patrol, chase, attack, flee, idle];

describe('January AI targeting and selection', () => {
  it('selects the nearest active opposing team within aggroRange', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const near = makeEntity(11, { pos: vec3(2.5, 0, 0.5), team: 2 });
    const far = makeEntity(10, { pos: vec3(5.5, 0, 0.5), team: 2 });
    const ally = makeEntity(12, { pos: vec3(0.8, 0, 0.5), team: 1 });
    enemy.ai = createBlackboard(enemy, makeState(makeLevel(), []));
    const state = makeState(makeLevel(), [far, ally, enemy, near]);
    updateAI(enemy, state, standardBehaviors, 1 / 60);
    expect(enemy.ai?.targetId).toBe(near.id);
  });

  it('uses entity id to break equal-distance target ties regardless of array order', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const highId = makeEntity(9, { pos: vec3(2.5, 0, 0.5), team: 2 });
    const lowId = makeEntity(4, { pos: vec3(2.5, 0, 0.5), team: 2 });
    const first = makeState(makeLevel(), [enemy, highId, lowId]);
    const second = makeState(makeLevel(), [enemy, lowId, highId]);
    updateAI(enemy, first, standardBehaviors, 1 / 60);
    expect(enemy.ai?.targetId).toBe(lowId.id);
    enemy.ai = createBlackboard(enemy, second);
    updateAI(enemy, second, standardBehaviors, 1 / 60);
    expect(enemy.ai?.targetId).toBe(lowId.id);
  });

  it('does not acquire targets beyond aggroRange', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const target = makeEntity(2, { pos: vec3(5.5, 0, 0.5), team: 2 });
    enemy.ai = { ...createBlackboard(enemy, makeState(makeLevel(), [])), aggroRange: 2 };
    const state = makeState(makeLevel(), [enemy, target]);
    updateAI(enemy, state, standardBehaviors, 1 / 60);
    expect(enemy.ai?.targetId).toBeUndefined();
  });

  it('chooses highest weight and then stable name ties', () => {
    const enemy = makeEntity(1);
    const state = makeState(makeLevel(), [enemy]);
    const makeBehavior = (name: string, weight: number, marker: number): AIBehavior => ({
      name,
      weight,
      condition: () => true,
      execute: (_entity, game) => ({ move: { x: marker, y: 0 }, look: { x: marker, y: 0 }, jump: false, attack: false, special: false, dash: false, guard: false, reload: false, timestamp: game.time }),
    });
    const alpha = makeBehavior('alpha', 5, 1);
    const zeta = makeBehavior('zeta', 5, 2);
    expect(updateAI(enemy, state, [zeta, alpha], 0).look.x).toBe(1);
    expect(updateAI(enemy, state, [alpha, zeta], 0).look.x).toBe(1);
    expect(updateAI(enemy, state, [zeta, { ...alpha, weight: 6 }], 0).look.x).toBe(1);
  });

  it('exports the required built-in names and isolated blackboards', () => {
    expect([patrol.name, chase.name, attack.name, flee.name, idle.name]).toEqual(['patrol', 'chase', 'attack', 'flee', 'idle']);
    const enemy = makeEntity(1);
    const state = makeState(makeLevel(), [enemy]);
    const a = createBlackboard(enemy, state);
    const b = createBlackboard(enemy, state);
    a.home.x = 99;
    a.patrolPoints.push(vec3(1, 0, 1));
    expect(b.home.x).toBe(0.5);
    expect(b.patrolPoints).toEqual([]);
  });
});

describe('January AI navigation', () => {
  it('does not chase through a full wall when LOS is blocked', () => {
    const level = makeLevel({ colliders: [makeBox(10, vec3(0, -1, 0), vec3(8, 0, 8)), makeBox(1, vec3(2, 0, 0), vec3(3, 3, 8))] });
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const target = makeEntity(2, { pos: vec3(4.5, 0, 0.5), team: 2 });
    const state = makeState(level, [enemy, target]);
    enemy.ai = { ...createBlackboard(enemy, state), targetId: target.id, lastSeenTarget: { ...target.pos } };
    const input = updateAI(enemy, state, [chase, attack, idle], 1 / 60);
    expect(input.move).toEqual({ x: 0, y: 0 });
  });

  it('routes chase input around a partial obstacle', () => {
    const level = makeLevel({ colliders: [makeBox(10, vec3(0, -1, 0), vec3(8, 0, 8)), makeBox(1, vec3(2, 0, 0), vec3(3, 3, 1))] });
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const target = makeEntity(2, { pos: vec3(4.5, 0, 0.5), team: 2 });
    const state = makeState(level, [enemy, target]);
    enemy.ai = { ...createBlackboard(enemy, state), targetId: target.id, lastSeenTarget: { ...target.pos } };
    const positions = [{ ...enemy.pos }];
    let attacked = false;
    for (let tick = 0; tick < 240; tick++) {
      state.time += 1 / 60;
      const input = updateAI(enemy, state, [chase, attack, idle], 1 / 60);
      const world = movementToWorld(input.move, enemy.facing);
      enemy.pos = vec3(enemy.pos.x + world.x * 2 / 60, 0, enemy.pos.z + world.z * 2 / 60);
      positions.push({ ...enemy.pos });
      if (input.attack) {
        attacked = true;
        break;
      }
      if (Math.hypot(enemy.pos.x - target.pos.x, enemy.pos.z - target.pos.z) < 0.2) break;
    }
    expect(positions.some(point => point.x > 2.2 && point.x < 3 && point.z > 1.2)).toBe(true);
    expect(positions.every(point => !(point.x > 2 && point.x < 3 && point.z >= 0 && point.z <= 1))).toBe(true);
    expect(attacked).toBe(true);
  });

  it('converts world chase direction into entity-local right/forward input', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), facing: Math.PI / 2, team: 1 });
    const target = makeEntity(2, { pos: vec3(2.5, 0, 0.5), team: 2 });
    const state = makeState(makeLevel(), [enemy, target]);
    const input = updateAI(enemy, state, [chase, attack, idle], 1 / 60);
    expect(input.move.x).toBeCloseTo(0);
    expect(input.move.y).toBeCloseTo(1);
  });
});

describe('January AI combat and movement behaviors', () => {
  it('emits attack only on a one-tick edge and respects its cooldown', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5), team: 1 });
    const target = makeEntity(2, { pos: vec3(1.5, 0, 0.5), team: 2 });
    const state = makeState(makeLevel(), [enemy, target]);
    expect(updateAI(enemy, state, [chase, attack, idle], 1 / 60).attack).toBe(true);
    expect(enemy.ai?.timers.attack).toBeCloseTo(0.8);
    expect(updateAI(enemy, state, [chase, attack, idle], 1 / 60).attack).toBe(false);
    let edges = 0;
    for (let tick = 0; tick < 60; tick++) {
      if (updateAI(enemy, state, [chase, attack, idle], 1 / 60).attack) edges++;
    }
    expect(edges).toBe(1);
  });

  it('cycles patrol points and advances on arrival', () => {
    const enemy = makeEntity(1, { pos: vec3(0.5, 0, 0.5) });
    const state = makeState(makeLevel(), [enemy]);
    const first = vec3(0.5, 0, 2.5);
    const second = vec3(2.5, 0, 2.5);
    enemy.ai = { ...createBlackboard(enemy, state), patrolPoints: [first, second] };
    expect(updateAI(enemy, state, [patrol, idle], 1 / 60).move.y).toBeCloseTo(1);
    enemy.pos = { ...first };
    expect(updateAI(enemy, state, [patrol, idle], 1 / 60).move).toEqual({ x: 0, y: 0 });
    expect(enemy.ai?.patrolIndex).toBe(1);
    expect(updateAI(enemy, state, [patrol, idle], 1 / 60).move.x).toBeCloseTo(-1);
    enemy.pos = { ...second };
    updateAI(enemy, state, [patrol, idle], 1 / 60);
    expect(enemy.ai?.patrolIndex).toBe(0);
  });

  it('flees at low HP away from the nearest opponent', () => {
    const enemy = makeEntity(1, { pos: vec3(2.5, 0, 0.5), team: 1 });
    enemy.combat!.hp = 2;
    const target = makeEntity(2, { pos: vec3(4.5, 0, 0.5), team: 2 });
    const state = makeState(makeLevel(), [enemy, target]);
    expect(updateAI(enemy, state, standardBehaviors, 1 / 60).move.x).toBeCloseTo(1);
    enemy.combat!.hp = 8;
    expect(updateAI(enemy, state, standardBehaviors, 1 / 60).move.x).toBeCloseTo(-1);
  });

  it('updates timers each tick without mutating player input', () => {
    const enemy = makeEntity(1, { team: 1 });
    const player = makeEntity(2, { type: 'player', team: 0 });
    const playerFrame = playerInput();
    player.aiInput = playerFrame;
    player.physics!.moveInput = vec3(0.25, 0, -0.5);
    enemy.ai = { ...createBlackboard(enemy, makeState(makeLevel(), [])), timers: { custom: 1 } };
    const state = makeState(makeLevel(), [enemy, player], player.id);
    updateAI(enemy, state, [idle], 0.25);
    expect(enemy.ai?.timers.custom).toBe(0.75);
    expect(player.aiInput).toBe(playerFrame);
    expect(player.aiInput?.move).toEqual({ x: 0.25, y: -0.5 });
    expect(player.physics?.moveInput).toEqual({ x: 0.25, y: 0, z: -0.5 });
  });
});
