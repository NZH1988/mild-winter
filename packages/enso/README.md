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

**Example**: see the `mini-counter` block above — it compiles and runs with only `@mildwinter/enso` (verified output: `count` goes `0` → `1`, `frame` goes `0` → `1`). Run tests with `pnpm exec vitest run packages/enso/tests`.
