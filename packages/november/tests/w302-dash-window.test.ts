/**
 * W-302（阶段二十二 · OB-N08）：November 冲刺（dash）速度窗口修复。
 *
 * 断言口径（固定步 PHYSICS_DT = 1/60）：
 * - 一次 dash 的 400 px/s 速度窗口 = 触发帧（btn.dash.pressed 置速）+ dash 动画存续 14 固定步；
 * - 窗口内每步位移恒为 DASH_STEP_DX（≈6.66 px），不被 moveDir 走速覆写、不切回 walk/idle；
 * - 窗口结束后自然回归走速（≈3.33 px/步，walk）或停步（0）；
 * - 方向恒取 player.facing，不随窗口内方向输入改变；
 * - 取消（攻击/跳跃）或受击切换动画后窗口立即结束；
 * - 确定性：同输入双实例快照与 checksum 一致。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import type { ButtonName, ButtonState, Entity, InputFrame, LevelConfig } from '../src/types';

function makeLevel(): LevelConfig {
  return {
    id: 'w302-dash',
    name: 'W302 Dash',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1, music: 'bgm-test',
  };
}

const BUTTON_NAMES: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

function input(buttons: Partial<Record<ButtonName, Partial<ButtonState>>> = {}, stick = { x: 0, y: 0 }): InputFrame {
  const built = Object.fromEntries(BUTTON_NAMES.map(name => [name, {
    pressed: false, released: false, held: false, heldFrames: 0, ...(buttons[name] ?? {}),
  }])) as Record<ButtonName, ButtonState>;
  return { frame: 0, buttons: built, stick: { ...stick }, rawStick: { ...stick } };
}

/** 与 physics/integrate 同口径的期望值：空中阻力 AIR_DRAG=0.001 在积分步先乘、再积分位移。 */
const DASH_STEP_DX = 400 * (1 - 0.001) * PHYSICS_DT; // 6.66 px/步
const WALK_STEP_DX = 200 * (1 - 0.001) * PHYSICS_DT; // 3.33 px/步
/** dash 动画 1+6+3+4 = 14 固定步；再加触发帧 1 步 → 速度窗口共 15 固定步。 */
const DASH_ANIM_STEPS = 14;
const DASH_WINDOW_STEPS = DASH_ANIM_STEPS + 1;

/** 推进一固定步并返回该步位移、末态速度与动画名。 */
function step(engine: GameEngine): { dx: number; velX: number; anim: string; facing: number } {
  const before = engine.state.entities.get('player')!.physics.pos.x;
  engine.update(PHYSICS_DT);
  const p = engine.state.entities.get('player')!;
  return { dx: p.physics.pos.x - before, velX: p.physics.vel.x, anim: p.anim.current, facing: p.facing };
}

describe('W-302 November dash 速度窗口（OB-N08）', () => {
  it('只按一下冲刺：触发帧起 15 步持续 400 px/s（6.66 px/步），结束后停步', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.setAIGameInput(input({ dash: { pressed: true, held: true, heldFrames: 1 } }));
    const rows: ReturnType<typeof step>[] = [];
    for (let i = 0; i < DASH_WINDOW_STEPS + 5; i++) {
      rows.push(step(engine));
      engine.setAIGameInput(input({}));
    }

    // 首帧加速 + 窗口内持续（修复前只有第 1 步 6.66，其后全为 0）
    for (let i = 0; i < DASH_WINDOW_STEPS; i++) {
      expect(rows[i]!.dx).toBeCloseTo(DASH_STEP_DX, 2);
      expect(rows[i]!.velX).toBeCloseTo(379.62, 1);
    }
    // dash 动画覆盖前 14 步（第 15 步起动画已切走）
    for (let i = 0; i < DASH_ANIM_STEPS; i++) expect(rows[i]!.anim).toBe('dash');
    expect(rows[DASH_ANIM_STEPS]!.anim).not.toBe('dash');

    // 窗口结束后停步（回归 idle / vel 0）
    for (let i = DASH_WINDOW_STEPS; i < rows.length; i++) {
      expect(rows[i]!.dx).toBe(0);
      expect(rows[i]!.velX).toBe(0);
      expect(rows[i]!.anim).toBe('idle');
    }
  });

  it('按住右移时按冲刺：窗口内仍为冲刺速度，结束后回归走速 200 px/s（3.33 px/步，walk）', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.setAIGameInput(input({ right: { held: true, heldFrames: 1 }, dash: { pressed: true, held: true, heldFrames: 1 } }, { x: 1, y: 0 }));
    const rows: ReturnType<typeof step>[] = [];
    for (let i = 0; i < DASH_WINDOW_STEPS + 5; i++) {
      rows.push(step(engine));
      engine.setAIGameInput(input({ right: { held: true, heldFrames: 2 } }, { x: 1, y: 0 }));
    }

    // 修复前第 2 步起被 moveDir 覆写为 3.33/walk；修复后窗口内持续 6.66
    for (let i = 0; i < DASH_WINDOW_STEPS; i++) {
      expect(rows[i]!.dx).toBeCloseTo(DASH_STEP_DX, 2);
      expect(rows[i]!.velX).toBeCloseTo(379.62, 1);
      expect(rows[i]!.facing).toBe(1);
    }
    // 窗口结束后自然回归走速
    for (let i = DASH_WINDOW_STEPS; i < rows.length; i++) {
      expect(rows[i]!.dx).toBeCloseTo(WALK_STEP_DX, 2);
      expect(rows[i]!.velX).toBeCloseTo(179.82, 1);
      expect(rows[i]!.anim).toBe('walk');
    }
  });

  it('冲刺方向取 facing：面朝左冲刺向左，窗口内按住右移也不改向', () => {
    // 先向左走几帧，把 facing 置为 -1
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.setAIGameInput(input({ left: { held: true, heldFrames: 1 } }, { x: -1, y: 0 }));
    for (let i = 0; i < 3; i++) step(engine);
    expect(engine.state.entities.get('player')!.facing).toBe(-1);

    // 触发帧不按方向（dash 方向 = 触发时 facing = -1），窗口内持续按住右移
    engine.setAIGameInput(input({ dash: { pressed: true, held: true, heldFrames: 1 } }));
    const rows: ReturnType<typeof step>[] = [];
    rows.push(step(engine));
    for (let i = 1; i < DASH_WINDOW_STEPS; i++) {
      engine.setAIGameInput(input({ right: { held: true, heldFrames: 2 } }, { x: 1, y: 0 }));
      rows.push(step(engine));
    }
    for (const row of rows) {
      expect(row.dx).toBeCloseTo(-DASH_STEP_DX, 2);
      expect(row.velX).toBeCloseTo(-379.62, 1);
      expect(row.facing).toBe(-1);
    }
    // 窗口结束后方向输入恢复生效：回归向右走速
    engine.setAIGameInput(input({ right: { held: true, heldFrames: 2 } }, { x: 1, y: 0 }));
    const after = step(engine);
    expect(after.dx).toBeCloseTo(WALK_STEP_DX, 2);
    expect(after.facing).toBe(1);
  });

  it('取消边界：冲刺中按轻攻击切动画后，速度窗口立即结束', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.setAIGameInput(input({ dash: { pressed: true, held: true, heldFrames: 1 } }));
    for (let i = 0; i < 3; i++) step(engine);
    // 第 4 步（仍处 dash 动画内）按轻攻击
    engine.setAIGameInput(input({ attack: { pressed: true, held: true, heldFrames: 1 } }));
    const cancelStep = step(engine);
    expect(cancelStep.anim).toBe('attack-light-1');
    // 取消步本身仍在冲刺窗口内（当步已先按 dash 置速），下一步起不再享有 400 px/s
    const next = step(engine);
    engine.setAIGameInput(input({}));
    const next2 = step(engine);
    expect(next.dx).not.toBeCloseTo(DASH_STEP_DX, 1);
    expect(next2.dx).not.toBeCloseTo(DASH_STEP_DX, 1);
    expect(engine.state.entities.get('player')!.anim.current).not.toBe('dash');
  });

  it('受击边界：无敌段内敌方攻击不打断窗口；末帧普通受击盒被命中即切 hurt 并结束窗口', () => {
    const setup = (steps: number) => {
      const level = makeLevel();
      level.spawnPoints.push({ id: 'e1', pos: { x: 700, y: 100 }, type: 'enemy', enemyId: 'slime' });
      const engine = new GameEngine({ level, seed: 1 });
      const initialEnemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
      delete initialEnemy.ai;
      engine.setAIGameInput(input({ dash: { pressed: true, held: true, heldFrames: 1 } }));
      for (let i = 0; i < steps; i++) step(engine);
      const player = engine.state.entities.get('player')!;
      // 每步 update 后实体表是新对象：必须在推进后重新取当前实体
      const enemy = Array.from(engine.state.entities.values()).find(e => e.type === 'enemy')!;
      delete enemy.ai;
      expect(player.anim.current).toBe('dash');
      return { engine, enemy, player };
    };
    const strike = (engine: GameEngine, enemy: Entity, player: Entity) => {
      // 距离 48：敌方 light 攻击盒（facing -1 覆盖 enemy.x-50..enemy.x+10）能命中玩家受击盒，
      // 但推挤盒（双方半宽 18）不重叠，避免推挤把冲刺位移拖慢干扰断言
      enemy.physics.pos = { x: player.physics.pos.x + 48, y: player.physics.pos.y };
      enemy.physics.prevPos = { ...enemy.physics.pos };
      enemy.physics.vel = { x: 0, y: 0 };
      enemy.physics.grounded = true;
      enemy.anim.current = 'attack-light-1';
      enemy.anim.frameIndex = 1;
      enemy.anim.frameTime = 0;
      enemy.facing = -1;
      engine.setAIGameInput(input({}));
      return step(engine);
    };

    // 1) 无敌段（前 3 帧无敌受击盒 + invinc-start 30 帧）：敌方攻击命中判定被跳过，窗口不被打断
    const shielded = setup(7);
    expect(shielded.player.anim.frameIndex).toBeLessThan(3);
    expect(shielded.player.combat!.invincFrames).toBeGreaterThan(0);
    const shieldedStep = strike(shielded.engine, shielded.enemy, shielded.player);
    expect(shieldedStep.dx).toBeCloseTo(DASH_STEP_DX, 2);
    expect(shieldedStep.anim).toBe('dash');
    expect(shielded.engine.state.entities.get('player')!.combat!.hp).toBe(100);

    // 2) 末帧（frameIndex 3，普通受击盒、invinc 已清）：受击 → 切 hurt → 下一固定步起不再享有冲刺速度
    const exposed = setup(11);
    expect(exposed.player.anim.frameIndex).toBe(3);
    expect(exposed.player.combat!.invincFrames).toBe(0);
    const hitStep = strike(exposed.engine, exposed.enemy, exposed.player);
    const hurt = exposed.engine.state.entities.get('player')!;
    expect(hurt.anim.current).toBe('hurt');
    expect(hurt.combat!.hp).toBeLessThan(100);
    expect(hitStep.anim).toBe('hurt');
    const after = step(exposed.engine);
    expect(after.dx).not.toBeCloseTo(DASH_STEP_DX, 1);
    expect(after.anim).not.toBe('dash');
  });

  it('确定性：同输入序列（走-冲刺-走-再冲刺）双实例快照与 checksum 一致', () => {
    const run = (): GameEngine => {
      const engine = new GameEngine({ level: makeLevel(), seed: 7 });
      const seq: InputFrame[] = [];
      seq.push(input({ right: { held: true, heldFrames: 1 } }, { x: 1, y: 0 }));
      for (let i = 0; i < 4; i++) seq.push(input({ right: { held: true, heldFrames: 2 } }, { x: 1, y: 0 }));
      seq.push(input({ right: { held: true, heldFrames: 1 }, dash: { pressed: true, held: true, heldFrames: 1 } }, { x: 1, y: 0 }));
      for (let i = 0; i < 20; i++) seq.push(input({ right: { held: true, heldFrames: 2 } }, { x: 1, y: 0 }));
      seq.push(input({ left: { held: true, heldFrames: 1 }, dash: { pressed: true, held: true, heldFrames: 1 } }, { x: -1, y: 0 }));
      for (let i = 0; i < 20; i++) seq.push(input({}));
      for (const frame of seq) {
        engine.setAIGameInput(frame);
        engine.update(PHYSICS_DT);
      }
      return engine;
    };
    const a = run();
    const b = run();
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(a.createSnapshot()).toEqual(b.createSnapshot());
    // 序列里确实发生过两次冲刺位移（防止空转假绿）
    expect(a.state.entities.get('player')!.physics.pos.x).not.toBe(300);
  });
});
