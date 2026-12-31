import { createPhysicsBody } from '../src/physics/index.js';
import { emptyInput, vec3, type Collider, type Entity3D, type GameState, type LevelConfig, type Vec3 } from '../src/types.js';
import { RpgProfile } from '../src/rpg.js';

export function makeLevel(overrides: Partial<LevelConfig> = {}): LevelConfig {
  return {
    id: 1,
    name: 'test',
    seed: 1,
    bounds: { min: vec3(0, 0, 0), max: vec3(8, 6, 8) },
    spawnPoints: [],
    colliders: [],
    navCellSize: 1,
    gravity: 20,
    timeLimit: 60,
    triggers: [],
    ambientColor: [0.2, 0.2, 0.2, 1],
    fogColor: [0.1, 0.1, 0.1, 1],
    fogNear: 1,
    fogFar: 100,
    ...overrides,
  };
}

export function makeBox(id: number, min: Vec3, max: Vec3, kind: Collider['kind'] = 'box'): Collider {
  return { id, kind, min: { ...min }, max: { ...max } };
}

export function makeEntity(id: number, overrides: Partial<Entity3D> = {}): Entity3D {
  const pos = overrides.pos ? { ...overrides.pos } : vec3(0.5, 0, 0.5);
  return {
    id,
    type: 'enemy',
    facing: 0,
    pitch: 0,
    visual: { color: [1, 1, 1, 1], emissive: [0, 0, 0, 1], scale: vec3(1, 1, 1), model: 'box', visible: true },
    animState: 'idle',
    animFrame: 0,
    anim: { currentClip: 'idle', frame: 0, timer: 0, playing: false, speed: 1, cycle: 0, eventSerial: 0, eventsFired: [], hitTargets: [] },
    meta: {},
    combat: { hp: 10, maxHp: 10, maxMp: 10, guard: 0, maxGuard: 10, mp: 0, cooldowns: {}, stunTimer: 0, invulnTimer: 0, guarding: false, comboCount: 0, attackBonus: 0, defense: 0, moveSpeedMultiplier: 1, statusEffects: [] },
    team: 1,
    friendlyFire: false,
    tags: [],
    active: true,
    hurtboxes: [],
    ...overrides,
    pos,
    physics: overrides.physics ?? createPhysicsBody({ pos: { ...pos } }),
  };
}

export function makeState(level: LevelConfig, entities: Entity3D[], playerId = 1): GameState {
  return {
    version: 'test',
    levelId: level.id,
    level,
    status: 'playing',
    time: 0,
    timeLimit: level.timeLimit,
    entities,
    playerId,
    camera: { position: vec3(0, 5, 0), target: vec3(0, 0, 0), yaw: 0, pitch: 0, distance: 5, fov: 1, near: 0.1, far: 100 },
    rngSeed: 1,
    rngState: 1,
    nextEntityId: entities.length + 1,
    accumulator: 0,
    frame: 0,
    timeScale: 1,
    flags: {},
    stats: { deaths: 0, kills: 0, damageDealt: 0, damageTaken: 0, itemsCollected: 0 },
    rpg: RpgProfile.create().state,
    triggerStates: {},
    hitPause: null,
    screenShakes: [],
  };
}

export function playerInput() {
  return { ...emptyInput(), move: { x: 0.25, y: -0.5 }, attack: true };
}
