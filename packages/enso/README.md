# @mildwinter/enso · ENSO 协议层 / ENSO Protocol Layer

- **版本 / Version**：`0.2.0`（协议常量 `ENSO_VERSION = '1.0'`）
- **依赖 / Dependencies**：`@mildwinter/shared`（纯工具）；**不依赖任何游戏引擎、渲染器或浏览器 DOM**
- **入口 / Entry**：`@mildwinter/enso`（`./src/index.ts`）
- **定位 / Role**：定义游戏对 AI 的统一五方法接口 `EnsoProvider`，并提供静态校验、出口守卫、生命周期守卫与协议回放信封。

## 中文说明

### 1. 五方法接口 `EnsoProvider`

| 方法 | 签名要点 | 职责 |
|---|---|---|
| `describe()` | `() => EnsoDescriptor` | 返回游戏 `id`、`ensoVersion`（`'1.0'`）、`timeModel`（`'realtime'` 或 `'turn-based'`）、`actionKinds`、`deterministic` 与 `summary` 等静态说明 |
| `snapshot()` | `() => EnsoSnapshot` | 返回纯 JSON 观测快照：`frame`、`status`（含 `phase`）、`state`（语义投影后的规则状态） |
| `actions()` | `() => EnsoAction[]` | 返回当前可提交动作集合（`kind` + 可选参数/标签）；实时制是否受理以 `act` 返回为准 |
| `act(action)` | `(a: EnsoAction) => EnsoResult` | 执行动作，成功返回 `{ ok: true }`（可带 `events`），失败返回 `{ ok: false, rejected: ... }`（如 `unknown-kind` / `invalid-params` / `not-playing` / `not-available`） |
| `reset(opts?)` | `(opts?: { seed?: number }) => void` | 重开一局（默认回到当前种子开局；传合法 `seed` 可换种子重开），非法种子抛错且不污染旧状态 |

### 2. 公开导出（与 `src/index.ts` 一致）

- **常量与类型**：`ENSO_VERSION`；`EnsoProvider`、`EnsoDescriptor`、`EnsoSnapshot`、`EnsoAction`、`EnsoResult`、`EnsoRejectReason`、`EnsoStatus`、`EnsoPhase`、`EnsoTimeModel`、`EnsoFrame`、`EnsoSamplingPolicy`。
- **静态校验**：`validateProvider(provider)`（返回 `{ ok, ... }` 检查结果）、`checkDescriptor`、`checkSnapshot`、`checkActions`、`checkSerializable`；类型 `CheckResult`、`Violation`。
- **出口守卫**：`guardProvider(provider, label?)` 包裹五方法，拦截非 JSON 可序列化值、非有限数与非法返回值，抛 `EnsoSnapshotRejectedError` / `EnsoActionsRejectedError` / `EnsoResultRejectedError`；`isGuardedProvider` 检查是否已包裹。
- **生命周期守卫**：`guardLifecycle(provider, label?)` 返回 `{ provider, dispose }` 句柄；释放后旧引用调用五方法抛 `EnsoLifecycleError`。不增加第六个协议方法。
- **回放信封**：`wrapEnsoReplay` / `unwrapEnsoReplay` / `validateEnsoReplay` 与 `EnsoReplayShapeError`；相关类型 `EnsoReplay`、`EnsoReplayMeta`、`EnsoReplayClock`、`EnsoReplayFrame`、`WrapEnsoReplayOptions`、`UnwrappedEnsoReplay`。
- **标准协议回放载荷（`EnsoReplay` 协议快照分支）**：`createEnsoProtocolReplayPayload`（同步纯构造，写入 `checks.finalSnapshotChecksum`／`actionCount`／`finalFrame` 并自检，checksum 由调用方注入以保持浏览器安全）、`validateEnsoProtocolReplayPayload`（结构校验：未知键、`actions` 记录字段、`actionCount` 一致性与 64 位小写 hex checksum 等不合法统一返回 `{ ok: false, reason: 'corrupt', detail }`）、`createEnsoReplayActionRecorder(provider, { sourceId, autoFinalizeOnTerminal? })`（真实发生史录制器：仅通过单条 `act(action)` 转发并记录真实 `provider.act` 结果，`finalize()` 封闭后禁止再录且不再调用底层 `act`；默认 `autoFinalizeOnTerminal: false`）。相关类型 `EnsoProtocolActionRecord`、`EnsoProtocolDecisionLogEntry`、`EnsoProtocolPayloadValidation`、`EnsoProtocolReplayChecks`、`EnsoProtocolReplayPayload`、`EnsoReplayActionRecorder`。

### 3. 最小可运行示例

> 注意：`EnsoFrame` 是品牌类型（`number & { ... }`），自定义 Provider 返回快照时需用 `count as EnsoFrame` 显式收窄（官方引擎适配器同样如此），防止把运行时帧计数和协议帧号混为一谈。

```ts
import { guardProvider, validateProvider, type EnsoProvider, type EnsoFrame } from '@mildwinter/enso';

let count = 0;
const raw: EnsoProvider = {
  describe: () => ({
    id: 'mini-counter',
    ensoVersion: '1.0',
    timeModel: 'turn-based',
    actionKinds: ['add'],
    deterministic: true,
    summary: 'mini counter: add increments count by 1',
  }),
  snapshot: () => ({ frame: count as EnsoFrame, status: { phase: 'playing' }, state: { count } }),
  actions: () => (count < 3 ? [{ kind: 'add', label: '加一' }] : []),
  act: (a) => {
    if (a.kind !== 'add') return { ok: false, rejected: 'unknown-kind' };
    if (count >= 3) return { ok: false, rejected: 'not-available' };
    count += 1;
    return { ok: true };
  },
  reset: () => { count = 0; },
};

const p = guardProvider(raw, 'mini-counter-demo');
if (!validateProvider(p).ok) throw new Error('provider invalid');
console.log('initial:', JSON.stringify(p.snapshot()));
console.log('act add:', JSON.stringify(p.act({ kind: 'add' })));
console.log('after:', JSON.stringify(p.snapshot()));
```


### 3.1 标准回放载荷构造、录制与校验（`protocol replay payload`）

标准载荷 `payload` 只有四个允许键（`decisionLog` 与 `initialSnapshot` 可省略）：`{ initialSnapshot?, actions, decisionLog?, checks }`，其中 `actions` 每项是真实发生史记录 `{ frame, sourceId, action, kind: 'accepted' }` 或 `{ frame, sourceId, action, kind: 'rejected', reason }`（`reason` 取 `act` 返回的真实拒绝码，不兜底编造），`checks` 为 `{ finalSnapshotChecksum, actionCount, finalFrame? }`（`finalFrame` 缺省取终局快照 `frame`）。

- **录制口径**：`createEnsoReplayActionRecorder` 只记录**真实投递给 `provider.act` 的单次调用**（含被拒动作及其真实 `reason`），不提供批量计划动作入口；不要把终局后未执行的计划输入混入 `actions`。`autoFinalizeOnTerminal: true` 时一旦终局 phase（`won`／`lost`）出现就自动封闭（默认关闭，默认由显式 `finalize()` 收口）。`decisionLog` 仅作旁证日志，不参与重演判定。
- **`clock.model` 配套**：`enso-logical`（回合／逻辑原子步）逐条 `act` 且动作 `frame` 等于决策前快照 `frame`；`runtime-tick`（宿主泵实时步）需配合同名 tick 推进，且 `checks.finalFrame` 必填作停泵锚。
- **`initialSnapshot` 恢复**：载荷省略 `initialSnapshot` 时，标准重演器用信封 `seed`（须为有限数）调 `provider.reset({ seed })` 建起点；携带 `initialSnapshot` 时须由重演调用方提供 `restoreSnapshot` 恢复钩子。
- **通用重演器位置**：完整重演工具 `replayEnsoProtocolReplay` 在 `@mildwinter/playtest`（Node 评测工具包，见该包 README）；本包三个 helper 本身纯同步纯 TS、无 `node:*` 依赖，可在浏览器游戏运行时用于构造与校验载荷。

```ts
import { createHash } from 'node:crypto';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  validateEnsoProtocolReplayPayload,
  type EnsoFrame,
  type EnsoProvider,
} from '@mildwinter/enso';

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

const p = makeCounter();
const recorder = createEnsoReplayActionRecorder(p, { sourceId: 'player-1' });
recorder.act({ kind: 'add' });          // accepted
recorder.act({ kind: 'add' });          // accepted
recorder.act({ kind: 'not-exists' });   // rejected (unknown-kind), still recorded with reason
const actions = recorder.finalize();    // closes the recorder; further recorder.act throws

// Inject your checksum function (browser: pure-JS sha256 hex; Node: node:crypto sha256 hex).
// Must be 64-char lowercase hex, identical to the one replay uses.
const sha256Hex = (s: unknown): string =>
  createHash('sha256').update(stableStringify(s)).digest('hex');

const payload = createEnsoProtocolReplayPayload({
  actions,
  finalSnapshot: p.snapshot(),
  computeChecksum: sha256Hex,
});

const checked = validateEnsoProtocolReplayPayload(payload);
if (!checked.ok) throw new Error('payload invalid: ' + checked.detail);
console.log('records:', payload.actions.length, 'rejected:', payload.actions.filter((a) => a.kind === 'rejected').length, 'checksum len:', payload.checks.finalSnapshotChecksum.length);
```

### 4. 测试与扩展

- 本包定向测试：`pnpm exec vitest run packages/enso/tests`
- 想写自定义规则的 Provider：参考仓库 `templates/engine/custom-provider/` 模板；接入现成物理引擎则直接用各引擎包的 `/enso` 子路径。

---

## English

`@mildwinter/enso` is the engine-agnostic core of Mild Winter (`ENSO_VERSION = '1.0'`). Every playable game exposes exactly five methods on `EnsoProvider`:

- `describe()` — static `EnsoDescriptor` (`id`, `ensoVersion`, `timeModel` `'realtime' | 'turn-based'`, `actionKinds`, `summary`).
- `snapshot()` — JSON-serializable `EnsoSnapshot` (`frame`, `status`, semantic `state`).
- `actions()` — list of currently offered `EnsoAction` items.
- `act(action)` — executes one action, returning `{ ok: true }` or `{ ok: false, rejected }` with structured reject reasons.
- `reset(opts?)` — restarts with the current seed or a valid new `seed`; invalid seeds throw without mutating state.

**Exports**: `ENSO_VERSION`; `validateProvider`, `checkDescriptor`, `checkSnapshot`, `checkActions`, `checkSerializable`; `guardProvider` and `isGuardedProvider` (output guards that reject non-JSON values and non-finite numbers via `EnsoSnapshotRejectedError`, `EnsoActionsRejectedError`, `EnsoResultRejectedError`); `guardLifecycle` (disposable handle throwing `EnsoLifecycleError` on use-after-dispose, without adding a sixth method); `wrapEnsoReplay`, `unwrapEnsoReplay`, `validateEnsoReplay`, `EnsoReplayShapeError` and replay envelope types.

**Standard protocol replay payload (envelope `payload` on the protocol snapshot branch)**: `createEnsoProtocolReplayPayload` builds the four-key payload `{ initialSnapshot?, actions, decisionLog?, checks: { finalSnapshotChecksum, actionCount, finalFrame? } }` synchronously with an injected 64-char lowercase hex checksum (`computeChecksum`), keeping the package browser-safe. `validateEnsoProtocolReplayPayload` validates shape and whitelist keys, returning `{ ok: true, payload }` or `{ ok: false, reason: 'corrupt', detail }` (private/dialect payloads are rejected as `corrupt`, not `format-unsupported`). `createEnsoReplayActionRecorder(provider, { sourceId, autoFinalizeOnTerminal? })` records only real single `provider.act(action)` deliveries (accepted or rejected with its actual `reason`) at the pre-act snapshot `frame`; `finalize()` seals it so further `act` throws without touching the underlying provider (`autoFinalizeOnTerminal` defaults to `false`). For `clock.model: 'enso-logical'`, each record `frame` equals the pre-action snapshot `frame`; for `runtime-tick`, `checks.finalFrame` (stop-pump anchor) is required. Omitting `initialSnapshot` makes replay reset from envelope `seed`; carrying it requires a `restoreSnapshot` hook during replay. Full replay execution lives in `@mildwinter/playtest` (`replayEnsoProtocolReplay`). The verified block in section 3.1 runs with Node (`node:crypto` sha256 hex) and compiles under strict `tsc`.

**Example**: see the `mini-counter` block above — it compiles and runs with only `@mildwinter/enso` (verified output: `count` goes `0` → `1`, `frame` goes `0` → `1`). Run tests with `pnpm exec vitest run packages/enso/tests`.
