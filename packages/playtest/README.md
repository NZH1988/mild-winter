# @mildwinter/playtest · ENSO 策略评测夹具 / Strategy Evaluation Harness

- **版本 / Version**：`0.2.0`
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/shared`
- **入口 / Entry**：`@mildwinter/playtest`（`./src/index.ts`）
- **定位 / Role**：不依赖三个物理引擎本体的评测工具夹具——只通过 ENSO 公开五方法 `describe / snapshot / actions / act / reset` 驱动游戏，把「游戏实例工厂」与「策略插件」解耦注册，跑出可复算的对局记录。**不是第四个引擎，也不是核心运行时的一部分。**

## 中文说明

### 1. 核心组件与公开导出

- **注册表**：`GameRegistry`（注册 `PlaytestGamePlugin`：`{ id, create(seed), createWithPump?(seed) }`）与 `StrategyRegistry`（注册 `PlayerStrategyPlugin`：`{ id, compatibleGames, description?, create() }`）。重复 id 或非法配置抛 `PlaytestError`（错误码如 `duplicate-game-id` / `unknown-game` / `invalid-run-config` / `paused-phase`）。
- **单局评测 `runEvaluation(config, { games, strategies })`**：
  - `config`：`{ game, seed, policy, maxSteps }`（`maxSteps` 是决策轮次上限，含弃权轮，`>= 1`）；runner 在建局后调用 `provider.reset({ seed })`。
  - **回合制（`turn-based`）**：在 `act` 内按协议原子结算到下一决策点，评测循环不额外推时钟。
  - **实时制（`realtime`）**：游戏插件提供 `createWithPump(seed)` 返回 `{ provider, advanceTick }`（同一局宿主实例），runner 在决策间隙通过 `advanceTick` 推进宿主帧；若实时游戏缺 `createWithPump` 则显式报错，不静默空跑。
  - 返回 `PlaytestRunRecord`：`outcome`（`won` / `lost` / `budget-exhausted`，来自 `snapshot.status.phase` 或预算截停；`paused` 默认 fail-fast 抛错）、`decisions`、`finalFrame`、`accepted` / `rejected` / `abstains`、拒绝原因统计 `rejectedReasons`、`initialSnapshot` / `terminalSnapshot`、动作日志与确定性 `recordHash`。同配置双跑 `recordHash` 与 `serializeRunRecord` 输出完全一致。
- **记录与哈希工具**：`hashRunRecord`、`serializeRunRecord`（用 `@mildwinter/shared/canonicalize` 的 `stableStringify` + SHA-256 计算 `recordHash`）。
  - **回放旁侧记录口径**：公开五方法不暴露引擎私有运行时快照与 `prngAlgorithmVersion`，因此记录中的 `replay` 字段为旁侧动作记录（`kind: '06-action-record-log'`），并在 `missing` 中如实列出缺失字段，不冒充完整引擎 ReplayFile。
- **回合制多试验归因评估**（纯函数、只读）：
  - `diagnoseTurnBasedTermination`：诊断一局回合制评测的终止归因（可解通过 / 死锁 / 预算不足等结构化分类）；
  - `evaluateTurnBasedTrials(trials, options?)`：把 reference 策略与 degraded（削弱/降级）策略的对局结果成对比较，按 `DEFAULT_TURN_BASED_THRESHOLDS`（`minBudgetGap: 1`、`minWinRateGap: 1`，可参数化覆盖）判断场景是否能区分参考策略与削弱策略；阈值非法抛 `TypeError`。
- **内置策略**：
  - `referenceFrostDash`（`id: 'reference-frost-dash'`）：适配只读样本 `fixtures/frost-dash`；
  - `referenceFrostLane`（`id: 'reference-frost-lane'`）：适配霜道（`frost-lane`）车道游戏；
  - `waitPolicy`（`id: 'wait'`）：有 `wait` 就等待（测试预算耗尽/不死循环）；
  - `randomPolicy`（`id: 'random'`）：内部常量种子 LCG 从 `actions()` 伪随机选择（确定性弱基线）。

### 2. 策略与游戏合同

- `PlayerStrategy.decide(observation)` 只收到五个字段：`descriptor / snapshot / actions / step / lastResult`；返回 `EnsoAction` 或 `null`（`null` 表示本轮弃权不调 `act`）。观察对象深拷贝并深冻结，策略改不到 Provider 内部状态。
- 策略不接收 seed、不持有 provider；非法返回值或策略抛错包装为 `PlayerContractError`（如 `invalid-strategy-decision` / `strategy-error`），不静默换策略。
- 动作集合口径：`actions()` 返回可提交全集，实时制的受理判定集中在 `act()`（避免维护两份会过期的可用性逻辑）。

### 3. 最小可运行示例（自定义回合小游戏 + 自定义策略）

```ts
import { GameRegistry, StrategyRegistry, runEvaluation } from '@mildwinter/playtest';
import type { EnsoProvider, EnsoFrame } from '@mildwinter/enso';

function makeGame(seed: number): EnsoProvider {
  let points = 0;
  return {
    describe: () => ({
      id: 'mini-pong-count', ensoVersion: '1.0', timeModel: 'turn-based',
      actionKinds: ['add'], deterministic: true, summary: 'add 1 point; win at 2',
    }),
    snapshot: () => ({
      frame: points as EnsoFrame,
      status: points >= 2 ? { phase: 'won' } : { phase: 'playing' },
      state: { seed, points },
    }),
    actions: () => (points >= 2 ? [] : [{ kind: 'add' }]),
    act: (a) => {
      if (a.kind !== 'add') return { ok: false, rejected: 'unknown-kind' };
      if (points >= 2) return { ok: false, rejected: 'not-playing' };
      points += 1;
      return { ok: true };
    },
    reset: () => { points = 0; },
  };
}

const games = new GameRegistry();
games.register({ id: 'mini-pong-count', create: (seed) => makeGame(seed) });

const strategies = new StrategyRegistry();
strategies.register({
  id: 'always-add',
  compatibleGames: ['mini-pong-count'],
  create: () => ({ id: 'always-add', compatibleGames: ['mini-pong-count'], decide: () => ({ kind: 'add' }) }),
});

const record = runEvaluation(
  { game: 'mini-pong-count', seed: 7, policy: 'always-add', maxSteps: 10 },
  { games, strategies },
);
console.log(JSON.stringify({ outcome: record.outcome, decisions: record.decisions, hasHash: record.recordHash.length > 0 }));
```

### 4. 测试

- 本包定向测试：`pnpm exec vitest run packages/playtest/tests`

---

## English

`@mildwinter/playtest` evaluates AI/player strategies over the five-method ENSO interface only. It never imports the three physics engines.

- **Registries**: `GameRegistry` (`PlaytestGamePlugin`: `{ id, create(seed), createWithPump?(seed) }`) and `StrategyRegistry` (`PlayerStrategyPlugin`: `{ id, compatibleGames, create() }`).
- **`runEvaluation({ game, seed, policy, maxSteps }, { games, strategies })`**: resets the provider with `seed`, loops `strategy.decide(observation)` up to `maxSteps` decisions, terminates on `status.phase` (`won` / `lost`), budget exhaustion (`budget-exhausted`) or fail-fast on `paused` (`PlaytestError` `paused-phase`).
  - `turn-based`: no extra clock pump — `act` settles atomically to the next decision point.
  - `realtime`: the game plugin must supply `createWithPump(seed)` returning `{ provider, advanceTick }` from the same host instance; otherwise `runEvaluation` fails explicitly.
- **Deterministic records**: `PlaytestRunRecord` with `accepted` / `rejected` / `abstains`, `rejectedReasons`, `outcome`, snapshots and `recordHash` (SHA-256 over canonical `stableStringify`, helpers `hashRunRecord`, `serializeRunRecord`). Its `replay` field is an explicit side log (`06-action-record-log`) listing `missing` fields — it never pretends to be a full engine replay file.
- **Turn-based attribution**: `diagnoseTurnBasedTermination` and `evaluateTurnBasedTrials` compare reference vs degraded policies against `DEFAULT_TURN_BASED_THRESHOLDS`.
- **Built-in policies**: `referenceFrostDash`, `referenceFrostLane`, `waitPolicy`, `randomPolicy`. Errors use `PlaytestError` and `PlayerContractError`.

Run tests with `pnpm exec vitest run packages/playtest/tests`.
