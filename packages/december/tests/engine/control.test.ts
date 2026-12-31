/**
 * December 控制状态与输入回放（W-126-B：自 aigame.test.ts 迁移的引擎行为断言）。
 *
 * 迁移说明：旧 `aigame.test.ts` 的透传契约断言（快照观察/actions 列表/act 驱动/reset/
 * window 安装）随透传面删除；本文件只保留**引擎行为**断言——回放、边沿消费、
 * 控制状态往返、checksum——驱动方式由透传 act() 改为引擎公开面
 * （`setAIGameInput` 注入输入帧、经 `restoreSnapshot` 注入 `aigameControl` 簿记）。
 * 断言本体（回放 checksum 与原文件对应断言一致）未改口径。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import type { AIGameControlState } from '../../src/types.js';
import { input, testLevel } from '../fixtures.js';
import { payloadOf } from '../envelope-helpers.js';

/** W-126-B 后 held/analogMove 的唯一写点是 restoreControl——经快照 aigameControl 注入。 */
function seedControl(engine: GameEngine, control: AIGameControlState): void {
  const snapshot = engine.createSnapshot();
  snapshot.aigameControl = control;
  engine.restoreSnapshot(snapshot);
}

describe('December control state & input replay (migrated from aigame.test.ts, W-126-B)', () => {
  it('holds movement through fixed steps and supports explicit release', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    // W-186 O-1: 每个固定步 state 会整体替换，必须每步重新取活引用；旧引用停在首步，不能证明持续移动。
    const livePlayer = () => engine.state.entities.find(entity => entity.id === engine.state.playerId)!;
    let previousX = livePlayer().pos.x;
    engine.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    for (let i = 0; i < 5; i++) {
      engine.step();
      const x = livePlayer().pos.x;
      expect(x).toBeGreaterThan(previousX);
      previousX = x;
    }
    const moved = previousX;
    engine.setAIGameInput(input({ move: { x: 0, y: 0 } }));
    // 真引擎有加速度减速：松手后 8 步仍会滑行，用旧引用读到的“位移<0.5”本是假绿。
    // 改为检查速度确实下降，并继续步进直到减速收敛、最终停住。
    const coastStartX = livePlayer().pos.x;
    const coastStartVx = livePlayer().physics!.vel.x;
    expect(coastStartVx).toBeGreaterThan(0);
    for (let i = 0; i < 8; i++) engine.step();
    expect(livePlayer().physics!.vel.x).toBeLessThan(coastStartVx);
    for (let i = 0; i < 112; i++) engine.step();
    expect(livePlayer().physics!.vel.x).toBeLessThan(0.001);
    const restX = livePlayer().pos.x;
    for (let i = 0; i < 10; i++) engine.step();
    expect(livePlayer().pos.x - restX).toBeLessThan(0.01);
    // 松手后只有有限惯性滑行，总滑行 < 11px（继续按住 120 步则远大于它）。
    expect(livePlayer().pos.x - coastStartX).toBeLessThan(11);
  });

  const controlCases = [
    {
      label: 'held',
      control: { held: ['right'] as string[], analogMove: { x: 0, y: 0 } },
      expected: { held: ['right'] as string[], analogMove: { x: 0, y: 0 } },
    },
    {
      label: 'analog',
      control: { held: [] as string[], analogMove: { x: 0.5, y: -0.25 } },
      expected: { held: [] as string[], analogMove: { x: 0.5, y: -0.25 } },
    },
    {
      label: 'released',
      control: { held: [] as string[], analogMove: { x: 0, y: 0 } },
      expected: { held: [] as string[], analogMove: { x: 0, y: 0 } },
    },
  ] as const;

  it.each(controlCases)('restores $label controls across instances and continues identically', ({ control, expected }) => {
    const source = new GameEngine(testLevel(), 7);
    seedControl(source, control);
    source.step();
    const snapshot = source.createSnapshot();
    // 这条在验什么：注入的簿记经 captureControl 原样读回（restoreControl→capture 往返）。
    expect(snapshot.aigameControl).toEqual(expected);

    const restored = new GameEngine(testLevel(), 7);
    seedControl(restored, { held: ['left'], analogMove: { x: -1, y: 1 } });
    restored.restoreSnapshot(snapshot);
    // 这条在验什么：恢复实例先持不同簿记再 restore——恢复是真写簿记，不是恰同值空转。
    expect(restored.createSnapshot()).toEqual(snapshot);

    for (let i = 0; i < 6; i++) {
      source.step();
      restored.step();
    }
    // 这条在验什么：簿记恢复后两实例继续模拟，checksum 与快照保持一致。
    expect(restored.computeChecksum()).toBe(source.computeChecksum());
    expect(restored.createSnapshot()).toEqual(source.createSnapshot());
  });

  it('includes closed-over control state in the deterministic checksum', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const initial = engine.computeChecksum();
    seedControl(engine, { held: [], analogMove: { x: 0.5, y: -0.5 } });
    expect(engine.state.time).toBe(0);
    // 这条在验什么：computeChecksum 的输入含 captureControl()（簿记变化必须改变指纹）。
    expect(engine.computeChecksum()).not.toBe(initial);
    seedControl(engine, { held: [], analogMove: { x: 0, y: 0 } });
    expect(engine.computeChecksum()).toBe(initial);
  });

  it('setAIGameInput drives the input pipeline without writing control bookkeeping', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    engine.step();
    // 这条在验什么（小美 19:29 裁定第 3 条·防空转真驱动）：簿记只由簿记面写（restoreControl），
    // 输入面驱动不产生 held/analogMove——原 act('right') 产生 held:['right'] 的路径已随透传面删除。
    expect(engine.createSnapshot().aigameControl).toEqual({ held: [], analogMove: { x: 0, y: 0 } });
  });

  it('consumes attack as a one-frame edge in the normal input pipeline', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.startReplayRecording();
    engine.setAIGameInput(input({ attack: true }));
    engine.step();
    engine.step();
    const replay = engine.stopRecording();
    expect(payloadOf(replay).inputs[0]!.attack).toBe(true);
    expect(payloadOf(replay).inputs[1]!.attack).toBe(false);
  });

  it('supports independent one-frame look direction and replays it identically', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const player = engine.state.entities.find(entity => entity.id === engine.state.playerId)!;
    engine.startReplayRecording();
    engine.setAIGameInput(input({ move: { x: 1, y: 0 }, look: { x: -1, y: 0 } }));
    engine.step();
    expect(player.pos.x).toBeGreaterThan(64);
    expect(player.facing8).toBe(6);
    engine.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    engine.step();
    const replay = engine.stopRecording();
    expect(payloadOf(replay).inputs[0]!.look).toEqual({ x: -1, y: 0 });
    expect(payloadOf(replay).inputs[1]!.look).toBeUndefined();
    const restored = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(engine.computeChecksum());
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
  });

  it('同一固定步内按下再抬起仍锁存一次动作边沿', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.equipWeapon(1, { magazineSize: 2, reserveAmmo: 2, reloadFrames: 2 });
    engine.state.entities[0]!.weapon!.ammo = 0;
    engine.setAIGameInput(input({ reload: true }));
    engine.setAIGameInput(input({ reload: false }));
    engine.step();
    expect(engine.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(2);
    engine.step();
    expect(engine.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(1);
    engine.step();
    expect(engine.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(0);
    expect(engine.state.entities[0]!.weapon!.ammo).toBe(2);
  });

  it('supports discrete pickup, equip, use and attribute allocation actions', () => {
    const engine = new GameEngine(testLevel(), 7, {
      rpg: {
        items: {
          sword: { id: 'sword', name: 'Sword', slot: 'weapon', price: 10, maxStack: 1, attack: 2 },
          potion: { id: 'potion', name: 'Potion', slot: 'consumable', price: 5, maxStack: 9, consumable: { hp: 10 } },
        },
        startingItems: { potion: 1 },
      },
    });
    engine.grantItem('sword');
    engine.gainExperience(100);
    const player = engine.state.entities[0]!;
    player.combat!.hp = 50;
    engine.spawnLoot({ pos: { ...player.pos }, kind: 'gold', quantity: 3 });
    engine.setAIGameInput(input({ interact: true }));
    engine.step();
    expect(engine.state.rpg.currency).toBe(3);
    engine.equipItem('sword');
    expect(engine.state.rpg.equipment.weapon).toBe('sword');
    engine.useItem('potion');
    expect(engine.state.entities[0]!.combat!.hp).toBeGreaterThan(50);
    expect(engine.state.rpg.inventory.some(stack => stack.itemId === 'potion')).toBe(false);
    engine.spendAttribute('strength');
    expect(engine.state.rpg.attributes.strength).toBe(2);
    expect(engine.state.rpg.attributePoints).toBe(2);
  });

  it('replays discrete RPG actions together with realtime controls', () => {
    const config = {
      rpg: {
        items: {
          sword: { id: 'sword', name: 'Sword', slot: 'weapon' as const, price: 10, maxStack: 1, attack: 2 },
        },
      },
    };
    const source = new GameEngine(testLevel(), 7, config);
    source.grantItem('sword');
    source.gainExperience(100);
    source.startReplayRecording();
    source.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    source.step();
    source.equipItem('sword');
    source.spendAttribute('agility');
    source.step();
    const replay = source.stopRecording();
    const restored = new GameEngine(testLevel(), 7, config);
    restored.grantItem('sword');
    restored.gainExperience(100);
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(source.computeChecksum());
    expect(restored.createSnapshot()).toEqual(source.createSnapshot());
  });

  it('produces identical snapshots for identical action sequences', () => {
    const left = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const right = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    for (const engine of [left, right]) {
      engine.setAIGameInput(input({ move: { x: 0.5, y: -0.5 } }));
      for (let i = 0; i < 4; i++) engine.step();
      engine.setAIGameInput(input({ move: { x: 0, y: 0 } }));
      engine.setAIGameInput(input({ jump: true }));
      engine.step();
      engine.setAIGameInput(input());
      engine.step();
    }
    expect(left.createSnapshot()).toEqual(right.createSnapshot());
  });
});
