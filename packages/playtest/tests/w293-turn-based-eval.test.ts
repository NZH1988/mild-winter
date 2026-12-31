/**
 * W-293 · K-36 `turn-based` 评测适配回归（五类覆盖）。
 *
 * 用最小自建确定性 turn-based Provider（遵守 W-291 甲案 T1–T6，不修改 W-290 文件）
 * 经真实 `runEvaluation` 生成 `PlaytestRunRecord`，再喂给两个纯函数可选 API：
 *   1. 可解局：reference 达标 won／degraded 显著劣／判通过；
 *   2. 死局：actions()==[] 且 playing 挂到 budget-exhausted → 明确判死局/空转未决、
 *      evaluate 不误当合格参考；投影 lost 或显式 pass 后终局则正确计入；
 *   3. 预算不足：预算内没达 won 但非死局，与死局区分；
 *   4. 挂机不动不强制判输、不同/同 seed 确定性、诊断纯函数不写 state/RNG；
 *   5. 既有 runEvaluation / 实时 K22 行为零改动由全量 playtest 套件验证。
 */
import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, type EnsoAction, type EnsoProvider, type EnsoResult, type EnsoSnapshot } from '@mildwinter/enso';
import {
  GameRegistry,
  StrategyRegistry,
  runEvaluation,
  type PlayerObservation,
  type PlayerStrategyPlugin,
} from '../src/index.js';
import {
  DEFAULT_TURN_BASED_THRESHOLDS,
  diagnoseTurnBasedTermination,
  evaluateTurnBasedTrials,
  type TurnBasedDiagnosticInput,
} from '../src/turn-based-eval.js';
import type { PlaytestRunRecord } from '../src/record.js';

type Mode = 'solvable' | 'deadlock-idle' | 'deadlock-lost' | 'deadlock-pass' | 'insufficient';

const GOAL = 3;

/** 最小确定性 turn-based 甲案 Provider：step 原子推进 pos+1/frame+1，到 GOAL 判 won。 */
class W293LadderProvider implements EnsoProvider {
  #pos = 0;
  #frame = 0;
  #phase: 'playing' | 'won' | 'lost' = 'playing';
  #seed: number;

  constructor(private readonly mode: Mode, seed: number) {
    this.#seed = seed;
  }

  describe() {
    return {
      id: 'w293-ladder',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based' as const,
      actionKinds: ['step', 'pass'] as const,
      deterministic: true,
      summary: 'W-293 测试占位：turn-based 原子决策回合，step 使进度+1/frame+1，先到目标分胜；pass 显式推进一决策点。',
    };
  }

  snapshot(): EnsoSnapshot {
    return {
      frame: this.#frame as EnsoSnapshot['frame'],
      status: { phase: this.#phase, ...(this.#phase === 'lost' ? { reason: 'deadlock' } : {}) },
      state: { pos: this.#pos, goal: GOAL, seed: this.#seed, frame: this.#frame },
    };
  }

  actions(): readonly EnsoAction[] {
    if (this.#phase !== 'playing') return [];
    if (this.mode === 'deadlock-idle') return [];
    if (this.mode === 'deadlock-lost' || this.mode === 'deadlock-pass') return [{ kind: 'pass' }];
    return [{ kind: 'step', params: { n: 1 } }];
  }

  act(action: EnsoAction): EnsoResult {
    if (this.#phase !== 'playing') return { ok: false, rejected: 'not-playing' };
    if (action.kind === 'pass') {
      this.#frame += 1;
      if (this.mode === 'deadlock-lost' || this.mode === 'deadlock-pass') this.#phase = 'lost';
      return { ok: true };
    }
    if (action.kind !== 'step') return { ok: false, rejected: 'unknown-kind' };
    if (typeof (action.params as { readonly n?: unknown } | undefined)?.n !== 'number') {
      return { ok: false, rejected: 'invalid-params' };
    }
    if (this.mode === 'deadlock-idle' || this.mode === 'deadlock-lost' || this.mode === 'deadlock-pass') {
      return { ok: false, rejected: 'not-available' };
    }
    this.#pos += 1;
    this.#frame += 1;
    if (this.#pos >= GOAL) this.#phase = 'won';
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    const seed = options?.seed ?? this.#seed;
    if (!Number.isSafeInteger(seed)) {
      throw Object.assign(new RangeError('invalid seed'), { code: 'invalid-seed' });
    }
    this.#seed = seed;
    this.#pos = 0;
    this.#frame = 0;
    this.#phase = 'playing';
  }
}

function policy(id: string, decide: (obs: PlayerObservation) => EnsoAction | null): PlayerStrategyPlugin {
  return {
    id,
    compatibleGames: ['w293-ladder'],
    create: () => ({ id, compatibleGames: ['w293-ladder'], decide }),
  };
}

const POLICY_REF = policy('w293-ref', () => ({ kind: 'step', params: { n: 1 } }));
const POLICY_IDLE = policy('w293-idle', () => null);
const POLICY_PASS = policy('w293-pass', () => ({ kind: 'pass' }));

function run(mode: Mode, pol: PlayerStrategyPlugin, maxSteps = 8, seed = 7): PlaytestRunRecord {
  const games = new GameRegistry();
  games.register({ id: 'w293-ladder', create: (s) => new W293LadderProvider(mode, s) });
  const strategies = new StrategyRegistry();
  strategies.register(pol);
  return runEvaluation({ game: 'w293-ladder', seed, policy: pol.id, maxSteps }, { games, strategies });
}

/** 从 record 构造诊断输入（record 本身即最少字段来源，terminalActions 由模拟读得）。 */
function asInput(record: PlaytestRunRecord, terminalActions: readonly EnsoAction[] = []): TurnBasedDiagnosticInput {
  return {
    config: record.config,
    outcome: record.outcome,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    decisions: record.decisions,
    accepted: record.accepted,
    rejected: record.rejected,
    abstains: record.abstains,
    terminalSnapshot: record.terminalSnapshot,
    actions: record.actions,
    terminalActions,
  };
}

describe('W-293 · K-36 turn-based 评测适配（纯函数、确定性）', () => {
  it('① 可解局：reference 达标 won、degraded 挂机显著劣，判通过', () => {
    const ref = run('solvable', POLICY_REF);
    const deg = run('solvable', POLICY_IDLE);
    expect(ref.outcome).toBe('won');
    expect(ref.decisions).toBe(GOAL);
    expect(deg.outcome).toBe('budget-exhausted');
    expect(deg.abstains).toBe(8);
    const diagRef = diagnoseTurnBasedTermination(asInput(ref, [{ kind: 'step' }]));
    expect(diagRef.attribution).toBe('solvable');
    expect(diagRef.isDeadlockIdle).toBe(false);
    const evalResult = evaluateTurnBasedTrials([
      { name: 'solvable-1', reference: asInput(ref, [{ kind: 'step' }]), degraded: asInput(deg, [{ kind: 'step' }]) },
    ]);
    expect(evalResult.passed).toBe(true);
    expect(evalResult.attributions.solvable).toBe(1);
    expect(evalResult.cases[0]!.failures).toEqual([]);
  });

  it('② 死局：actions()==[] 且 playing 挂到预算耗尽→明确判死局/空转未决；投影 lost 或显式 pass 后终局正确计入', () => {
    const idle = run('deadlock-idle', POLICY_IDLE, 6);
    const idleDiag = diagnoseTurnBasedTermination(asInput(idle, []));
    expect(idleDiag.budgetExhaustedButPlaying).toBe(true);
    expect(idleDiag.noActionAvailable).toBe(true);
    expect(idleDiag.attribution).toBe('deadlock-idle');
    expect(idleDiag.isDeadlockIdle).toBe(true);
    expect(idleDiag.summary).toContain('死局/空转未决');

    const evalIdle = evaluateTurnBasedTrials([
      { name: 'deadlock-idle', expected: 'deadlock', reference: asInput(idle, []), degraded: asInput(idle, []) },
    ]);
    expect(evalIdle.passed).toBe(false);
    expect(evalIdle.cases[0]!.failures.join(' ')).toContain('挂到预算耗尽');
    expect(evalIdle.attributions['deadlock-idle']).toBe(1);

    const lost = run('deadlock-lost', POLICY_PASS, 6);
    const lostDiag = diagnoseTurnBasedTermination(asInput(lost, []));
    expect(lost.outcome).toBe('lost');
    expect(lostDiag.attribution).toBe('explicit-lost');
    expect(evaluateTurnBasedTrials([
      { name: 'deadlock-projected-lost', expected: 'deadlock', reference: asInput(lost, []), degraded: asInput(lost, []) },
    ]).passed).toBe(true);

    const passEnd = run('deadlock-pass', POLICY_PASS, 6);
    expect(diagnoseTurnBasedTermination(asInput(passEnd, [{ kind: 'pass' }])).isDeadlockIdle).toBe(false);
    expect(evaluateTurnBasedTrials([
      { name: 'deadlock-explicit-pass', expected: 'deadlock', reference: asInput(passEnd, [{ kind: 'pass' }]), degraded: asInput(passEnd, [{ kind: 'pass' }]) },
    ]).passed).toBe(true);
  });

  it('③ 预算不足：预算内没达 won 但非死局，与死局区分且不混报', () => {
    const short = run('solvable', POLICY_REF, 2); // 目标 3 步，预算 2 步
    const diag = diagnoseTurnBasedTermination(asInput(short, [{ kind: 'step' }]));
    expect(short.outcome).toBe('budget-exhausted');
    expect(short.accepted).toBe(2);
    expect(diag.attribution).toBe('budget-insufficient');
    expect(diag.isDeadlockIdle).toBe(false);
    expect(diag.budgetExhaustedButPlaying).toBe(true);

    const evalResult = evaluateTurnBasedTrials([
      {
        name: 'budget-insufficient',
        expected: 'budget-insufficient',
        reference: asInput(short, [{ kind: 'step' }]),
        degraded: asInput(short, [{ kind: 'step' }]),
      },
    ]);
    expect(evalResult.passed).toBe(true);
    expect(evalResult.attributions['budget-insufficient']).toBe(1);
    expect(evalResult.attributions['deadlock-idle']).toBe(0);
  });

  it('④ 挂机不动不强制判输、同/异 seed 确定性、诊断纯函数不写 state/RNG', () => {
    const idle = run('solvable', POLICY_IDLE, 5);
    expect(idle.outcome).toBe('budget-exhausted'); // 不强制 lost
    expect(idle.abstains).toBe(5);

    const a = run('solvable', POLICY_REF, 8, 7);
    const b = run('solvable', POLICY_REF, 8, 7);
    const c = run('solvable', POLICY_REF, 8, 42);
    expect(asInput(a, [])).toEqual(asInput(b, []));
    // 异 seed 的 record 含 seed 字段本身不同，但诊断与 evaluate 结果确定性一致
    expect(diagnoseTurnBasedTermination(asInput(a, []))).toEqual(diagnoseTurnBasedTermination(asInput(c, [])));
    expect(evaluateTurnBasedTrials([{ name: 't', reference: asInput(a, [{ kind: 'step' }]), degraded: asInput(idle, []) }]))
      .toEqual(evaluateTurnBasedTrials([{ name: 't', reference: asInput(c, [{ kind: 'step' }]), degraded: asInput(idle, []) }]));

    const input = Object.freeze({ ...asInput(a, [{ kind: 'step' }]) });
    const before = JSON.stringify(input);
    const diag = diagnoseTurnBasedTermination(input);
    expect(JSON.stringify(input)).toBe(before); // 只读：输入不被改写
    expect(diag.consecutiveNoProgressRounds).toBe(0);
    expect(diag.maxConsecutiveNoProgressRounds).toBe(0);
    expect(DEFAULT_TURN_BASED_THRESHOLDS.minBudgetGap).toBe(1);
    expect(DEFAULT_TURN_BASED_THRESHOLDS.minWinRateGap).toBe(1); // B-1：默认同分不通过
    expect(DEFAULT_TURN_BASED_THRESHOLDS.minWinRateGap).toBeGreaterThan(0);
  });

  it('⑤ 判据阈值参数化：degraded 同分/不够显著劣时不通过', () => {
    const ref = run('solvable', POLICY_REF, 8);
    const equal = run('solvable', POLICY_REF, 8);
    const evalStrict = evaluateTurnBasedTrials([
      { name: 'equal-1', reference: asInput(ref, [{ kind: 'step' }]), degraded: asInput(equal, [{ kind: 'step' }]) },
      { name: 'equal-2', reference: asInput(ref, [{ kind: 'step' }]), degraded: asInput(equal, [{ kind: 'step' }]) },
    ], { thresholds: { minBudgetGap: 2, minWinRateGap: 2 } });
    expect(evalStrict.passed).toBe(false);
    expect(evalStrict.cases.every((c) => c.passed)).toBe(false);
    expect(evalStrict.failures.join(' ')).toContain('未显著劣于');
  });

  // ── W-293 原单补正回归（B-1/B-2、S-1～S-4），一次改清 ──

  const synth = (patch: Record<string, unknown>): TurnBasedDiagnosticInput => ({
    config: { maxSteps: 8 }, outcome: 'budget-exhausted',
    decisions: 8, accepted: 0, rejected: 0, abstains: 0,
    terminalActions: [{ kind: 'step' }],
    ...patch,
  } as TurnBasedDiagnosticInput);

  it('⑥ B-1：默认阈值下 degraded 与 reference 同分同决策数必须不通过', () => {
    const ref = run('solvable', POLICY_REF, 8);
    const equal = run('solvable', POLICY_REF, 8);
    const input = asInput(ref, [{ kind: 'step' }]);
    const equalInput = asInput(equal, [{ kind: 'step' }]);
    const res = evaluateTurnBasedTrials([{ name: 'default-equal', reference: input, degraded: equalInput }]);
    expect(res.thresholds).toEqual(DEFAULT_TURN_BASED_THRESHOLDS);
    expect(res.passed).toBe(false);
    expect(res.failures.join(' ')).toContain('未显著劣于');
    // 对照：degraded 未 won 且多耗决策轮，默认阈值下应通过
    const worse = synth({ outcome: 'budget-exhausted', decisions: 5, abstains: 5, terminalActions: [{ kind: 'step' }] });
    expect(evaluateTurnBasedTrials([{ name: 'worse', reference: input, degraded: worse }]).passed).toBe(true);
  });

  it('⑦ B-2：全非法动作 rejected×8 与全弃权 abstains×8 不判死局；仅 actions()==[] 判死局', () => {
    const allRejected = diagnoseTurnBasedTermination(synth({ rejected: 8, decisions: 8 }));
    expect(allRejected.noActionAvailable).toBe(false);
    expect(allRejected.zeroAcceptedStall).toBe(true);
    expect(allRejected.isDeadlockIdle).toBe(false);
    expect(allRejected.attribution).toBe('budget-insufficient');
    expect(allRejected.summary).toContain('策略零推进');

    const allAbstains = diagnoseTurnBasedTermination(synth({ abstains: 8, decisions: 8 }));
    expect(allAbstains.noActionAvailable).toBe(false);
    expect(allAbstains.zeroAcceptedStall).toBe(true);
    expect(allAbstains.isDeadlockIdle).toBe(false);
    expect(allAbstains.attribution).toBe('budget-insufficient');

    const realDeadlock = diagnoseTurnBasedTermination(synth({ abstains: 8, decisions: 8, terminalActions: [] }));
    expect(realDeadlock.noActionAvailable).toBe(true);
    expect(realDeadlock.isDeadlockIdle).toBe(true);
    expect(realDeadlock.attribution).toBe('deadlock-idle');
  });

  it('⑧ S-1：中段弃权不计入末尾连续无进展；仅数末尾连续非 accepted 段', () => {
    const actions = Array.from({ length: 3 }, () => ({ kind: 'accepted' as const, action: { kind: 'step' } }));
    const diag = diagnoseTurnBasedTermination(synth({ actions, abstains: 5, decisions: 8, accepted: 3 }));
    expect(diag.consecutiveNoProgressRounds).toBe(0);
    expect(diag.maxConsecutiveNoProgressRounds).toBe(0);
  });

  it('⑨ S-2：expected deadlock 与 reference 已 won 自相矛盾必须记 failure', () => {
    const won = diagnoseTurnBasedTermination(asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]));
    expect(won.attribution).toBe('solvable');
    const res = evaluateTurnBasedTrials([
      { name: 'contradiction', expected: 'deadlock', reference: asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]), degraded: asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]) },
    ]);
    expect(res.passed).toBe(false);
    expect(res.failures.join(' ')).toContain('自相矛盾');
  });

  it('⑩ S-3：聚合 attributions 与 per-case attribution 完全一致（按 referenceDiagnosis 累加）', () => {
    const deadlockProjectedLost = synth({ outcome: 'lost', reason: 'deadlock', terminalActions: [] });
    const res = evaluateTurnBasedTrials([
      { name: 'projected-lost', expected: 'deadlock', reference: deadlockProjectedLost, degraded: deadlockProjectedLost },
    ]);
    expect(res.cases[0]!.attribution).toBe('explicit-lost');
    expect(res.attributions['explicit-lost']).toBe(1);
    expect(res.attributions['deadlock-idle']).toBe(0);
    const total = Object.values(res.attributions).reduce((a, b) => a + b, 0);
    expect(total).toBe(res.cases.length);
  });

  it('⑪ S-4：阈值参数非法（负值／NaN／非数）抛 TypeError', () => {
    const input = asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]);
    for (const bad of [-1, Number.NaN, Infinity]) {
      expect(() => evaluateTurnBasedTrials([{ name: 'bad', reference: input, degraded: input }], { thresholds: { minBudgetGap: bad } }))
        .toThrow(TypeError);
      expect(() => evaluateTurnBasedTrials([{ name: 'bad', reference: input, degraded: input }], { thresholds: { minWinRateGap: bad } }))
        .toThrow(TypeError);
    }
  });

  // ── W-293 第二遍（最后）补正回归：B-1 胜率支、S-1 max 口径、S-2 三空洞 ──

  it('⑫ B-1 默认阈值胜率支：ref won＋degraded lost（同/少决策，gap=1 边界）通过，同分 gap=0 不通过', () => {
    const ref = asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]);
    const lostSame = synth({ outcome: 'lost', reason: 'moves-exhausted', decisions: 3, accepted: 2, terminalActions: [{ kind: 'step' }] });
    const lostFewer = synth({ outcome: 'lost', reason: 'moves-exhausted', decisions: 1, accepted: 1, terminalActions: [{ kind: 'step' }] });
    const equalWon = synth({ outcome: 'won', decisions: 3, accepted: 3, terminalActions: [{ kind: 'step' }] });
    const res = evaluateTurnBasedTrials([
      { name: 'lost-same-decisions', reference: ref, degraded: lostSame },
      { name: 'lost-fewer-decisions', reference: ref, degraded: lostFewer },
      { name: 'equal-won', reference: ref, degraded: equalWon },
    ]);
    expect(res.thresholds).toEqual(DEFAULT_TURN_BASED_THRESHOLDS);
    expect(res.cases[0]!.passed).toBe(true); // gap=1 边界：胜率支成立
    expect(res.cases[1]!.passed).toBe(true);
    expect(res.cases[2]!.passed).toBe(false); // gap=0 同分不通过
    expect(res.cases[2]!.failures.join(' ')).toContain('未显著劣于');
  });

  it('⑬ S-2 洞1：terminalActions 未提供 → 不判死局（不混报规则死局与策略零推进）', () => {
    const noEvidence = synth({ abstains: 8, decisions: 8 });
    delete (noEvidence as { terminalActions?: unknown }).terminalActions;
    const diag = diagnoseTurnBasedTermination(noEvidence);
    expect(diag.noActionAvailable).toBe(false);
    expect(diag.isDeadlockIdle).toBe(false);
    expect(diag.zeroAcceptedStall).toBe(true);
    expect(diag.attribution).toBe('budget-insufficient');
  });

  it('⑭ S-1 真闭：maxConsecutiveNoProgressRounds 不用全程 rejected 放大（中段拒绝＋末尾 accepted → ≤1）', () => {
    const actions = [
      { kind: 'rejected' as const, action: { kind: 'step' } },
      { kind: 'accepted' as const, action: { kind: 'step' } },
    ];
    const diag = diagnoseTurnBasedTermination(synth({ actions, rejected: 8, decisions: 8, accepted: 1 }));
    expect(diag.consecutiveNoProgressRounds).toBe(0);
    expect(diag.maxConsecutiveNoProgressRounds).toBeLessThanOrEqual(1);
  });

  it('⑮ 预算支边界：degraded 与 reference 同胜率但恰好多耗 1 轮，默认阈值下按预算支通过', () => {
    const ref = asInput(run('solvable', POLICY_REF, 8), [{ kind: 'step' }]);
    const oneMore = synth({
      outcome: 'won',
      decisions: ref.decisions + 1,
      accepted: ref.decisions + 1,
      terminalActions: [{ kind: 'step' }],
    });
    const res = evaluateTurnBasedTrials([{ name: 'budget-gap-1', reference: ref, degraded: oneMore }]);
    expect(res.thresholds).toEqual(DEFAULT_TURN_BASED_THRESHOLDS);
    expect(res.cases[0]!.passed).toBe(true);
    expect(res.cases[0]!.failures).toEqual([]);
  });
});
