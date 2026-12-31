/** 引擎编译测试 */

import { describe, it, expect } from 'vitest';
import { GameEngine, createPRNG, hashSeed } from '../src/engine';
import type { Vec2, AABB, Circle, PhysicsBody, Entity, LevelConfig } from '../src/engine';

describe('November 引擎（Nov.）- 编译与基础功能', () => {
  it('应该能导入核心类型', () => {
    const vec: Vec2 = { x: 1, y: 2 };
    expect(vec.x).toBe(1);
    expect(vec.y).toBe(2);
  });
  
  it('应该能创建 PRNG', () => {
    const prng = createPRNG(12345);
    const val = prng.next();
    expect(val).toBeGreaterThanOrEqual(0);
    expect(val).toBeLessThan(1);
  });
  
  it('种子哈希应确定性', () => {
    const h1 = hashSeed('test');
    const h2 = hashSeed('test');
    expect(h1).toBe(h2);
  });
  
  it('AABB 运算', () => {
    const a: AABB = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const b: AABB = { min: { x: 5, y: 5 }, max: { x: 15, y: 15 } };
    
    // 简单检查类型存在
    expect(a.min.x).toBe(0);
    expect(b.max.y).toBe(15);
  });
  
  it('物理体类型', () => {
    const body: PhysicsBody = {
      id: 'test',
      pos: { x: 0, y: 0 },
      prevPos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 },
      acc: { x: 0, y: 0 },
      aabb: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
      localAABB: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
      mass: 1,
      invMass: 1,
      restitution: 0,
      friction: 0.8,
      grounded: false,
      wasGrounded: false,
      coyoteFrames: 0,
      jumpBufferFrames: 0,
      ignorePlatforms: [],
      collisionFilter: { category: 1, mask: 0xFFFF, group: 0 },
    };
    expect(body.mass).toBe(1);
  });
  
  it('实体类型', () => {
    const entity: Entity = {
      id: 'test',
      type: 'player',
      physics: {
        id: 'test',
        pos: { x: 0, y: 0 },
        prevPos: { x: 0, y: 0 },
        vel: { x: 0, y: 0 },
        acc: { x: 0, y: 0 },
        aabb: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
        localAABB: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
        mass: 1,
        invMass: 1,
        restitution: 0,
        friction: 0.8,
        grounded: false,
        wasGrounded: false,
        coyoteFrames: 0,
        jumpBufferFrames: 0,
        ignorePlatforms: [],
        collisionFilter: { category: 1, mask: 0xFFFF, group: 0 },
      },
      anim: {
        current: 'idle',
        frameIndex: 0,
        frameTime: 0,
        speed: 1,
        eventsFired: new Set(),
        hitTargets: new Set(),
        cancelWindow: false,
        hitPauseRemaining: 0,
        hitPauseTimer: 0,
      },
      // W-132（exactOptionalPropertyTypes 适配）：旧仓这里写的是 `combat: undefined,` 与 `ai: undefined,`。
      // 新契约下不能往可选键写 undefined 值（D-025 采甲：缺省即缺键）—— 两条键整个去掉，
      // 语义等价：`Entity.combat` / `Entity.ai` 的读法全是真值判断，键缺失与键为 undefined 同义。
      // 【断言对象未消失】本用例断言的是 `entity.id === 'test'`，与这两个键无关。
      facing: 1,
      data: {},
      tags: ['player'],
      active: true,
      zIndex: 10,
    };
    expect(entity.id).toBe('test');
  });
  
  it('关卡配置类型', () => {
    const level: LevelConfig = {
      id: 1,
      name: 'Test Level',
      width: 1000,
      height: 600,
      gravity: { x: 0, y: 1500 },
      spawnPoints: [],
      staticColliders: [],
      platforms: [],
      triggers: [],
      parallaxLayers: [],
      cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
      cameraLerp: 0.1,
      music: 'bgm-test',
    };
    expect(level.width).toBe(1000);
  });
  
  it('GameEngine 类可实例化', () => {
    const level: LevelConfig = {
      id: 1,
      name: 'Test',
      width: 1000,
      height: 600,
      gravity: { x: 0, y: 1500 },
      spawnPoints: [],
      staticColliders: [],
      platforms: [],
      triggers: [],
      parallaxLayers: [],
      cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
      cameraLerp: 0.1,
      music: 'bgm',
    };
    
    const engine = new GameEngine({ level, seed: 12345 });
    expect(engine).toBeDefined();
    expect(engine.state.frame).toBe(0);
  });

  it('暂停冻结固定步，stepOnce 只推进一帧，继续后恢复', () => {
    const level: LevelConfig = {
      id: 1, name: 'Pause', width: 1000, height: 600, gravity: { x: 0, y: 1500 },
      spawnPoints: [], staticColliders: [], platforms: [], triggers: [], parallaxLayers: [],
      cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } }, cameraLerp: 0.1, music: 'pause-test',
    };
    const engine = new GameEngine({ level, seed: 7 });
    const snapshot = engine.createSnapshot();
    const checksum = engine.computeChecksum();
    engine.setPaused(true);
    expect(engine.isPaused).toBe(true);
    expect(engine.createSnapshot()).toEqual(snapshot);
    expect(engine.computeChecksum()).toBe(checksum);
    engine.update(1);
    expect(engine.state.frame).toBe(0);
    engine.stepOnce();
    expect(engine.state.frame).toBe(1);
    engine.stepOnce();
    expect(engine.state.frame).toBe(2);
    engine.setPaused(false);
    engine.stepOnce();
    expect(engine.state.frame).toBe(2);
    engine.update(1 / 60);
    expect(engine.state.frame).toBe(3);
  });
});