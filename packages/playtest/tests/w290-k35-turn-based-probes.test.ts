/**
 * W-290 · K-35 turn-based 决策点消费契约对账探针 — **转正：依小月 K-35 裁定书 `240631f`（2026-12-30）**（纯测试层；生产代码零改）。
 *
 * 同场景 `w290-ladder` 下分别实证甲案（turn-based 原子决策回合）与乙案（保留纯投递＋
 * 宿主/评测适配层决策点推进口）：
 *  - validateProvider / guardProvider 表现（含现状零分支、guard 不做 act 前后快照不变断言）；
 *  - playtest runEvaluation：outcome / finalFrame / accepted / rejected / abstains；
 *  - 完整 06 ReplayFile 录制 → 装载 → 逐动作重演 → finalSnapshotChecksum 一致（经 @mildwinter/enso 信封入口）；
 *  - paused 与 won/lost 后 act 拒绝且快照零变化；非法/不可受理动作拒绝后 state 与 RNG 零漂移；
 *  - reset 同种子/异种子等价性与 invalid-seed 原子抛错；
 *  - 撤销/提示不污染 state/RNG。
 *
 * 阶段二十转正口径：**甲案是唯一 `turn-based` 协议语义**。乙案「纯投递在现行 runner 下
 * `finalFrame=0` 卡 budget」用例保留并标注为**反例对照锚**（证明纯投递 turn-based 不符合甲案契约）；
 * 乙案外挂 `advanceDecision()` 推进口仅作非协议内部适配参考，**不暗示外部推进口是协议要求**。
 */
import { describe, expect, it } from 'vitest';
import {
  ENSO_VERSION,
  EnsoLifecycleError,
  guardLifecycle,
  guardProvider,
  isGuardedProvider,
  validateProvider,
  validateEnsoReplay,
  unwrapEnsoReplay,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoProvider,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { ReplayIntegrityMismatchError, stableStringify } from '@mildwinter/shared/canonicalize';
import {
  GameRegistry,
  StrategyRegistry,
  runEvaluation,
  type PlayerObservation,
  type PlayerStrategy,
  type PlayerStrategyPlugin,
} from '../src/index.js';
import {
  W290_GAME_ID,
  W290_GOAL,
  W290_PRNG_ALGORITHM_VERSION,
  buildReplayFile,
  computeHint,
  createAtomicBundle,
  createDeliveryBundle,
  descriptorFor,
  replayW290,
  runEvaluationWithDecisionPump,
  snapshotChecksum,
  type W290ReplayFile,
} from './support/w290-turn-based-scenario.js';

const bytes = (snapshot: EnsoSnapshot): string => stableStringify(snapshot);

const SCRIPT: readonly (EnsoAction | null)[] = [
  { kind: 'step', params: { n: 3 } }, // 0 accepted: pos 3, frame 1
  { kind: 'step', params: { n: 9 } }, // 1 invalid-params rejected
  null, // 2 abstain
  { kind: 'step', params: { n: 3 } }, // 3 accepted: pos 6, frame 2
  { kind: 'undo' }, // 4 accepted: pos 3, frame 3（恢复 rngState/rolls）
  { kind: 'step', params: { n: 3 } }, // 5 accepted: pos 6, frame 4
  { kind: 'step', params: { n: 2 } }, // 6 accepted: pos 8 → won, frame 5
];

function cloneDecision(value: EnsoAction | null): EnsoAction | null {
  return value === null ? null : (JSON.parse(JSON.stringify(value)) as EnsoAction);
}

function scriptedPlugin(id: string): PlayerStrategyPlugin {
  return {
    id,
    compatibleGames: [W290_GAME_ID],
    create(): PlayerStrategy {
      return {
        id,
        compatibleGames: [W290_GAME_ID],
        decide(observation: PlayerObservation): EnsoAction | null {
          return cloneDecision(SCRIPT[observation.step] ?? null);
        },
      };
    },
  };
}

function rollOnlyPlugin(id: string): PlayerStrategyPlugin {
  return {
    id,
    compatibleGames: [W290_GAME_ID],
    create(): PlayerStrategy {
      return {
        id,
        compatibleGames: [W290_GAME_ID],
        decide(): EnsoAction {
          return { kind: 'roll' };
        },
      };
    },
  };
}

function makeDeps(create: (seed: number) => EnsoProvider, policy: PlayerStrategyPlugin) {
  const games = new GameRegistry();
  games.register({ id: W290_GAME_ID, create });
  const strategies = new StrategyRegistry();
  strategies.register(policy);
  return { games, strategies };
}

describe('W-290 · K-35 turn-based 契约对账探针（转正：依小月裁定书 240631f；同场景 w290-ladder）', () => {
  it('同场景两案 validateProvider 均 ok；validate 从不调 act；guard 零 timeModel 分支且不做 act 前后快照不变断言', () => {
    const atomic = createAtomicBundle(7);
    const delivery = createDeliveryBundle(7);
    const atomicProvider = atomic.provider;
    const deliveryProvider = delivery.provider;

    // 五方法最小集：Provider 对象只有五个协议键，乙案推进口不在 Provider 上（R1）
    for (const provider of [atomicProvider, deliveryProvider]) {
      expect(Object.keys(provider).sort()).toEqual(['act', 'actions', 'describe', 'reset', 'snapshot']);
      expect('advanceDecision' in provider).toBe(false);
      expect(provider.describe().timeModel).toBe('turn-based');
    }

    expect(validateProvider(atomicProvider).ok).toBe(true);
    expect(validateProvider(deliveryProvider).ok).toBe(true);
    // validate 只查 describe/snapshot/actions 形状，从不调用 act（小月 §二.3 实核）
    expect(atomic.actCalls()).toBe(0);
    expect(delivery.actCalls()).toBe(0);

    // guardProvider 幂等 + 透传五方法；不检查 act 前后快照是否相等
    const guardedAtomic = guardProvider(atomicProvider);
    const guardedDelivery = guardProvider(deliveryProvider);
    expect(isGuardedProvider(guardedAtomic)).toBe(true);
    expect(guardProvider(atomicProvider)).toBe(guardedAtomic);
    expect(guardedAtomic.snapshot().frame).toBe(0);
    expect(guardedAtomic.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    expect(guardedAtomic.snapshot().frame).toBe(1); // 甲案原子结算，guard 不误杀
    expect(guardedDelivery.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    expect(guardedDelivery.snapshot().frame).toBe(0); // 乙案纯投递，guard 通过
    expect((guardedDelivery.snapshot().state['pending'] as readonly EnsoAction[]).length).toBe(1);
  });

  it('guardLifecycle：dispose 后五方法一律抛 EnsoLifecycleError（优先于 unknown-kind）', () => {
    for (const bundle of [createAtomicBundle(7), createDeliveryBundle(7)]) {
      const life = guardLifecycle(bundle.provider);
      expect(life.disposed).toBe(false);
      life.dispose();
      expect(life.disposed).toBe(true);
      const calls: (() => unknown)[] = [
        () => life.provider.describe(),
        () => life.provider.snapshot(),
        () => life.provider.actions(),
        () => life.provider.act({ kind: 'nope' }),
        () => life.provider.reset(),
      ];
      for (const call of calls) expect(call).toThrow(EnsoLifecycleError);
    }
  });

  it('甲案：act 受理即原子结算——frame+1 与新状态立即可见；PRNG 消耗点仅在 roll；undo 恢复 RNG 后同点同果', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    const rng0 = bundle.rngState();
    expect(provider.snapshot().state['rngState']).toBe(rng0);

    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    expect(provider.snapshot().frame).toBe(1);
    expect(provider.snapshot().state['pos']).toBe(1);
    expect(bundle.rngState()).toBe(rng0); // step 不耗 PRNG

    expect(provider.act({ kind: 'wait' })).toEqual({ ok: true });
    expect(provider.snapshot().frame).toBe(2);
    expect(bundle.rngState()).toBe(rng0); // wait 不耗 PRNG

    expect(provider.act({ kind: 'roll' })).toEqual({ ok: true });
    const afterRoll = provider.snapshot();
    expect(afterRoll.frame).toBe(3);
    expect(afterRoll.state['rolls']).toBe(1);
    expect(bundle.rngState()).not.toBe(rng0); // roll 恰消耗一次
    expect(afterRoll.state['rngState']).toBe(bundle.rngState());
    const rollPos = afterRoll.state['pos'] as number;

    expect(provider.act({ kind: 'undo' })).toEqual({ ok: true });
    const afterUndo = provider.snapshot();
    expect(afterUndo.frame).toBe(4);
    expect(afterUndo.state['pos']).toBe(1);
    expect(afterUndo.state['rolls']).toBe(0);
    expect(bundle.rngState()).toBe(rng0); // undo 从快照栈恢复 RNG 位置

    expect(provider.act({ kind: 'roll' })).toEqual({ ok: true });
    expect(provider.snapshot().state['pos']).toBe(rollPos); // 同点同果
  });

  it('甲案：现行 runner 下同场景脚本 → 终局 won；outcome/finalFrame/accepted/rejected/abstains 与动作日志', () => {
    const deps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const record = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, deps);
    expect(record.outcome).toBe('won');
    expect(record.finalFrame).toBe(5);
    expect(record.decisions).toBe(7);
    expect(record.accepted).toBe(5);
    expect(record.rejected).toBe(1);
    expect(record.abstains).toBe(1);
    expect(record.rejectedReasons).toEqual({ 'invalid-params': 1 });
    expect(record.terminalSnapshot.frame).toBe(5);
    expect(record.terminalSnapshot.state['pos']).toBe(W290_GOAL);
    expect(record.terminalSnapshot.status).toEqual({ phase: 'won', reason: 'reached-goal' });
    expect(record.actions.map((item) => [item.frame, item.kind, item.reason ?? null])).toEqual([
      [0, 'accepted', null],
      [1, 'rejected', 'invalid-params'],
      [1, 'accepted', null],
      [2, 'accepted', null],
      [3, 'accepted', null],
      [4, 'accepted', null],
    ]);
    // sidecar 自承缺项（不是完整 06 ReplayFile）：本单另以完整 ReplayFile 探针补证
    expect(record.replay.kind).toBe('06-action-record-log');
    expect(record.replay.missing).toContain('finalSnapshotChecksum');
  });

  it('甲案：won 后 actions()=[]，act 按全序拒绝（unknown-kind→invalid-params→not-playing）且快照与 RNG 零变化', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'step', params: { n: 2 } })).toEqual({ ok: true });
    expect(provider.snapshot().status.phase).toBe('won');
    expect(provider.actions()).toEqual([]);

    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'step', params: { n: 99 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);
  });

  it('甲案：lost 路径（全 roll 越过终点）→ outcome lost，终局后 act 拒绝且快照零变化', () => {
    let lostSeed: number | null = null;
    let lostRolls = 0;
    for (let seed = 0; seed < 200 && lostSeed === null; seed += 1) {
      const probe = createAtomicBundle(seed).provider;
      let rolls = 0;
      while (probe.snapshot().status.phase === 'playing' && rolls < 10) {
        const result = probe.act({ kind: 'roll' });
        expect(result.ok).toBe(true);
        rolls += 1;
      }
      if (probe.snapshot().status.phase === 'lost') {
        lostSeed = seed;
        lostRolls = rolls;
      }
    }
    expect(lostSeed).not.toBeNull();
    const seed = lostSeed as number;

    const deps = makeDeps((s) => createAtomicBundle(s).provider, rollOnlyPlugin('w290-roll'));
    const record = runEvaluation({ game: W290_GAME_ID, seed, policy: 'w290-roll', maxSteps: 10 }, deps);
    expect(record.outcome).toBe('lost');
    expect(record.reason).toBe('overshoot');
    expect(record.finalFrame).toBe(lostRolls);
    expect(record.terminalSnapshot.status).toEqual({ phase: 'lost', reason: 'overshoot' });
    expect(record.accepted).toBe(lostRolls);
    expect(record.rejected).toBe(0);

    const bundle = createAtomicBundle(seed);
    const provider = bundle.provider;
    for (let i = 0; i < lostRolls; i += 1) expect(provider.act({ kind: 'roll' }).ok).toBe(true);
    expect(provider.snapshot().status.phase).toBe('lost');
    expect(provider.actions()).toEqual([]);
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'roll', params: { n: 1 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);
  });

  it('甲案：paused 时 actions()=[]，act 拒绝 not-playing 且快照/RNG 零变化；恢复后继续可玩', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 2 } })).toEqual({ ok: true });
    bundle.setPaused(true);
    expect(provider.snapshot().status).toEqual({ phase: 'paused', reason: 'host-paused' });
    expect(provider.actions()).toEqual([]);

    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'step', params: { n: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);

    bundle.setPaused(false);
    expect(provider.snapshot().status.phase).toBe('playing');
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    expect(provider.snapshot().state['pos']).toBe(3);
  });

  it('甲案：拒绝码全序（unknown-kind→invalid-params→not-playing→not-available→precondition）且被拒后 state/RNG 逐字节不变', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    const fresh = bytes(provider.snapshot());
    const rngFresh = bundle.rngState();

    // not-available：已声明 undo 但当前不在 actions()（空撤销栈）
    expect(provider.actions().some((action) => action.kind === 'undo')).toBe(false);
    expect(provider.act({ kind: 'undo' })).toEqual({ ok: false, rejected: 'not-available' });
    // unknown-kind / invalid-params 矩阵
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    const invalidParams: EnsoAction[] = [
      { kind: 'step' },
      { kind: 'step', params: { n: 0 } },
      { kind: 'step', params: { n: 4 } },
      { kind: 'step', params: { n: 1.5 } },
      { kind: 'step', params: { n: '1' } },
      { kind: 'roll', params: { n: 1 } },
      { kind: 'wait', params: { anything: true } },
    ];
    for (const action of invalidParams) {
      expect(provider.act(action)).toEqual({ ok: false, rejected: 'invalid-params' });
    }
    expect(bytes(provider.snapshot())).toBe(fresh);
    expect(bundle.rngState()).toBe(rngFresh);

    // precondition：pos 6 时 step n=3 会越过终点
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: false, rejected: 'precondition' });
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);
  });

  it('甲案：执行异常原子性——RNG 已消耗后抛错，snapshot 与 RNG 回滚到调用前逐字节一致', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();

    bundle.injectFaultAfterRngOnce();
    expect(() => provider.act({ kind: 'roll' })).toThrow('w290-injected-fault-after-rng');
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);

    // 故障标志已消耗：下一次 roll 正常结算
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: true });
    expect(provider.snapshot().frame).toBe(2);
    expect(bundle.rngState()).not.toBe(rngBefore);
  });

  it('甲案：reset 同种子等价、异种子不同、无参回当前种子、非法种子 invalid-seed 原子抛错', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: true });

    provider.reset({ seed: 42 });
    const first42 = bytes(provider.snapshot());
    expect(provider.snapshot().frame).toBe(0);
    expect(provider.snapshot().state['pos']).toBe(0);
    expect(provider.snapshot().state['history']).toEqual([]);
    expect(provider.actions().some((action) => action.kind === 'undo')).toBe(false);

    provider.reset({ seed: 42 });
    expect(bytes(provider.snapshot())).toBe(first42); // 同种子两次完全一致
    expect(bytes(createAtomicBundle(42).provider.snapshot())).toBe(first42); // 等价全新开局

    provider.reset({ seed: 43 });
    const first43 = bytes(provider.snapshot());
    expect(first43).not.toBe(first42);
    expect(provider.snapshot().state['rngState']).not.toBe(
      (JSON.parse(first42) as EnsoSnapshot).state['rngState'],
    );
    provider.reset();
    expect(bytes(provider.snapshot())).toBe(first43); // 无参 reset 回到当前种子 43

    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    const badSeeds: unknown[] = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 2, '7'];
    for (const bad of badSeeds) {
      let caught: unknown = null;
      try {
        provider.reset({ seed: bad as number });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error & { code?: string }).code).toBe('invalid-seed');
      expect(bytes(provider.snapshot())).toBe(before);
      expect(bundle.rngState()).toBe(rngBefore);
    }
  });

  it('乙案：act 纯投递——state/frame/RNG 不变、仅投影 pending；advanceDecision 恰消费队首一个决策点', () => {
    const bundle = createDeliveryBundle(7);
    const provider = bundle.provider;
    const rng0 = bundle.rngState();
    const initial = provider.snapshot();
    expect(initial.state['pending']).toBeUndefined(); // 空队列不建键

    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    const afterAct = provider.snapshot();
    expect(afterAct.frame).toBe(0);
    expect(afterAct.state['pos']).toBe(0);
    expect(afterAct.state['rngState']).toBe(rng0);
    expect(bundle.rngState()).toBe(rng0);
    expect(bundle.pendingCount()).toBe(1);
    expect(afterAct.state['pending']).toEqual([{ kind: 'step', params: { n: 3 } }]);

    // 被拒动作不入队、不改任何东西
    const beforeReject = bytes(provider.snapshot());
    expect(provider.act({ kind: 'step', params: { n: 9 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(bytes(provider.snapshot())).toBe(beforeReject);
    expect(bundle.pendingCount()).toBe(1);

    expect(bundle.advanceDecision()).toBe(true); // 决策点消费队首
    const afterAdvance = provider.snapshot();
    expect(afterAdvance.frame).toBe(1);
    expect(afterAdvance.state['pos']).toBe(3);
    expect(afterAdvance.state['pending']).toBeUndefined();
    expect(bundle.pendingCount()).toBe(0);

    // 空队列推进为空操作：frame/state/RNG 不变
    const emptyBytes = bytes(provider.snapshot());
    expect(bundle.advanceDecision()).toBe(false);
    expect(bytes(provider.snapshot())).toBe(emptyBytes);
    expect(provider.snapshot().frame).toBe(1);
  });

  it('乙案：现行 runner（不改生产）同场景脚本 → 受理全入队、finalFrame=0、budget-exhausted ——反例对照锚：纯投递 turn-based 不符甲案契约', () => {
    const deps = makeDeps((seed) => createDeliveryBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const record = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 7 }, deps);
    expect(record.outcome).toBe('budget-exhausted');
    expect(record.finalFrame).toBe(0);
    expect(record.decisions).toBe(7);
    expect(record.accepted).toBe(4); // step3, step3, step3, step2 全入队未消费
    expect(record.rejected).toBe(2); // invalid-params + undo not-available（撤销栈在已结算状态为空）
    expect(record.abstains).toBe(1);
    expect(record.rejectedReasons).toEqual({ 'invalid-params': 1, 'not-available': 1 });
    expect(record.terminalSnapshot.state['pos']).toBe(0);
    expect(record.terminalSnapshot.state['rngState']).toBe(createDeliveryBundle(7).rngState());
    expect((record.terminalSnapshot.state['pending'] as readonly EnsoAction[]).length).toBe(4);
    expect(record.terminalSnapshot.status.phase).toBe('playing');
  });

  it('乙案：外挂决策点推进口适配层（探针内，不改生产）同场景脚本 → 终局 won，与甲案同口径结果逐项一致', () => {
    const atomicDeps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const atomicRecord = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, atomicDeps);

    const strategies = new StrategyRegistry();
    strategies.register(scriptedPlugin('w290-scripted'));
    const strategy = strategies.create('w290-scripted', descriptorFor('delivery'));
    const deliveryRecord = runEvaluationWithDecisionPump(
      { game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 },
      strategy,
      createDeliveryBundle,
    );

    expect(deliveryRecord.outcome).toBe('won');
    expect(deliveryRecord.finalFrame).toBe(5);
    expect(deliveryRecord.decisions).toBe(7);
    expect(deliveryRecord.accepted).toBe(5);
    expect(deliveryRecord.rejected).toBe(1);
    expect(deliveryRecord.abstains).toBe(1);
    expect(deliveryRecord.rejectedReasons).toEqual({ 'invalid-params': 1 });
    expect(deliveryRecord.terminalSnapshot.status).toEqual({ phase: 'won', reason: 'reached-goal' });
    expect(deliveryRecord.terminalSnapshot.state['pos']).toBe(W290_GOAL);
    expect(deliveryRecord.advanceCalls).toBe(7);
    expect(deliveryRecord.advanceConsumed).toBe(5);

    // 与甲案同口径对照：结果计数、动作日志、终局快照 checksum 全一致
    expect(deliveryRecord.outcome).toBe(atomicRecord.outcome);
    expect(deliveryRecord.finalFrame).toBe(atomicRecord.finalFrame);
    expect(deliveryRecord.accepted).toBe(atomicRecord.accepted);
    expect(deliveryRecord.rejected).toBe(atomicRecord.rejected);
    expect(deliveryRecord.abstains).toBe(atomicRecord.abstains);
    expect(deliveryRecord.actions).toEqual(atomicRecord.actions);
    expect(snapshotChecksum(deliveryRecord.terminalSnapshot)).toBe(
      snapshotChecksum(atomicRecord.terminalSnapshot),
    );
  });

  it('乙案：paused 与 won 后 act 拒绝且快照零变化；paused 时 advanceDecision 不消费队列', () => {
    const bundle = createDeliveryBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    bundle.setPaused(true);
    expect(provider.actions()).toEqual([]);
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'step', params: { n: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(bundle.advanceDecision()).toBe(false); // 暂停不消费队列
    expect(bundle.pendingCount()).toBe(1);
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);

    bundle.setPaused(false);
    expect(provider.snapshot().status.phase).toBe('playing');
    expect(bundle.advanceDecision()).toBe(true);
    expect(provider.snapshot().frame).toBe(1);
    expect(provider.snapshot().state['pos']).toBe(3);

    // 走到 won 后拒绝且零变化
    expect(provider.act({ kind: 'step', params: { n: 3 } })).toEqual({ ok: true });
    expect(bundle.advanceDecision()).toBe(true);
    expect(provider.act({ kind: 'step', params: { n: 2 } })).toEqual({ ok: true });
    expect(bundle.advanceDecision()).toBe(true);
    expect(provider.snapshot().status.phase).toBe('won');
    expect(provider.actions()).toEqual([]);
    const wonBefore = bytes(provider.snapshot());
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.act({ kind: 'teleport' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'step', params: { n: 0 } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(bytes(provider.snapshot())).toBe(wonBefore);
  });

  it('乙案：advanceDecision 执行异常原子性——RNG 已消耗后抛错，队列/快照/RNG 全回滚', () => {
    const bundle = createDeliveryBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'roll' })).toEqual({ ok: true });
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    bundle.injectFaultAfterRngOnce();
    expect(() => bundle.advanceDecision()).toThrow('w290-injected-fault-after-rng');
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);
    expect(bundle.pendingCount()).toBe(1); // 队首未丢失
    expect(bundle.advanceDecision()).toBe(true);
    expect(provider.snapshot().frame).toBe(1);
    expect(bundle.pendingCount()).toBe(0);
  });

  it('乙案：reset 清空 pending、同/异种子等价、非法种子 invalid-seed 原子抛错', () => {
    const bundle = createDeliveryBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 2 } })).toEqual({ ok: true });
    expect(bundle.pendingCount()).toBe(1);
    provider.reset({ seed: 42 });
    expect(bundle.pendingCount()).toBe(0);
    const first42 = bytes(provider.snapshot());
    expect(provider.snapshot().frame).toBe(0);
    expect(provider.snapshot().state['pending']).toBeUndefined();
    provider.reset({ seed: 42 });
    expect(bytes(provider.snapshot())).toBe(first42);
    expect(bytes(createDeliveryBundle(42).provider.snapshot())).toBe(first42);
    provider.reset({ seed: 43 });
    expect(bytes(provider.snapshot())).not.toBe(first42);

    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    expect(() => provider.reset({ seed: -5 })).toThrow();
    let code: string | undefined;
    try {
      provider.reset({ seed: 2.5 });
    } catch (error) {
      code = (error as Error & { code?: string }).code;
    }
    expect(code).toBe('invalid-seed');
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);
    expect(bundle.pendingCount()).toBe(1);
  });

  it('完整 06 ReplayFile（甲案）：录制→wrap 信封→装载校验→逐动作重演→finalSnapshotChecksum 一致', () => {
    const deps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const record = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, deps);
    const file = buildReplayFile(7, record.actions, record.terminalSnapshot);

    // 06 §2.5：起点 = reset(seed) 后的开局状态（尚未消费任何动作）→ 允许省略 initialSnapshot；不伪造 runtimeSnapshot
    expect('initialSnapshot' in file).toBe(false);
    expect('runtimeSnapshot' in file).toBe(false);
    expect(file.clock).toEqual({ model: 'enso-logical', mapping: { kind: 'identical' } });
    expect(file.meta).toEqual({
      replayFormatVersion: 1,
      ensoVersion: ENSO_VERSION,
      prngAlgorithmVersion: W290_PRNG_ALGORITHM_VERSION,
      providerId: W290_GAME_ID,
    });
    expect(file.checks.actionCount).toBe(file.actions.length);
    expect(file.actions.some((item) => item.kind === 'rejected' && item.reason === 'invalid-params')).toBe(true);

    const envelope = wrapEnsoReplay({ meta: file.meta, clock: file.clock, seed: file.seed, payload: file });
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const unwrapped = unwrapEnsoReplay(envelope);
    expect(unwrapped.integrityStatus).toBe('verified');
    const outcome = replayW290(unwrapped.payload as W290ReplayFile, 'atomic');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.replayedActions).toBe(file.actions.length);
      expect(outcome.finalChecksum).toBe(file.checks.finalSnapshotChecksum);
      // K-35 裁定 §三.11②：除 checksum 外同时断言终局 EnsoSnapshot 深相等
      // （02 §7.2.1 附录「checksum 是快速初筛，须同时做快照深相等比对」精神；06 §2.1 分模型适用范围）
      expect(bytes(outcome.finalSnapshot)).toBe(bytes(record.terminalSnapshot));
      expect(outcome.finalSnapshot.status.phase).toBe('won');
      expect(outcome.finalSnapshot.state['pos']).toBe(W290_GOAL);
    }
  });

  it('完整 06 ReplayFile（乙案）：经外挂适配层录制→wrap 信封→重演（推进口消费）→checksum 与甲案一致', () => {
    const strategies = new StrategyRegistry();
    strategies.register(scriptedPlugin('w290-scripted'));
    const strategy = strategies.create('w290-scripted', descriptorFor('delivery'));
    const record = runEvaluationWithDecisionPump(
      { game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 },
      strategy,
      createDeliveryBundle,
    );
    const file = buildReplayFile(7, record.actions, record.terminalSnapshot);
    expect('initialSnapshot' in file).toBe(false);
    expect('runtimeSnapshot' in file).toBe(false);

    const envelope = wrapEnsoReplay({ meta: file.meta, clock: file.clock, seed: file.seed, payload: file });
    expect(validateEnsoReplay(envelope)).toBe('verified');
    const unwrapped = unwrapEnsoReplay(envelope);
    const outcome = replayW290(unwrapped.payload as W290ReplayFile, 'delivery');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.finalChecksum).toBe(file.checks.finalSnapshotChecksum);
      expect(outcome.finalSnapshot.status.phase).toBe('won');
    }

    // 同场景甲乙终局快照 checksum 一致
    const atomicDeps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const atomicRecord = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, atomicDeps);
    expect(snapshotChecksum(atomicRecord.terminalSnapshot)).toBe(file.checks.finalSnapshotChecksum);
  });

  it('06 自证与失败语义：信封防篡改、重算信封后重演仍抓 accepted-mismatch / checksum-mismatch、坏字段 corrupt', () => {
    const deps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
    const record = runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, deps);
    const file = buildReplayFile(7, record.actions, record.terminalSnapshot);
    const envelope = wrapEnsoReplay({ meta: file.meta, clock: file.clock, seed: file.seed, payload: file });

    // (a) 改 payload 后原信封完整性失配（@mildwinter/enso 公开入口直接抛）
    const tamperedEnvelope = JSON.parse(JSON.stringify(envelope)) as {
      meta: W290ReplayFile['meta'];
      clock: W290ReplayFile['clock'];
      seed: number;
      payload: W290ReplayFile;
    };
    (tamperedEnvelope.payload.actions[0]!.action.params as { n: number }).n = 9;
    expect(() => validateEnsoReplay(tamperedEnvelope)).toThrow(ReplayIntegrityMismatchError);

    // (b) 攻击者重算信封完整性（伪造信封）→ 重演靠 accepted-mismatch 立即失败
    const forgedA = wrapEnsoReplay({
      meta: tamperedEnvelope.meta,
      clock: tamperedEnvelope.clock,
      seed: tamperedEnvelope.seed,
      payload: tamperedEnvelope.payload,
    });
    expect(validateEnsoReplay(forgedA)).toBe('verified');
    const outcomeA = replayW290(tamperedEnvelope.payload, 'atomic');
    expect(outcomeA.ok).toBe(false);
    if (!outcomeA.ok) expect(outcomeA.reason).toBe('accepted-mismatch');

    // (c) 改一个仍被受理的动作（step 3→2）并重算信封 → 重演走完但 checksum-mismatch
    const tamperedB = JSON.parse(JSON.stringify(file)) as W290ReplayFile & {
      actions: { action: { params?: Record<string, unknown> } }[];
    };
    (tamperedB.actions[0]!.action.params as { n: number }).n = 2;
    const outcomeB = replayW290(tamperedB, 'atomic');
    expect(outcomeB.ok).toBe(false);
    if (!outcomeB.ok) expect(outcomeB.reason).toBe('checksum-mismatch');

    // (d) 坏字段：providerId 不符 / actionCount 不符 / 时钟非法
    const badProvider = { ...file, meta: { ...file.meta, providerId: 'other-game' } };
    const r1 = replayW290(badProvider, 'atomic');
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe('provider-mismatch');
    const badCount = { ...file, checks: { ...file.checks, actionCount: file.actions.length + 1 } };
    const r2 = replayW290(badCount, 'atomic');
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe('corrupt');
    const badClock = {
      ...file,
      clock: { model: 'runtime-tick', mapping: { kind: 'identical' } },
    } as unknown as W290ReplayFile;
    const r3 = replayW290(badClock, 'atomic');
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toBe('corrupt');
  });

  it('提示只读纯函数：computeHint 多次调用返回一致且不污染 state/RNG；按提示可走到 won', () => {
    const bundle = createAtomicBundle(7);
    const provider = bundle.provider;
    expect(provider.act({ kind: 'step', params: { n: 1 } })).toEqual({ ok: true });
    const before = bytes(provider.snapshot());
    const rngBefore = bundle.rngState();
    const hint = computeHint(provider.snapshot());
    expect(hint).toEqual({ kind: 'step', params: { n: 3 } });
    for (let i = 0; i < 5; i += 1) expect(computeHint(provider.snapshot())).toEqual(hint);
    expect(bytes(provider.snapshot())).toBe(before);
    expect(bundle.rngState()).toBe(rngBefore);

    let guard = 0;
    while (provider.snapshot().status.phase === 'playing' && guard < 10) {
      const next = computeHint(provider.snapshot());
      expect(next).not.toBeNull();
      expect(provider.act(next as EnsoAction)).toEqual({ ok: true });
      guard += 1;
    }
    expect(provider.snapshot().status.phase).toBe('won');
    expect(computeHint(provider.snapshot())).toBeNull(); // 终局提示为空
  });

  it('reset 后同种子重放等价：甲案同种子两次 runEvaluation 的 recordHash 一致（确定性）', () => {
    const runOnce = () => {
      const deps = makeDeps((seed) => createAtomicBundle(seed).provider, scriptedPlugin('w290-scripted'));
      return runEvaluation({ game: W290_GAME_ID, seed: 7, policy: 'w290-scripted', maxSteps: 12 }, deps);
    };
    const first = runOnce();
    const second = runOnce();
    expect(second.recordHash).toBe(first.recordHash);
    expect(second.actions).toEqual(first.actions);
  });
});
