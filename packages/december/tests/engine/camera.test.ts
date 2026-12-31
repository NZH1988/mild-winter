import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { PHYSICS_DT, vec3, worldToScreen } from '../../src/types';
import { input, testLevel } from '../fixtures';
import { payloadOf } from '../envelope-helpers.js';

describe('December 跟随相机 C1', () => {
  it('无边界时按 0.15 插值追随玩家，目标点保持未夹紧', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.state.camera = { x: -100, y: -200 };
    engine.step(input({ move: { x: 1, y: 0 } }));
    const player = engine.state.entities[0]!;
    const target = worldToScreen(player.pos);
    expect(engine.state.cameraLerp).toBe(0.15);
    expect(engine.state.cameraTarget).toEqual(target);
    expect(engine.state.camera.x).toBeCloseTo(-100 + (target.x + 100) * 0.15);
    expect(engine.state.camera.y).toBeCloseTo(-200 + (target.y + 200) * 0.15);
  });

  it('初始与步进后都按等距投影四角包围盒钳制', () => {
    const level = testLevel({
      width: 12,
      height: 12,
      spawnPoints: [{ id: 'player', type: 'player', pos: vec3(640, 64, 32) }],
      cameraBounds: { min: { x: 64, y: 64 }, max: { x: 640, y: 192 } },
    });
    const engine = new GameEngine(level, 1 /* W-138 保原值: 原默认 seed=1 */);
    const target = worldToScreen(engine.state.entities[0]!.pos);
    expect(engine.state.cameraTarget).toEqual(target);
    expect(engine.state.camera).toEqual(target);
    expect(engine.state.camera.x).toBe(25344);

    engine.state.camera = { x: 26000, y: 6000 };
    engine.step(input());
    expect(engine.state.cameraTarget).toEqual(target);
    expect(engine.state.camera.x).toBe(25344);
    expect(engine.state.camera.y).toBeCloseTo(6000 + (target.y - 6000) * 0.15);
  });

  it('左侧投影边界不会被对角两点钳制误删', () => {
    const engine = new GameEngine(testLevel({
      width: 12,
      height: 12,
      spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 192, 32) }],
      cameraBounds: { min: { x: 64, y: 64 }, max: { x: 640, y: 192 } },
    }), 1 /* W-138 保原值: 原默认 seed=1 */);
    expect(engine.state.camera).toEqual(worldToScreen(engine.state.entities[0]!.pos));
    expect(engine.state.camera.x).toBe(-5632);
  });

  it('相机随快照恢复与回放保持一致', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.startReplayRecording();
    for (let i = 0; i < 12; i++) engine.step(input({ move: { x: 1, y: i < 6 ? 0 : 1 } }));
    const replay = engine.stopRecording();
    const payload = payloadOf(replay);
    const expected = structuredClone(engine.state.camera);

    const restored = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    restored.restoreSnapshot(payload.initialSnapshot);
    restored.replay(replay);
    expect(restored.state.camera).toEqual(expected);
    expect(restored.computeChecksum()).toBe(payload.finalChecksum);
  });

  it('暂停快照不变，单步只推进一次相机与物理时间', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.state.camera = { x: -100, y: -200 };
    engine.setPaused(true);
    const snapshot = engine.createSnapshot();
    const checksum = engine.computeChecksum();
    engine.update(PHYSICS_DT * 10);
    expect(engine.createSnapshot()).toEqual(snapshot);
    expect(engine.computeChecksum()).toBe(checksum);

    engine.stepOnce();
    expect(engine.state.time).toBeCloseTo(PHYSICS_DT);
    const target = worldToScreen(engine.state.entities[0]!.pos);
    expect(engine.state.cameraTarget).toEqual(target);
    expect(engine.state.camera.x).toBeCloseTo(-100 + (target.x + 100) * 0.15);
    expect(engine.state.camera.y).toBeCloseTo(-200 + (target.y + 200) * 0.15);
  });
});
