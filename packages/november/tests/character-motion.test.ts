/**
 * W-184 · 04 §3.2 CharacterMotion —— November 真实 fixedStep 契约测试。
 *
 * 断言的是「实际步进结果」：move(desired) 推进真实 fixedStep，moved 来自
 * 物理积分与接触求解，blocked 逐轴表达受阻；不克隆 body、不另跑位移查询。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import type { ButtonName, ButtonState, InputFrame, LevelConfig } from '../src/types';

function makeGround(): LevelConfig['staticColliders'][number] {
  return {
    id: 'ground',
    aabb: { min: { x: 0, y: 132 }, max: { x: 800, y: 400 } },
    friction: 0.8,
    restitution: 0,
    oneWay: false,
    oneWayDir: 'up',
    surfaceType: 'ground',
  };
}

function makeWall(x: number): LevelConfig['staticColliders'][number] {
  return {
    id: 'wall',
    aabb: { min: { x, y: 0 }, max: { x: x + 32, y: 400 } },
    friction: 0.8,
    restitution: 0,
    oneWay: false,
    oneWayDir: 'up',
    surfaceType: 'wall',
  };
}

function makeLevel(overrides: Partial<LevelConfig> = {}, playerY = 120): LevelConfig {
  return {
    id: 'w184',
    name: 'W-184 CharacterMotion',
    width: 800,
    height: 400,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 100, y: playerY }, type: 'player' }],
    staticColliders: [makeGround()],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 800, y: 400 } },
    cameraLerp: 0.1,
    music: '',
    ...overrides,
  };
}

/** 落地后再断言，避免把“下落第一步”误当成自由移动。 */
function settle(engine: GameEngine): void {
  for (let i = 0; i < 10; i++) {
    if (engine.state.entities.get('player')!.physics.grounded) return;
    engine.update(PHYSICS_DT);
  }
  expect(engine.state.entities.get('player')!.physics.grounded).toBe(true);
}

const BUTTON_NAMES: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

function heldRight(): InputFrame {
  const buttons = Object.fromEntries(BUTTON_NAMES.map(name => [name, {
    pressed: false,
    released: false,
    held: name === 'right',
    heldFrames: name === 'right' ? 1 : 0,
  } satisfies ButtonState])) as Record<ButtonName, ButtonState>;
  return { frame: 0, buttons, stick: { x: 1, y: 0 }, rawStick: { x: 1, y: 0 } };
}

function idleFrame(frame: number): InputFrame {
  const buttons = Object.fromEntries(BUTTON_NAMES.map(name => [name, {
    pressed: false,
    released: false,
    held: false,
    heldFrames: 0,
  } satisfies ButtonState])) as Record<ButtonName, ButtonState>;
  return { frame, buttons, stick: { x: 0, y: 0 }, rawStick: { x: 0, y: 0 } };
}

function attackFrame(frame: number): InputFrame {
  const input = idleFrame(frame);
  input.buttons.attack = { pressed: true, released: false, held: false, heldFrames: 0 };
  return input;
}

describe('November CharacterMotion（W-184 · D-039）', () => {
  it('自由移动：moved 等于 desired、不误报 blocked、onGround 来自真实落地', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    settle(engine);
    const motion = engine.getCharacterMotion('player');
    const beforeFrame = engine.state.frame;

    const result = motion.move({ x: 5, y: 0 });

    // 真实步进的空气阻尼会让位移略小于 desired（一步 0.1%），这不是受阻。
    expect(result.moved.x).toBeGreaterThan(4.9);
    expect(result.moved.x).toBeLessThanOrEqual(5);
    expect(result.blocked.x).toBe(false);
    expect(result.blocked.y).toBe(false);
    expect(result.onGround).toBe(true);
    // move 推进的是一个真实固定步，不是纯查询。
    expect(engine.state.frame).toBe(beforeFrame + 1);
    expect(motion.lastMotion).toMatchObject({ desired: { x: 5, y: 0 } });
  });

  it('显式 move 与同意图的真实输入步结果一致（同一 fixedStep 路径）', () => {
    const viaMove = new GameEngine({ level: makeLevel(), seed: 11 });
    const viaInput = new GameEngine({ level: makeLevel(), seed: 11 });
    settle(viaMove);
    settle(viaInput);

    const desired = 200 * PHYSICS_DT; // applyPlayerInput 的 MOVE_SPEED 在本步的位移
    const before = viaInput.state.entities.get('player')!.physics.pos.x;
    const explicit = viaMove.getCharacterMotion('player').move({ x: desired, y: 0 });

    viaInput.injectInput(heldRight());
    viaInput.update(PHYSICS_DT);
    const after = viaInput.state.entities.get('player')!.physics.pos.x;

    expect(explicit.moved.x).toBeCloseTo(after - before, 9);
    expect(explicit.blocked.x).toBe(false);
    expect(explicit.onGround).toBe(true);
  });

  it('单轴受阻：撞墙时 moved.x ≠ desired.x，blocked.x=true 而 blocked.y=false', () => {
    const engine = new GameEngine({
      level: makeLevel({ staticColliders: [makeGround(), makeWall(116)] }),
      seed: 7,
    });
    settle(engine);
    const motion = engine.getCharacterMotion('player');

    const result = motion.move({ x: 5, y: 0 });

    expect(result.moved.x).toBeLessThan(5);
    expect(result.moved.x).toBeGreaterThan(0);
    expect(result.blocked).toEqual({ x: true, y: false });
    expect(result.onGround).toBe(true);
  });

  it('沿墙滑动：x 被墙挡住，y 仍按真实物理继续移动', () => {
    const engine = new GameEngine({
      level: makeLevel({ staticColliders: [makeGround(), makeWall(116)] }, 60),
      seed: 7,
    });
    const player = engine.state.entities.get('player')!;
    expect(player.physics.grounded).toBe(false);
    const motion = engine.getCharacterMotion('player');

    const result = motion.move({ x: 5, y: 5 });

    expect(result.blocked.x).toBe(true);
    expect(result.blocked.y).toBe(false);
    expect(result.moved.x).toBeLessThan(5);
    expect(result.moved.y).toBeGreaterThanOrEqual(5);
    expect(result.onGround).toBe(false);
    // 真实步进：position 确实发生了 y 位移。
    expect(engine.state.entities.get('player')!.physics.pos.y).toBeGreaterThan(60);
  });

  it('普通 fixedStep（update）同样产出 lastMotion', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    settle(engine);
    const motion = engine.getCharacterMotion('player');
    const before = engine.state.frame;

    engine.update(PHYSICS_DT);

    expect(engine.state.frame).toBe(before + 1);
    expect(motion.lastMotion).not.toBeNull();
    expect(motion.lastMotion!.onGround).toBe(true);
  });

  it('desired 非有限数抛 RangeError，且帧/位置/上次结果都不变', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    settle(engine);
    const motion = engine.getCharacterMotion('player');
    const player = engine.state.entities.get('player')!;
    const beforeFrame = engine.state.frame;
    const beforePos = { ...player.physics.pos };
    const beforeLast = motion.lastMotion;

    expect(() => motion.move({ x: Number.NaN, y: 0 })).toThrow(RangeError);
    expect(() => motion.move({ x: 0, y: Number.POSITIVE_INFINITY })).toThrow(RangeError);

    expect(engine.state.frame).toBe(beforeFrame);
    expect(engine.state.entities.get('player')!.physics.pos).toEqual(beforePos);
    expect(motion.lastMotion).toEqual(beforeLast);
  });

  it('无物理体/投射物实体不能拿到 CharacterMotion', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    expect(() => engine.getCharacterMotion('missing')).toThrow(/非投射物实体/);
  });

  it('W-187 A 类边界：回放录制中 move 抛 Error（无可重放意图通道），状态不变、不耗录制帧，停止录制后恢复可用', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    settle(engine);
    const motion = engine.getCharacterMotion('player');
    const player = engine.state.entities.get('player')!;

    engine.injectInput(idleFrame(engine.state.frame));
    engine.update(PHYSICS_DT);
    expect(motion.lastMotion).not.toBeNull();

    engine.startReplayRecording();
    for (let i = 0; i < 2; i++) {
      engine.injectInput(idleFrame(engine.state.frame));
      engine.update(PHYSICS_DT);
    }
    const beforeFrame = engine.state.frame;
    const beforePos = { ...player.physics.pos };
    const beforeLast = motion.lastMotion;

    let caught: unknown;
    try {
      motion.move({ x: 5, y: 0 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(RangeError);
    expect((caught as Error).message).toContain('回放录制期间不支持显式 CharacterMotion.move');
    expect((caught as Error).message).toContain('要支持须另行走意图记录');
    expect(engine.state.frame).toBe(beforeFrame);
    expect(player.physics.pos).toEqual(beforePos);
    expect(motion.lastMotion).toEqual(beforeLast);

    // 抛错没有消耗/伪造录制输入帧：再正常录一帧后停止，录制输入恰为 3（2 已录 + 1 新录）。
    engine.injectInput(idleFrame(engine.state.frame));
    engine.update(PHYSICS_DT);
    const envelope = engine.stopRecording();
    expect((envelope.payload as { inputs: unknown[] }).inputs.length).toBe(3);

    // 边界只在录制中：停止录制后 move 恢复可用并真实推进一帧。
    const result = motion.move({ x: 5, y: 0 });
    expect(result.moved.x).toBeGreaterThan(0);
    expect(engine.state.frame).toBe(beforeFrame + 2);
  });

  it('W-187 优先级：desired 非有限数先于录制检查抛 RangeError，且状态不变', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    settle(engine);
    const motion = engine.getCharacterMotion('player');
    const player = engine.state.entities.get('player')!;
    engine.startReplayRecording();
    engine.injectInput(idleFrame(engine.state.frame));
    engine.update(PHYSICS_DT);
    const beforeFrame = engine.state.frame;
    const beforePos = { ...player.physics.pos };
    const beforeLast = motion.lastMotion;

    let caught: unknown;
    try {
      motion.move({ x: Number.NaN, y: 0 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RangeError);
    expect(engine.state.frame).toBe(beforeFrame);
    expect(player.physics.pos).toEqual(beforePos);
    expect(motion.lastMotion).toEqual(beforeLast);
  });

  it('W-187 A 类边界：命中停顿中 move 抛 Error（停顿不进入真实固定步），状态不变，停顿结束后恢复可用', () => {
    const engine = new GameEngine({
      level: makeLevel({
        staticColliders: [{
          ...makeGround(),
          aabb: { min: { x: 0, y: 104 }, max: { x: 800, y: 400 } },
        }],
        spawnPoints: [
          { id: 'player', pos: { x: 100, y: 100 }, type: 'player' },
          { id: 'e-1', pos: { x: 130, y: 100 }, type: 'enemy', enemyId: 'grunt' },
        ],
      }),
      seed: 7,
    });
    for (let i = 0; i < 5; i++) {
      engine.injectInput(idleFrame(engine.state.frame));
      engine.update(PHYSICS_DT);
    }
    engine.injectInput(attackFrame(engine.state.frame));
    engine.update(PHYSICS_DT);
    // 攻击判定在后续帧生效：推进到真实命中并触发命中停顿（有限帧，不注入私有字段）。
    let guardToPause = 0;
    while (!engine.isHitPauseActive() && guardToPause < 30) {
      engine.injectInput(idleFrame(engine.state.frame));
      engine.update(PHYSICS_DT);
      guardToPause++;
    }
    expect(engine.isHitPauseActive()).toBe(true);

    const motion = engine.getCharacterMotion('player');
    const player = engine.state.entities.get('player')!;
    const beforeFrame = engine.state.frame;
    const beforePos = { ...player.physics.pos };
    const beforeLast = motion.lastMotion;

    let caught: unknown;
    try {
      motion.move({ x: 5, y: 0 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(RangeError);
    expect((caught as Error).message).toContain('命中停顿期间不支持显式 CharacterMotion.move');
    expect((caught as Error).message).toContain('请等停顿结束后再调用');
    expect(engine.state.frame).toBe(beforeFrame);
    expect(player.physics.pos).toEqual(beforePos);
    expect(motion.lastMotion).toEqual(beforeLast);
    expect(engine.isHitPauseActive()).toBe(true);

    // 优先级：命中停顿中 NaN 仍先抛 RangeError。
    expect(() => motion.move({ x: Number.NaN, y: 0 })).toThrow(RangeError);

    // 停顿是有限帧；结束后 move 恢复可用并真实推进一帧。
    let guard = 0;
    while (engine.isHitPauseActive() && guard < 120) {
      engine.injectInput(idleFrame(engine.state.frame));
      engine.update(PHYSICS_DT);
      guard++;
    }
    expect(engine.isHitPauseActive()).toBe(false);
    const frameBeforeMove = engine.state.frame;
    const result = motion.move({ x: 5, y: 0 });
    expect(result.moved.x).toBeGreaterThan(0);
    expect(engine.state.frame).toBe(frameBeforeMove + 1);
  });
});
