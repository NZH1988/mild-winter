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

### 4. 动作参数形状校验（可选纯函数工具，W-298 · K-38）

- `validateEnsoActionParams(schema, params)`：按纯 JSON schema 校验 params 形状——键白名单（schema.properties 键集）、未知键、必填、类型（string/number/boolean/object/array）、有限数、整数、枚举、min/max；返回 `{ ok: true, value }` 或 `{ ok: false, code, hint }`，`hint` 给出错键名与期望类型/取值（可直接回喂 AI 纠错）；结构/层级类错误另给正确层级示例。确定性、只读：不改输入、无时间/随机/全局缓存，同输入同输出。
- `validateEnsoActionShape(schemaMap, action)`：action 级薄入口，只允许顶层 `kind`/`params`/`label`；顶层出现 schema 属于 params 的键（如把 `pressed` 写到 params 外）报 `action-unknown-top-level-key` 并给出正确层级示例（K-38 教训锚点）。`kinds` 按 kind 映射 params schema，未配置 kind 默认不误拒原样通过（`unregisteredKinds: 'reject'` 可显式拒绝）。
- 定位与边界：**可选装**——游戏/Provider 不调用即零影响；工具结果只供作者/测试/调用方自查，不自动替协议拒绝、不改 Provider 行为、不介入 `guardProvider` 既有拒绝语义；schema 禁函数与代码执行（编译期类型 + 运行时 `schema-invalid` 双保险）；零依赖、浏览器安全。
- **浏览器安全子路径 `@mildwinter/playtest/action-params`**：包根同时导出依赖 `node:crypto` 的录制与重演工具；如果只需要动作参数形状守卫，请从子路径导入。该子路径零 import、不含任何 `node:*`、`Buffer` 或 `process`，可直接进入浏览器依赖图；导出 `validateEnsoActionParams`、`validateEnsoActionShape` 及同名字面类型（`EnsoParamSchema`／`EnsoParamField`／`EnsoActionSchemaMap`／`EnsoParamResult`／`EnsoParamInvalid`／`EnsoParamValid`／`EnsoParamErrorCode`／`EnsoActionErrorCode`），与包根同一实现、行为与 `hint` 完全一致，包根既有导出不变。

```ts
import { validateEnsoActionShape, type EnsoActionSchemaMap } from '@mildwinter/playtest/action-params';

const schemaMap: EnsoActionSchemaMap = {
  kinds: {
    press: { properties: { pressed: { type: 'boolean', required: true } } },
  },
};
const r = validateEnsoActionShape(schemaMap, { kind: 'press', pressed: false }); // 错层
if (!r.ok) console.log(r.code, r.hint); // action-unknown-top-level-key + 正确层级示例
```

### 5. 测试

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

- **Action parameter shape validation (optional pure-function tools, W-298 / K-38)**:
  - `validateEnsoActionParams(schema, params)`: validates params shape against a pure-JSON schema — key whitelist, unknown keys, required, types (string/number/boolean/object/array), finite numbers, integers, enums, min/max; returns `{ ok: true, value }` or `{ ok: false, code, hint }` where `hint` names the offending key and expected type/values (feedable back to an AI for self-correction), and adds a correct-nesting example for structural/nesting errors. Deterministic and read-only: never mutates input, no time/random/global cache — same input, same output.
  - `validateEnsoActionShape(schemaMap, action)`: thin action-level entry that only allows top-level `kind`/`params`/`label`; a schema-recognized key placed outside `params` (e.g. `pressed` at the top level) is rejected with `action-unknown-top-level-key` plus a correct-nesting example (the K-38 lesson). `kinds` maps kind → params schema; unregistered kinds pass through untouched by default (`unregisteredKinds: 'reject'` to reject explicitly).
  - Scope: **opt-in** — games/providers that never call it are unaffected; results are for authors/tests/callers only. It never rejects on behalf of the protocol, never changes provider behavior, and never replaces `guardProvider` semantics. Schemas reject functions/code execution (compile-time types + runtime `schema-invalid`); zero dependencies, browser-safe.
  - **Browser-safe subpath `@mildwinter/playtest/action-params`**: the package root also exports recording and replay helpers that depend on `node:crypto`. If you only need the action-parameter shape guards, import them from the subpath instead — it has zero imports and pulls in no `node:*`, `Buffer` or `process`, so it is safe in a browser dependency graph. The subpath exports `validateEnsoActionParams`, `validateEnsoActionShape` and the matching types (`EnsoParamSchema` / `EnsoParamField` / `EnsoActionSchemaMap` / `EnsoParamResult` / `EnsoParamInvalid` / `EnsoParamValid` / `EnsoParamErrorCode` / `EnsoActionErrorCode`). It is the same implementation as the package root — identical results and `hint` text — and all existing root exports are unchanged.

```ts
import { validateEnsoActionShape, type EnsoActionSchemaMap } from '@mildwinter/playtest/action-params';

const schemaMap: EnsoActionSchemaMap = {
  kinds: {
    press: { properties: { pressed: { type: 'boolean', required: true } } },
  },
};
const r = validateEnsoActionShape(schemaMap, { kind: 'press', pressed: false }); // misplaced
if (!r.ok) console.log(r.code, r.hint); // action-unknown-top-level-key + nesting example
```

### Protocol Replay (`replayEnsoProtocolReplay`)

`replayEnsoProtocolReplay(envelope, provider, options?)` replays an `EnsoReplay` envelope carrying the standard protocol payload (also accepts a nested full `ReplayFile` payload after checking inner/outer `meta`/`clock`/`seed` consistency) against a target `EnsoProvider` in **seven fixed steps**:

1. **Envelope & integrity gate**: `validateEnsoReplay` + `unwrapEnsoReplay`; bad shape or outer integrity mismatch returns `reason: 'corrupt'`.
2. **Version / identity / PRNG gates (before mutating state)**: `meta.replayFormatVersion !== 1` → `'format-unsupported'`; unsupported `ensoVersion` → `'enso-version-unsupported'`; with `allowedPrngAlgorithmVersions` provided, unlisted `prngAlgorithmVersion` → `'prng-algorithm-unknown'`; `meta.providerId !== provider.describe().id` → `'provider-mismatch'`.
3. **`clock` & `payload` structure gate**: `clock` and payload shape validated; `clock.model === 'runtime-tick'` requires `checks.finalFrame`.
4. **Starting point**: if `payload.initialSnapshot` is omitted, calls `provider.reset({ seed })` (envelope `seed` must be a finite number); if present, requires `options.restoreSnapshot` and checks post-restore `provider.snapshot()` deep-equals it.
5. **Action-by-action replay**: for `'runtime-tick'`, advances via `options.advanceTicks(delta)` up to each action `frame` (`advanceTicks` must advance `provider.snapshot().frame` by the same tick count); checks `accepted`/`rejected` kind, exact `reason` on rejected, and pre-action `frame` equality (`accepted-mismatch` with `failedIndex` on mismatch).
6. **Stop-pump anchor & two-pass determinism**: advances to `checks.finalFrame` for `'runtime-tick'` (or checks equality for `'enso-logical'` when `finalFrame` is present), compares `computeChecksum(finalSnapshot)` against `checks.finalSnapshotChecksum`, then runs a **second independent pass** and requires deep-equal final snapshots (`checksum-mismatch` otherwise). Optional legacy `checks.outcome` (`'won' | 'lost'`) is also checked against final phase.
7. **Decision-log audit**: `decisionLog` is advisory side evidence and does not block replay; on success returns `{ ok: true, finalSnapshot, finalChecksum, warnings: [] }`. Failures return `{ ok: false, reason, detail, failedIndex? }` with `reason` in `corrupt | format-unsupported | enso-version-unsupported | prng-algorithm-unknown | provider-mismatch | accepted-mismatch | checksum-mismatch`.

> **Runtime & checksum scope**: this package is a **Node evaluation harness** (default `computeChecksum` uses `node:crypto` `sha256(stableStringify(snapshot))`). Keep this Node executor in Node/tooling; in browser game runtimes use the browser-safe `replayEnsoProtocolReplay` and recorder APIs exported by `@mildwinter/enso` (see that package's README). When using a custom `computeChecksum`, it must match the one passed to `createEnsoProtocolReplayPayload` (64-char lowercase hex of the same canonical snapshot).

Self-contained verified example (compiles under strict `tsc` and runs with Node):

```ts
import { createHash } from 'node:crypto';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  wrapEnsoReplay,
  type EnsoFrame,
  type EnsoProvider,
} from '@mildwinter/enso';
import { replayEnsoProtocolReplay } from '@mildwinter/playtest';

function makeCounter(): EnsoProvider {
  let count = 0;
  return {
    describe: () => ({
      id: 'mini-counter', ensoVersion: '1.0', timeModel: 'turn-based',
      actionKinds: ['add'], deterministic: true, summary: 'add 1; max 3',
    }),
    snapshot: () => ({
      frame: count as EnsoFrame,
      status: count >= 3 ? { phase: 'won' } : { phase: 'playing' },
      state: { count },
    }),
    actions: () => (count < 3 ? [{ kind: 'add' }] : []),
    act: (a) => {
      if (a.kind !== 'add') return { ok: false, rejected: 'unknown-kind' };
      if (count >= 3) return { ok: false, rejected: 'not-available' };
      count += 1;
      return { ok: true };
    },
    reset: () => { count = 0; },
  };
}

const sha256Hex = (s: unknown): string =>
  createHash('sha256').update(stableStringify(s)).digest('hex');

const live = makeCounter();
const recorder = createEnsoReplayActionRecorder(live, { sourceId: 'player-1' });
recorder.act({ kind: 'add' });
recorder.act({ kind: 'add' });
recorder.act({ kind: 'not-exists' }); // rejected but recorded
const actions = recorder.finalize();

const payload = createEnsoProtocolReplayPayload({
  actions, finalSnapshot: live.snapshot(), computeChecksum: sha256Hex,
});
const meta = {
  replayFormatVersion: 1, ensoVersion: '1.0',
  prngAlgorithmVersion: 'custom-deterministic-v1', providerId: 'mini-counter',
};
const clock = { model: 'enso-logical' as const, mapping: { kind: 'identical' as const } };
const envelope = wrapEnsoReplay({ meta, clock, seed: 42, payload });

const fresh = makeCounter();
const okRun = await replayEnsoProtocolReplay(envelope, fresh);
if (!okRun.ok) throw new Error('replay failed: ' + okRun.reason + ' ' + okRun.detail);
console.log('replay ok:', okRun.ok, 'finalChecksum match:', okRun.finalChecksum === payload.checks.finalSnapshotChecksum);

// Tamper without re-wrapping envelope -> caught at outer integrity gate ('corrupt')
const rawTamper = JSON.parse(JSON.stringify(envelope)) as { payload: { actions: { action: { kind: string } }[] } };
rawTamper.payload.actions[0]!.action.kind = 'not-exists';
const blocked = await replayEnsoProtocolReplay(rawTamper, makeCounter());

// Tamper inner business action AND re-wrap valid envelope -> passes outer gate, fails replay comparison ('accepted-mismatch')
const tamperedActions = payload.actions.map((a, i) => (i === 0 ? { ...a, action: { kind: 'not-exists' } } : a));
const rewrapped = wrapEnsoReplay({
  meta, clock, seed: 42,
  payload: { ...payload, actions: tamperedActions },
});
const bizFail = await replayEnsoProtocolReplay(rewrapped, makeCounter());
console.log('raw tamper reason:', !blocked.ok ? blocked.reason : 'unexpected-ok', '| rewrapped tamper reason:', !bizFail.ok ? bizFail.reason : 'unexpected-ok');
```

Run tests with `pnpm exec vitest run packages/playtest/tests`.
