/**
 * November 控制状态与输入回放（W-150：自 aigame.test.ts 迁移的引擎行为断言）。
 *
 * 迁移说明：旧 `aigame.test.ts` 的透传契约断言（快照观察/actions 列表/act 驱动/reset/
 * window 安装/未知动作抛错/暂停隐藏动作）随透传面删除（D-025 全删不留 opt-in）；
 * 本文件保留**引擎行为**断言——固定步移动与释放、边沿消费、武器装填、确定性快照、
 * 控制状态往返与 checksum。驱动方式由透传 act() 改为引擎公开面
 * （`setAIGameInput` 注入输入帧、经 `restoreSnapshot` 注入 `aigameControl` 簿记）。
 */

import { describe, expect, it } from 'vitest';
import { checksumOf } from '@mildwinter/shared/canonicalize';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import type { AIGameControlSnapshot, ButtonName, ButtonState, InputFrame, LevelConfig } from '../src/types';
import { payloadOf } from './envelope-helpers.js';

function makeLevel(): LevelConfig {
  return {
    id: 'aigame',
    name: 'AI Contract',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'bgm-test',
  };
}

const BUTTON_NAMES: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

function input(
  buttons: Partial<Record<ButtonName, Partial<ButtonState>>> = {},
  stick = { x: 0, y: 0 },
  frameNo = 0,
): InputFrame {
  const built = Object.fromEntries(BUTTON_NAMES.map(name => [name, {
    pressed: false,
    released: false,
    held: false,
    heldFrames: 0,
    ...(buttons[name] ?? {}),
  }])) as Record<ButtonName, ButtonState>;
  return { frame: frameNo, buttons: built, stick: { ...stick }, rawStick: { ...stick } };
}

/** W-150 后 held/released/analogMove 的唯一写点是 restoreControl——经快照 aigameControl 注入。 */
function seedControl(engine: GameEngine, control: AIGameControlSnapshot): void {
  const snapshot = engine.createSnapshot();
  snapshot.aigameControl = control;
  // November 快照自带 checksum 字段（覆盖除自身外全部载荷），改簿记后需按同一口径重算。
  const { checksum: _checksum, ...payload } = snapshot;
  snapshot.checksum = checksumOf(payload);
  engine.restoreSnapshot(snapshot);
}

describe('November control state & input replay (migrated from aigame.test.ts, W-150)', () => {
  it('holds movement through fixed steps and supports explicit release', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    const player = engine.state.entities.get('player')!;
    engine.setAIGameInput(input({ right: { held: true, heldFrames: 1 } }, { x: 1, y: 0 }));
    for (let i = 0; i < 5; i++) engine.update(PHYSICS_DT);
    expect(player.physics.pos.x).toBeGreaterThan(300);
    const moved = player.physics.pos.x;
    engine.setAIGameInput(input({}, { x: 0, y: 0 }));
    for (let i = 0; i < 20; i++) engine.update(PHYSICS_DT);
    expect(player.physics.pos.x - moved).toBeLessThan(1);
  });

  it('exposes reload as a one-frame edge and repeats weapon state on the engine entity', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.equipWeapon('player', { magazineSize: 2, reserveAmmo: 3, reloadFrames: 3 });
    const player = engine.state.entities.get('player')!;
    player.weapon!.ammo = 1;
    engine.startReplayRecording();
    engine.setAIGameInput(input({ reload: { pressed: true, held: true, heldFrames: 1 } }));
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    const replay = payloadOf(engine.stopRecording());
    expect(replay.inputs[0]!.buttons.reload.pressed).toBe(true);
    expect(replay.inputs[1]!.buttons.reload.pressed).toBe(false);
    expect(player.weapon!.ammo).toBe(1);
    expect(player.weapon!.reserveAmmo).toBe(3);
    expect(player.weapon!.reloadFramesRemaining).toBeGreaterThan(0);
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    expect(player.weapon!.ammo).toBe(2);
    expect(player.weapon!.reserveAmmo).toBe(2);
  });

  it('consumes attack as a one-frame edge in the normal input pipeline', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.startReplayRecording();
    engine.setAIGameInput(input({ attack: { pressed: true, held: true, heldFrames: 1 } }));
    engine.update(PHYSICS_DT);
    engine.update(PHYSICS_DT);
    const replay = payloadOf(engine.stopRecording());
    expect(replay.inputs[0]!.buttons.attack.pressed).toBe(true);
    expect(replay.inputs[1]!.buttons.attack.pressed).toBe(false);
  });

  it('produces identical snapshots for identical input sequences', () => {
    const left = new GameEngine({ level: makeLevel(), seed: 1 });
    const right = new GameEngine({ level: makeLevel(), seed: 1 });
    for (const engine of [left, right]) {
      engine.setAIGameInput(input({}, { x: 0.5, y: -0.5 }));
      for (let i = 0; i < 4; i++) engine.update(PHYSICS_DT);
      engine.setAIGameInput(input({}));
      engine.setAIGameInput(input({ jump: { pressed: true, held: true, heldFrames: 1 } }));
      engine.update(PHYSICS_DT);
      engine.setAIGameInput(input({}));
      engine.update(PHYSICS_DT);
    }
    expect(left.createSnapshot()).toEqual(right.createSnapshot());
  });

  it.each([
    {
      label: 'held',
      control: { held: ['right'] as ButtonName[], released: [] as ButtonName[], analogMove: { x: 0, y: 0 } },
    },
    {
      label: 'analog',
      control: { held: [] as ButtonName[], released: [] as ButtonName[], analogMove: { x: 0.5, y: -0.25 } },
    },
    {
      label: 'released',
      control: { held: [] as ButtonName[], released: ['right'] as ButtonName[], analogMove: { x: 0, y: 0 } },
    },
  ])('restores $label controls across snapshots and continues identically', ({ control }) => {
    const source = new GameEngine({ level: makeLevel(), seed: 7 });
    seedControl(source, control);
    source.update(PHYSICS_DT);
    const snapshot = source.createSnapshot();
    // 这条在验什么：注入的簿记经 captureControl 原样读回（restoreControl→capture 往返，含 held 插入顺序）。
    expect(snapshot.aigameControl).toEqual(control);

    const restored = new GameEngine({ level: makeLevel(), seed: 7 });
    seedControl(restored, { held: ['left'], released: [], analogMove: { x: -1, y: 1 } });
    restored.restoreSnapshot(snapshot);
    // 这条在验什么：恢复实例先持不同簿记再 restore——恢复是真写簿记，不是恰同值空转。
    expect(restored.createSnapshot()).toEqual(snapshot);

    for (let i = 0; i < 6; i++) {
      source.update(PHYSICS_DT);
      restored.update(PHYSICS_DT);
    }
    // 这条在验什么：簿记恢复后两实例继续模拟，checksum 与快照保持一致。
    expect(restored.computeChecksum()).toBe(source.computeChecksum());
    expect(restored.createSnapshot()).toEqual(source.createSnapshot());
  });

  it('includes closed-over control state in the deterministic checksum', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    const initial = engine.computeChecksum();
    seedControl(engine, { held: [], released: [], analogMove: { x: 0.5, y: -0.5 } });
    expect(engine.state.frame).toBe(0);
    // 这条在验什么：computeChecksum 的输入含 captureControl()（簿记变化必须改变指纹）。
    expect(engine.computeChecksum()).not.toBe(initial);
    seedControl(engine, { held: [], released: [], analogMove: { x: 0, y: 0 } });
    expect(engine.computeChecksum()).toBe(initial);
  });

  it('setAIGameInput drives the input pipeline without writing control bookkeeping', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 1 });
    engine.setAIGameInput(input({ right: { held: true, heldFrames: 1 } }, { x: 1, y: 0 }));
    engine.update(PHYSICS_DT);
    // 这条在验什么：簿记只由簿记面写（restoreControl），输入面驱动不产生 held/analogMove——
    // 原 act('right') 产生 held:['right'] 的路径已随透传面删除。
    expect(engine.createSnapshot().aigameControl).toEqual({ held: [], released: [], analogMove: { x: 0, y: 0 } });
  });
});
