/**
 * W-266 · 阶段十七 HB-03：三引擎回放契约统一跨引擎矩阵
 *
 * 用同一组断言横向约束 Dec / Nov / Jan 三家：
 *   - `replay(validEnvelope)` 返回可用回放结果对象（统一类型 EnsoReplay），可再次作为回放输入，状态/checksum 正确；
 *   - 适用性矩阵：错 version、错 levelId、错 seed 三家均拒，失败不改运行态；
 *   - 错误码公共规范化：旧 code 字符串保留（Dec version/levelId/seed 共用旧码、Nov/Jan version 旧码），
 *     canonical 归类可查（canonicalEngineErrorCode / errorCodeFamily）；
 *     `canonicalCode` 自有属性仅 annotateErrorWithCode 路径写入（Nov/Jan levelId/seed、Jan 裸 Error），
 *     Dec 旧 decemberError 只有 code（canonical 走共享映射表）——故矩阵统一用 canonicalEngineErrorCode 断言。
 *
 * 说明：本文件只做只读跨引擎断言，不改任何引擎行为。
 */

import { describe, expect, it } from 'vitest';
import { wrapEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { canonicalEngineErrorCode, errorCodeFamily } from '@mildwinter/shared/errors';
import { GameEngine as DecemberEngine } from '../../src/engine/core.js';
import { input as decemberInput, testLevel as decemberLevel } from '../fixtures.js';
import { GameEngine as NovemberEngine } from '../../../november/src/engine/core.js';
import { PHYSICS_DT as NOV_DT } from '../../../november/src/physics/index.js';
import type { InputFrame as NovInputFrame, LevelConfig as NovLevelConfig } from '../../../november/src/types.js';
import { createArenaLevel, GameEngine as JanuaryEngine } from '../../../january/src/engine/core.js';
import { checksum as janChecksum } from '../../../january/src/prng.js';
import { emptyInput as janEmptyInput, vec3 } from '../../../january/src/types.js';

function novLevel(): NovLevelConfig {
  return {
    id: 'w266-matrix', name: 'w266-matrix', width: 1000, height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 100, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'g', aabb: { min: { x: 0, y: 104 }, max: { x: 1000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1000, y: 600 } },
    cameraLerp: 0.1, music: 'm',
  };
}

function novInput(frame: number): NovInputFrame {
  return { frame, buttons: {} as NovInputFrame['buttons'], stick: { x: 0, y: 0 } };
}

function janEngine(seed: number): JanuaryEngine {
  return new JanuaryEngine(createArenaLevel({
    spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
  }), { seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

interface ReplayRun {
  returned?: EnsoReplay;
  error?: unknown;
  before: number;
  after: number;
}

interface ReplayAdapter {
  readonly name: string;
  /** 错 version 期望的旧 code（保留）与其 canonical 归类。 */
  readonly versionCode: string;
  readonly versionCanonical: string;
  /** 错 levelId / 错 seed 期望的旧或新 code。 */
  readonly levelCode: string;
  readonly seedCode: string;
  readonly otherLevelId: unknown;
  record(seed: number): EnsoReplay;
  run(seed: number, envelope: EnsoReplay): ReplayRun;
}

function rewrap(envelope: EnsoReplay, patch: Record<string, unknown>): EnsoReplay {
  const payload = { ...structuredClone(envelope.payload as Record<string, unknown>), ...patch };
  return wrapEnsoReplay({ meta: envelope.meta, clock: envelope.clock, seed: envelope.seed, payload: payload as never });
}

const ADAPTERS: readonly ReplayAdapter[] = [
  {
    name: 'December',
    versionCode: 'replay-version-level-or-seed-mismatch',
    versionCanonical: 'replay-level-or-seed-mismatch',
    levelCode: 'replay-version-level-or-seed-mismatch',
    seedCode: 'replay-version-level-or-seed-mismatch',
    otherLevelId: 999,
    record: seed => {
      const engine = new DecemberEngine(decemberLevel(), seed);
      engine.startReplayRecording();
      engine.step(decemberInput());
      engine.step(decemberInput({ move: { x: 1, y: 0 } }));
      return engine.stopRecording();
    },
    run: (seed, envelope) => {
      const engine = new DecemberEngine(decemberLevel(), seed);
      const before = engine.computeChecksum();
      try {
        const returned = engine.replay(envelope);
        return { returned, before, after: engine.computeChecksum() };
      } catch (error) {
        return { error, before, after: engine.computeChecksum() };
      }
    },
  },
  {
    name: 'November',
    versionCode: 'replay-version-unsupported',
    versionCanonical: 'replay-version-unsupported',
    levelCode: 'replay-level-or-seed-mismatch',
    seedCode: 'replay-level-or-seed-mismatch',
    otherLevelId: 'w266-other-level',
    record: seed => {
      const engine = new NovemberEngine({ level: novLevel(), seed });
      for (const entity of engine.state.entities.values()) {
        if (entity.type === 'enemy') delete entity.ai;
      }
      engine.startReplayRecording();
      engine.injectInput(novInput(0));
      engine.update(NOV_DT);
      return engine.stopRecording();
    },
    run: (seed, envelope) => {
      const engine = new NovemberEngine({ level: novLevel(), seed });
      const before = engine.computeChecksum();
      try {
        const returned = engine.replay(envelope);
        return { returned, before, after: engine.computeChecksum() };
      } catch (error) {
        return { error, before, after: engine.computeChecksum() };
      }
    },
  },
  {
    name: 'January',
    versionCode: 'replay-version-unsupported',
    versionCanonical: 'replay-version-unsupported',
    levelCode: 'replay-level-or-seed-mismatch',
    seedCode: 'replay-level-or-seed-mismatch',
    otherLevelId: 999,
    record: seed => {
      const engine = janEngine(seed);
      engine.startRecording();
      engine.step({ ...janEmptyInput(), move: { x: 1, y: 0 } });
      engine.step({ ...janEmptyInput(), jump: true });
      return engine.stopRecording();
    },
    run: (seed, envelope) => {
      const engine = janEngine(seed);
      const before = janChecksum(engine.state);
      try {
        const returned = engine.replay(envelope);
        return { returned, before, after: janChecksum(engine.state) };
      } catch (error) {
        return { error, before, after: janChecksum(engine.state) };
      }
    },
  },
];

describe.each(ADAPTERS.map(adapter => [adapter.name, adapter] as const))('W-266 · 跨引擎回放矩阵 · %s', (_name, adapter) => {
  it('replay(validEnvelope) 返回可用回放结果对象，可再次作为回放输入，状态/checksum 正确', () => {
    const envelope = adapter.record(42);
    const finalChecksum = (envelope.payload as { finalChecksum: number }).finalChecksum;
    const first = adapter.run(42, envelope);
    expect(first.error).toBeUndefined();
    expect(first.returned).toBeDefined();
    expect(first.returned).toBeInstanceOf(Object);
    expect(first.after).toBe(finalChecksum);
    // 返回值可再次作为回放输入（可观测、可复用）
    const second = adapter.run(42, first.returned!);
    expect(second.error).toBeUndefined();
    expect(second.returned).toBeDefined();
    expect(second.after).toBe(finalChecksum);
  });

  it('适用性矩阵：错 version / 错 levelId / 错 seed 均拒，旧码保留＋canonical 归类可查，失败不改运行态', () => {
    const envelope = adapter.record(42);
    const wrongVersion = rewrap(envelope, { version: '0.0.0' });
    const wrongLevel = rewrap(envelope, { levelId: adapter.otherLevelId });

    const versionRun = adapter.run(42, wrongVersion);
    expect(versionRun.error, 'version').toBeInstanceOf(Error);
    expect((versionRun.error as { code?: string }).code, 'version').toBe(adapter.versionCode);
    expect(canonicalEngineErrorCode(versionRun.error), 'version').toBe(adapter.versionCanonical);
    expect(errorCodeFamily(versionRun.error), 'version').toBe('replay');
    expect(versionRun.after, 'version').toBe(versionRun.before);

    const levelRun = adapter.run(42, wrongLevel);
    expect(levelRun.error, 'levelId').toBeInstanceOf(Error);
    expect((levelRun.error as { code?: string }).code, 'levelId').toBe(adapter.levelCode);
    expect(canonicalEngineErrorCode(levelRun.error), 'levelId').toBe('replay-level-or-seed-mismatch');
    expect(errorCodeFamily(levelRun.error), 'levelId').toBe('replay');
    expect(levelRun.after, 'levelId').toBe(levelRun.before);

    const seedRun = adapter.run(43, envelope);
    expect(seedRun.error, 'seed').toBeInstanceOf(Error);
    expect((seedRun.error as { code?: string }).code, 'seed').toBe(adapter.seedCode);
    expect(canonicalEngineErrorCode(seedRun.error), 'seed').toBe('replay-level-or-seed-mismatch');
    expect(errorCodeFamily(seedRun.error), 'seed').toBe('replay');
    expect(seedRun.after, 'seed').toBe(seedRun.before);
  });
});
