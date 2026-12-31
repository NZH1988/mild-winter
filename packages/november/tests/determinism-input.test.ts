import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { calculateDamage } from '../src/combat/damage';
import { PHYSICS_DT } from '../src/physics';
import type { InputFrame, LevelConfig } from '../src/types';

function makeLevel(): LevelConfig {
  return {
    id: 'determinism',
    name: 'Determinism',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 200, y: 100 }, type: 'player' },
      { id: 'e1', pos: { x: 700, y: 100 }, type: 'enemy', enemyId: 'slime' },
      { id: 'e2', pos: { x: 900, y: 100 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 1200, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm',
  };
}

function input(frame: number, buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

describe('确定性与固定步输入', () => {
  it('同关卡同 seed 生成稳定且唯一的敌人 ID', () => {
    const a = new GameEngine({ level: makeLevel(), seed: 42 });
    const b = new GameEngine({ level: makeLevel(), seed: 42 });
    const ids = (engine: GameEngine) => Array.from(engine.state.entities.keys()).filter(id => id !== 'player');

    expect(ids(a)).toEqual(['enemy_slime_0', 'enemy_slime_1']);
    expect(ids(a)).toEqual(ids(b));
    expect(new Set(ids(a)).size).toBe(2);
  });

  it('seed 与 rngState 在无随机事件时保持稳定', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 123 });
    const initialRngState = engine.state.rngState;
    engine.update(1 / 60);

    expect(engine.state.seed).toBe(123);
    expect(engine.state.rngState).toBe(initialRngState);
  });

  it('一次 pressed 在多个固定步中只消费一次', () => {
    const batched = new GameEngine({ level: makeLevel(), seed: 7 });
    const stepped = new GameEngine({ level: makeLevel(), seed: 7 });
    for (let i = 0; i < 120; i++) {
      batched.update(PHYSICS_DT);
      stepped.update(PHYSICS_DT);
    }

    const jump = input(0, {
      jump: { pressed: true, released: false, held: true, heldFrames: 1 },
    });
    batched.injectInput(jump);
    batched.update(PHYSICS_DT * 6);

    stepped.injectInput(jump);
    stepped.update(PHYSICS_DT);
    for (let i = 1; i < 6; i++) stepped.update(PHYSICS_DT);

    const a = batched.state.entities.get('player')!;
    const b = stepped.state.entities.get('player')!;
    expect(a.physics.pos.x).toBeCloseTo(b.physics.pos.x, 8);
    expect(a.physics.pos.y).toBeCloseTo(b.physics.pos.y, 8);
    expect(a.physics.vel.y).toBeCloseTo(b.physics.vel.y, 8);
  });

  it('暴击可由引擎种子注入，避免 Math.random 破坏确定性', () => {
    const context = {
      attacker: { stats: { atk: 10, critRate: 0.5, critDmg: 1.5, elementAtk: {} }, buffs: new Map<string, number>() },
      defender: { stats: { def: 0, mdef: 0, elementRes: {}, maxHp: 100 }, debuffs: new Map<string, number>(), armor: 0 },
      damageInfo: {
        amount: 10,
        type: 'true' as const,
        knockback: { x: 0, y: 0 },
        hitstun: 0,
        hitpause: 0,
        properties: [],
        sourceId: 'p',
        sourceAnim: 'attack-light-1',
        sourceFrame: 0,
      },
      hitboxProps: [],
      hurtboxProps: [],
    };

    expect(calculateDamage({ ...context, critRoll: 0 }).damage).toBe(15);
    expect(calculateDamage({ ...context, critRoll: 0.99 }).damage).toBe(10);
  });
});
