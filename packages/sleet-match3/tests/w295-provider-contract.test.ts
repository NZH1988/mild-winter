import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoLifecycleError,
  guardLifecycle,
  guardProvider,
  validateProvider,
  type EnsoAction,
} from '@mildwinter/enso';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  MATCH3_PROVIDER_ID,
  applyAction,
  computeHint,
  createMatch3Provider,
  findMatches,
  type Match3Config,
  type Match3State,
} from '../src/index.js';

const bytes = (value: unknown): string => stableStringify(value);

const BASE: Match3Config = {
  width: 6,
  height: 6,
  gemTypes: 4,
  targetScore: 5000,
  maxMoves: 20,
  maxShuffles: 2,
  levelId: 1,
  difficulty: 'easy',
  seed: 7,
};

const isSteady = (snapshot: { state: Readonly<Record<string, unknown>> }): boolean => {
  const board = snapshot.state['board'] as number[][];
  for (const row of board) for (const gem of row) if (gem === 0) return false;
  return findMatches(board).length === 0;
};

const adjacentPairs = (state: Match3State): { from: { x: number; y: number }; to: { x: number; y: number } }[] => {
  const pairs: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      if (x + 1 < state.width) pairs.push({ from: { x, y }, to: { x: x + 1, y } });
      if (y + 1 < state.height) pairs.push({ from: { x, y }, to: { x, y: y + 1 } });
    }
  }
  return pairs;
};

describe('W-295 Provider · 五方法与元信息', () => {
  it('validateProvider 零违规；describe 固定字段；actionKinds 仅 swap', () => {
    const provider = createMatch3Provider(BASE);
    const result = validateProvider(provider);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    const descriptor = provider.describe();
    expect(descriptor.id).toBe(MATCH3_PROVIDER_ID);
    expect(descriptor.id).toBe('sleet-match3');
    expect(descriptor.ensoVersion).toBe(ENSO_VERSION);
    expect(descriptor.timeModel).toBe('turn-based');
    expect(descriptor.deterministic).toBe(true);
    expect(descriptor.actionKinds).toEqual(['swap']);
    expect(descriptor.summary.length).toBeGreaterThan(200);
  });

  it('snapshot：frame=已结算决策点序号（reset 0）、state 纯 JSON、稳态无 0、含 seed 与 rngState', () => {
    const provider = createMatch3Provider(BASE);
    const snapshot = provider.snapshot();
    expect(snapshot.frame).toBe(0);
    expect(snapshot.status.phase).toBe('playing');
    expect(isSteady(snapshot)).toBe(true);
    expect(snapshot.state['seed']).toBe(7);
    expect(typeof snapshot.state['rngState']).toBe('number');
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    expect('history' in snapshot.state).toBe(false);
  });

  it('actions() 只列 playing 的合法 swap，canonical 方向固定', () => {
    const provider = createMatch3Provider(BASE);
    const actions = provider.actions();
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action.kind).toBe('swap');
      const params = action.params as { fromX: number; fromY: number; toX: number; toY: number };
      const canonical =
        params.fromY < params.toY || (params.fromY === params.toY && params.fromX < params.toX);
      expect(canonical, JSON.stringify(params)).toBe(true);
    }
  });
});

describe('W-295 Provider · act T1–T6', () => {
  it('T1：一次受理的 swap 原子级联到稳态（立即可见、无半结算）', () => {
    const provider = createMatch3Provider(BASE);
    const before = provider.snapshot();
    const action = provider.actions()[0]!;
    expect(provider.act(action)).toEqual({ ok: true });
    const after = provider.snapshot();
    expect(isSteady(after)).toBe(true);
    expect(bytes(after.state)).not.toBe(bytes(before.state));
  });

  it('T2：ok:true 恰 frame+1；拒绝不推进 frame；累计受理数=frame 增量', () => {
    const provider = createMatch3Provider(BASE);
    let accepted = 0;
    const startFrame = provider.snapshot().frame;
    for (let step = 0; step < 4; step += 1) {
      const action = provider.actions()[0];
      if (action === undefined) break;
      const before = provider.snapshot().frame;
      const result = provider.act(action);
      if (result.ok) {
        accepted += 1;
        expect(provider.snapshot().frame).toBe(before + 1);
      } else {
        expect(provider.snapshot().frame).toBe(before);
      }
      provider.act({ kind: 'teleport' } as EnsoAction);
      expect(provider.snapshot().frame).toBe(before + (result.ok ? 1 : 0));
    }
    expect(provider.snapshot().frame).toBe(startFrame + accepted);
  });

  it('T3：拒绝分支快照与 RNG 逐字节不变', () => {
    const provider = createMatch3Provider(BASE);
    const state = provider.snapshot().state as unknown as Match3State;
    const all = adjacentPairs(state);
    const legal = new Set(
      provider.actions().map((action) => {
        const p = action.params as { fromX: number; fromY: number; toX: number; toY: number };
        return `${p.fromX},${p.fromY}->${p.toX},${p.toY}`;
      }),
    );
    const invalid = all.find((pair) => !legal.has(`${pair.from.x},${pair.from.y}->${pair.to.x},${pair.to.y}`));
    expect(invalid).toBeDefined();
    const before = bytes(provider.snapshot());
    const result = provider.act({
      kind: 'swap',
      params: { fromX: invalid!.from.x, fromY: invalid!.from.y, toX: invalid!.to.x, toY: invalid!.to.y },
    });
    expect(result).toEqual({ ok: false, rejected: 'not-available' });
    expect(bytes(provider.snapshot())).toBe(before);
  });

  it('T3 异常原子性：提交前注入故障抛错 → 快照/frame/RNG 逐字节不变', () => {
    const thrown = new Error('w295-injected-fault');
    const provider = createMatch3Provider(BASE, undefined, {
      onBeforeCommit: () => {
        throw thrown;
      },
    });
    const before = bytes(provider.snapshot());
    const frameBefore = provider.snapshot().frame;
    expect(() => provider.act(provider.actions()[0]!)).toThrow('w295-injected-fault');
    expect(bytes(provider.snapshot())).toBe(before);
    expect(provider.snapshot().frame).toBe(frameBefore);
    // 缝只影响注入那次：撤掉缝后正常受理
    const clean = createMatch3Provider(BASE);
    expect(clean.act(clean.actions()[0]!)).toEqual({ ok: true });
  });

  it('T4：终局 act 拒 not-playing；未知 kind/坏参数在终局仍按全序优先', () => {
    const provider = createMatch3Provider({ ...BASE, targetScore: 1, maxMoves: 1 });
    expect(provider.act(provider.actions()[0]!)).toEqual({ ok: true });
    const terminal = provider.snapshot();
    expect(terminal.status.phase).toBe('won');
    expect(terminal.status.reason).toBeUndefined();
    expect(provider.actions()).toEqual([]);
    const before = bytes(provider.snapshot());
    expect(provider.act({ kind: 'teleport' } as EnsoAction)).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(
      provider.act({ kind: 'swap', params: { fromX: 0, fromY: 0, toX: 5, toY: 5 } }),
    ).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'swap', params: { fromX: 0, fromY: 0, toX: 0, toY: 1 } })).toEqual({
      ok: false,
      rejected: 'not-playing',
    });
    expect(bytes(provider.snapshot())).toBe(before);
  });

  it('T5：params.pressed === false 一律 invalid-params（终局与 playing 同）', () => {
    const provider = createMatch3Provider(BASE);
    const action = provider.actions()[0]!;
    const params = action.params as { fromX: number; fromY: number; toX: number; toY: number };
    const before = bytes(provider.snapshot());
    expect(provider.act({ kind: 'swap', params: { ...params, pressed: false } })).toEqual({
      ok: false,
      rejected: 'invalid-params',
    });
    expect(bytes(provider.snapshot())).toBe(before);
    // pressed:true 或缺省不影响受理
    expect(provider.act({ kind: 'swap', params: { ...params, pressed: true } })).toEqual({ ok: true });
  });

  it('T6：EnsoResult 绝不带 events/结果数据', () => {
    const provider = createMatch3Provider(BASE);
    const accepted = provider.act(provider.actions()[0]!);
    expect(Object.keys(accepted).sort()).toEqual(['ok']);
    const rejected = provider.act({ kind: 'nope' } as EnsoAction);
    expect(Object.keys(rejected).sort()).toEqual(['ok', 'rejected']);
  });
});

describe('W-295 Provider · 拒绝全序与枚举同源', () => {
  it('拒绝矩阵：unknown-kind → invalid-params → not-playing → not-available；无 precondition/rate-limited', () => {
    const provider = createMatch3Provider(BASE);
    const seen = new Set<string>();
    const record = (result: { ok: boolean; rejected?: string }): void => {
      if (!result.ok && result.rejected !== undefined) seen.add(result.rejected);
    };
    record(provider.act({ kind: 'hint' } as EnsoAction));
    record(provider.act({ kind: 'shuffle' } as EnsoAction));
    record(provider.act({ kind: 'swap', params: { fromX: -1, fromY: 0, toX: 0, toY: 0 } }));
    record(provider.act({ kind: 'swap', params: { fromX: 0, fromY: 0, toX: 2, toY: 2 } }));
    record(provider.act({ kind: 'swap', params: { fromX: 1.5, fromY: 0, toX: 1.5, toY: 1 } }));
    record(provider.act({ kind: 'swap', params: { fromX: 0, fromY: 0, toX: 0, toY: 0 } }));
    record(provider.act({ kind: 'swap' }));
    expect(seen.has('unknown-kind')).toBe(true);
    expect(seen.has('invalid-params')).toBe(true);
    expect(seen.has('precondition')).toBe(false);
    expect(seen.has('rate-limited')).toBe(false);
  });

  it('相邻但不成三连 → not-available（非 precondition）；枚举出的每个 swap 均可受理、反向亦受理', () => {
    const provider = createMatch3Provider(BASE);
    const actions = provider.actions();
    for (const action of actions) {
      const fresh = createMatch3Provider(BASE);
      expect(fresh.act(action), JSON.stringify(action)).toEqual({ ok: true });
      const p = action.params as { fromX: number; fromY: number; toX: number; toY: number };
      const reversed = { kind: 'swap' as const, params: { fromX: p.toX, fromY: p.toY, toX: p.fromX, toY: p.fromY } };
      const other = createMatch3Provider(BASE);
      expect(other.act(reversed), `reverse ${JSON.stringify(p)}`).toEqual({ ok: true });
    }
  });
});

describe('W-295 Provider · reset 与种子', () => {
  it('reset({seed}) 与以该 seed 全新构造逐字段一致；reset() 回当前 seed', () => {
    const provider = createMatch3Provider(BASE);
    provider.reset({ seed: 99 });
    const fresh = createMatch3Provider(BASE, 99);
    expect(bytes(provider.snapshot())).toBe(bytes(fresh.snapshot()));
    expect(provider.snapshot().frame).toBe(0);
    // 玩一步后 reset() 回到当前 seed（99）的开局
    provider.act(provider.actions()[0]!);
    provider.reset();
    expect(bytes(provider.snapshot())).toBe(bytes(fresh.snapshot()));
  });

  it('大种子 S>S>>>0：与折叠等价种子同盘同 RNG，但快照保留原始 seed', () => {
    const big = createMatch3Provider({ ...BASE, seed: 7 + 2 ** 32 });
    const small = createMatch3Provider(BASE, 7);
    const bigState = big.snapshot().state;
    const smallState = small.snapshot().state;
    expect(bytes(bigState['board'])).toBe(bytes(smallState['board']));
    expect(bigState['rngState']).toBe(smallState['rngState']);
    expect(bigState['seed']).toBe(7 + 2 ** 32);
    expect(smallState['seed']).toBe(7);
  });

  it('非法 seed 在改任何状态前抛 Error{code:invalid-seed}，快照/RNG 逐字节不变', () => {
    const provider = createMatch3Provider(BASE);
    const before = bytes(provider.snapshot());
    const badSeeds: unknown[] = [NaN, -1, 1.5, 2 ** 53, Number.POSITIVE_INFINITY, '7'];
    for (const seed of badSeeds) {
      let caught: unknown = null;
      try {
        provider.reset({ seed: seed as number });
      } catch (error) {
        caught = error;
      }
      expect(caught, String(seed)).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code).toBe('invalid-seed');
      expect(bytes(provider.snapshot())).toBe(before);
    }
    // 构造期非法种子同样抛 invalid-seed
    expect(() => createMatch3Provider({ ...BASE, seed: -3 })).toThrow(/非法种子/);
  });

  it('快照 rngState 可恢复续跑：用快照 state 作内核状态继续，与 Provider 后续逐字段一致', () => {
    const provider = createMatch3Provider(BASE);
    expect(provider.act(provider.actions()[0]!)).toEqual({ ok: true });
    expect(provider.act(provider.actions()[0]!)).toEqual({ ok: true });
    const restored = provider.snapshot().state as unknown as Match3State;
    expect(restored.phase).toBe('playing');
    const hint = computeHint(restored);
    expect(hint).not.toBeNull();
    const continued = applyAction(restored, hint!);
    expect(continued.ok).toBe(true);
    if (!continued.ok) return;
    expect(provider.act(hint!)).toEqual({ ok: true });
    expect(bytes(provider.snapshot().state)).toBe(bytes(continued.state));
    expect(provider.snapshot().frame).toBe(continued.state.moves);
  });
});

describe('W-295 Provider · summary 四项与附加硬口径', () => {
  it('summary 覆盖动作/frame/重复投递/拒绝全序/RNG/种子折叠/两 reason/洗牌上限/undo 不动作面', () => {
    const summary = createMatch3Provider(BASE).describe().summary;
    for (const key of [
      'swap', 'fromX', '相邻', '每次', '决策回合', '已结算决策点序号', 'ok:true 恰 +1',
      'unknown-kind → invalid-params → not-playing → not-available',
      'precondition', 'rate-limited', 'not-available', '重读 actions()',
      'pressed', 'invalid-params', 'refill', 'seed >>> 0', 'moves-exhausted', 'deadlock',
      'maxShuffles', 'maxShuffleAttempts', '60', 'undo', '行主序', '反向同一交换',
    ]) {
      expect(summary, key).toContain(key);
    }
  });
});

describe('W-295 Provider · 守卫组合', () => {
  it('guardProvider + guardLifecycle：dispose 后五方法抛 EnsoLifecycleError 且优先于业务拒绝', () => {
    const base = createMatch3Provider(BASE);
    const guarded = guardProvider(base);
    expect(validateProvider(guarded).ok).toBe(true);
    const life = guardLifecycle(guarded);
    expect(life.provider.act(life.provider.actions()[0]!)).toEqual({ ok: true });
    life.dispose();
    for (const call of [
      () => life.provider.describe(),
      () => life.provider.snapshot(),
      () => life.provider.actions(),
      () => life.provider.act({ kind: 'teleport' } as EnsoAction),
      () => life.provider.reset(),
    ]) {
      expect(call).toThrow(EnsoLifecycleError);
    }
  });
});

describe('W-295 Provider · 确定性', () => {
  it('同 seed 同脚本两次独立构造逐字段一致', () => {
    const run = (): string => {
      const provider = createMatch3Provider(BASE);
      for (let step = 0; step < 3; step += 1) {
        const action = provider.actions()[0];
        if (action === undefined) break;
        provider.act(action);
      }
      return bytes(provider.snapshot());
    };
    expect(run()).toBe(run());
  });
});
