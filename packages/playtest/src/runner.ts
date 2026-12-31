/**
 * W-170 · 通用实跑夹具（runner）。
 *
 * 只经 ENSO 公开五方法：describe / snapshot / actions / act / reset。
 * 游戏差异由 GameRegistry 工厂 + 公开 Provider + 各自策略插件吸收；本文件无任何
 * `if game === ...` 分支，也不 import 任何引擎/游戏实现。
 */
import type {
  EnsoAction,
  EnsoDescriptor,
  EnsoProvider,
  EnsoResult,
  EnsoSnapshot,
} from '@mildwinter/enso';
import { PlayerContractError, PlaytestError } from './errors.js';
import type { PlayerObservation, PlayerStrategy } from './player-contract.js';
import { hashRunRecord, type PlaytestActionRecord, type PlaytestOutcome, type PlaytestReplaySidecar, type PlaytestRunConfig, type PlaytestRunRecord } from './record.js';
import { GameRegistry, StrategyRegistry, type PlaytestGamePlugin } from './registry.js';

export interface PlaytestRunnerDeps {
  readonly games: GameRegistry;
  readonly strategies: StrategyRegistry;
}

function assertRunConfig(config: PlaytestRunConfig): void {
  if (typeof config.game !== 'string' || config.game.length === 0) {
    throw new PlaytestError('运行配置 game 必须是非空字符串', 'invalid-run-config');
  }
  if (typeof config.policy !== 'string' || config.policy.length === 0) {
    throw new PlaytestError('运行配置 policy 必须是非空字符串', 'invalid-run-config');
  }
  if (!Number.isSafeInteger(config.seed)) {
    throw new PlaytestError(`运行配置 seed 必须是安全整数：${String(config.seed)}`, 'invalid-run-config');
  }
  if (!Number.isInteger(config.maxSteps) || config.maxSteps < 1) {
    throw new PlaytestError(`运行配置 maxSteps 必须是 ≥1 的整数：${String(config.maxSteps)}`, 'invalid-run-config');
  }
}

/** 协议快照/动作/结果均要求可 JSON 序列化；用 JSON 拷贝隔离策略与 Provider。 */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function readScore(snapshot: EnsoSnapshot): number | null {
  const state = snapshot.state;
  if (state !== null && typeof state === 'object' && !Array.isArray(state)) {
    const score = (state as Record<string, unknown>).score;
    if (typeof score === 'number' && Number.isFinite(score)) return score;
  }
  return null;
}

function isValidDecision(value: unknown): value is EnsoAction {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof (value as { readonly kind?: unknown }).kind === 'string';
}

function callProvider<T>(label: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new PlaytestError(`Provider 调用失败：${label}`, 'provider-error', { cause: error });
  }
}

/**
 * 跑一次评测。
 *
 * 终止条件（草案 §3.4）：`phase` 为 won/lost → 对应 outcome；决策轮次达到 `maxSteps`
 * → budget-exhausted；`paused` → 默认 fail-fast（PlaytestError.paused-phase）。
 * 策略持续返回 null 或 act 持续被拒也由 maxSteps 收敛，不会死循环。
 */
export function runEvaluation(config: PlaytestRunConfig, deps: PlaytestRunnerDeps): PlaytestRunRecord {
  assertRunConfig(config);

  const gamePlugin = deps.games.get(config.game); // unknown-game 显式失败
  let provider: EnsoProvider;
  let hostAdvance: ((count: number) => void) | null = null;
  if (typeof gamePlugin.createWithPump === 'function') {
    // 实时泵路径：provider 与 advanceTick 必须取自同一次 createWithPump，不先 create 另建一局。
    let bundle: ReturnType<NonNullable<PlaytestGamePlugin['createWithPump']>>;
    try {
      bundle = gamePlugin.createWithPump(config.seed);
      if (!bundle || !bundle.provider) throw new Error('createWithPump 未返回 provider');
    } catch (error) {
      throw new PlaytestError(`创建实时宿主泵失败：${config.game}（seed=${config.seed}）`, 'provider-error', { cause: error });
    }
    provider = bundle.provider;
    if (typeof bundle.advanceTick === 'function') {
      const advance = (count: number): void => bundle.advanceTick(count);
      hostAdvance = advance;
    }
  } else {
    try {
      provider = gamePlugin.create(config.seed);
      provider.reset({ seed: config.seed });
    } catch (error) {
      throw new PlaytestError(`创建/重置游戏失败：${config.game}（seed=${config.seed}）`, 'provider-error', { cause: error });
    }
  }

  const descriptor: EnsoDescriptor = callProvider('describe()', () => provider.describe());
  if (descriptor.id !== config.game) {
    throw new PlaytestError(
      `游戏注册 id 与 descriptor.id 不一致：registry=${config.game}，descriptor=${descriptor.id}`,
      'game-descriptor-mismatch',
    );
  }
  // 阶段二十 K-35（小月裁定 240631f）：turn-based 按 01 §4.4 原子决策回合契约在 act 内结算；
  // 本 runner 对 turn-based 不接宿主泵（isRealtime=false 时 advanceOneTick 空返回是刻意设计，不是缺实现）。
  const isRealtime = descriptor.timeModel === 'realtime';
  if (isRealtime && hostAdvance === null) {
    // 显式环境错误码：不能落进 try/catch 被包成 provider-error，且必须在第一次 act 之前抛出。
    throw new PlaytestError(
      `realtime 游戏缺少 createWithPump 或泵不是函数：game=${config.game}（需在宿主帧边界泵推进，act 不推进时钟）`,
      'realtime-pump-missing',
    );
  }
  const advanceOneTick = (): void => {
    // turn-based：刻意空返回——act 已原子结算到下一决策点（01 §4.4 T1/T2），评测不另推时钟。
    if (!isRealtime || hostAdvance === null) return;
    const advance = hostAdvance;
    callProvider('advanceTick(1)', () => advance(1));
  };
  const frozenDescriptor = deepFreeze(cloneJson(descriptor));

  const strategy = deps.strategies.create(config.policy, descriptor);
  try {
    strategy.reset?.({ descriptor: frozenDescriptor });
  } catch (error) {
    throw new PlayerContractError(`策略 ${strategy.id} 的 reset 抛错`, 'strategy-error', { cause: error });
  }

  let snapshot: EnsoSnapshot = deepFreeze(cloneJson(callProvider('snapshot()', () => provider.snapshot())));
  const initialSnapshot = snapshot;
  let lastResult: EnsoResult | null = null;
  let step = 0;
  let accepted = 0;
  let rejected = 0;
  let abstains = 0;
  const rejectedReasons: Record<string, number> = {};
  const actionsLog: PlaytestActionRecord[] = [];
  let outcome: PlaytestOutcome = 'budget-exhausted';
  let outcomeReason: string | undefined;

  // 循环上限同时受 maxSteps 与协议终局约束；每次最多调一次 act，不存在死循环路径。
  for (;;) {
    const phase = snapshot.status.phase;
    if (phase === 'won' || phase === 'lost') {
      outcome = phase;
      outcomeReason = snapshot.status.reason;
      break;
    }
    if (phase === 'paused') {
      throw new PlaytestError(
        `paused 相位不是评测终局（game=${config.game}, step=${step}）；按 W-170 O-1 默认 fail-fast`,
        'paused-phase',
      );
    }
    if (step >= config.maxSteps) {
      outcome = 'budget-exhausted';
      break;
    }

    const actions = callProvider('actions()', () => provider.actions());
    const observation: PlayerObservation = deepFreeze({
      descriptor: frozenDescriptor,
      snapshot: cloneJson(snapshot),
      actions: cloneJson(actions),
      step,
      lastResult: lastResult === null ? null : cloneJson(lastResult),
    });

    let decision;
    try {
      decision = strategy.decide(observation);
    } catch (error) {
      throw new PlayerContractError(`策略 ${strategy.id} 的 decide 抛错（step=${step}）`, 'strategy-error', { cause: error });
    }

    if (decision === null) {
      abstains += 1;
      lastResult = null;
      step += 1;
      advanceOneTick();
      snapshot = deepFreeze(cloneJson(callProvider('snapshot()', () => provider.snapshot())));
      continue;
    }

    if (!isValidDecision(decision)) {
      throw new PlayerContractError(
        `策略 ${strategy.id} 返回非法 decision（须为 EnsoAction 或 null；step=${step}）`,
        'invalid-strategy-decision',
      );
    }

    const result = callProvider('act()', () => provider.act(decision));
    const reason = result.ok ? undefined : (result.rejected === undefined ? 'unknown' : String(result.rejected));
    actionsLog.push({
      frame: snapshot.frame,
      sourceId: `policy:${strategy.id}`,
      action: cloneJson(decision),
      kind: result.ok ? 'accepted' : 'rejected',
      ...(reason === undefined ? {} : { reason }),
    });
    if (result.ok) {
      accepted += 1;
    } else {
      rejected += 1;
      const key = reason ?? 'unknown';
      rejectedReasons[key] = (rejectedReasons[key] ?? 0) + 1;
    }
    lastResult = result;
    step += 1;
    advanceOneTick();
    snapshot = deepFreeze(cloneJson(callProvider('snapshot()', () => provider.snapshot())));
  }

  const terminalSnapshot = deepFreeze(cloneJson(snapshot));
  const score = readScore(terminalSnapshot);
  const replay: PlaytestReplaySidecar = {
    kind: '06-action-record-log',
    seed: config.seed,
    protocolInitialSnapshot: initialSnapshot,
    actionRecords: actionsLog,
    missing: ['prngAlgorithmVersion', 'finalSnapshotChecksum', 'runtimeSnapshot'],
  };
  const limitations = [
    '06 完整 ReplayFile 需要 runtime 快照口径的 prngAlgorithmVersion/finalSnapshotChecksum；ENSO 公开五方法不暴露，按 W-170 §一.4 以 06 动作日志形状 + 旁侧记录保存，不修改 06。',
    'score 仅在 snapshot.state 含有限数值 score 时记录，否则 null。',
    'paused 相位不是评测终局；默认 fail-fast（PlaytestError.paused-phase）。',
  ] as const;

  const base = {
    schemaVersion: 1 as const,
    config,
    descriptor: frozenDescriptor,
    outcome,
    ...(outcomeReason === undefined ? {} : { reason: outcomeReason }),
    decisions: step,
    finalFrame: terminalSnapshot.frame,
    accepted,
    rejected,
    abstains,
    rejectedReasons,
    score,
    initialSnapshot,
    terminalSnapshot,
    actions: actionsLog,
    replay,
    limitations,
  };
  const record: PlaytestRunRecord = { ...base, recordHash: hashRunRecord(base) };
  return deepFreeze(record);
}
