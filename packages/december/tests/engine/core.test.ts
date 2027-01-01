import { describe, expect, it } from 'vitest';
import { GameEngine, createCombatState, createPhysicsBody } from '../../src/engine/core';
import { InputManager } from '../../src/input';
import { PHYSICS_DT, vec3, worldToScreen, type AnimationClip, type MinimalKeyboardEvent, type MinimalWindow } from '../../src/types';

/** 假 window：引擎只当事件目标用；测试还要能派发，所以并一个 dispatchEvent。 */
type FakeWindow = MinimalWindow & { dispatchEvent(event: unknown): void };
import { hitbox, input, testLevel } from '../fixtures';

function comboClip(name: string, damage: number, frame: number, nextClip?: string, comboWindowStart?: number): AnimationClip {
  return {
    name, frames: 4, fps: 60, loop: false,
    events: [{ frame, type: 'hitbox', data: { ...hitbox({ id: `${name}-hit`, damage, hitPause: 0, hitStun: 0 }) } }],
    cancelInto: ['dash', 'hurt', 'death'],
    ...(nextClip ? { nextClip } : {}),
    ...(comboWindowStart !== undefined ? { comboWindowStart } : {}),
  };
}

describe('December 固定步核心', () => {
  it('初始相机直接对准玩家投影', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const player = engine.state.entities[0]!;
    expect(engine.state.camera).toEqual(worldToScreen(player.pos));
    expect(engine.state.cameraTarget).toEqual(engine.state.camera);
  });

  it('两个引擎的实体 ID 与状态互不污染', () => {
    const a = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const b = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const first = a.spawnEntity({ type: 'prop' });
    const second = b.spawnEntity({ type: 'prop' });
    expect(first.id).toBe(second.id);
    expect(a.state.entities).toHaveLength(2);
    expect(b.state.entities).toHaveLength(2);
    expect(a.state.level).not.toBe(b.state.level);
  });

  it('高 delta 被拆成固定步，输入边沿只消费一次', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.injectInput(input({ jump: true }));
    engine.update(PHYSICS_DT * 3);
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT * 3);
    const player = engine.state.entities[0]!;
    expect(player.physics!.prevPos.z).toBeGreaterThanOrEqual(32);
    expect(player.physics!.jumpPressed).toBe(false);
    expect(engine.state.accumulator).toBeCloseTo(0);
  });

  it('不足一个固定步时保留输入边沿，直到下一步消费', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input());
    engine.injectInput(input({ jump: true }));
    engine.update(PHYSICS_DT / 2);
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT);
    engine.update(PHYSICS_DT / 2);
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT * 2);
    expect(engine.state.entities[0]!.physics!.vel.z).toBeGreaterThan(300);
  });

  it('键盘边沿跨击中停顿的多个渲染帧仍只消费一次', () => {
    const target = new EventTarget() as unknown as FakeWindow;
    const manager = new InputManager({ target });
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.setInputManager(manager);
    engine.state.hitPause = { timer: 2, totalFrames: 2, intensity: 0, attackerId: 1, defenderId: 2 };
    target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyJ' }) as unknown as MinimalKeyboardEvent);
    target.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyJ' }) as unknown as MinimalKeyboardEvent);
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    expect(engine.state.hitPause).toBeNull();
    expect(engine.state.entities[0]!.anim.currentClip).toBe('idle');
    engine.update(PHYSICS_DT);
    expect(engine.state.entities[0]!.anim.currentClip).toBe('attack');
    engine.update(PHYSICS_DT);
    expect(engine.state.entities[0]!.anim.currentClip).toBe('attack');
    manager.detach();
  });

  it('地面移动与跳跃遵循加速度和重力', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    for (let i = 0; i < 10; i++) engine.step(input({ move: { x: 1, y: 0 } }));
    expect(engine.state.entities[0]!.pos.x).toBeGreaterThan(64);
    expect(engine.state.entities[0]!.physics!.grounded).toBe(true);
    engine.step(input({ jump: true }));
    expect(engine.state.entities[0]!.pos.z).toBeGreaterThan(32);
    expect(engine.state.entities[0]!.anim.currentClip).toBe('jump');
  });

  it('零质量覆盖体保持静止并推开动态实体', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const player = engine.state.entities[0]!;
    player.pos = vec3(95, 64, 32);
    player.physics!.pos = { ...player.pos };
    player.physics!.prevPos = { ...player.pos };
    const cover = engine.spawnEntity({
      type: 'prop',
      pos: vec3(128, 64, 32),
      physics: createPhysicsBody({
        pos: vec3(128, 64, 32),
        invMass: 0,
        grounded: true,
        aabb: { min: vec3(-17, -17, 0), max: vec3(17, 17, 52) },
        collisionFilter: { category: 0x0008, mask: 0xFFFF, group: 0 },
      }),
    });
    for (let frame = 0; frame < 30; frame++) engine.step(input({ move: { x: 1, y: 0 } }));
    expect(cover.pos).toEqual(vec3(128, 64, 32));
    expect(cover.physics!.vel).toEqual(vec3());
    expect(player.pos.x).toBeLessThanOrEqual(99.000001);
  });

  it('持续格挡锁住移动与动作、消耗护槽，松开后恢复', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input());
    const player = engine.state.entities[0]!;
    const start = { ...player.pos };
    player.combat!.guard = 10;

    engine.step(input({ guard: true, move: { x: 1, y: 0 }, jump: true, attack: true, dash: true }));
    const guarding = engine.state.entities[0]!;
    expect(guarding.combat).toMatchObject({ guarding: true, guard: 9.75 });
    expect(guarding.facing8).toBe(2);
    expect(guarding.pos.x).toBeCloseTo(start.x);
    expect(guarding.pos.y).toBeCloseTo(start.y);
    expect(guarding.physics?.vel.x).toBe(0);
    expect(guarding.physics?.vel.y).toBe(0);
    expect(guarding.anim.currentClip).toBe('idle');
    expect(guarding.combat?.cooldowns.dash).toBeUndefined();

    engine.step(input({ move: { x: 1, y: 0 } }));
    const released = engine.state.entities[0]!;
    expect(released.combat).toMatchObject({ guarding: false, guard: 10.25 });
    expect(released.pos.x).toBeGreaterThan(start.x);
  });

  it('空中不能格挡，格挡硬直与空护槽也不能举盾', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input());
    engine.step(input({ jump: true }));
    engine.step(input({ guard: true }));
    expect(engine.state.entities[0]!.physics!.grounded).toBe(false);
    expect(engine.state.entities[0]!.combat!.guarding).toBe(false);

    const stunned = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    stunned.step(input());
    stunned.state.entities[0]!.combat!.guardStunTimer = 2;
    stunned.step(input({ guard: true, attack: true }));
    expect(stunned.state.entities[0]!.combat).toMatchObject({ guarding: false, guardStunTimer: 1 });
    expect(stunned.state.entities[0]!.anim.currentClip).toBe('idle');
    stunned.step(input({ guard: true }));
    expect(stunned.state.entities[0]!.combat!.guardStunTimer).toBe(0);
    stunned.step(input({ guard: true }));
    expect(stunned.state.entities[0]!.combat!.guarding).toBe(true);

    const empty = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    empty.step(input());
    empty.state.entities[0]!.combat!.guard = 0;
    empty.step(input({ guard: true }));
    expect(empty.state.entities[0]!.combat).toMatchObject({ guarding: false, guard: 0.5 });
  });

  it('近战事件可击杀敌人并更新统计', () => {
    const engine = new GameEngine(testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
      { id: 'e', type: 'enemy', pos: vec3(64, 40, 32) },
    ] }), 1 /* W-138 保原值: 原默认 seed=1 */);
    const enemy = engine.state.entities.find(item => item.type === 'enemy')!;
    enemy.ai = undefined;
    enemy.combat = createCombatState(10);
    for (let i = 0; i < 20; i++) engine.step(input({ attack: i % 8 === 0 }));
    expect(engine.state.stats.kills).toBe(1);
    expect(engine.state.entities.some(item => item.id === enemy.id && item.active)).toBe(false);
  });

  it('只在连击窗口推进攻击链，且每段命中只结算一次', () => {
    const hitIds: string[] = [];
    const engine = new GameEngine(testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
      { id: 'e', type: 'enemy', pos: vec3(64, 40, 32) },
    ] }), 1, {}, { onHit: (_attacker, _defender, hit) => { hitIds.push(hit.id); } });
    const enemy = engine.state.entities.find(item => item.type === 'enemy')!;
    enemy.ai = undefined;
    enemy.combat = createCombatState(100);
    engine.registerAnimation('attack', comboClip('attack', 10, 2, 'attack-2', 2));
    engine.registerAnimation('attack-2', comboClip('attack-2', 20, 0, 'attack-3', 2));
    engine.registerAnimation('attack-3', comboClip('attack-3', 30, 0));

    const expectedClips = ['attack', 'attack', 'attack-2', 'attack-2', 'attack-3', 'attack-3'];
    const expectedHitCounts = [0, 1, 2, 2, 3, 3];
    expectedClips.forEach((clip, index) => {
      engine.step(input({ attack: true }));
      expect(engine.state.entities[0]!.anim.currentClip).toBe(clip);
      expect(hitIds).toHaveLength(expectedHitCounts[index]!);
    });

    expect(hitIds).toEqual(['attack-hit', 'attack-2-hit', 'attack-3-hit']);
    expect(engine.state.entities.find(item => item.id === enemy.id)!.combat!.hp).toBe(40);
    expect(engine.state.entities[0]!.anim.hitTargets).toEqual([enemy.id]);
  });

  it('默认基础攻击使用 3 帧命中停顿与 7 帧命中硬直', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const basicAttack = engine.createSnapshot().animationClips.attack!.events.find(event => event.type === 'hitbox');
    expect(basicAttack?.data).toMatchObject({ id: 'basic-attack', hitPause: 3, hitStun: 7 });
  });

  it('冲刺持续 0.3 秒并提供 12 帧无敌，冷却期间不刷新', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const start = { ...engine.state.entities[0]!.pos };
    engine.state.entities[0]!.facing8 = 2;
    expect(engine.createSnapshot().animationClips.dash).toMatchObject({ frames: 9, fps: 30, loop: false });

    engine.step(input({ dash: true }));
    expect(engine.state.entities[0]!.anim.currentClip).toBe('dash');
    expect(engine.state.entities[0]!.combat!.invulnTimer).toBeGreaterThanOrEqual(12);
    expect(engine.state.entities[0]!.combat!.cooldowns.dash).toBeCloseTo(0.75 - PHYSICS_DT);

    let dashSteps = 1;
    while (engine.state.entities[0]!.anim.currentClip === 'dash' && dashSteps < 30) {
      engine.step(input());
      dashSteps++;
    }
    expect(dashSteps).toBe(18);
    expect(engine.state.time).toBeCloseTo(0.3);
    expect(engine.state.entities[0]!.anim.currentClip).not.toBe('dash');
    expect(engine.state.entities[0]!.combat!.invulnTimer).toBe(0);
    expect(Math.hypot(
      engine.state.entities[0]!.pos.x - start.x,
      engine.state.entities[0]!.pos.y - start.y,
    )).toBeGreaterThan(70);

    const cooldown = engine.state.entities[0]!.combat!.cooldowns.dash!;
    engine.step(input({ dash: true }));
    expect(engine.state.entities[0]!.anim.currentClip).not.toBe('dash');
    expect(engine.state.entities[0]!.combat!.invulnTimer).toBe(0);
    expect(engine.state.entities[0]!.combat!.cooldowns.dash).toBeCloseTo(cooldown - PHYSICS_DT);
  });

  it('非有限 delta 与负 delta 被拒绝', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    expect(() => engine.update(-1)).toThrow();
    expect(() => engine.update(Infinity)).toThrow();
    expect(() => engine.update(NaN)).toThrow();
  });
});

describe('触发器与关卡生命周期', () => {
  it('set-flag、条件生成、镜头震动和胜利按顺序执行', () => {
    const engine = new GameEngine(testLevel({
      spawnPoints: [
        { id: 'p', type: 'player', pos: vec3(32, 32, 32) },
        { id: 'e', type: 'enemy', pos: vec3(320, 320, 32), conditions: [{ type: 'flag', flag: 'open', value: true }] },
      ],
      triggers: [{ id: 'gate', bounds: { min: vec3(0, 0, 0), max: vec3(64, 64, 96) }, type: 'once', condition: { type: 'press', button: 'attack' }, cooldown: 0, actions: [
        { type: 'set-flag', flag: 'open', value: true }, { type: 'spawn', spawnPointId: 'e' }, { type: 'camera-shake', intensity: 3, duration: 4 },
      ] }],
    }), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input({ attack: true }));
    expect(engine.state.flags.open).toBe(true);
    expect(engine.state.entities.some(item => item.type === 'enemy')).toBe(true);
    expect(engine.state.screenShakes).toHaveLength(1);
    engine.state.triggerStates.gate!.inside = false;
    engine.step(input({ attack: true }));
    expect(engine.state.entities.filter(item => item.type === 'enemy')).toHaveLength(1);
  });

  it('win 与坠落失败产生明确终态', () => {
    const engine = new GameEngine(testLevel({ triggers: [{ id: 'win', bounds: { min: vec3(0, 0, 0), max: vec3(64, 64, 96) }, type: 'once', condition: { type: 'enter', tags: ['player'] }, cooldown: 0, actions: [{ type: 'win' }] }] }), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.step(input());
    expect(engine.state.status).toBe('won');
    const falling = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    falling.state.entities[0]!.pos.z = -300;
    falling.state.entities[0]!.physics!.pos.z = -300;
    falling.step(input());
    expect(falling.state.status).toBe('lost:fall');
  });

  it('暂停不进入快照或校验，stepOnce 精确推进一个固定步', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const snapshot = engine.createSnapshot();
    const checksum = engine.computeChecksum();
    engine.setPaused(true);
    expect(engine.isPaused).toBe(true);
    expect(engine.createSnapshot()).toEqual(snapshot);
    expect(engine.computeChecksum()).toBe(checksum);
    engine.update(PHYSICS_DT * 10);
    expect(engine.state.time).toBe(0);
    engine.stepOnce();
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT);
    engine.stepOnce();
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT * 2);
    engine.setPaused(false);
    engine.stepOnce();
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT * 2);
    engine.update(PHYSICS_DT);
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT * 3);
  });
});
