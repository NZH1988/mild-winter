# @mildwinter/enso · ENSO 协议层 / ENSO Protocol Layer

- **版本 / Version**：`0.2.0`（协议常量 `ENSO_VERSION = '1.0'`）
- **依赖 / Dependencies**：`@mildwinter/shared`（纯工具）；**不依赖任何游戏引擎、渲染器或浏览器 DOM**
- **入口 / Entry**：`@mildwinter/enso`（`./src/index.ts`）
- **定位 / Role**：定义游戏对 AI 的统一五方法接口 `EnsoProvider`，并提供静态校验、出口守卫、生命周期守卫、协议回放信封、标准载荷 helper、浏览器安全协议回放重演器与自写 realtime Provider 骨架工厂。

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
- **浏览器安全协议回放与录制器扩展**：`replayEnsoProtocolReplay(envelope, provider, options?)`、常量 `ENSO_PROTOCOL_REPLAY_DIAGNOSIS`，以及 `EnsoProtocolReplayOptions`／`EnsoProtocolReplayOutcome`／`EnsoProtocolReplayDivergence`／`EnsoProtocolReplayFailureReason`／`EnsoProtocolReplayFailureStage`；录制器选项 `EnsoReplayActionRecorderOptions`、`EnsoTerminalActPolicy`、`EnsoMalformedActionPolicy`、`EnsoRawActionDigest`，接口新增 `getRecords()`／`getWarnings()`。详见 §3.2。

- **自写 realtime Provider 骨架（可选工厂，非协议原语）**：`createRealtimeEnsoProvider(config)` 及类型 `RealtimeEnsoProvider`、`RealtimeEnsoProviderConfig`、`RealtimeEnsoProviderRunContext`、`RealtimeEnsoProviderSnapshotContent`、`RealtimeEnsoProviderValidationContext`；仅支持 `realtime`，不改 `EnsoProvider` 五方法，详见 §3.3。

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
- **起点与 `initialSnapshot`**：载荷省略 `initialSnapshot` 时，标准重演器用信封 `seed`（须为有限数）调 `provider.reset({ seed })` 建起点；携带 `initialSnapshot` 时必须按所用重演器的起点策略校验。本包浏览器安全重演器默认 `initialSnapshotPolicy: 'restore'`：与 reset(seed) 基准相同可直接采用，不同则须提供 `restoreSnapshot` 且恢复后深等；`seed-baseline` 严格拒绝任何与 reset 基准不等的起点。`@mildwinter/playtest` 的 Node 重演器保留其必须提供 `restoreSnapshot` 的原口径。
- **重演器位置**：完整重演工具现有两处——本包的浏览器安全 `replayEnsoProtocolReplay`（游戏运行时/同构工具推荐）与 `@mildwinter/playtest` 的 Node 评测工具包同名实现（保留原默认行为，见该包 README）；本包三个载荷 helper 本身纯同步纯 TS、无 `node:*` 依赖。

```ts
import { stableStringify } from '@mildwinter/shared/canonicalize';
import { sha256Hex as sharedSha256Hex } from '@mildwinter/shared/sha256';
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

// Browser-safe checksum: the pure-TS shared SHA-256 (64-char lowercase hex).
// It must match the checksum used by replay.
const sha256Hex = (s: unknown): string => sharedSha256Hex(stableStringify(s));

const payload = createEnsoProtocolReplayPayload({
  actions,
  finalSnapshot: p.snapshot(),
  computeChecksum: sha256Hex,
});

const checked = validateEnsoProtocolReplayPayload(payload);
if (!checked.ok) throw new Error('payload invalid: ' + checked.detail);
console.log('records:', payload.actions.length, 'rejected:', payload.actions.filter((a) => a.kind === 'rejected').length, 'checksum len:', payload.checks.finalSnapshotChecksum.length);
```

### 3.2 浏览器安全协议回放重演器与录制器

`@mildwinter/enso` 公开导出 `replayEnsoProtocolReplay(envelope, provider, options?)` 与常量 `ENSO_PROTOCOL_REPLAY_DIAGNOSIS`（值：`无法复现／首分歧（生产者运行时版本未记录）`）。默认终局校验复用 `@mildwinter/shared/sha256` 的纯 TS `sha256Hex`，也可注入 `computeChecksum`；重演器不引入 `node:*`、不新增核心依赖。`options` 含 `advanceTicks`、`restoreSnapshot`、`allowedPrngAlgorithmVersions`、`maxTicks`（默认 `1_000_000`）与 `initialSnapshotPolicy`（默认 `restore`，可选 `seed-baseline`）。

重演器不替 Provider 预判相位：逐条真实调用 `provider.act()` 并核对返回值；未开局菜单应投影为 `status.phase='playing'`＋`state.phase='menu'`，`start`／`next` 等边界动作只由 Provider 真实受理进入动作流。`runtime-tick` 会先按记录帧推进（帧号不可回溯、`won`/`lost` 终局冻结、`maxTicks` 上限），再核对动作；最后按 `checks.finalFrame` 补泵。起点先与 `reset(seed)` 基准比对：`restore` 模式接受与基准相同或经 `restoreSnapshot` 恢复且一致的 `initialSnapshot`；`seed-baseline` 模式拒绝任何与 reset 基准不等的起点。

成功返回 `{ ok: true, finalSnapshot, finalChecksum, warnings }`；失败返回既有 7 个协议 reason 之一，并附 `diagnosis` 与结构化 `divergence`（失败阶段、动作索引、帧、期望/实际 accepted 或 rejected 及原因、checksum 差异）。失败统一属于「无法复现／首分歧」，不得称为「跨版本不兼容」。录制器 `createEnsoReplayActionRecorder` 新增 `getRecords()`（实时只读快照、不 finalize）、`getWarnings()`、可选 `terminalActPolicy`（默认 `'throw'` 保持原语义；`'passthrough'` 仅在终局自动封闭后透传 `not-playing` 且不入史）、`malformedPolicy: 'omit-shape-invalid'`（显式省略形状非法的原始动作、返回 `invalid-params`、写警告并可经 `onRawActionDigest` 取原始入参摘要；不传时保持原转发行为）。

```ts
import {
  createEnsoReplayActionRecorder,
  replayEnsoProtocolReplay,
  type EnsoProvider,
} from '@mildwinter/enso';

export async function replayDemo(
  provider: EnsoProvider,
  envelope: unknown,
  advanceTicks: (count: number) => void,
): Promise<string> {
  const recorder = createEnsoReplayActionRecorder(provider, { sourceId: 'demo' });
  const live = recorder.getRecords(); // 中途只读快照，不 finalize
  const outcome = await replayEnsoProtocolReplay(envelope, provider, { advanceTicks });
  return outcome.ok
    ? `OK live=${live.length} checksum=${outcome.finalChecksum}`
    : `FAIL ${outcome.reason} @ ${outcome.divergence.stage} (${outcome.diagnosis})`;
}
```

### 3.3 自写 realtime Provider 骨架（`createRealtimeEnsoProvider`）

`@mildwinter/enso` 包根公开导出 `createRealtimeEnsoProvider(config)` 及类型 `RealtimeEnsoProvider`、`RealtimeEnsoProviderConfig`（与运行上下文／快照片段／校验上下文类型）。它返回**单一对象**：标准五方法 `describe`／`snapshot`／`actions`／`act`／`reset`，以及仅存在于返回类型上的非协议辅助方法 `stepFrame(count?)`／`restoreSnapshot(snapshot)`，并在配置成对提供 `saveExtra`／`loadExtra` 时挂载这两个可选方法。工厂固定 `ensoVersion` 为 `ENSO_VERSION`、`timeModel` 为 `'realtime'`；`EnsoProvider` 五方法未改、不加第六方法、不新增包依赖或 `exports` 子路径。

配置只写游戏自己的规则：`id`／`summary`／`actionKinds`（非空去重）、`deterministic?`、固定步 `dt?`（默认 `1/60`），以及 `initialState(seed, engine?)`、可选 `createEngine(seed)`（每次构造与 reset 新建实例）、`applyGameConfig?`、`snapshotOf(state, ctx)`→`{ status, state }`、`actions(state, ctx)`、`restoreState(snapshotState, ctx)`、`validateSnapshotState?`、`onBoundary(state, intents, ctx)`、`mergeIntents?`、`validateParams?`、`checkPrecondition?`、`extraActionKeys?`、`acceptPressedFalse?`、`filterUnavailable?`、`allowRateLimited?`、`saveExtra?`／`loadExtra?`／`validateExtra?`。`describe().summary` 自动追加本配置实际生效的即时拒绝码与判定顺序、`params.pressed` 口径、非 `playing` 拒绝与 `actions()=[]`、realtime 固定步语义。

**`act()` 的固定五层全序**（始终先于任何写入）：`unknown-kind` → `invalid-params` → `not-playing` → `not-available`（仅 `filterUnavailable:true` 时生效）→ `precondition`。`rate-limited` 默认不发射，只有在 `allowRateLimited:true` 且前置钩子显式返回时才出现并在 `summary` 声明（`rate-limited` 为 `precondition` 钩子内部分支，不另设第六层）；若前置钩子返回未声明的 `rate-limited`（未开启 `allowRateLimited`）或其他非法返回值，骨架抛 `TypeError`，不静默降级。**成功只表示意图已入队**（`ok:true`），不表示效果已发生；任一拒绝不改状态、队列或 `frame`。`params.pressed` 缺省视为 `true`；`params.pressed=false` 默认在 `invalid-params` 拒绝，只有 `acceptPressedFalse:true` 才受理并交给业务；`pressed` 非布尔一律 `invalid-params`。

**realtime 语义与快照**：`snapshot()` 返回 `{ frame, status, state }` 整对象深冻结；`state` 是 `snapshotOf().state` 加上始终存在的保留键 `pendingIntents`（按到达序的规范化待消费意图数组，空队列为 `[]`；游戏快照不得自带该键）。每个成功固定步 `frame` 精确加一。`stepFrame(count)` 默认 `1`，`count` 须为非负安全整数（`0` 不推边界、不消费队列，直接返回当前快照；非法值抛 `RangeError` 且状态零变化）；每个固定步把当前边界全部未消费意图（只读副本；可用 `mergeIntents` 预合并，缺省恒等原序）交 `onBoundary` 一次结算，成功才一次性提交新状态、`frame+1` 并清空已消费队列；回调抛错该步回滚，`count>1` 时之前已提交步保留。终局步照常结算，之后 `act` 返回 `not-playing` 且不入队；骨架不另建私有动作史，动作流录制／重演继续用既有回放工具。

**reset 与存读**：`reset()` 无参回到当前种子；`reset({ seed })` 的合法种子是**非负安全整数（含 `0`）**，非法（非 number、非有限、负数、小数、超安全整数）在修改任何状态前抛带 `code:'invalid-seed'` 的 `Error`，调用前后完全不变。重置清空队列、新建引擎实例（若提供 `createEngine`）、重新 `initialState` 并重放 `applyGameConfig`，`frame=0`，当前种子更新；暂停／终局可 reset；构造失败旧局保持。`restoreSnapshot(snapshot)` 是**真值恢复入口**：先做结构、队列、游戏 `validateSnapshotState`、`restoreState` 与“恢复后快照逐字节一致”预校验，任一步失败抛带 `code:'invalid-snapshot'` 的 `Error` 且零变化；成功后恢复游戏事实与未消费队列，**当前 seed 保持不变**（要让 seed 随存档恢复，请把 seed 放进 `snapshotOf().state` 并在 `restoreState` 中重建）。`saveExtra`／`loadExtra` 只承载不进协议快照、不影响行为或终局的**表现类附加数据**；二者须成对提供；`loadExtra` 先经纯 JSON 与 `validateExtra` 预校验，失败、钩子抛错或协议快照被改变都抛带 `code:'invalid-extra'` 的 `Error` 且不提交。凡影响后续行为、随机数、终局或 checksum 的状态（含规则 flags、引擎真值、未消费意图队列）必须进入 `snapshot()`。

**组合与宿主泵**：`guardProvider` 幂等包裹后，`snapshot`／`actions`／`act` 三个协议出口受守卫校验（`describe`／`reset` 不经该出口校验），非协议辅助方法经代理仍指向同一状态；`createEnsoHostPump` 内部用 `guardLifecycle` 包住传入 Provider，`dispose()` 后协议五方法抛 `EnsoLifecycleError`。要自己持有寿命句柄可 `const handle = guardLifecycle(guardProvider(provider))`，协议方法调 `handle.provider.*`，非协议辅助方法调基础对象；句柄 `dispose()` 只封协议五方法。**官方宿主泵推荐接线**：`createEnsoHostPump({ provider: guardProvider(p), onStep: () => p.stepFrame(1) })`——泵负责节拍，`onStep` 每个固定步只调一次 `stepFrame(1)`，不得在 `onStep` 内外重复推进（不要再叠加第二个泵或手调第二次）；纯手动驱动时直接调 `stepFrame(n)`，不再起泵。与官方宿主泵的完整组合接线及存读／回放闭环示例见 `@mildwinter/runtime` README §6。测试／示例见下（同一段代码已通过 strict `tsc` 并实际运行）：

```ts
import {
  createRealtimeEnsoProvider,
  guardLifecycle,
  guardProvider,
  validateProvider,
  type EnsoResult,
  type EnsoStatus,
  type RealtimeEnsoProviderConfig,
} from '@mildwinter/enso';
import { createEnsoHostPump } from '@mildwinter/runtime';

interface DemoState {
  readonly score: number;
  readonly target: number;
  readonly phase: 'playing' | 'won';
  /** 表现类附加数据：不进入协议快照，只走 saveExtra / loadExtra。 */
  readonly displayTag: string;
}

const config: RealtimeEnsoProviderConfig<DemoState> = {
  id: 'readme-tap',
  summary: 'Tap adds one point; reaching the target wins.',
  actionKinds: ['tap'],
  initialState: () => ({ score: 0, target: 2, phase: 'playing', displayTag: 'initial' }),
  snapshotOf: (state): { status: EnsoStatus; state: Record<string, unknown> } => ({
    status: state.phase === 'won' ? { phase: 'won', reason: 'target reached' } : { phase: 'playing' },
    state: { score: state.score, target: state.target, phase: state.phase },
  }),
  actions: (state) => (state.phase === 'playing' ? [{ kind: 'tap', label: 'Tap (+1)' }] : []),
  restoreState: (snapshotState) => {
    const score = snapshotState['score'];
    const target = snapshotState['target'];
    const phase = snapshotState['phase'];
    if (
      typeof score !== 'number'
      || typeof target !== 'number'
      || (phase !== 'playing' && phase !== 'won')
    ) {
      throw new Error('bad snapshot state');
    }
    return { score, target, phase, displayTag: 'restored' };
  },
  onBoundary: (state, intents) => {
    let score = state.score;
    for (const intent of intents) {
      if (intent.kind === 'tap') score += 1;
    }
    const phase: 'playing' | 'won' = score >= state.target ? 'won' : 'playing';
    return { ...state, score, phase };
  },
  saveExtra: (state) => ({ tag: state.displayTag }),
  loadExtra: (state, extra) => {
    const record = extra as { tag?: unknown };
    return typeof record.tag === 'string' ? { ...state, displayTag: record.tag } : state;
  },
  validateExtra: (extra) => {
    if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) return false;
    return typeof (extra as { tag?: unknown }).tag === 'string';
  },
};

const base = createRealtimeEnsoProvider(config);
const guarded = guardProvider(base, 'readme-example');
console.log('validateProvider:', validateProvider(guarded).ok);

// 1) act 只入队，效果在固定步边界消费
const queuedResult: EnsoResult = guarded.act({ kind: 'tap' });
const queued = base.snapshot();
console.log(
  'queued:',
  queuedResult.ok,
  queued.frame,
  queued.status.phase,
  queued.state['score'],
  JSON.stringify(queued.state['pendingIntents']),
);

// 2) 标准宿主泵接法：pump 负责节拍，onStep 每个固定步只调一次 stepFrame(1)
const pump = createEnsoHostPump({
  provider: guarded,
  onStep: () => {
    base.stepFrame(1);
  },
});
pump.stepOnce();
const afterPump = base.snapshot();
console.log(
  'after pump:',
  afterPump.frame,
  afterPump.state['score'],
  JSON.stringify(afterPump.state['pendingIntents']),
);
pump.dispose();

// 3) 手动驾驶与寿命组合：协议方法走 guardLifecycle 句柄，非协议辅助方法调基础对象
const handle = guardLifecycle(guarded, 'readme-example');
handle.provider.act({ kind: 'tap' });
const saved = base.snapshot();
base.stepFrame(1);
const won = base.snapshot();
console.log('won:', won.frame, won.status.phase, won.state['score']);

// 4) 读档真值恢复走 restoreSnapshot；未消费意图随快照一起恢复
base.restoreSnapshot(saved);
base.stepFrame(1);
const replayed = base.snapshot();
console.log(
  'restored replay:',
  replayed.frame,
  JSON.stringify(replayed.status),
  replayed.state['score'],
);

// 5) extra 仅表现类附加数据，不改变协议快照
const snapshotBeforeExtra = JSON.stringify(base.snapshot());
base.loadExtra?.({ tag: 'display-only' });
console.log(
  'extra tag:',
  JSON.stringify(base.saveExtra?.()),
  'snapshot unchanged:',
  JSON.stringify(base.snapshot()) === snapshotBeforeExtra,
);

// 6) 最外层句柄 dispose 后协议五方法抛 provider-disposed，非协议辅助方法保持可用
handle.dispose();
let disposed = false;
try {
  handle.provider.describe();
} catch (error) {
  disposed = typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'provider-disposed';
}
console.log('disposed:', disposed, 'aux still usable:', base.snapshot().frame === replayed.frame);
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

**Exports**: `ENSO_VERSION`; `validateProvider`, `checkDescriptor`, `checkSnapshot`, `checkActions`, `checkSerializable`; `guardProvider` and `isGuardedProvider` (output guards that reject non-JSON values and non-finite numbers via `EnsoSnapshotRejectedError`, `EnsoActionsRejectedError`, `EnsoResultRejectedError`); `guardLifecycle` (disposable handle throwing `EnsoLifecycleError` on use-after-dispose, without adding a sixth method); `wrapEnsoReplay`, `unwrapEnsoReplay`, `validateEnsoReplay`, `EnsoReplayShapeError` and replay envelope types; `replayEnsoProtocolReplay`, `ENSO_PROTOCOL_REPLAY_DIAGNOSIS` and the browser-safe replay option/outcome/divergence types; recorder extension types `EnsoReplayActionRecorderOptions`, `EnsoTerminalActPolicy`, `EnsoMalformedActionPolicy`, `EnsoRawActionDigest`.

**Realtime Provider skeleton (opt-in)**: `createRealtimeEnsoProvider(config)` and the `RealtimeEnsoProvider`, `RealtimeEnsoProviderConfig`, `RealtimeEnsoProviderRunContext`, `RealtimeEnsoProviderSnapshotContent`, `RealtimeEnsoProviderValidationContext` types are exported from the package root. It is realtime-only and does not change `EnsoProvider`; see the composable realtime Provider skeleton section below.

**Standard protocol replay payload (envelope `payload` on the protocol snapshot branch)**: `createEnsoProtocolReplayPayload` builds the four-key payload `{ initialSnapshot?, actions, decisionLog?, checks: { finalSnapshotChecksum, actionCount, finalFrame? } }` synchronously with an injected 64-char lowercase hex checksum (`computeChecksum`), keeping the package browser-safe. `validateEnsoProtocolReplayPayload` validates shape and whitelist keys, returning `{ ok: true, payload }` or `{ ok: false, reason: 'corrupt', detail }` (private/dialect payloads are rejected as `corrupt`, not `format-unsupported`). `createEnsoReplayActionRecorder(provider, options?)` records only real single `provider.act(action)` deliveries (accepted or rejected with its actual `reason`) at the pre-act snapshot `frame`; `finalize()` seals it so further `act` throws without touching the underlying provider (`autoFinalizeOnTerminal` defaults to `false`). `getRecords()` returns a frozen live copy without finalizing; `getWarnings()` returns strategy warnings. For `clock.model: 'enso-logical'`, each record `frame` equals the pre-action snapshot `frame`; for `runtime-tick`, `checks.finalFrame` (stop-pump anchor) is required. Omitting `initialSnapshot` makes replay reset from envelope `seed`; carrying one is checked against the `reset(seed)` baseline in `restore` mode (equality accepted; otherwise `restoreSnapshot` is required and the restored snapshot must deep-equal it) or strictly rejected unless equal in `seed-baseline` mode. `@mildwinter/playtest` retains its Node-default executor. The verified block in section 3.1 uses the browser-safe `@mildwinter/shared/sha256` checksum and compiles under strict `tsc`.

**Browser-safe protocol replay and recording enhancements**: `@mildwinter/enso` publicly exports `replayEnsoProtocolReplay(envelope, provider, options?)` and `ENSO_PROTOCOL_REPLAY_DIAGNOSIS` (`无法复现／首分歧（生产者运行时版本未记录）`). The default checksum reuses the pure-TypeScript `sha256Hex` from `@mildwinter/shared/sha256`, while callers may inject `computeChecksum`; the replayer pulls in no `node:*` module and adds no core dependency. `options` are `advanceTicks`, `restoreSnapshot`, `allowedPrngAlgorithmVersions`, `maxTicks` (default `1_000_000`), and `initialSnapshotPolicy` (default `restore`, or `seed-baseline`).

The replayer never pre-judges Provider phase: it calls `provider.act()` for every record and checks the real result. A menu before play must project as `status.phase='playing'` plus `state.phase='menu'`; boundary actions such as `start`/`next` enter the action stream only when the Provider actually accepts them. For `runtime-tick`, it advances to each recorded frame first (non-backtracking frames, terminal freeze on `won`/`lost`, `maxTicks` cap) and then checks the action; after the last action it pumps to `checks.finalFrame`. The start is compared with the `reset(seed)` baseline: in default `restore` mode an `initialSnapshot` must match that baseline or be restored by `restoreSnapshot` and verified equal; `seed-baseline` rejects any start that differs from the reset baseline.

Success returns `{ ok: true, finalSnapshot, finalChecksum, warnings }`. Failure returns one of the seven existing protocol reasons plus `diagnosis` and a structured `divergence` (stage, action index, frame, expected/actual accepted or rejected kind/reason, checksum values). Failures are reported as “无法复现／首分歧”, never as cross-version incompatibility. `createEnsoReplayActionRecorder` now offers `getRecords()` (a live read-only snapshot without finalizing), `getWarnings()`, optional `terminalActPolicy` (default `'throw'` keeps the original semantics; `'passthrough'` forwards `not-playing` only after terminal auto-finalization and does not record it), and `malformedPolicy: 'omit-shape-invalid'` (explicitly omits shape-invalid raw actions, returns `invalid-params`, records a warning, and can deliver a raw-input digest via `onRawActionDigest`; omitting the option preserves the original forwarding behavior).

### Composable realtime Provider skeleton (`createRealtimeEnsoProvider`)

The package root of `@mildwinter/enso` publicly exports `createRealtimeEnsoProvider(config)` together with the types `RealtimeEnsoProvider`, `RealtimeEnsoProviderConfig` (and the run-context, snapshot-content, and validation-context types). It returns a **single object** carrying the standard five methods `describe`, `snapshot`, `actions`, `act`, and `reset`, plus non-protocol helpers declared only on the returned type: `stepFrame(count?)` and `restoreSnapshot(snapshot)`, with optional `saveExtra` and `loadExtra` attached when the config supplies both hooks. The factory fixes `ensoVersion` to `ENSO_VERSION` and `timeModel` to `'realtime'`; it does not change the five `EnsoProvider` methods, add a sixth method, add package dependencies, or add `exports` subpaths.

The config only describes the game's own rules: `id`, `summary`, `actionKinds` (non-empty and unique), optional `deterministic`, optional fixed-step `dt` (default `1/60`), and callbacks `initialState(seed, engine?)`, optional `createEngine(seed)` (a fresh instance on construction and every reset), optional `applyGameConfig`, `snapshotOf(state, ctx)` returning `{ status, state }`, `actions(state, ctx)`, `restoreState(snapshotState, ctx)`, optional `validateSnapshotState`, `onBoundary(state, intents, ctx)`, optional `mergeIntents`, optional `validateParams`, optional `checkPrecondition`, optional `extraActionKeys`, and the switches `acceptPressedFalse`, `filterUnavailable`, `allowRateLimited`, plus optional paired `saveExtra` / `loadExtra` / `validateExtra`. `describe().summary` automatically appends the immediately effective reject codes and their fixed order, the `params.pressed` rule, the non-`playing` rejection and empty `actions()` rule, and the realtime fixed-step `frame` semantics.

**The fixed five-layer order of `act()`** (always checked before any write) is `unknown-kind` → `invalid-params` → `not-playing` → `not-available` (only when `filterUnavailable: true`) → `precondition`. `rate-limited` is never emitted by default; it is available only when `allowRateLimited: true` and the precondition hook explicitly returns it, and it is then declared in `summary`. It is a branch inside the `precondition` hook, not a sixth layer. If the precondition hook returns an undeclared `rate-limited` (with `allowRateLimited` disabled) or any other invalid value, the skeleton throws `TypeError` rather than silently degrading. **A successful `ok: true` means the intent was queued only**, not that its effect has happened; any rejection leaves state, queue, and `frame` untouched. `params.pressed` defaults to `true`; `params.pressed=false` is rejected as `invalid-params` unless `acceptPressedFalse: true`, and a non-boolean `pressed` is always `invalid-params`.

**Realtime semantics and snapshots**: `snapshot()` returns a deeply frozen `{ frame, status, state }`; `state` is `snapshotOf().state` plus the always-present reserved key `pendingIntents`, the ordered normalized queue of unconsumed intents (`[]` when empty; a game's own snapshot state must not contain that key). Every successful fixed step increases `frame` by exactly one. `stepFrame(count)` defaults to `1`; `count` must be a non-negative safe integer (`0` advances no boundary, consumes nothing, and returns the current snapshot; an invalid value throws `RangeError` with zero state change). Each fixed step hands all intents queued at the current boundary (a read-only copy, optionally pre-merged by `mergeIntents`, which is identity order by default) to one `onBoundary` call. Only on success does it commit the new state, `frame + 1`, and an emptied queue; if the callback throws, that step rolls back while earlier committed steps of `count > 1` remain. A terminal step is settled normally and recorded; subsequent `act` calls return `not-playing` and enqueue nothing. The skeleton keeps no private action history; recording and replay reuse the existing replay tools.

**Reset and storage**: `reset()` with no argument restarts the current seed. For `reset({ seed })`, a valid seed is a **non-negative safe integer, including `0`**; an invalid seed (non-number, non-finite, negative, fractional, or beyond the safe range) throws an `Error` with `code: 'invalid-seed'` before any state change, leaving the previous state untouched. Reset clears the queue, creates a new engine instance when `createEngine` is configured, calls `initialState`, replays `applyGameConfig`, sets `frame = 0`, and updates the current seed; it works from paused and terminal states, and a failed construction leaves the old round intact. `restoreSnapshot(snapshot)` is the **truth-restoration entry point**: it pre-validates structure, queue, the game's `validateSnapshotState`, `restoreState`, and byte-for-byte equality of the rebuilt snapshot; any failure throws an `Error` with `code: 'invalid-snapshot'` and changes nothing. On success it restores game facts and the unconsumed queue, while the **current seed stays unchanged** (to restore a seed from a save, put it in `snapshotOf().state` and rebuild it in `restoreState`). `saveExtra` / `loadExtra` carry only **presentation-side host data** that does not enter the protocol snapshot and does not affect behavior or termination; both hooks must be supplied together. `loadExtra` first checks pure JSON and `validateExtra`; invalid data, a throwing hook, or any change to the protocol snapshot throws an `Error` with `code: 'invalid-extra'` and commits nothing. Anything that affects future behavior, random draws, termination, or the checksum (rule flags, engine truth, unconsumed intents) must be in `snapshot()`.

**Composition and the host pump**: `guardProvider` is idempotent and guards the `snapshot`, `actions` and `act` protocol exits (`describe` and `reset` are not checked at that egress) while forwarding non-protocol helpers to the same state; `createEnsoHostPump` internally wraps the supplied Provider with `guardLifecycle`, after whose `dispose()` the five protocol methods throw `EnsoLifecycleError`. To own the lifecycle handle yourself, use `const handle = guardLifecycle(guardProvider(provider))`, call protocol methods on `handle.provider`, and call non-protocol helpers on the base object; disposing the handle seals only the protocol methods. **Recommended host-pump wiring**: `createEnsoHostPump({ provider: guardProvider(p), onStep: () => p.stepFrame(1) })` — the pump owns the cadence, and `onStep` calls `stepFrame(1)` exactly once per fixed step. Do not advance a second time inside or outside `onStep` and do not stack a second pump; in manual tests drive `stepFrame(n)` directly and do not start a pump. See the `@mildwinter/runtime` README §6 for the full host-pump composition and save/load/replay walkthrough. The same example code above passed strict `tsc` and ran successfully.

**Example**: see the `mini-counter` block above — it compiles and runs with only `@mildwinter/enso` (verified output: `count` goes `0` → `1`, `frame` goes `0` → `1`). Run tests with `pnpm exec vitest run packages/enso/tests`.
