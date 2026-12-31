/**
 * W-143 · November 回放完整性接线用例（D-028 采丙）。
 *
 * 引擎侧只做接线：产出时附校验值（`exportReplay`）、入口时校验（`replay` 第一句）。
 * W-154 后内层两字段在 `EnsoReplay.payload` 里；本文件继续验证**内层**完整性，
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
import { GameEngine } from '../src/engine/core.js';
import type { LevelConfig, ReplayData } from '../src/types.js';
import { payloadOf, withPayload } from './envelope-helpers.js';

const DT = 1 / 60;

function makeLevel(): LevelConfig {
  return {
    id: 'w143',
    name: 'w143',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 200, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 1200, y: 600 } },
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
    music: 'm',
  };
}

function idle(frame: number): any {
  const buttons: Record<string, unknown> = {};
  for (const name of ['left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload', 'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu']) {
    buttons[name] = { pressed: false, released: false, held: false, heldFrames: 0 };
  }
  return { frame, buttons, stick: { x: 0, y: 0 } };
}

function newEngine(): GameEngine {
  return new GameEngine({ level: makeLevel(), seed: 7 });
}

/** 录一段短回放（真走引擎的录制路径），返回协议信封。 */
function record(): EnsoReplay {
  const engine = newEngine();
  engine.startReplayRecording();
  for (let i = 0; i < 3; i += 1) {
    engine.injectInput(idle(engine.state.frame));
    engine.update(DT);
  }
  return engine.stopRecording();
}

describe('W-143 · November 回放完整性接线', () => {
  it('新产出的回放默认带 integrityChecksum 与 integrity（默认写）', () => {
    const envelope = record();
    const data = payloadOf(envelope);
    expect(Number.isInteger(data.integrityChecksum)).toBe(true);
    expect(data.integrity?.algorithm).toBe(REPLAY_INTEGRITY_ALGORITHM);
    expect(data.integrity?.optedOut).toBe(false);
    // 与共享层同值：证明没有第二套算法
    expect(data.integrityChecksum).toBe(computeReplayIntegrity(data));
    expect(verifyReplayIntegrity(data)).toBe('verified');
    expect(validateEnsoReplay(envelope)).toBe('verified');
  });

  it('校验通过的回放能正常重放', () => {
    const envelope = record();
    const engine = newEngine();
    expect(() => engine.replay(envelope)).not.toThrow();
  });

  it('篡改 initialSnapshot → 抛完整性错（W-142 靶心）', () => {
    const envelope = record();
    const data = structuredClone(payloadOf(envelope));
    (data.initialSnapshot as unknown as { frame: number }).frame += 1;
    expect(() => newEngine().replay(withPayload(envelope, data))).toThrow();
  });

  it('篡改输入序列 → 抛完整性错（本单不削弱原有保护）', () => {
    const envelope = record();
    const data = structuredClone(payloadOf(envelope));
    (data.inputs[0] as { frame: number }).frame += 5;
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

  it('显式 opt-out → 可回放，且判定为 opted-out（不静默）', () => {
    const envelope = record();
    const opted = attachReplayIntegrityOptOut(structuredClone(payloadOf(envelope)), '外部调试工具产出的回放，不带校验值');
    expect(verifyReplayIntegrity(opted)).toBe('opted-out');
    expect(() => newEngine().replay(withPayload(envelope, opted))).not.toThrow();
  });

  it('★ 新格式漏写校验值 → 抛 shape 错（与旧回放区分）', () => {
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
