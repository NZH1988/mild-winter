/**
 * W-143 · December 回放完整性接线用例（D-028 采丙）。
 *
 * W-154 后：内层两字段在 `EnsoReplay.payload` 里；本文件继续验证**内层**完整性，
 * 需要外层合法时用 `withPayload` 重封（两层各管各的）。
 */

import { describe, expect, it } from 'vitest';
import {
  REPLAY_INTEGRITY_ALGORITHM,
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  attachReplayIntegrityOptOut,
  computeReplayIntegrity,
  verifyReplayIntegrity,
} from '@mildwinter/shared/canonicalize';
import { validateEnsoReplay, type EnsoReplay } from '@mildwinter/enso';
import { GameEngine, vec3 } from '../src/index.js';
import { input, testLevel } from './fixtures.js';
import type { ReplayData } from '../src/types.js';
import { payloadOf, withPayload } from './envelope-helpers.js';

function newEngine(): GameEngine {
  const level = testLevel({
    spawnPoints: [
      { id: 'player', type: 'player', pos: vec3(64, 64, 32) },
      { id: 'enemy', type: 'enemy', pos: vec3(128, 64, 32), enemyId: 'grunt' },
    ],
  });
  const engine = new GameEngine(level, 7);
  const enemy = engine.state.entities.find((entity) => entity.type === 'enemy');
  if (enemy) delete enemy.ai;
  return engine;
}

/** 录一段短回放（真走引擎录制路径），返回协议信封。 */
function record(): EnsoReplay {
  const engine = newEngine();
  engine.startReplayRecording();
  for (let i = 0; i < 3; i += 1) engine.step(input({ move: { x: 0, y: i === 1 ? 1 : 0 } }));
  return engine.stopRecording();
}

describe('W-143 · December 回放完整性接线', () => {
  it('新产出的回放默认带 integrityChecksum 与 integrity', () => {
    const envelope = record();
    const data = payloadOf(envelope);
    expect(Number.isInteger(data.integrityChecksum)).toBe(true);
    expect(data.integrity?.algorithm).toBe(REPLAY_INTEGRITY_ALGORITHM);
    expect(data.integrity?.optedOut).toBe(false);
    expect(data.integrityChecksum).toBe(computeReplayIntegrity(data));
    expect(verifyReplayIntegrity(data)).toBe('verified');
    expect(validateEnsoReplay(envelope)).toBe('verified');
  });

  it('校验通过的回放能正常重放', () => {
    expect(() => newEngine().replay(record())).not.toThrow();
  });

  it('篡改 initialSnapshot → 抛完整性错', () => {
    const envelope = record();
    const data = structuredClone(payloadOf(envelope));
    (data.initialSnapshot as unknown as { frame: number }).frame += 1;
    expect(() => newEngine().replay(withPayload(envelope, data))).toThrow();
  });

  it('篡改输入序列 → 抛完整性错', () => {
    const envelope = record();
    const data = structuredClone(payloadOf(envelope));
    (data.inputs[0] as unknown as { frame: number }).frame += 5;
    expect(() => newEngine().replay(withPayload(envelope, data))).toThrow();
  });

  it('旧回放（内层两字段都删）→ 正常重放，不抛', () => {
    const envelope = record();
    const legacy = structuredClone(payloadOf(envelope)) as unknown as Record<string, unknown>;
    delete legacy['integrityChecksum'];
    delete legacy['integrity'];
    expect(verifyReplayIntegrity(legacy)).toBe('legacy');
    expect(() => newEngine().replay(withPayload(envelope, legacy as unknown as ReplayData))).not.toThrow();
  });

  it('显式 opt-out → 可回放，判定 opted-out', () => {
    const envelope = record();
    const opted = attachReplayIntegrityOptOut(structuredClone(payloadOf(envelope)), '外部工具产出的回放');
    expect(verifyReplayIntegrity(opted)).toBe('opted-out');
    expect(() => newEngine().replay(withPayload(envelope, opted))).not.toThrow();
  });

  it('★ 新格式漏写校验值 → 抛 shape 错', () => {
    const envelope = record();
    const forgot = structuredClone(payloadOf(envelope)) as unknown as Record<string, unknown>;
    delete forgot['integrityChecksum'];
    expect(() => newEngine().replay(withPayload(envelope, forgot as unknown as ReplayData))).toThrow(ReplayIntegrityShapeError);
  });

  it('★ 引擎自己看不出来的篡改 → 由完整性校验抓住（甲：覆盖整份 payload）', () => {
    // 往回放里塞一个引擎根本不看的键：结构合法、引擎不报错、重放照样跑到最后，
    // 正是 W-142 那类「静默可改」——只有整份 payload 的校验值能看见它。
    const envelope = record();
    const data = structuredClone(payloadOf(envelope)) as unknown as Record<string, unknown>;
    data['injectedField'] = 1;
    expect(() => newEngine().replay(withPayload(envelope, data as unknown as ReplayData))).toThrow(ReplayIntegrityMismatchError);
  });
});
