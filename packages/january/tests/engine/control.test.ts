/**
 * January 控制状态与输入回放（W-150：自 aigame.test.ts 迁移的引擎行为断言）。
 *
 * 迁移说明：旧 `aigame.test.ts` 的透传契约断言（快照观察/actions 列表/act 驱动/reset/
 * window 安装/未知动作抛错/终局隐藏动作）随透传面删除（D-025 全删不留 opt-in）；
 * 本文件保留**引擎行为**断言——固定步移动与释放、Y 轴映射、武器开火、look、确定性快照、
 * 回放中的控制状态与 reset baseline 往返、畸形控制状态拒绝。驱动方式由透传 act() 改为
 * 引擎公开面 `setAIGameInput` 注入输入帧。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, createArenaLevel } from '../../src/engine/core.js';
import { createCombatState, createWeaponState } from '../../src/combat/index.js';
import { emptyInput, vec3 } from '../../src/types.js';
import type { InputFrame, ReplayData } from '../../src/types.js';
import { payloadOf, withPayload } from '../envelope-helpers.js';

function arena(enemy = false) {
  return createArenaLevel({
    spawnPoints: [
      { id: 'player', type: 'player', pos: vec3(0, 0.01, 0) },
      ...(enemy ? [{ id: 'enemy', type: 'enemy' as const, pos: vec3(0, 0.01, 4), enemyId: 'grunt' }] : []),
    ],
  });
}

function aiInput(overrides: Partial<InputFrame> = {}): InputFrame {
  return { ...emptyInput(), ...overrides };
}

/** W-150 测试构造用：改回放数据前去掉内层完整性两字段（旧回放兼容路径；外层由 withPayload 重封）。 */
function withoutIntegrity(envelope: ReturnType<GameEngine['stopRecording']>): ReplayData {
  const copy = structuredClone(payloadOf(envelope));
  delete copy.integrityChecksum;
  delete copy.integrity;
  return copy;
}

describe('January control state & input replay (migrated from aigame.test.ts, W-150)', () => {
  it('holds movement through fixed steps and supports explicit release', () => {
    const engine = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    engine.setAIGameInput(aiInput({ move: { x: 1, y: 0 } }));
    for (let i = 0; i < 5; i++) engine.step();
    expect(engine.player!.pos.x).toBeLessThan(0);
    const moved = engine.player!.pos.x;
    engine.setAIGameInput(aiInput({ move: { x: 0, y: 0 } }));
    for (let i = 0; i < 3; i++) engine.step();
    expect(engine.player!.pos.x - moved).toBeLessThan(0.2);
  });

  it('maps held and analog Y consistently to camera-relative forward movement', () => {
    const engines = [0, 1, 2, 3].map(() => new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] }));
    engines[0]!.setAIGameInput(aiInput({ move: { x: 0, y: 1 } }));
    engines[1]!.setAIGameInput(aiInput({ move: { x: 0, y: -1 } }));
    engines[2]!.setAIGameInput(aiInput({ move: { x: 0, y: 1 } }));
    engines[3]!.setAIGameInput(aiInput({ move: { x: 0, y: -1 } }));
    for (const engine of engines) {
      for (let i = 0; i < 5; i++) engine.step();
    }
    expect(engines[0]!.player!.pos.z).toBeGreaterThan(0);
    expect(engines[1]!.player!.pos.z).toBeLessThan(0);
    expect(engines[2]!.player!.pos.z).toBeGreaterThan(0);
    expect(engines[3]!.player!.pos.z).toBeLessThan(0);
    expect(engines[0]!.player!.pos.z).toBeCloseTo(engines[2]!.player!.pos.z, 6);
    expect(engines[1]!.player!.pos.z).toBeCloseTo(engines[3]!.player!.pos.z, 6);
  });

  it('fires an equipped weapon once through the normal attack input', () => {
    const engine = new GameEngine(arena(true), { seed: arena(true).seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
    engine.state.camera.yaw = 0;
    engine.state.camera.pitch = 0;
    engine.player!.weapon = createWeaponState({ damage: 10, hitPause: 0 });
    const enemy = engine.state.entities.find(entity => entity.type === 'enemy')!;
    enemy.combat = createCombatState({ hp: 100, maxHp: 100 });
    engine.setAIGameInput(aiInput({ attack: true }));
    engine.step();
    expect(enemy.combat!.hp).toBe(90);
    expect(engine.player!.weapon!.ammo).toBe(11);
    engine.step();
    expect(engine.player!.weapon!.ammo).toBe(11);
  });

  it('applies normalized look input to the camera', () => {
    const engine = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    const yaw = engine.state.camera.yaw;
    // 原 act({ type: 'look', x: 1 }) 的契约把轴值 ×100 后写入 InputFrame.look；这里直接注入同一帧。
    engine.setAIGameInput(aiInput({ look: { x: 100, y: 0 } }));
    engine.step();
    expect(engine.state.camera.yaw).toBeCloseTo(yaw - 0.25, 6);
  });

  it('produces identical snapshots for identical input sequences', () => {
    const left = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    const right = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    for (const engine of [left, right]) {
      engine.setAIGameInput(aiInput({ move: { x: 0.5, y: -0.5 } }));
      for (let i = 0; i < 4; i++) engine.step();
      engine.setAIGameInput(aiInput());
      engine.setAIGameInput(aiInput({ jump: true }));
      engine.step();
      engine.setAIGameInput(aiInput());
      engine.step();
    }
    expect(left.getSnapshot()).toEqual(right.getSnapshot());
  });

  it('preserves AI input through replay and continues identically', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.state.camera.yaw = Math.PI / 2;
    original.setAIGameInput(aiInput({ move: { x: 1, y: 0 } }));
    original.startRecording();
    for (let i = 0; i < 4; i++) original.step();
    const replay = original.stopRecording();

    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    restored.replay(replay);
    expect(restored.getSnapshot()).toEqual(original.getSnapshot());

    original.setAIGameInput(aiInput());
    restored.setAIGameInput(aiInput());
    original.step();
    restored.step();
    expect(restored.getSnapshot()).toEqual(original.getSnapshot());
  });

  it('replays AI control changes recorded between fixed steps', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.setAIGameInput(aiInput({ move: { x: 1, y: 0 } }));
    original.step();
    original.step();
    original.startRecording();
    original.step();
    original.step();
    original.setAIGameInput(aiInput());
    original.step();
    original.setAIGameInput(aiInput({ move: { x: -1, y: 0 } }));
    original.step();
    original.step();
    const replay = original.stopRecording();
    expect(payloadOf(replay).operations?.some(operation => operation.type === 'aigame')).toBe(true);

    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    restored.replay(replay);
    expect(restored.getSnapshot()).toEqual(original.getSnapshot());
    original.setAIGameInput(aiInput());
    restored.setAIGameInput(aiInput());
    original.step();
    restored.step();
    expect(restored.getSnapshot()).toEqual(original.getSnapshot());
  });

  it('restores final AI control state from replay and records it sorted', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.startRecording();
    original.setAIGameInput(aiInput({ move: { x: 0.5, y: 0 } }));
    original.step();
    const replay = original.stopRecording();
    const aigameOp = payloadOf(replay).operations?.find(operation => operation.type === 'aigame');
    // 这条在验什么：录制 setAIGameInput 时把当前控制簿记写进 aigame 操作（初始为空簿记）。
    expect(aigameOp).toMatchObject({ type: 'aigame', control: { held: [], analogMove: { x: 0, y: 0 } } });

    // 经回放注入非空簿记，再由下一次录制 initialAigameControl（captureControl）读回。
    const seeded = withoutIntegrity(replay);
    seeded.initialAigameControl = { held: ['right', 'guard'], analogMove: { x: 0.25, y: -0.5 } };
    seeded.finalAigameControl = { held: ['right', 'guard'], analogMove: { x: 0.25, y: -0.5 } };
    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    restored.replay(withPayload(replay, seeded));
    restored.startRecording();
    const probe = restored.stopRecording();
    // 这条在验什么：restoreControl 把 finalAigameControl 真写进簿记，captureControl 读回排序后的同一值。
    expect(payloadOf(probe).initialAigameControl).toEqual({ held: ['guard', 'right'], analogMove: { x: 0.25, y: -0.5 } });
  });

  it('rejects malformed control state in replay data', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.startRecording();
    original.step();
    const replay = original.stopRecording();
    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });

    const malformed = structuredClone(payloadOf(replay));
    malformed.finalAigameControl.held = new Array(1) as string[];
    expect(() => restored.replay(withPayload(replay, malformed))).toThrow(/control state/i);
    const sparseInitial = structuredClone(payloadOf(replay));
    sparseInitial.initialAigameControl.held = new Array(1) as string[];
    expect(() => restored.replay(withPayload(replay, sparseInitial))).toThrow(/control state/i);
    const badName = structuredClone(payloadOf(replay));
    badName.finalAigameControl.held = ['fly'];
    expect(() => restored.replay(withPayload(replay, badName))).toThrow(/control state/i);
    const badAnalog = structuredClone(payloadOf(replay));
    badAnalog.finalAigameControl.analogMove = { x: 2, y: 0 };
    expect(() => restored.replay(withPayload(replay, badAnalog))).toThrow(/control state/i);
  });

  it('rejects replay data missing the AI reset baseline', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.startRecording();
    original.step();
    const replay = original.stopRecording();
    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    const missingBaseline = structuredClone(payloadOf(replay)) as Partial<ReplayData>;
    delete missingBaseline.finalAigameResetBaseline;
    expect(() => restored.replay(withPayload(replay, missingBaseline as ReplayData))).toThrow(/reset baseline/i);
  });

  it('round-trips the AI reset baseline through replay data', () => {
    const original = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    original.startRecording();
    original.step();
    const replay = original.stopRecording();
    // W-150：透传 act 摘除后簿记不再在首个动作捕获基线，默认产出为 null。
    expect(payloadOf(replay).finalAigameResetBaseline).toBeNull();
    const baseline = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] }).getSnapshot();
    const withBaseline = withoutIntegrity(replay);
    withBaseline.finalAigameResetBaseline = baseline;
    const restored = new GameEngine(arena(), { seed: arena().seed, aiBehaviors: [] });
    restored.replay(withPayload(replay, withBaseline));
    restored.startRecording();
    const probe = restored.stopRecording();
    // 这条在验什么：replay 的 restoreResetBaseline 写入基线，下一次录制 captureResetBaseline 原样读回。
    expect(payloadOf(probe).finalAigameResetBaseline).toEqual(baseline);
  });
});
