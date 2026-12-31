/**
 * W-291 · K-35 契约落地回归（阶段二十 · 依小月裁定书 `240631f`／2026-12-30）
 *
 * 本文件落实裁定 §三.11 的「补强制回归」与 §三.6 的「拒绝码分类固定」：
 *
 *  1. **五拒绝码逐码各至少一例**（`unknown-kind` / `invalid-params` / `not-playing` /
 *     `not-available` / `precondition`）：每例断言拒绝后 `snapshot()`（`stableStringify`）、
 *     `snapshot.frame` 与受管 RNG 状态与调用前**逐字节一致**（`01` §4.4 T3）。
 *  2. **T2：`ok:true` ⇔ `frame` 恰 +1**：同一 `reset` 周期内累计 `{ok:true}` 次数 === `frame` 增量。
 *  3. **拒绝码分类固定**（裁定 §三.6，钉死不再混用）：`actions()` 的 `step` 参数集不按 pos 过滤（列全集）；
 *     参数合法但越过终点 → `precondition`；已声明但不在当前 `actions()`（空撤销栈 `undo`）→ `not-available`；
 *     非法参数（`n=0/4/1.5`）→ `invalid-params`。
 *  4. **PRNG 标识正式登记**：`prngAlgorithmVersion === 'shared-mulberry32-lemitre-v2'`（严禁带工号）。
 *  5. **`summary` 与契约一致**：`turn-based` summary 写明全序、`frame` 语义与 `not-available` 重查口径。
 *
 * 只复用 W-290 场景内核（P-015：直接 import 真码，不复制结算逻辑）；不改生产代码、不改 `00–06`。
 */
import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import type { EnsoAction, EnsoRejectReason } from '@mildwinter/enso';
import {
  W290_GAME_ID,
  W290_GOAL,
  W290_PRNG_ALGORITHM_VERSION,
  buildReplayFile,
  createAtomicBundle,
  descriptorFor,
} from './support/w290-turn-based-scenario.js';

const bytes = (value: unknown): string => stableStringify(value);

interface RejectCase {
  readonly code: EnsoRejectReason;
  readonly label: string;
  /** 把 Provider 推到该拒绝码的判定点；返回要投递的动作（在调用方断言前后状态一致） */
  readonly setup?: (bundle: ReturnType<typeof createAtomicBundle>) => void;
  readonly action: EnsoAction;
}

describe('W-291 · K-35 契约落地回归（turn-based 原子决策回合）', () => {
  it('五拒绝码逐码一例：拒绝后 snapshot/frame/RNG 逐字节不变（T3）', () => {
    const cases: readonly RejectCase[] = [
      {
        code: 'unknown-kind',
        label: '未声明动作类型',
        action: { kind: 'teleport' },
      },
      {
        code: 'invalid-params',
        label: 'step n=0 越出 1..3 参数域',
        action: { kind: 'step', params: { n: 0 } },
      },
      {
        code: 'invalid-params',
        label: 'step n=4 越出参数域（与越界 precondition 区分）',
        action: { kind: 'step', params: { n: 4 } },
      },
      {
        code: 'not-playing',
        label: 'paused 相位下投递合法动作',
        setup: (bundle) => bundle.setPaused(true),
        action: { kind: 'step', params: { n: 1 } },
      },
      {
        code: 'not-available',
        label: '空撤销栈时投递 undo（已声明但不在 actions()）',
        action: { kind: 'undo' },
      },
      {
        code: 'precondition',
        label: 'pos=6 时 step n=3 会越过终点（枚举外二次前置）',
        setup: (bundle) => {
          expect(bundle.provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
          expect(bundle.provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
          expect(bundle.provider.snapshot().state['pos']).toBe(6);
        },
        action: { kind: 'step', params: { n: 3 } },
      },
    ];

    for (const sample of cases) {
      const bundle = createAtomicBundle(7);
      sample.setup?.(bundle);
      const provider = bundle.provider;
      const beforeSnapshot = bytes(provider.snapshot());
      const beforeFrame = provider.snapshot().frame;
      const beforeRng = bundle.rngState();

      expect(provider.act(sample.action), sample.label).toEqual({ ok: false, rejected: sample.code });

      expect(bytes(provider.snapshot()), `${sample.label} · 快照逐字节不变`).toBe(beforeSnapshot);
      expect(provider.snapshot().frame, `${sample.label} · frame 不变`).toBe(beforeFrame);
      expect(bundle.rngState(), `${sample.label} · RNG 不变`).toBe(beforeRng);
    }
  });

  it('T2：ok:true 恰使 frame +1；累计受理数 === frame 增量（拒绝与弃权不推进）', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    const startFrame = provider.snapshot().frame;
    let accepted = 0;

    const sequence: readonly EnsoAction[] = [
      { kind: 'step', params: { n: 1 } }, // accepted
      { kind: 'step', params: { n: 9 } }, // invalid-params
      { kind: 'teleport' }, // unknown-kind
      { kind: 'undo' }, // not-available（空栈）
      { kind: 'wait' }, // accepted
      { kind: 'roll' }, // accepted（消耗 PRNG）
      { kind: 'step', params: { n: 3 } }, // accepted（若越界则 precondition）
    ];

    for (const action of sequence) {
      const before = provider.snapshot().frame;
      const result = provider.act(action);
      const after = provider.snapshot().frame;
      if (result.ok) {
        accepted += 1;
        expect(after, `ok:true 必 frame+1（${JSON.stringify(action)}）`).toBe(before + 1);
      } else {
        expect(after, `拒绝不得推进 frame（${JSON.stringify(action)}）`).toBe(before);
      }
    }

    expect(provider.snapshot().frame).toBe(startFrame + accepted);
  });

  it('拒绝码分类固定（裁定 §三.6）：step 全集不按 pos 过滤，越界=precondition、不在枚举=not-available、非法参数=invalid-params', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;

    // 空栈 undo：不在 actions()；not-available 后重查 actions() 仍无 undo（世界不自走）
    expect(provider.actions().some((a) => a.kind === 'undo')).toBe(false);
    expect(provider.act({ kind: 'undo' })).toEqual({ ok: false, rejected: 'not-available' });
    expect(provider.actions().some((a) => a.kind === 'undo')).toBe(false);

    // 走到 pos=6：step 参数集仍列全集 n=1..3（不按 pos 过滤）
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    const steps = provider.actions().filter((a) => a.kind === 'step').map((a) => (a.params as { n: number }).n);
    expect(steps).toEqual([1, 2, 3]);

    // 同一动作在同一 snapshot 下重复投递得到同一码（确定性）
    for (let i = 0; i < 3; i += 1) {
      expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: false, rejected: 'precondition' });
      expect(provider.act({ kind: 'step', params: { n: 4 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    }

    // 走到终点后：终局相位 not-playing 优先于其它业务判定（全序 unknown-kind → invalid-params → not-playing）
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true }); // pos 7
    expect(provider.snapshot().status.phase).toBe('playing');
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true }); // pos 8 → won
    expect(provider.snapshot().status.phase).toBe('won');
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'step', params: { n: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.actions()).toEqual([]);
    expect(provider.snapshot().state['pos']).toBe(W290_GOAL);
  });

  it('PRNG 标识与 06 §3.3 正式登记一致：shared-mulberry32-lemitre-v2（严禁带工号前缀）', () => {
    expect(W290_PRNG_ALGORITHM_VERSION).toBe('shared-mulberry32-lemitre-v2');
    const file = buildReplayFile(7, [], createAtomicBundle(7).provider.snapshot());
    expect(file.meta.prngAlgorithmVersion).toBe('shared-mulberry32-lemitre-v2');
    expect(file.meta.providerId).toBe(W290_GAME_ID);
    expect(file.clock).toEqual({ model: 'enso-logical', mapping: { kind: 'identical' } });
  });

  it('turn-based summary 与契约一致：写全序、frame 语义、not-available 重查口径', () => {
    const summary = descriptorFor('atomic').summary;
    expect(summary).toContain('unknown-kind → invalid-params → not-playing → not-available → precondition');
    expect(summary).toContain('已结算决策点序号');
    expect(summary).toContain('重查 actions()');
    expect(summary).toContain('原子');
    // realtime 语义不得混入 turn-based summary（不得声称「只投递/等帧边界消费」）
    expect(summary).not.toContain('只投递');
  });
});
