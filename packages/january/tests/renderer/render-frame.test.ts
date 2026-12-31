import { describe, expect, it } from 'vitest';
import { buildRenderFrame, createRenderFrame } from '../../src/renderer/index.js';
import { RpgProfile } from '../../src/rpg.js';
import type { Entity3D, GameState } from '../../src/types.js';

function makeEntity(id: number, overrides: Partial<Entity3D> = {}): Entity3D {
  return {
    id,
    type: 'player',
    pos: { x: id, y: 1, z: -id },
    facing: 0.4,
    pitch: -0.2,
    visual: {
      color: [0.2, 0.5, 0.8, 1],
      emissive: [0.01, 0.02, 0.03, 0],
      scale: { x: 1, y: 2, z: 3 },
      model: 'box',
      visible: true,
    },
    animState: 'idle',
    animFrame: 3,
    anim: {
      currentClip: 'idle',
      frame: 3,
      timer: 0.05,
      playing: true,
      speed: 1,
      cycle: 0,
      eventSerial: 0,
      eventsFired: [],
      hitTargets: [],
    },
    meta: {},
    hurtboxes: [],
    team: 0,
    friendlyFire: false,
    tags: [],
    active: true,
    ...overrides,
  };
}

function makeState(): GameState {
  return {
    version: 'test',
    levelId: 7,
    level: {
      id: 7,
      name: 'Renderer fixture',
      seed: 11,
      bounds: { min: { x: -20, y: -5, z: -20 }, max: { x: 20, y: 20, z: 20 } },
      spawnPoints: [],
      colliders: [{
        id: 9,
        kind: 'platform',
        min: { x: -4, y: -1, z: -3 },
        max: { x: 4, y: 0, z: 3 },
        tag: 'ground',
        oneway: true,
      }],
      navCellSize: 1,
      gravity: -20,
      timeLimit: 60,
      triggers: [],
      ambientColor: [0.2, 0.25, 0.35, 1],
      fogColor: [0.05, 0.07, 0.1, 0.25],
      fogNear: 8,
      fogFar: 80,
    },
    status: 'playing',
    time: 1.25,
    timeLimit: 60,
    entities: [makeEntity(1)],
    playerId: 1,
    camera: {
      position: { x: 5, y: 4, z: 6 },
      target: { x: 0, y: 1, z: 0 },
      yaw: 0.7,
      pitch: 0.35,
      distance: 8,
      fov: Math.PI / 3,
      near: 0.1,
      far: 100,
    },
    rngSeed: 11,
    rngState: 11,
    nextEntityId: 2,
    accumulator: 0,
    frame: 42,
    timeScale: 1,
    flags: {},
    stats: { deaths: 0, kills: 0, damageDealt: 0, damageTaken: 0, itemsCollected: 0 },
    rpg: RpgProfile.create().state,
    triggerStates: {},
    hitPause: null,
    screenShakes: [],
  };
}

describe('buildRenderFrame', () => {
  it('filters inactive entities while preserving visual and combat metadata', () => {
    const state = makeState();
    const visible = makeEntity(1, {
      visual: {
        color: [0.9, 0.1, 0.2, 0.75],
        emissive: [0.3, 0.2, 0.1, 0],
        scale: { x: 2, y: 3, z: 4 },
        model: 'sphere',
        visible: true,
      },
      animState: 'attack',
      animFrame: 12,
      combat: {
        hp: 37,
        maxHp: 50,
        guard: 4,
        maxGuard: 10,
        mp: 3,
        maxMp: 8,
        cooldowns: {},
        stunTimer: 0,
        invulnTimer: 0,
        guarding: false,
        comboCount: 2,
        attackBonus: 0,
        defense: 0,
        moveSpeedMultiplier: 1,
        statusEffects: [],
      },
    });
    const hidden = makeEntity(2, {
      visual: {
        color: [0.1, 0.8, 0.2, 1],
        emissive: [0, 0, 0, 0],
        scale: { x: 1, y: 1, z: 1 },
        model: 'cylinder',
        visible: false,
      },
    });
    state.entities = [visible, hidden, makeEntity(3, { active: false })];

    const frame = buildRenderFrame(state);

    expect(frame.entities.map((entity) => entity.id)).toEqual([1, 2]);
    expect(frame.entities[0]).toEqual({
      id: 1,
      type: 'player',
      pos: { x: 1, y: 1, z: -1 },
      yaw: 0.4,
      pitch: -0.2,
      scale: { x: 2, y: 3, z: 4 },
      color: [0.9, 0.1, 0.2, 0.75],
      emissive: [0.3, 0.2, 0.1, 0],
      model: 'sphere',
      visible: true,
      animation: 'attack',
      frame: 12,
      hp: 37,
      maxHp: 50,
    });
    expect(frame.entities[1]!.model).toBe('cylinder');
    expect(frame.entities[1]!.visible).toBe(false);
    expect(frame.entities[1]).not.toHaveProperty('hp');
    expect(frame.events).toEqual([]);
  });

  it('creates a detached serializable snapshot without mutating simulation state', () => {
    const state = makeState();
    const entity = state.entities[0]!;
    const collider = state.level.colliders[0]!;
    const stateBeforeBuild = JSON.stringify(state);

    const frame = buildRenderFrame(state);

    expect(JSON.stringify(state)).toBe(stateBeforeBuild);
    expect(frame.frame).toBe(42);
    expect(frame.time).toBe(1.25);
    expect(frame.status).toBe('playing');
    expect(frame.camera).toEqual(state.camera);
    expect(frame.camera).not.toBe(state.camera);
    expect(frame.camera.position).not.toBe(state.camera.position);
    expect(frame.camera.target).not.toBe(state.camera.target);
    expect(frame.entities[0]!.pos).not.toBe(entity.pos);
    expect(frame.entities[0]!.scale).not.toBe(entity.visual.scale);
    expect(frame.entities[0]!.color).not.toBe(entity.visual.color);
    expect(frame.entities[0]!.emissive).not.toBe(entity.visual.emissive);
    expect(frame.colliders[0]!.min).not.toBe(collider.min);
    expect(frame.colliders[0]!.max).not.toBe(collider.max);
    expect(frame.colliders[0]).toEqual(collider);
    expect(frame.ambientColor).not.toBe(state.level.ambientColor);
    expect(frame.fogColor).not.toBe(state.level.fogColor);
    expect(JSON.parse(JSON.stringify(frame))).toEqual(frame);

    entity.pos.x = 99;
    entity.visual.scale.y = 99;
    entity.visual.color[0] = 99;
    entity.visual.emissive[1] = 99;
    state.camera.position.x = 99;
    state.camera.target.z = 99;
    collider.min.x = -99;
    state.level.ambientColor[0] = 99;
    state.level.fogColor[2] = 99;

    expect(frame.entities[0]!.pos).toEqual({ x: 1, y: 1, z: -1 });
    expect(frame.entities[0]!.scale).toEqual({ x: 1, y: 2, z: 3 });
    expect(frame.entities[0]!.color).toEqual([0.2, 0.5, 0.8, 1]);
    expect(frame.entities[0]!.emissive).toEqual([0.01, 0.02, 0.03, 0]);
    expect(frame.camera.position).toEqual({ x: 5, y: 4, z: 6 });
    expect(frame.camera.target).toEqual({ x: 0, y: 1, z: 0 });
    expect(frame.colliders[0]!.min).toEqual({ x: -4, y: -1, z: -3 });
    expect(frame.ambientColor).toEqual([0.2, 0.25, 0.35, 1]);
    expect(frame.fogColor).toEqual([0.05, 0.07, 0.1, 0.25]);

    const statePositionX = entity.pos.x;
    const stateColorRed = entity.visual.color[0];
    frame.entities[0]!.pos.x = -99;
    frame.entities[0]!.color[0] = -99;
    frame.camera.position.y = -99;
    frame.colliders[0]!.max.y = -99;
    frame.fogColor[0] = -99;

    expect(entity.pos.x).toBe(statePositionX);
    expect(entity.visual.color[0]).toBe(stateColorRed);
    expect(state.camera.position.y).toBe(4);
    expect(collider.max.y).toBe(0);
    expect(state.level.fogColor[0]).toBe(0.05);
  });

  it('exports createRenderFrame as an alias', () => {
    expect(createRenderFrame).toBe(buildRenderFrame);
  });
});
