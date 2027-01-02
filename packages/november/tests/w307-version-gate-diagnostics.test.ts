import { describe, expect, it } from 'vitest';
import { ENSO_VERSION } from '@mildwinter/enso';
import { GameEngine } from '../src/engine/core';
import { PHYSICS_DT } from '../src/physics';
import { NOV_ENGINE_VERSION } from '../src/types';
import type { DeterministicSnapshot, InputFrame, LevelConfig } from '../src/types';
import {
  NOVEMBER_ENSO_PROVIDER_ID,
  NOVEMBER_PRNG_ALGORITHM_VERSION,
  NOVEMBER_REPLAY_FORMAT_VERSION,
} from '../src/replay-envelope';
import { payloadOf, withPayload } from './envelope-helpers.js';

function makeLevel(): LevelConfig {
  return {
    id: 'w307',
    name: 'W307',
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
    music: 'bgm-w307',
  };
}

function input(frame: number): InputFrame {
  return { frame, buttons: {} as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function pacifyEnemies(engine: GameEngine): void {
  for (const entity of engine.state.entities.values()) {
    if (entity.type === 'enemy') delete entity.ai;
  }
}

function newEngine(seed = 42): GameEngine {
  const engine = new GameEngine({ level: makeLevel(), seed });
  pacifyEnemies(engine);
  return engine;
}

function recordThreeSteps(seed = 42): { original: GameEngine; envelope: ReturnType<GameEngine['stopRecording']> } {
  const original = newEngine(seed);
  original.startReplayRecording();
  for (let i = 0; i < 3; i++) {
    original.injectInput(input(i));
    original.update(PHYSICS_DT);
  }
  return { original, envelope: original.stopRecording() };
}

function catchThrown(fn: () => unknown): unknown {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught, '预期调用抛出错误').toBeDefined();
  return caught;
}

function expectDiagnostic(
  fn: () => unknown,
  expected: { code: string; recorded: string; current: string; messagePrefix?: string },
): Error {
  const caught = catchThrown(fn);
  expect(caught).toBeInstanceOf(Error);
  const error = caught as Error;
  expect(error.constructor, '不得自创 Error 子类').toBe(Error);
  expect(error.name).toBe('Error');
  expect((caught as { code?: string }).code).toBe(expected.code);
  if (expected.messagePrefix) expect(error.message).toContain(expected.messagePrefix);
  expect(error.message).toContain(`记录版本 ${expected.recorded}`);
  expect(error.message).toContain(`当前引擎版本 ${expected.current}`);
  return error;
}

describe('W-307 November 行为兼容版本 0.9.0 与原生失败诊断', () => {
  it('版本常量纠偏为 0.9.0，且回放格式/PRNG/协议版本不被连带改动', () => {
    expect(NOV_ENGINE_VERSION).toBe('0.9.0');
    expect(NOVEMBER_REPLAY_FORMAT_VERSION).toBe(1);
    expect(NOVEMBER_PRNG_ALGORITHM_VERSION).toBe('november-mulberry32-lemitre-v2');
    expect(NOVEMBER_ENSO_PROVIDER_ID).toBe('november');
    expect(ENSO_VERSION).toBe('1.0');

    const engine = newEngine();
    const snapshot = engine.createSnapshot();
    expect(snapshot.version).toBe('0.9.0');
    const envelope = engine.exportReplay();
    expect(payloadOf(envelope).version).toBe('0.9.0');
    expect(envelope.meta).toEqual({
      replayFormatVersion: 1,
      ensoVersion: '1.0',
      prngAlgorithmVersion: 'november-mulberry32-lemitre-v2',
      providerId: 'november',
    });
    // 信封外层不承载运行时引擎版本字段：版本只在原生 ReplayData.version / 快照 version。
    expect(Object.keys(envelope.meta)).not.toContain('engineVersion');
    expect(Object.keys(envelope.meta)).not.toContain('version');
  });

  it('当前版本 0.9.0 原生回放与快照不被误伤，正常重演/恢复成功', () => {
    const { original, envelope } = recordThreeSteps();
    const snapshot = original.createSnapshot();
    expect(payloadOf(envelope).version).toBe(NOV_ENGINE_VERSION);

    const replayed = newEngine();
    expect(replayed.replay(envelope)).toBe(envelope);
    expect(replayed.createSnapshot()).toEqual(snapshot);

    const restored = newEngine();
    restored.restoreSnapshot(snapshot);
    expect(restored.createSnapshot()).toEqual(snapshot);
  });

  it('旧版（0.8.2/0.7.0）与未来版（0.10.0）原生回放均以 replay-version-unsupported 拒收，写明记录/当前版本且不改运行态', () => {
    const { envelope } = recordThreeSteps();
    const replay = payloadOf(envelope);
    for (const recordedVersion of ['0.8.2', '0.7.0', '0.10.0']) {
      const rejected = newEngine();
      const before = rejected.computeChecksum();
      const tampered = structuredClone(replay);
      tampered.version = recordedVersion;
      const error = expectDiagnostic(
        () => rejected.replay(withPayload(envelope, tampered)),
        {
          code: 'replay-version-unsupported',
          recorded: recordedVersion,
          current: NOV_ENGINE_VERSION,
          messagePrefix: '不支持的回放版本',
        },
      );
      expect(error.message).toContain(recordedVersion);
      expect(rejected.computeChecksum()).toBe(before);
    }
  });

  it('快照版本不符仍走 snapshot-invalid 路径，message 写明记录/当前版本且不改运行态', () => {
    const { original } = recordThreeSteps();
    const snapshot = original.createSnapshot();
    for (const recordedVersion of ['0.8.2', '0.7.0', '0.10.0']) {
      const rejected = newEngine();
      const before = rejected.computeChecksum();
      const tampered = structuredClone(snapshot);
      tampered.version = recordedVersion;
      expectDiagnostic(
        () => rejected.restoreSnapshot(tampered),
        {
          code: 'snapshot-invalid',
          recorded: recordedVersion,
          current: NOV_ENGINE_VERSION,
          messagePrefix: 'Invalid November snapshot',
        },
      );
      expect(rejected.computeChecksum()).toBe(before);

      expectDiagnostic(
        () => rejected.validateSnapshot(tampered),
        {
          code: 'snapshot-invalid',
          recorded: recordedVersion,
          current: NOV_ENGINE_VERSION,
        },
      );
    }
  });

  it('回放载荷版本为当前版但 initialSnapshot.version 不符时，仍走 snapshot-invalid 并写明两版本', () => {
    const { envelope } = recordThreeSteps();
    const tamperedPayload = structuredClone(payloadOf(envelope));
    tamperedPayload.initialSnapshot.version = '0.8.2';
    const rejected = newEngine();
    const before = rejected.computeChecksum();
    expectDiagnostic(
      () => rejected.replay(withPayload(envelope, tamperedPayload)),
      {
        code: 'snapshot-invalid',
        recorded: '0.8.2',
        current: NOV_ENGINE_VERSION,
        messagePrefix: 'Invalid November snapshot',
      },
    );
    expect(rejected.computeChecksum()).toBe(before);
  });

  it('无可读版本字段的快照/非法输入保持原通用 message 与 snapshot-invalid，不拼出版本详情', () => {
    const { original } = recordThreeSteps();
    const snapshot = original.createSnapshot();
    const rejected = newEngine();
    const noVersion = structuredClone(snapshot) as unknown as { version?: unknown };
    delete noVersion.version;
    for (const bad of [noVersion as unknown as DeterministicSnapshot, null as unknown as DeterministicSnapshot]) {
      const caught = catchThrown(() => rejected.restoreSnapshot(bad));
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code).toBe('snapshot-invalid');
      expect((caught as Error).message).toBe('Invalid November snapshot');
    }
  });
});
