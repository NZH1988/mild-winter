import { describe, expect, it } from 'vitest';
import { checksumOf } from '@mildwinter/shared/canonicalize';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import { NOV_ENGINE_VERSION } from '../src/types';
import type { InputFrame, LevelConfig } from '../src/types';
import { payloadOf, withPayload } from './envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function makeLevel(): LevelConfig {
  return {
    id: 'replay',
    name: 'Replay',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 300, y: 100 }, type: 'player' },
      { id: 'e', pos: { x: 900, y: 100 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 2000, y: 600 } },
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
    music: 'bgm-replay',
  };
}

function input(frame: number, buttons: Partial<InputFrame['buttons']> = {}): InputFrame {
  return { frame, buttons: buttons as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function pacifyEnemies(engine: GameEngine): void {
  for (const entity of engine.state.entities.values()) {
    if (entity.type === 'enemy') delete entity.ai;
  }
}

describe('快照与回放', () => {
  it(`只接受精确 ${NOV_ENGINE_VERSION} 回放与快照，旧版和未来版均拒绝且不修改运行态`, () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    for (let i = 0; i < 2; i++) {
      original.injectInput(input(i));
      original.update(PHYSICS_DT);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    const snapshot = original.createSnapshot();
    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.update(PHYSICS_DT);
    const before = restored.computeChecksum();

    for (const version of ['0.7.0', '0.10.0']) {
      expectErrorCode(() => restored.replay(withPayload(envelope, { ...structuredClone(replay), version })), 'replay-version-unsupported');
      expect(restored.computeChecksum()).toBe(before);

      const oldInitialSnapshot = structuredClone(replay);
      oldInitialSnapshot.initialSnapshot.version = version;
      expectErrorCode(() => restored.replay(withPayload(envelope, oldInitialSnapshot)), 'snapshot-invalid');
      expect(restored.computeChecksum()).toBe(before);

      const mismatchedSnapshot = structuredClone(snapshot);
      mismatchedSnapshot.version = version;
      expectErrorCode(() => restored.restoreSnapshot(mismatchedSnapshot), 'snapshot-invalid');
      expect(restored.computeChecksum()).toBe(before);
    }
  });

  it('快照恢复完整运行时状态且不与原实体共享引用', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(engine);
    for (let i = 0; i < 30; i++) engine.update(PHYSICS_DT);
    const snapshot = engine.createSnapshot();

    engine.restoreSnapshot(snapshot);
    expect(engine.createSnapshot()).toEqual(snapshot);

    snapshot.entities[0]!.physics.pos.x = -999;
    expect(engine.state.entities.get('player')!.physics.pos.x).not.toBe(-999);
  });

  it('固定步输入回放逐帧校验一致', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 123 });
    pacifyEnemies(original);
    original.startReplayRecording();

    for (let i = 0; i < 90; i++) {
      const buttons: Partial<InputFrame['buttons']> = {};
      if (i < 30) buttons.right = { pressed: i === 0, released: false, held: true, heldFrames: i + 1 };
      if (i === 30) buttons.jump = { pressed: true, released: false, held: true, heldFrames: 1 };
      if (i === 60) buttons.attack = { pressed: true, released: false, held: true, heldFrames: 1 };
      original.injectInput(input(i, buttons));
      original.update(PHYSICS_DT);
    }

    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.inputs).toHaveLength(90);
    expect(replay.checksums).toHaveLength(91);

    const restored = new GameEngine({ level: makeLevel(), seed: 123 });
    restored.replay(envelope);

    expect(restored.state.frame).toBe(original.state.frame);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state.entities.get('player')!.physics.pos).toEqual(original.state.entities.get('player')!.physics.pos);
  });

  it('支持从战斗中途录制并跨击中停顿回放', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 7 });
    pacifyEnemies(original);
    const player = original.state.entities.get('player')!;
    const enemy = Array.from(original.state.entities.values()).find(e => e.type === 'enemy')!;
    player.physics.pos = { x: 500, y: 496 };
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.facing = 1;
    enemy.physics.pos = { x: 530, y: 496 };
    original.startReplayRecording();

    for (let i = 0; i < 24; i++) {
      original.injectInput(input(i));
      original.update(PHYSICS_DT);
    }

    const replay = original.stopRecording();
    const restored = new GameEngine({ level: makeLevel(), seed: 7 });
    restored.replay(replay);

    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state.entities.get(enemy.id)!.combat!.hp).toBe(original.state.entities.get(enemy.id)!.combat!.hp);
  });

  it('回放重建录制开始前与开始后的 AI 输入并消费边沿', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    // W-150：原 act 驱动改走引擎公开面 setAIGameInput（透传面已摘除）；断言口径不变。
    original.setAIGameInput({
      ...input(0, { right: { pressed: true, released: false, held: true, heldFrames: 1 } }),
      stick: { x: 1, y: 0 },
    });
    original.startReplayRecording();
    original.update(PHYSICS_DT);
    original.update(PHYSICS_DT);
    original.setAIGameInput(input(1, {
      right: { pressed: false, released: false, held: true, heldFrames: 3 },
      attack: { pressed: true, released: false, held: true, heldFrames: 1 },
    }));
    original.update(PHYSICS_DT);
    original.setAIGameInput(input(2, {
      right: { pressed: false, released: true, held: false, heldFrames: 0 },
      attack: { pressed: false, released: false, held: false, heldFrames: 0 },
    }));
    original.update(PHYSICS_DT);
    original.update(PHYSICS_DT);

    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.aigameInputs).toHaveLength(5);
    expect(replay.aigameInputs[0]!.buttons.right.held).toBe(true);
    expect(replay.aigameInputs[2]!.buttons.attack.pressed).toBe(true);
    expect(replay.aigameInputs[3]!.buttons.attack.pressed).toBe(false);
    expect(replay.aigameInputs[4]!.buttons.right.held).toBe(false);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(envelope);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state.entities.get('player')!.physics.pos).toEqual(original.state.entities.get('player')!.physics.pos);
  });

  // W-150：簿记非平凡化改为快照注入 aigameControl（簿记唯一写点是 restoreControl）；
  // 这条在验什么：录制开始前的控制书状经 startReplayRecording/回放原样保留，
  // 恢复实例与原机继续一致（快照与 checksum 都不漂移）。
  it.each(['held', 'analog'] as const)('回放保留 %s AI 控制状态并在后续动作时继续确定', mode => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    const seeded = original.createSnapshot();
    seeded.aigameControl = mode === 'held'
      ? { held: ['right'], released: [], analogMove: { x: 0, y: 0 } }
      : { held: [], released: [], analogMove: { x: 1, y: 0 } };
    // November 快照自带 checksum（覆盖除自身外载荷），改簿记后按同口径重算再恢复。
    const { checksum: _checksum, ...payload } = seeded;
    seeded.checksum = checksumOf(payload);
    original.restoreSnapshot(seeded);
    original.setAIGameInput({
      ...input(0, mode === 'held' ? { right: { pressed: true, released: false, held: true, heldFrames: 1 } } : {}),
      stick: { x: 1, y: 0 },
    });
    original.startReplayRecording();
    original.update(PHYSICS_DT);
    const replay = original.stopRecording();

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(replay);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());

    original.update(PHYSICS_DT);
    restored.update(PHYSICS_DT);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state.entities.get('player')!.physics.pos).toEqual(original.state.entities.get('player')!.physics.pos);
  });

  it('回放拒绝非持续控制、稀疏控制数组与重复按压状态', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.update(PHYSICS_DT);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    const restored = new GameEngine({ level: makeLevel(), seed: 42 });

    const edgeHeld = structuredClone(replay);
    edgeHeld.finalAigameControl.held = ['attack'];
    expect(() => restored.replay(withPayload(envelope, edgeHeld), false)).toThrow(/控制状态/);

    const sparseHeld = structuredClone(replay);
    sparseHeld.finalAigameControl.held = new Array(1) as typeof sparseHeld.finalAigameControl.held;
    expect(() => restored.replay(withPayload(envelope, sparseHeld), false)).toThrow(/控制状态/);

    const overlapping = structuredClone(replay);
    overlapping.finalAigameControl.held = ['right'];
    overlapping.finalAigameControl.released = ['right'];
    expect(() => restored.replay(withPayload(envelope, overlapping), false)).toThrow(/控制状态/);
  });

  it('回放拒绝 AI 输入序列数量篡改', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.update(PHYSICS_DT);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    replay.aigameInputs = [];

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-ai-input-count-mismatch');
  });

  it('暂停控制发生在多步更新之前且可回放', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.injectInput(input(0, {
      pause: { pressed: true, released: false, held: true, heldFrames: 1 },
    }));
    original.update(PHYSICS_DT * 6);

    expect(original.state.paused).toBe(true);
    expect(original.state.frame).toBe(0);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.inputs).toHaveLength(0);
    expect(replay.controls).toEqual([{ tick: 0, type: 'pause', value: true }]);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('暂停中的单帧步进可回放且不改变确定性载荷', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.setPaused(true);
    original.stepOnce();
    original.stepOnce();
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);

    expect(original.state.frame).toBe(2);
    expect(replay.inputs).toHaveLength(2);
    expect(replay.controls).toEqual([{ tick: 0, type: 'pause', value: true }]);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(envelope);
    expect(restored.state.frame).toBe(2);
    expect(restored.isPaused).toBe(true);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
  });

  it('回放保留时间缩放控制与剩余累加器', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.setTimeScale(0.5);
    original.injectInput(input(0, {
      right: { pressed: true, released: false, held: true, heldFrames: 1 },
    }));
    original.update(PHYSICS_DT * 3);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);

    expect(replay.inputs).toHaveLength(1);
    expect(replay.accumulator).toBeCloseTo(PHYSICS_DT / 2, 8);
    expect(replay.controls).toEqual([{ tick: 0, type: 'timeScale', value: 0.5 }]);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());

    const next = input(1, {
      right: { pressed: false, released: false, held: true, heldFrames: 2 },
    });
    original.injectInput(next);
    restored.injectInput(next);
    original.update(PHYSICS_DT);
    restored.update(PHYSICS_DT);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
  });

  it('高倍率多步更新的步间余量可以回放', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42, timeScale: 5 });
    pacifyEnemies(original);
    original.startReplayRecording();
    for (let i = 0; i < 20; i++) {
      original.injectInput(input(i));
      original.update(PHYSICS_DT * 4);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    expect(replay.accumulators[0]).toBeGreaterThanOrEqual(PHYSICS_DT);

    const restored = new GameEngine({ level: makeLevel(), seed: 42, timeScale: 5 });
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('回放保留录制结束时尚未消耗完的击中停顿', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 7 });
    pacifyEnemies(original);
    const player = original.state.entities.get('player')!;
    const enemy = Array.from(original.state.entities.values()).find(entity => entity.type === 'enemy')!;
    player.physics.pos = { x: 500, y: 496 };
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 1;
    player.facing = 1;
    enemy.physics.pos = { x: 530, y: 496 };
    original.startReplayRecording();
    original.injectInput(input(0));
    original.update(PHYSICS_DT);
    original.update(PHYSICS_DT);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);

    expect(replay.trailingHitPauseTicks).toBe(1);
    const restored = new GameEngine({ level: makeLevel(), seed: 7 });
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('回放拒绝不连续或乱序的输入帧号', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 5 });
    pacifyEnemies(original);
    original.startReplayRecording();
    for (let i = 0; i < 2; i++) {
      original.injectInput(input(i));
      original.update(PHYSICS_DT);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    replay.inputs[1]!.frame = 99;

    const restored = new GameEngine({ level: makeLevel(), seed: 5 });
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-input-frame-noncontiguous');
  });

  it('校验和覆盖待注入输入与剩余累加器', () => {
    const first = new GameEngine({ level: makeLevel(), seed: 42 });
    const second = new GameEngine({ level: makeLevel(), seed: 42 });
    first.injectInput(input(0));
    second.injectInput(input(0, { right: { pressed: true, released: false, held: true, heldFrames: 1 } }));
    expect(first.computeChecksum()).not.toBe(second.computeChecksum());

    const before = first.computeChecksum();
    first.update(PHYSICS_DT / 4);
    expect(first.state.frame).toBe(0);
    expect(first.computeChecksum()).not.toBe(before);
  });

  it('回放拒绝越界累加器并检测合法累加器篡改', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    for (let i = 0; i < 2; i++) {
      original.injectInput(input(i));
      original.update(PHYSICS_DT);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    replay.accumulator = 100;

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-accumulator-invalid');

    replay.accumulator = PHYSICS_DT / 4;
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-final-checksum-mismatch');
  });

  it('回放拒绝非有限或非整数的尾随击中停顿', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 42 });
    pacifyEnemies(original);
    original.startReplayRecording();
    original.update(PHYSICS_DT);
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);

    const restored = new GameEngine({ level: makeLevel(), seed: 42 });
    replay.trailingHitPauseTicks = Number.POSITIVE_INFINITY;
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-trailing-hitpause-invalid');
    replay.trailingHitPauseTicks = 0.5;
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-trailing-hitpause-invalid');
  });

  it('回放输入被篡改时校验失败', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 5 });
    pacifyEnemies(original);
    original.startReplayRecording();
    for (let i = 0; i < 12; i++) {
      original.injectInput(input(i, { right: { pressed: i === 0, released: false, held: true, heldFrames: i + 1 } }));
      original.update(PHYSICS_DT);
    }
    const envelope = original.stopRecording();
    const replay = payloadOf(envelope);
    replay.inputs[5]!.buttons.right!.held = false;

    const restored = new GameEngine({ level: makeLevel(), seed: 5 });
    expectErrorCode(() => restored.replay(withPayload(envelope, replay)), 'replay-input-checksum-mismatch');
  });

  it('0.8.0 精准弹反的时间停顿与反击窗口逐帧回放一致', () => {
    // W-227（B-3）：单次 update 的固定子步上限缺省 8；本用例按原意一次推进 15 步（覆盖击中停顿结束后
    // pendingHitPauseTicks 被记录的那一步），故显式把 maxSubSteps 配到 15，不依赖「无上限补跑」旧行为。
    const original = new GameEngine({ level: makeLevel(), seed: 7, maxSubSteps: 15 });
    pacifyEnemies(original);
    const player = original.state.entities.get('player')!;
    const enemy = Array.from(original.state.entities.values()).find(entity => entity.type === 'enemy')!;
    player.physics.pos = { x: 500, y: 496 };
    player.physics.grounded = true;
    player.physics.vel = { x: 0, y: 0 };
    player.facing = 1;
    enemy.physics.pos = { x: 530, y: 496 };
    enemy.physics.grounded = true;
    enemy.physics.vel = { x: 0, y: 0 };
    enemy.facing = -1;
    enemy.anim.current = 'attack-light-1';
    enemy.anim.frameIndex = 1;
    const hp = player.combat!.hp
    const guard = player.combat!.guard
    original.startReplayRecording();
    original.injectInput(input(0, { guard: { pressed: true, released: false, held: true, heldFrames: 1 } }));
    original.update(PHYSICS_DT);

    const parried = original.state.entities.get('player')!
    expect(parried.anim.current).toBe('parry-success');
    expect(parried.combat!.counterWindowFrames).toBe(24)
    expect(parried.combat!.hp).toBe(hp)
    expect(parried.combat!.guard).toBe(guard)
    expect(original.isHitPauseActive()).toBe(true)
    expect(original.createSnapshot().hitPause?.totalFrames).toBeGreaterThanOrEqual(12)
    for (let i = 1; i <= 15; i++) original.injectInput(input(i))
    original.update(PHYSICS_DT * 15)

    const envelope = original.stopRecording()
    const replay = payloadOf(envelope)
    expect(replay.version).toBe('0.9.0')
    expect(replay.hitPauseTicks.some(ticks => ticks > 0)).toBe(true)
    const restored = new GameEngine({ level: makeLevel(), seed: 7 })
    restored.replay(envelope)
    expect(restored.createSnapshot()).toEqual(original.createSnapshot())
    expect(restored.state.entities.get('player')!.combat!.counterWindowFrames).toBe(original.state.entities.get('player')!.combat!.counterWindowFrames)
  })

  it('破防硬直进入 0.8.0 快照，旧版本回放与快照被拒绝', () => {
    const original = new GameEngine({ level: makeLevel(), seed: 7 })
    pacifyEnemies(original)
    const player = original.state.entities.get('player')!
    const enemy = Array.from(original.state.entities.values()).find(entity => entity.type === 'enemy')!
    player.physics.pos = { x: 500, y: 496 }
    player.physics.grounded = true
    player.physics.vel = { x: 0, y: 0 }
    player.facing = 1
    player.combat!.guard = 2
    enemy.physics.pos = { x: 530, y: 496 }
    enemy.physics.grounded = true
    enemy.physics.vel = { x: 0, y: 0 }
    enemy.facing = -1
    enemy.anim.current = 'attack-light-1'
    enemy.anim.frameIndex = 1
    original.startReplayRecording()
    original.injectInput(input(0, { guard: { pressed: false, released: false, held: true, heldFrames: 1 } }))
    original.update(PHYSICS_DT)
    const staggered = original.state.entities.get('player')!
    expect(staggered.anim.current).toBe('parry-fail')
    expect(staggered.combat!.hitstunFrames).toBeGreaterThanOrEqual(7)
    expect(staggered.combat!.guard).toBe(0)
    const envelope = original.stopRecording()
    const replay = payloadOf(envelope)
    const expected = original.createSnapshot()
    const restored = new GameEngine({ level: makeLevel(), seed: 7 })
    restored.replay(envelope)
    expect(restored.createSnapshot()).toEqual(expected)

    const oldReplay = structuredClone(replay)
    oldReplay.version = '0.7.0'
    expectErrorCode(() => new GameEngine({ level: makeLevel(), seed: 7 }).replay(withPayload(envelope, oldReplay)), 'replay-version-unsupported')
    const oldSnapshot = structuredClone(expected)
    oldSnapshot.version = '0.7.0'
    expectErrorCode(() => new GameEngine({ level: makeLevel(), seed: 7 }).restoreSnapshot(oldSnapshot), 'snapshot-invalid')
  })
})
