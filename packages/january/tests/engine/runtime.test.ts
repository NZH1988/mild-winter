import { describe, expect, it, vi } from 'vitest';
import { emptyInput, vec3, type AnimationClip } from '../../src/types.js';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { addStatus, createCombatState } from '../../src/combat/index.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';
import { attack, chase, createBlackboard, idle } from '../../src/ai/index.js';
import { cameraOrbit } from '../../src/math3d.js';

const attackClip: AnimationClip = {
  name: 'attack', frames: 5, fps: 12, loop: false, events: [], cancelInto: ['dash', 'hurt'],
  hitboxes: [{ id: 'slash', offset: vec3(0, 0, 1), size: vec3(1.2, 1.5, 1.6), damage: 30, knockback: vec3(3, 1, 3), hitPause: 2, hitStun: 8, guardStun: 10, flags: [], start: 1, end: 2 }],
};

function setup() {
  const engine = new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed, clips: { ...DEFAULT_CLIPS, attack: attackClip }, aiBehaviors: [chase, attack, idle], winWhenEnemiesDefeated: false });
  const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
  delete enemy.ai;
  enemy.combat = createCombatState({ hp: 60, maxHp: 60 });
  return engine;
}

describe('January fixed-step runtime', () => {
  it('moves in camera-relative XZ and jumps with landing recovery', () => {
    const engine = setup();
    const move = { ...emptyInput(), move: { x: 1, y: 1 } };
    engine.queueInput(move);
    for (let i = 0; i < 30; i++) engine.step(move);
    let player = engine.player!;
    expect(player.pos.x).toBeLessThan(-1);
    expect(player.pos.z).toBeGreaterThan(1);
    expect(player.physics!.grounded).toBe(true);
    engine.queueInput({ ...emptyInput(), jump: true });
    engine.step();
    player = engine.player!;
    expect(player.physics!.vel.y).toBeGreaterThan(8);
    let peak = player.pos.y;
    for (let i = 0; i < 120; i++) { engine.step(); peak = Math.max(peak, engine.player!.pos.y); }
    player = engine.player!;
    expect(peak).toBeGreaterThan(1.4);
    expect(player.physics!.grounded).toBe(true);
    expect(['idle', 'walk', 'run']).toContain(player.anim.currentClip);
  });

  it('updates the deterministic orbit camera after a direct simulation step', () => {
    const engine = setup();
    engine.step({ ...emptyInput(), look: { x: 120, y: 40 } });
    expect(engine.state.camera.yaw).toBeCloseTo(-0.3, 6);
    expect(engine.state.camera.pitch).toBeCloseTo(0.53, 6);
    expect(engine.state.camera.position).toEqual(cameraOrbit(engine.state.camera));
  });

  it('uses level gravity for airborne integration', () => {
    const level = createArenaLevel({ gravity: 9, colliders: [], spawnPoints: [{ id: 'player', pos: vec3(0, 5, 0), type: 'player' }] });
    const engine = new GameEngine(level, { seed: level.seed });
    engine.step();
    expect(engine.config.gravity).toBe(9);
    expect(engine.player!.physics!.vel.y).toBeCloseTo(-9 / 60, 6);
  });

  it('selects the requested player spawn and creates only that player', () => {
    const level = createArenaLevel({ spawnPoints: [
      { id: 'left', pos: vec3(0, 0.01, 0), type: 'player' },
      { id: 'right', pos: vec3(4, 0.01, 0), type: 'player' },
    ] });
    const engine = new GameEngine(level, { seed: level.seed, playerSpawnId: 'right' });
    expect(engine.state.entities.filter(entity => entity.type === 'player')).toHaveLength(1);
    expect(engine.player!.pos).toEqual(vec3(4, 0.01, 0));
    expect(engine.player!.meta.spawnPointId).toBe('right');
  });

  it('gives default arena enemies an active AI blackboard', () => {
    const engine = new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    expect(enemy.ai).toBeDefined();
    const startZ = enemy.pos.z;
    for (let i = 0; i < 30; i++) engine.step();
    expect(engine.state.entities.find(entity => entity.type === 'enemy')!.pos.z).toBeLessThan(startZ);
  });

  it('hits through a one-frame attack window crossed in a single step', () => {
    const clip: AnimationClip = { name: 'attack', frames: 2, fps: 60, loop: false, events: [], cancelInto: [], hitboxes: [{ ...attackClip.hitboxes![0]!, start: 1, end: 1 }] };
    const engine = new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed, clips: { ...DEFAULT_CLIPS, attack: clip }, aiBehaviors: [], winWhenEnemiesDefeated: false });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.physics!.pos = { ...enemy.pos };
    engine.step({ ...emptyInput(), attack: true });
    expect(enemy.combat!.hp).toBe(30);
  });

  it('resolves an event-only hitbox crossed in a single step', () => {
    const box = attackClip.hitboxes![0]!;
    const clip: AnimationClip = { name: 'attack', frames: 2, fps: 60, loop: false, events: [{ frame: 1, type: 'hitbox', data: { hitbox: { ...box, start: 1, end: 1 } } }], cancelInto: [] };
    const engine = new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed, clips: { ...DEFAULT_CLIPS, attack: clip }, aiBehaviors: [], winWhenEnemiesDefeated: false });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.physics!.pos = { ...enemy.pos };
    engine.step({ ...emptyInput(), attack: true });
    expect(enemy.combat!.hp).toBe(30);
  });

  it('retains an injected attack edge through hit pause', () => {
    const engine = setup();
    engine.state.hitPause = { timer: 3, totalFrames: 3, intensity: 3, attackerId: 1, defenderId: 2 };
    engine.queueInput({ ...emptyInput(), attack: true });
    expect(engine.step()).toBe(false);
    expect(engine.step()).toBe(false);
    expect(engine.step()).toBe(false);
    expect(engine.step()).toBe(true);
    expect(engine.player!.anim.currentClip).toBe('attack');
  });

  it('blocks status-stunned control without forcing hit-stun animation', () => {
    const engine = setup();
    const player = engine.player!;
    addStatus(player, { type: 'stun', stacks: 1, duration: 30, tickRate: 60, sourceId: 2 });
    const start = { ...player.pos };
    engine.step({ ...emptyInput(), move: { x: 1, y: 0 }, attack: true });
    expect(player.pos.x).toBeCloseTo(start.x);
    expect(player.anim.currentClip).not.toBe('attack');
    expect(player.anim.currentClip).not.toBe('hurt');
  });

  it('updates enemy AI each tick so it chases and attacks', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.ai = createBlackboard(enemy, engine.state);
    enemy.pos = vec3(0, 0.01, 4);
    enemy.physics!.pos = { ...enemy.pos };
    for (let i = 0; i < 150; i++) engine.step();
    const movedEnemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    expect(movedEnemy.pos.z).toBeLessThan(3);
    expect(engine.player!.combat!.hp).toBeLessThan(100);
  });

  it('applies guard while held and releases it', () => {
    const engine = setup();
    engine.step({ ...emptyInput(), guard: true });
    expect(engine.player!.combat!.guarding).toBe(true);
    engine.step(emptyInput());
    expect(engine.player!.combat!.guarding).toBe(false);
  });

  it('enforces dash cooldown', () => {
    const engine = setup();
    engine.step({ ...emptyInput(), dash: true });
    expect(engine.player!.combat!.cooldowns.dash).toBeGreaterThan(0);
    const cooldown = engine.player!.combat!.cooldowns.dash!;
    engine.step({ ...emptyInput(), dash: true });
    expect(engine.player!.combat!.cooldowns.dash).toBeLessThan(cooldown);
  });

  it('consumes MP, fires a skill projectile and damages an enemy', () => {
    const engine = setup();
    const player = engine.player!;
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(0, 0.01, 4);
    enemy.physics!.pos = { ...enemy.pos };
    const mp = player.combat!.mp;
    engine.step({ ...emptyInput(), special: true });
    expect(player.combat!.mp).toBe(mp - 20);
    expect(player.combat!.cooldowns.special).toBe(59);
    expect(engine.state.entities.some(entity => entity.type === 'projectile')).toBe(true);
    for (let i = 0; i < 30 && enemy.combat!.hp === 60; i++) engine.step();
    expect(enemy.combat!.hp).toBeLessThan(60);
  });

  it('kills an enemy with a melee attack and calls death exactly once', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.combat!.hp = 20;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.physics!.pos = { ...enemy.pos };
    const onDeath = vi.fn();
    engine.hooks.onDeath = onDeath;
    engine.step({ ...emptyInput(), attack: true });
    for (let i = 0; i < 12; i++) engine.step();
    expect(enemy.combat!.hp).toBe(0);
    expect(onDeath).toHaveBeenCalledTimes(1);
    expect(engine.state.entities.some(entity => entity.id === enemy.id)).toBe(false);
  });

  it('keeps a knocked-back enemy grounded without penetration drift', () => {
    const engine = setup();
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.physics!.pos = { ...enemy.pos };
    engine.step({ ...emptyInput(), attack: true });
    for (let i = 0; i < 90; i++) engine.step();
    expect(enemy.combat!.hp).toBeLessThan(60);
    expect(enemy.physics!.pos.y).toBeCloseTo(0, 6);
    expect(enemy.physics!.grounded).toBe(true);
  });

  it('resets a terminal accumulator instead of spiraling', () => {
    const engine = setup();
    engine.advance(10);
    expect(engine.state.accumulator).toBe(0);
    expect(engine.state.frame).toBe(engine.config.maxSubSteps);
  });
});

describe('level triggers and outcomes', () => {
  it('fires a once trigger and spawns its enemy', () => {
    const level = createArenaLevel({
      spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
      triggers: [{ id: 'reinforce', bounds: { min: vec3(-2, 0, -2), max: vec3(2, 3, 2) }, type: 'once', condition: { type: 'press', button: 'attack' }, actions: [{ type: 'set-flag', flag: 'reinforced', value: true }, { type: 'spawn', spawnPointId: 'enemy' }], cooldown: 0 }],
    });
    level.spawnPoints.push({ id: 'enemy', pos: vec3(4, 0.01, 4), type: 'enemy', enemyId: 'grunt', conditions: [{ type: 'flag', flag: 'reinforced', value: true }] });
    const engine = new GameEngine(level, { seed: level.seed, winWhenEnemiesDefeated: false });
    engine.step({ ...emptyInput(), attack: true });
    engine.step({ ...emptyInput(), attack: true });
    expect(engine.state.flags.reinforced).toBe(true);
    expect(engine.state.entities.filter(entity => entity.type === 'enemy')).toHaveLength(1);
  });

  it('wins when the last enemy is defeated', () => {
    const engine = new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed, clips: { ...DEFAULT_CLIPS, attack: attackClip } });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    delete enemy.ai;
    enemy.combat!.hp = 1;
    enemy.pos = vec3(0, 0.01, 1.2);
    enemy.physics!.pos = { ...enemy.pos };
    const complete = vi.fn();
    engine.hooks.onLevelComplete = complete;
    engine.step({ ...emptyInput(), attack: true });
    for (let i = 0; i < 12; i++) engine.step();
    expect(engine.state.status).toBe('won');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('removes a fallen enemy and completes the level in the same step', () => {
    const level = createArenaLevel({ colliders: [], spawnPoints: [
      { id: 'player', pos: vec3(0, 0, 0), type: 'player' },
      { id: 'enemy', pos: vec3(0, -20, 4), type: 'enemy', enemyId: 'grunt' },
    ] });
    const engine = new GameEngine(level, { seed: level.seed, aiBehaviors: [] });
    const complete = vi.fn();
    engine.hooks.onLevelComplete = complete;
    engine.step();
    expect(engine.state.entities.some(entity => entity.type === 'enemy')).toBe(false);
    expect(engine.state.status).toBe('won');
    expect(engine.state.stats.kills).toBe(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('loses on fall and stops simulation', () => {
    const level = createArenaLevel({ spawnPoints: [{ id: 'player', pos: vec3(0, -20, 0), type: 'player' }], colliders: [] });
    const engine = new GameEngine(level, { seed: level.seed });
    engine.step();
    expect(engine.state.status).toBe('lost:fall');
    const frame = engine.state.frame;
    expect(engine.step()).toBe(false);
    expect(engine.state.frame).toBe(frame);
  });

  it('暂停冻结模拟与渲染帧，stepOnce 只推进一个固定步', () => {
    const engine = setup();
    const render = JSON.stringify(engine.createRenderFrame());
    const snapshot = engine.getSnapshot();
    engine.setPaused(true);
    expect(engine.isPaused).toBe(true);
    expect(engine.getSnapshot()).toEqual(snapshot);
    expect(engine.advance(1)).toBe(0);
    expect(JSON.stringify(engine.createRenderFrame())).toBe(render);
    expect(engine.stepOnce()).toBe(true);
    expect(engine.state.frame).toBe(1);
    expect(engine.state.time).toBeCloseTo(1 / 60);
    expect(engine.stepOnce()).toBe(true);
    expect(engine.state.frame).toBe(2);
    engine.setPaused(false);
    expect(engine.stepOnce()).toBe(false);
    expect(engine.advance(1 / 60)).toBe(1);
    expect(engine.state.frame).toBe(3);
  });
});
