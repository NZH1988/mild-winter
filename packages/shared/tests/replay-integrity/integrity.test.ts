/**
 * W-143 · 回放完整性（共享层一套实现）—— 语义与三态用例。
 *
 * 这四条是整单的地基：
 *   ① 有校验值 → 校，不匹配抛；
 *   ② 显式 opt-out → 跳过但必须留理由；
 *   ③ 旧回放（两者都无）→ 跳过；
 *   ④ **新格式却漏写校验值 → 抛**（不能与旧回放混同）。
 *
 * 第四行最容易做成"看起来对"：若漏写也静默当成旧回放，"忘了写"就永远不会被发现。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPLAY_INTEGRITY_ALGORITHM,
  REPLAY_INTEGRITY_FORMAT_VERSION,
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  attachReplayIntegrity,
  attachReplayIntegrityOptOut,
  computeReplayIntegrity,
  replayIntegrityPayload,
  verifyReplayIntegrity,
} from '../../src/canonicalize/replay-integrity.js';

function samplePayload(): Record<string, unknown> {
  return {
    version: '0.0.0-test',
    seed: 7,
    initialSnapshot: { frame: 0, entities: [{ id: 1, hp: 10 }], stats: { kills: 0 } },
    inputs: [{ move: { x: 0, y: 0 }, attack: false }, { move: { x: 1, y: 0 }, attack: true }],
    checksums: [11, 22, 33],
    accumulators: [0, 0.016],
    finalChecksum: 33,
    accumulator: 0.032,
  };
}

describe('W-143 · 共享层回放完整性', () => {
  it('新产出默认带两字段（默认写，D-028 三·一）', () => {
    const data = attachReplayIntegrity(samplePayload());
    expect(Number.isInteger(data.integrityChecksum)).toBe(true);
    expect(data.integrity).toEqual({
      formatVersion: REPLAY_INTEGRITY_FORMAT_VERSION,
      algorithm: REPLAY_INTEGRITY_ALGORITHM,
      optedOut: false,
    });
    expect(verifyReplayIntegrity(data)).toBe('verified');
  });

  it('校验值覆盖「整个 payload 除自身与 integrity」（甲：范围）', () => {
    const base = attachReplayIntegrity(samplePayload());

    // 逐块篡改：初始快照 / 输入 / 逐帧校验和 / 收尾 —— 任何一块都要被抓
    const tamperSnapshot = structuredClone(base);
    (tamperSnapshot.initialSnapshot as { stats: { kills: number } }).stats.kills = 1;

    const tamperInputs = structuredClone(base);
    (tamperInputs.inputs as Array<{ attack: boolean }>)[1]!.attack = false;

    const tamperChecksums = structuredClone(base);
    (tamperChecksums.checksums as number[])[2] = 34;

    const tamperFinal = structuredClone(base);
    tamperFinal.finalChecksum = 99;

    for (const [name, data] of Object.entries({ tamperSnapshot, tamperInputs, tamperChecksums, tamperFinal })) {
      expect(() => verifyReplayIntegrity(data), `${name} 应被抓`).toThrow(ReplayIntegrityMismatchError);
    }
  });

  it('旧回放（两字段都无）→ legacy，不抛（D-028：不强制升级）', () => {
    expect(verifyReplayIntegrity(samplePayload())).toBe('legacy');
  });

  it('显式 opt-out → opted-out；无理由的 opt-out → 抛', () => {
    const data = attachReplayIntegrityOptOut(samplePayload(), '本回放用于外部调试工具，不含校验值');
    expect(verifyReplayIntegrity(data)).toBe('opted-out');
    expect(() => attachReplayIntegrityOptOut(samplePayload(), '   ')).toThrow(ReplayIntegrityShapeError);

    const noReason = structuredClone(data) as Record<string, unknown>;
    const meta = noReason['integrity'] as Record<string, unknown>;
    delete meta['optOutReason'];
    expect(() => verifyReplayIntegrity(noReason)).toThrow(ReplayIntegrityShapeError);
  });

  it('★ 新格式漏写校验值 → 抛（与旧回放区分开）', () => {
    const data = attachReplayIntegrity(samplePayload()) as Record<string, unknown>;
    delete data['integrityChecksum'];
    expect(() => verifyReplayIntegrity(data)).toThrow(ReplayIntegrityShapeError);
    // 错误信息要点明"不是旧回放"
    expect(() => verifyReplayIntegrity(data)).toThrow(/不是旧回放/);
  });

  it('版本/算法不认识 → 抛（无法验证就不要假装验证）', () => {
    const badVersion = structuredClone(attachReplayIntegrity(samplePayload())) as Record<string, unknown>;
    (badVersion['integrity'] as Record<string, unknown>)['formatVersion'] = 99;
    expect(() => verifyReplayIntegrity(badVersion)).toThrow(ReplayIntegrityShapeError);

    const badAlgorithm = structuredClone(attachReplayIntegrity(samplePayload())) as Record<string, unknown>;
    (badAlgorithm['integrity'] as Record<string, unknown>)['algorithm'] = 'local-fourth-implementation';
    expect(() => verifyReplayIntegrity(badAlgorithm)).toThrow(ReplayIntegrityShapeError);
  });

  it('opt-out 与校验值同时出现 → 抛（两处声明矛盾）', () => {
    const data = structuredClone(attachReplayIntegrity(samplePayload())) as Record<string, unknown>;
    (data['integrity'] as Record<string, unknown>)['optedOut'] = true;
    (data['integrity'] as Record<string, unknown>)['optOutReason'] = '矛盾样本';
    expect(() => verifyReplayIntegrity(data)).toThrow(ReplayIntegrityShapeError);
  });

  it('payload 排除自身按键：加/删两字段不改变 payload 形状', () => {
    const payload = samplePayload();
    const withFields = attachReplayIntegrity(payload);
    expect(Object.keys(replayIntegrityPayload(withFields)).sort()).toEqual(Object.keys(payload).sort());
    expect(computeReplayIntegrity(withFields)).toBe(computeReplayIntegrity(payload));
  });

  it('确定性：同一 payload 多次计算同值；键序不同也同值（canonicalize 归一的功劳）', () => {
    const a = samplePayload();
    const b: Record<string, unknown> = {};
    for (const key of Object.keys(a).reverse()) b[key] = a[key];
    expect(computeReplayIntegrity(a)).toBe(computeReplayIntegrity(a));
    expect(computeReplayIntegrity(a)).toBe(computeReplayIntegrity(b));
  });
});

describe('W-143 · 验收 7：三引擎只是接线，算法只有一份', () => {
  it('三个引擎的 core.ts 不出现本地校验实现，只 import 共享模块', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const engines = ['november', 'december', 'january'];
    for (const engine of engines) {
      const source = readFileSync(join(root, `${engine}/src/engine/core.ts`), 'utf8');
      // 必须接线
      expect(source, `${engine} 应 import 共享完整性模块`).toContain("from '@mildwinter/shared/canonicalize'");
      expect(source, `${engine} 应在产出时附校验值`).toContain('attachReplayIntegrity(');
      expect(source, `${engine} 应在入口校验`).toContain('verifyReplayIntegrity(');
      // 不许再写一套：本地不得出现自己的 FNV 循环，也不得自定义完整性计算
      expect(source, `${engine} 不得自建 FNV 循环`).not.toMatch(/0x811c9dc5/);
      expect(source, `${engine} 不得自建完整性计算`).not.toMatch(/function\s+(computeReplayIntegrity|replayIntegrityPayload)\s*\(/);
      // 若本地存在同名 canonicalize，它必须只是**转发**共享实现（November 就是这种薄壳），不许是第二套
      const localCanonicalize = /function canonicalize\(value: unknown\): unknown \{\s*return ([A-Za-z0-9_]+)\(value\);\s*\}/.exec(source);
      if (localCanonicalize) {
        expect(localCanonicalize[1], `${engine} 的本地 canonicalize 只能是共享实现的转发`).toBe('sharedCanonicalize');
      }
    }
  });
});
