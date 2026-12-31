/**
 * 端到端 demo 测试：最小可玩关卡，玩家攻击打死敌人全流程
 * 验证：重力下落→落地→攻击命中扣血→击杀→敌人 active=false→确定性→快照恢复
 */

import { describe, it, expect } from 'vitest';
import { GameEngine } from '../src/engine/core';
import type { LevelConfig } from '../src/types';

function makeDemoLevel(): LevelConfig {
  return {
    id: 'demo',
    name: 'E2E Demo',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 300, y: 100 }, type: 'player' },
      { id: 'e', pos: { x: 800, y: 100 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [
      {
        id: 'ground',
        aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
        friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
      },
    ],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-demo',
  };
}

/** 禁用所有敌人 AI，让测试确定 */
function pacifyEnemies(engine: GameEngine): void {
  for (const e of engine.state.entities.values()) {
    if (e.type === 'enemy') delete e.ai;
  }
}

describe('E2E Demo - 完整战斗流程', () => {
  it('玩家从出生到落地（防回归：x 不变 + y 稳定不穿透）', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 42 });
    pacifyEnemies(engine);
    const spawnX = 300;
    for (let i = 0; i < 120; i++) engine.update(1 / 60);
    const player = engine.state.entities.get('player')!;
    // 小甜建议的防回归断言：x 不被推飞、y 稳定在地面上方
    expect(Math.abs(player.physics.pos.x - spawnX)).toBeLessThan(1);
    expect(player.physics.grounded).toBe(true);
    expect(player.physics.vel.y).toBe(0);
    // 地面顶 y=500，玩家 aabb.max.y=4 → 稳定在 y=496，不穿透
    expect(player.physics.pos.y).toBeGreaterThan(490);
    expect(player.physics.pos.y).toBeLessThanOrEqual(500);
    // 连续 60 帧 y 稳定（不振荡、不下坠）
    const y0 = player.physics.pos.y;
    for (let i = 0; i < 60; i++) engine.update(1 / 60);
    const p2 = engine.state.entities.get('player')!;
    expect(Math.abs(p2.physics.pos.y - y0)).toBeLessThan(2);
    expect(p2.physics.grounded).toBe(true);
    expect(Math.abs(p2.physics.pos.x - spawnX)).toBeLessThan(1);
  });

  it('高速下落不穿透地面（小甜 BUG 复现场景：spawn y=100 高速落下）', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 42 });
    pacifyEnemies(engine);
    // 直接给玩家高速下落初速度，模拟高速落地
    const player = engine.state.entities.get('player')!;
    player.physics.pos = { x: 200, y: 300 };
    player.physics.vel = { x: 0, y: 800 }; // 终端速度
    for (let i = 0; i < 120; i++) {
      engine.update(1 / 60);
      const p = engine.state.entities.get('player')!;
      // 每帧断言：不穿透地面（玩家底部不超过地面顶+容差）、x 不被推飞
      expect(p.physics.pos.y + p.physics.aabb.max.y).toBeLessThanOrEqual(501);
      expect(Math.abs(p.physics.pos.x - 200)).toBeLessThan(1);
    }
    const p = engine.state.entities.get('player')!;
    expect(p.physics.grounded).toBe(true);
    expect(p.physics.vel.y).toBe(0);
  });

  it('输入驱动：按右键玩家右移，按跳跃离地，按攻击切攻击动画', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 42 });
    pacifyEnemies(engine);
    // 先落地
    for (let i = 0; i < 120; i++) engine.update(1 / 60);
    const p0 = engine.state.entities.get('player')!;
    const x0 = p0.physics.pos.x;
    const y0 = p0.physics.pos.y;

    const mkInput = (buttons: Record<string, any>) => ({
      frame: engine.state.frame,
      buttons: Object.fromEntries(
        (['left','right','up','down','jump','dash','attack','heavy','skill1','skill2','skill3','skill4','pause','menu'] as const)
          .map(b => [b, { pressed: false, released: false, held: false, heldFrames: 0, ...(buttons[b] || {}) }])
      ) as any,
      stick: { x: 0, y: 0 },
    });

    // 按住右键 30 帧 → 玩家应右移
    for (let i = 0; i < 30; i++) {
      engine.injectInput(mkInput({ right: { held: true } }));
      engine.update(1 / 60);
    }
    const p1 = engine.state.entities.get('player')!;
    expect(p1.physics.pos.x).toBeGreaterThan(x0 + 10);
    expect(p1.facing).toBe(1);

    // 按跳跃 → 玩家离地（y 减小或 vel.y < 0）
    engine.injectInput(mkInput({ jump: { pressed: true, held: true } }));
    engine.update(1 / 60);
    const p2 = engine.state.entities.get('player')!;
    expect(p2.physics.vel.y).toBeLessThan(0);
    expect(p2.physics.grounded).toBe(false);

    // 落地后按攻击 → 动画切到 attack-light-1
    for (let i = 0; i < 120; i++) engine.update(1 / 60); // 等落地
    const p3 = engine.state.entities.get('player')!;
    expect(p3.physics.grounded).toBe(true);
    engine.injectInput(mkInput({ attack: { pressed: true, held: true } }));
    engine.update(1 / 60);
    const p4 = engine.state.entities.get('player')!;
    expect(p4.anim.current).toBe('attack-light-1');
  });

  it('玩家攻击命中敌人扣血', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 42 });
    pacifyEnemies(engine);
    // 落地
    for (let i = 0; i < 120; i++) engine.update(1 / 60);

    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    const enemyId = enemy.id;
    const hpBefore = enemy.combat!.hp;

    // 每帧把敌人拉到玩家攻击范围内，并保持玩家攻击帧
    for (let i = 0; i < 5; i++) {
      const player = engine.state.entities.get('player')!;
      const e = engine.state.entities.get(enemyId)!;
      // 设置攻击动画（每帧重设，因为 updateAnimations 会推进）
      player.anim.current = 'attack-light-1';
      player.anim.frameIndex = 1; // 有攻击盒的帧
      player.anim.frameTime = 0;
      player.facing = 1;
      // 敌人放到攻击范围内
      e.physics.pos = { x: player.physics.pos.x + 35, y: player.physics.pos.y };
      e.physics.vel = { x: 0, y: 0 };

      engine.update(1 / 60);
    }

    const finalEnemy = engine.state.entities.get(enemyId)!;
    expect(finalEnemy.combat!.hp).toBeLessThan(hpBefore);
    expect(finalEnemy.combat!.lastHitBy).toBe('player');
  });

  it('完整击杀流程：hp=10 一刀打死 → active=false → kills+1', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 123 });
    pacifyEnemies(engine);
    for (let i = 0; i < 120; i++) engine.update(1 / 60);

    const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
    const enemyId = enemy.id;
    enemy.combat!.hp = 10;

    const killsBefore = engine.state.stats.kills;

    for (let i = 0; i < 5; i++) {
      const player = engine.state.entities.get('player')!;
      const e = engine.state.entities.get(enemyId);
      if (!e || !e.active) break;
      player.anim.current = 'attack-light-1';
      player.anim.frameIndex = 1;
      player.anim.frameTime = 0;
      player.facing = 1;
      e.physics.pos = { x: player.physics.pos.x + 35, y: player.physics.pos.y };
      e.physics.vel = { x: 0, y: 0 };
      engine.update(1 / 60);
    }

    const finalEnemy = engine.state.entities.get(enemyId)!;
    expect(finalEnemy.combat!.hp).toBe(0);
    expect(finalEnemy.active).toBe(false);
    expect(engine.state.stats.kills).toBeGreaterThan(killsBefore);
  });

  it('确定性：同 seed 跑完全程结果一致', () => {
    const run = () => {
      const engine = new GameEngine({ level: makeDemoLevel(), seed: 999 });
      pacifyEnemies(engine);
      for (let i = 0; i < 300; i++) engine.update(1 / 60);
      const player = engine.state.entities.get('player')!;
      return { x: player.physics.pos.x, y: player.physics.pos.y, frame: engine.state.frame };
    };
    expect(run()).toEqual(run());
  });

  it('快照/恢复一致', () => {
    const engine = new GameEngine({ level: makeDemoLevel(), seed: 42 });
    pacifyEnemies(engine);
    for (let i = 0; i < 60; i++) engine.update(1 / 60);
    const snap = engine.createSnapshot();

    for (let i = 0; i < 60; i++) engine.update(1 / 60);
    const afterMore = engine.state.entities.get('player')!.physics.pos;

    engine.restoreSnapshot(snap);
    for (let i = 0; i < 60; i++) engine.update(1 / 60);
    const afterRestore = engine.state.entities.get('player')!.physics.pos;

    expect(afterRestore.x).toBeCloseTo(afterMore.x, 5);
    expect(afterRestore.y).toBeCloseTo(afterMore.y, 5);
  });
});
