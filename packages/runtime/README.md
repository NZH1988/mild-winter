# @mildwinter/runtime · 固定步运行时与宿主工具 / Fixed-Step Runtime & Host Utilities

- **版本 / Version**：`0.2.0`
- **依赖 / Dependencies**：`@mildwinter/enso`
- **入口 / Entry**：`@mildwinter/runtime`（`./src/index.ts`）
- **定位 / Role**：为 `realtime` 游戏与宿主程序提供固定步推进循环、逻辑时钟、AI/脚本输入源、运行时快照、官方宿主泵、动作游标、HTTP 桥、条件推进、期望帧观测守卫与渲染节流。所有工具都在五方法之外组合，不改协议边界。

## 中文说明

### 1. 核心循环与输入

- `RunLoop`（`stepOnce` / `advance` / `bindHooks`）：固定步循环，`TickHooks` 提供 `consumeIntents`、`step(dt)`、`flushFrameEnd`、`publishSnapshot`、`sampleInput(frame)` 相位钩子；构造参数 `new RunLoop(hooks, config?)` 支持 `tickRate`、`maxCatchUpTicks`、`overflow` 策略（`OverflowPolicy`），溢出或生命周期异常抛 `RunLoopError`。常量 `DEFAULT_RUNLOOP_CONFIG`、`NEAR_TICK_RATIO_EPSILON`。
- `GameClock`：只读逻辑时钟（帧号与时间推进）。
- 输入源：`QueueInputSource` / `ScriptedInputSource`（实现 `InputSource` / `AiInputSource` 接口）、`AiDriver`（按 `SamplingPolicy` 驱动策略采样输入）、`resolveSamplingPolicy` / `shouldSample` 与 `DEFAULT_SAMPLING_POLICY`。

### 2. 运行时快照与官方宿主泵

- 运行时快照：`captureRuntimeSnapshot`、`checkRuntimeSnapshot`、`assertRestorable` 与 `SnapshotError`（携带 pending intent 等运行时状态的快照检查与恢复断言，类型 `RuntimeSnapshot`）。
- 官方宿主泵 `createEnsoHostPump(options)`：把 `EnsoProvider` 与 `RunLoop` / 输入源按固定相位顺序绑定成官方泵，提供 `advance(realDt)`、`stepOnce()`、`advanceTick(count)`、`reset(opts?)`、`dispose()`；采样记录 `samples`、动作记录 `records` 可供外部评测或回放消费。句柄自身满足 `{ provider, advanceTick }` 结构，可交给评测夹具的实时泵接口。错误抛 `EnsoHostPumpError`。
- 可选宿主控制类型（type-only）：`EnsoHostControl`、`EnsoHostControlCapable` 等（不进入五方法协议）。

- 与自写 realtime 骨架组合：`createEnsoHostPump({ provider: guardProvider(p), onStep: () => p.stepFrame(1) })`——泵负责节拍，`onStep` 每个固定步只调一次 `stepFrame(1)`（不双泵）；完整接线、存读续跑与回放闭环示例见 §6。

### 3. 宿主辅助工具

- 动作游标 `createActionCursor`（`ActionCursorError`）：对动作日志做带 checkpoint 校验的游标推进与恢复，适合按动作记录重放或外部控制。
- ENSO HTTP 桥 `createEnsoHttpBridge(options)`：把 Provider 暴露为本地 HTTP 接口，供独立进程的 AI 客户端拉取快照/动作并推送指令（类型 `EnsoHttpBridge`、`EnsoHttpBridgeOptions`、`BridgeStatus` 等）。真实命令提交入口 `enqueueAct(actions, options?)` / `enqueueReset(seed?, options?)` 支持可选业务幂等键 `opId`，并新增 `queryOp(opId)` 返回真实状态；不传 `opId` 时行为与结果形态不变。详见下条。
- HTTP 桥业务幂等键 `opId` 与真实状态查询：`opId` 必须为非空（`trim()` 后非空）字符串且长度 ≤128，否则返回 `invalid-op-id` 且不登记。带 `opId` 的调用在结果中回显 `opId`；首次处理不带 `duplicate` 键，同 `opId` 同命令类型与同稳定键序载荷的重复提交不再入队、不生成新 `batchId`——命中待确认命令返回原 `cmdId` / `batchId` 与 `duplicate:true`，命中已终结命令返回缓存终态结果与 `duplicate:true`；同键异载荷返回 `op-id-conflict`。`queryOp(opId)` 不抛异常，返回 `OpQueryResult`，`status` 为五值之一：`pending`（已实际入队但未获终态确认；若原等待曾 `ack-timeout`，命令仍留在队列等晚到 ack，并带 `timedOut:true`）、`applied`（真实 `ok:true` ack，`result` 为浅拷贝的终态结果）、`rejected`（真实失败 ack，或被清队/页面更换/模式切换/`dispose` 明确作废并带原因）、`not-found`（从未实际入队，或已被淘汰出墓碑表）、`unknown-expired`（命中墓碑表，结果未知）。状态迁移 `pending → applied | rejected` 单向一次、终态永不翻转；`maxTrackedOps` 默认 `1024` 且须为正整数（否则创建桥抛 `RangeError`）；表满时只按 FIFO 淘汰最老的已终结项进入同样受 `maxTrackedOps` 上限约束的墓碑表，`pending` 永不因容量淘汰；满员且全 `pending` 时新 `opId` 返回 `op-id-capacity` 且不入队；墓碑期提交 `opId` 返回 `op-id-expired` 拒绝入队并保留墓碑。**`ack-timeout` 只是桥停止等待，永远不证明动作未执行；超时后应先 `queryOp` 核对状态，禁止盲目重发。** 调用约定：`opId` 必须采用 `<客户端会话唯一ID>:<单调递增序号>` 格式，跨会话或跨桥实例重启绝不复用同一 `opId`；墓碑表受内存上限约束，被淘汰的超老键 `queryOp` 会返回 `not-found`，`unknown-expired` 必须先读取世界真值对账。
- 条件推进 `stepUntil(pump, { predicate, maxTicks })`：在宿主泵（`EnsoHostPump` 可直接传入）外层按协议快照条件推进到成立或达到步数上限，返回 `{ reason, ticksAdvanced, snapshot }`；`reason` 只有 `'condition'` 与 `'max-ticks'` 两值。每轮**先**取当前 `pump.provider.snapshot()` 再求 `predicate`：成立立即返回（初始满足即 `ticksAdvanced = 0`）；未成立且未达到上限才 `stepOnce()` 一次再复查；第 N tick 满足且 `N === maxTicks` 仍返回 `'condition'` 与 `ticksAdvanced = N`；`maxTicks = 0` 且初始不满足直接返回 `'max-ticks'` 与 0 步。`maxTicks` 必须是 ≥0 的安全整数（负数、小数、`NaN`、`Infinity` 一律动泵前抛 `RangeError`，一次泵都不推）；`predicate` 非函数在动泵前抛 `TypeError`；`predicate` 自身抛出的异常原样上抛、不被吞。它**只替代**帧数上限守卫与每步重查条件两处样板：**不替代** `act` 的业务拒绝码记账，**不替代**「`act` 之后必须显式推进泵」的配对语义，**不要求**快照带 `checksum`，也不内建第二套采样器或决策状态机——需要按节拍决策时，由调用方在 `predicate` 内按 `snapshot.frame` 自行组合（泵已有 `samplingPolicy.sampleEveryNthTick`）。
- 期望帧观测守卫 `checkExpectedFrame({ expectedFrame, getCurrentFrame, maxLagTicks? })`：**纯判定、零副作用**的外层守卫，唯一时间基准是协议逻辑帧 `snapshot.frame`（经注入的 `getCurrentFrame` 读取，典型为 `() => provider.snapshot().frame`；不读引擎内部业务 tick 或墙钟）。通过返回 `{ ok:true, expectedFrame, currentFrame, lagTicks }`；拒绝返回 `{ ok:false, reason:'stale-observation', expectedFrame, currentFrame, lagTicks, maxLagTicks }`。`lagTicks = currentFrame - expectedFrame`，通过当且仅当 `lagTicks >= 0 && (maxLagTicks === Infinity || lagTicks <= maxLagTicks)`；`maxLagTicks` 默认 `0`，合法值为非负安全整数或 `Infinity`；负 lag（基准帧晚于当前帧，说明时间倒流或拿错世界实例）同样拒绝。`expectedFrame` 必须是非负安全整数；参数非法时在调用 `getCurrentFrame` 之前抛 `ExpectedFrameGuardError`（继承 `RangeError`），参数错误不包装成 `ok:false`；回调自身抛错原样透传。`getCurrentFrame` 必须返回安全整数（非有限数或非安全整数抛参数错误；负整数读数产生负 lag，按 `stale-observation` 拒绝）。守卫内部绝不调用 `act`、`submit`、`stepOnce` 或任何写入方法；**先守卫、通过后才写入**。**适用边界**：本守卫只防「慢推理期间世界被外部推进导致的旧观测错位」，**不能**解释或掩盖单进程地图生成等逻辑错误——若单进程内未外部推进也出现世界错乱，应排查逻辑本身，不要靠调大 `maxLagTicks` 掩盖。
- 渲染节流 `createRenderThrottle(options)`：让渲染帧率与固定逻辑步频解耦（`RenderThrottle`）。

### 4. 宿主控制面工具示例

**条件推进到条件成立或上限**（示例中的 `state` 字段形状仅作示意，实际字段以具体 Provider 的 `state` 为准）：

```ts
import { stepUntil } from '@mildwinter/runtime';
import type { EnsoFrame, EnsoSnapshot } from '@mildwinter/enso';
import type { TickContext } from '@mildwinter/runtime';

let frame = 0;
let phase: string = 'loading';

// 任何满足 { provider: { snapshot }, stepOnce } 最小结构的宿主泵都可直接传入；
// EnsoHostPump 天然满足该结构。此处用最小伪泵演示。
const pump = {
  provider: {
    snapshot: (): EnsoSnapshot => ({
      frame: frame as EnsoFrame,
      status: { phase: 'playing' },
      state: { phase },
    }),
  },
  stepOnce: (): TickContext => {
    frame += 1;
    if (frame === 42) phase = 'ready';
    return { frame, dt: 1 / 60, elapsed: frame / 60 };
  },
};

const result = stepUntil(pump, {
  // 示例 state 形状仅作示意，实际字段以具体 Provider 的 state 为准
  predicate: (snapshot) => snapshot.state['phase'] === 'ready',
  maxTicks: 300,
});
console.log(result.reason, result.ticksAdvanced); // condition 42
```

**写入前的期望帧观测守卫**（纯判定，不调用 `act` / `submit` / `stepOnce`）：

```ts
import { checkExpectedFrame } from '@mildwinter/runtime';

let currentFrame = 10; // 典型来源：() => provider.snapshot().frame

const fresh = checkExpectedFrame({
  expectedFrame: 10,
  getCurrentFrame: () => currentFrame,
});
console.log(fresh.ok, fresh.lagTicks); // true 0

currentFrame = 19; // 慢推理期间世界被外部推进了 9 tick
const stale = checkExpectedFrame({
  expectedFrame: 10,
  getCurrentFrame: () => currentFrame,
});
console.log(stale.ok, stale.ok ? 'fresh' : stale.reason); // false stale-observation
```

**HTTP 桥业务幂等键 `opId` 与真实状态查询**（通过真实 `batchId` ack 落定状态）：

```ts
import { createEnsoHttpBridge, type OpQueryResult } from '@mildwinter/runtime';

const action = { kind: 'wait', params: {} } as const;
const now = 1_000_000;
const bridge = createEnsoHttpBridge({ now: () => now, maxTrackedOps: 1024 });

bridge.hello({ pageInstanceId: 'page-1', nowMs: now });
bridge.push({ pageInstanceId: 'page-1', pushSeq: 1, snapshot: { frame: 0 }, nowMs: now });

// 约定：<客户端会话唯一ID>:<单调递增序号>；跨会话/跨桥实例重启绝不复用。
const opId = 'client-session-7f3a:1';
const submitted = await bridge.enqueueAct([action], { waitMs: 0, opId });
if (!submitted.ok || submitted.batchId === undefined) throw new Error('提交未入队');
const batchId = submitted.batchId;

const beforeAck: OpQueryResult = bridge.queryOp(opId);
if (beforeAck.status !== 'pending') throw new Error(`ack 前应为 pending，实际 ${beforeAck.status}`);
console.log('before ack:', beforeAck.status); // pending

// 页面真实 ack 按 batchId 回执
bridge.push({
  pageInstanceId: 'page-1',
  pushSeq: 2,
  nowMs: now,
  acks: [{ batchId, type: 'act', outcomes: [{ index: 0, applied: true }] }],
});

const afterAck: OpQueryResult = bridge.queryOp(opId);
if (afterAck.status !== 'applied' || afterAck.result?.ok !== true) {
  throw new Error(`真实 ack 后应为 applied，实际 ${afterAck.status}`);
}
console.log('after ack:', afterAck.status, afterAck.result?.ok); // applied true

const duplicate = await bridge.enqueueAct([action], { waitMs: 0, opId });
if (duplicate.duplicate !== true || duplicate.batchId !== batchId) {
  throw new Error('同 opId 同载荷重发应命中幂等去重并复用原 batchId');
}
console.log('duplicate:', duplicate.duplicate, duplicate.batchId === batchId); // true true
bridge.dispose();
```

### 5. 最小示例（固定步循环）

```ts
import { RunLoop } from '@mildwinter/runtime';

let position = 0;
const loop = new RunLoop(
  {
    step(dt) {
      position += 10 * dt; // 每秒移动 10 单位
    },
  },
  { tickRate: 50 }, // 固定步长 0.02s
);

loop.advance(0.1); // 推进 0.1 秒 → 恰好 5 个固定步
console.log(JSON.stringify({ position: Number(position.toFixed(6)) }));
// 输出：{"position":1}
```

### 6. 用自写 realtime 骨架接入官方宿主泵、守卫、存读与回放工具链

骨架本身的接口与边界见 `@mildwinter/enso` README §3.3。`createRealtimeEnsoProvider(config)` 产出的 Provider 与官方工具链组合的最小接线是：

1. **守卫与校验**：`const guarded = guardProvider(p);` 之后 `validateProvider(p).ok === true`（零违规）成立，`guardProvider` 幂等（对同一对象再包仍返回同一守卫，不翻倍扫描）。守卫只拦截协议出口（`snapshot`／`actions`／`act`），非协议辅助方法（`stepFrame`／`restoreSnapshot`／`saveExtra`／`loadExtra`）仍指向同一个状态对象。
2. **官方宿主泵（不双泵）**：`createEnsoHostPump({ provider: guarded, onStep: () => p.stepFrame(1) })`——泵负责节拍，`onStep` 每个固定步只调**一次** `stepFrame(1)`。`pump.stepOnce()` 后游戏帧恰好 +1、宿主六相位只结算一个固定步；`pump.advanceTick(n)` 与连续 `stepOnce()` 等价，每个 pump tick 对应恰好一个 `stepFrame(1)`。**不要在 `onStep` 之外再调一次 `stepFrame`，也不要叠第二个泵或另一个 `RunLoop`**；纯手动驱动时直接调 `stepFrame(n)`，不再起泵。泵内部已用 `guardLifecycle` 包住传入 Provider，`pump.dispose()` 后再调协议五方法抛 `EnsoLifecycleError`。
3. **自己持有寿命句柄**：`const handle = guardLifecycle(guarded)` 时，协议方法一律走 `handle.provider.*`（`dispose()` 后抛 `code: 'provider-disposed'`，重复 `dispose()` 幂等），非协议辅助方法走基础对象 `p`。组合顺序恒为 `guardLifecycle(guardProvider(p))`。
4. **混合真值存读续跑**：`act()` 只入队（`ok: true` 不等于效果已发生）；每个 `stepFrame(1)` 把当前边界全部未消费意图交给 `onBoundary` 结算一次，`snapshot()` 的 `state.pendingIntents` 始终反映队列。存档就是 `const saved = p.snapshot()`；`p.restoreSnapshot(saved)` 原子恢复游戏真值**与未消费队列**（坏档抛 `code: 'invalid-snapshot'` 且零半更新），随后执行与不断档相同的动作／步进序列，逐步 `stableStringify(snapshot())` 逐字节一致。**凡影响后续行为、随机数、终局或 checksum 的状态（规则 flags、计数、投射物、未消费意图队列）必须进 `snapshot()`**；表现类附加数据只走成对的 `saveExtra`／`loadExtra`——`loadExtra` 不改变协议快照，与 `restoreSnapshot` 互不污染。
5. **回放信封闭环**：`createEnsoReplayActionRecorder(p, { sourceId })` 记录真实发生的动作（**导致终局的最后一步照记**，终局后不再入流）；用 `initialSnapshot`（本局 `reset(seed)` 基准快照）＋`records`＋`finalSnapshot` 调 `createEnsoProtocolReplayPayload({ initialSnapshot, actions, finalSnapshot, computeChecksum })`，再 `wrapEnsoReplay({ meta, clock, seed, payload })` 组装信封；重演 `replayEnsoProtocolReplay(envelope, freshProvider, { advanceTicks: (n) => fresh.stepFrame(n), restoreSnapshot: (s) => fresh.restoreSnapshot(s), computeChecksum })` 返回 `ok: true` 且 `finalChecksum` 与录制终局一致。篡改任一步动作或漏掉终局最后一步都会得到 `ok: false`（`checksum-mismatch`）。终局后再次 `act` 由骨架以 `not-playing` 拒绝，既不进录制流也不进队列。

以下示例源码（与上文同一套接线）已通过 strict `tsc` 并实际运行：

```ts
import { createHash } from 'node:crypto';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  createEnsoProtocolReplayPayload,
  createEnsoReplayActionRecorder,
  createRealtimeEnsoProvider,
  guardLifecycle,
  guardProvider,
  replayEnsoProtocolReplay,
  validateProvider,
  wrapEnsoReplay,
  type EnsoAction,
  type EnsoReplayClock,
  type EnsoReplayMeta,
  type EnsoSnapshot,
  type EnsoStatus,
  type RealtimeEnsoProvider,
  type RealtimeEnsoProviderConfig,
} from '@mildwinter/enso';
import { createEnsoHostPump } from '@mildwinter/runtime';

interface DemoState {
  readonly seed: number;
  readonly phase: 'playing' | 'won';
  readonly score: number;
  readonly goal: number;
  /** 计数真值：每次 move 累加 dx。 */
  readonly moved: number;
  /** 开关真值：light 动作翻转。 */
  readonly lit: boolean;
  /** 表现类附加数据：不进协议快照，只走 saveExtra / loadExtra。 */
  readonly displayTag: string;
}

const config: RealtimeEnsoProviderConfig<DemoState> = {
  id: 'readme-lantern',
  summary: 'Tap scores; move shifts the player; light toggles the lamp; reaching the goal wins.',
  actionKinds: ['tap', 'move', 'light'],
  initialState: (seed: number): DemoState => ({
    seed,
    phase: 'playing',
    score: 0,
    goal: 2,
    moved: 0,
    lit: false,
    displayTag: 'initial',
  }),
  snapshotOf: (state): { status: EnsoStatus; state: Record<string, unknown> } => ({
    status: state.phase === 'won' ? { phase: 'won', reason: 'goal reached' } : { phase: 'playing' },
    state: {
      seed: state.seed,
      phase: state.phase,
      score: state.score,
      goal: state.goal,
      moved: state.moved,
      lit: state.lit,
    },
  }),
  actions: (state) => (state.phase === 'playing'
    ? [
      { kind: 'tap', label: 'Tap (+1)' },
      { kind: 'move', params: { dx: 1 }, label: 'Move +1' },
      { kind: 'light', label: 'Toggle lamp' },
    ]
    : []),
  restoreState: (snapshotState): DemoState => {
    const seed = snapshotState['seed'];
    const phase = snapshotState['phase'];
    const score = snapshotState['score'];
    const goal = snapshotState['goal'];
    const moved = snapshotState['moved'];
    const lit = snapshotState['lit'];
    if (
      typeof seed !== 'number'
      || (phase !== 'playing' && phase !== 'won')
      || typeof score !== 'number'
      || typeof goal !== 'number'
      || typeof moved !== 'number'
      || typeof lit !== 'boolean'
    ) {
      throw new Error('bad snapshot state');
    }
    return { seed, phase, score, goal, moved, lit, displayTag: 'restored' };
  },
  validateSnapshotState: (snapshot) => {
    const phase = snapshot.state['phase'];
    const score = snapshot.state['score'];
    const goal = snapshot.state['goal'];
    return (phase === 'playing' || phase === 'won')
      && typeof score === 'number'
      && typeof goal === 'number'
      && !(phase === 'won' && score < goal);
  },
  validateParams: (action) => {
    if (action.kind !== 'move') return true;
    const dx = (action.params ?? {})['dx'];
    return dx === 1 || dx === 2;
  },
  onBoundary: (state, intents) => {
    let score = state.score;
    let moved = state.moved;
    let lit = state.lit;
    for (const intent of intents) {
      if (intent.kind === 'tap') score += 1;
      else if (intent.kind === 'move') moved += Number((intent.params ?? {})['dx'] ?? 0);
      else if (intent.kind === 'light') lit = !lit;
    }
    const phase: 'playing' | 'won' = score >= state.goal ? 'won' : 'playing';
    return { ...state, phase, score, moved, lit };
  },
  saveExtra: (state) => ({ displayTag: state.displayTag }),
  loadExtra: (state, extra) => ({ ...state, displayTag: (extra as { displayTag: string }).displayTag }),
  validateExtra: (extra) => (
    extra !== null
    && typeof extra === 'object'
    && typeof (extra as { displayTag?: unknown }).displayTag === 'string'
  ),
};

const hash = (snapshot: EnsoSnapshot): string => (
  createHash('sha256').update(stableStringify(snapshot), 'utf8').digest('hex')
);

async function main(): Promise<void> {
  const p: RealtimeEnsoProvider = createRealtimeEnsoProvider(config);
  const guarded = guardProvider(p);
  console.log('validateProvider:', validateProvider(guarded).ok, 'guarded-idempotent:', guardProvider(p) === guarded);

  // 1) 混合真值 + 未消费意图队列：act 只入队，效果在固定步边界结算。
  guarded.act({ kind: 'light' });
  guarded.act({ kind: 'tap' });
  p.stepFrame(1);
  const mid = p.snapshot();
  console.log('mid:', mid.frame, mid.state['score'], mid.state['lit'], JSON.stringify(mid.state['pendingIntents']));

  // 2) 标准宿主泵接线：泵管节拍，onStep 每固定步只调一次 stepFrame(1)（不双泵）。
  const pump = createEnsoHostPump({
    provider: guarded,
    onStep: () => {
      p.stepFrame(1);
    },
  });
  guarded.act({ kind: 'move', params: { dx: 2 } });
  pump.stepOnce();
  const afterPump = p.snapshot();
  console.log('after pump:', afterPump.frame - mid.frame, afterPump.state['moved']);
  pump.dispose();

  // 3) 存读续跑：队列压着一条 tap 时存档，reset + 推进破坏后 restoreSnapshot，续跑逐字节一致。
  guarded.act({ kind: 'tap' });
  const saved = p.snapshot();
  const finish = (provider: RealtimeEnsoProvider): EnsoSnapshot => {
    provider.stepFrame(1);
    return provider.snapshot();
  };
  const baseline = finish(p);
  p.reset({ seed: 99 });
  p.stepFrame(3);
  p.restoreSnapshot(saved);
  const restored = p.snapshot();
  const resumed = finish(p);
  console.log(
    'restore-replay:',
    baseline.status.phase,
    'restore-exact:',
    stableStringify(restored) === stableStringify(saved),
    'resume-exact:',
    stableStringify(resumed) === stableStringify(baseline),
  );

  // 4) 回放信封闭环：录制（含终局最后一步）→ 载荷 → 信封 → 重演，终局 checksum 一致。
  p.reset({ seed: 7 });
  const initialSnapshot = p.snapshot();
  const recorder = createEnsoReplayActionRecorder(p, { sourceId: 'readme-input' });
  const script: readonly EnsoAction[] = [
    { kind: 'light' },
    { kind: 'tap' },
    { kind: 'tap' },
  ];
  for (const action of script) {
    recorder.act(action);
    p.stepFrame(1);
  }
  const finalSnapshot = p.snapshot();
  const records = recorder.finalize();
  const payload = createEnsoProtocolReplayPayload({
    initialSnapshot,
    actions: records,
    finalSnapshot,
    computeChecksum: hash,
  });
  const meta: EnsoReplayMeta = {
    replayFormatVersion: 1,
    ensoVersion: p.describe().ensoVersion,
    prngAlgorithmVersion: 'shared-mulberry32-lemitre-v2',
    providerId: p.describe().id,
  };
  const clock: EnsoReplayClock = { model: 'runtime-tick', tickRate: 60, mapping: { kind: 'identical' } };
  const envelope = wrapEnsoReplay({ meta, clock, seed: 7, payload });
  const fresh: RealtimeEnsoProvider = createRealtimeEnsoProvider(config);
  const outcome = await replayEnsoProtocolReplay(envelope, fresh, {
    advanceTicks: (count: number) => {
      fresh.stepFrame(count);
    },
    restoreSnapshot: (snapshot: EnsoSnapshot) => {
      fresh.restoreSnapshot(snapshot);
    },
    computeChecksum: hash,
  });
  console.log(
    'replay:',
    finalSnapshot.status.phase,
    outcome.ok,
    outcome.ok ? outcome.finalChecksum === hash(finalSnapshot) : outcome.reason,
  );

  // 5) extra 只承载表现类附加数据：加载后协议快照逐字节不变；终局后 act 被 not-playing 拒绝。
  const beforeExtra = stableStringify(p.snapshot());
  p.loadExtra?.({ displayTag: 'display-only' });
  console.log(
    'extra:',
    JSON.stringify(p.saveExtra?.()),
    'snapshot-unchanged:',
    stableStringify(p.snapshot()) === beforeExtra,
    'terminal-act:',
    JSON.stringify(p.act({ kind: 'tap' })),
  );

  // 6) guardLifecycle：协议方法走句柄，dispose 后五方法抛 provider-disposed，非协议辅助方法仍可用。
  const handle = guardLifecycle(guarded, 'readme-example');
  handle.dispose();
  let disposed = false;
  try {
    handle.provider.describe();
  } catch (error) {
    disposed = (error as { code?: unknown }).code === 'provider-disposed';
  }
  console.log('disposed:', disposed, 'aux-usable:', p.snapshot().frame === finalSnapshot.frame);
}

await main();
```

> 说明：示例中的 `hash` 用 `node:crypto` 演示 SHA-256；浏览器或纯前端宿主请通过 `computeChecksum` 注入自己的纯 TS SHA-256。

### 7. 测试

- 本包定向测试：`pnpm exec vitest run packages/runtime/tests`

---

## English

`@mildwinter/runtime` provides deterministic fixed-step execution and host-side bindings around an `EnsoProvider` without adding methods to the protocol:

- **`RunLoop`** — fixed-timestep loop with `TickHooks` (`consumeIntents`, `step(dt)`, `flushFrameEnd`, `publishSnapshot`, `sampleInput`), `OverflowPolicy`, `DEFAULT_RUNLOOP_CONFIG`, `RunLoopError`. `GameClock` exposes logical time.
- **Input & AI driving** — `QueueInputSource`, `ScriptedInputSource`, `AiDriver`, `resolveSamplingPolicy`, `shouldSample`, `DEFAULT_SAMPLING_POLICY`.
- **Runtime snapshots** — `captureRuntimeSnapshot`, `checkRuntimeSnapshot`, `assertRestorable`, `SnapshotError`.
- **Official host pump** — `createEnsoHostPump(options)` binds a provider, `RunLoop` and input source into the canonical phase order; returns `{ advance, stepOnce, advanceTick, reset, dispose, samples, records, ... }` (`EnsoHostPumpError` on misuse). Its `{ provider, advanceTick }` shape plugs directly into `playtest` realtime evaluation. For wiring a `createRealtimeEnsoProvider` skeleton into the pump without double stepping, see the composition section below.
- **Host helpers** — `createActionCursor` (checkpointed action-log replay cursor), `createEnsoHttpBridge` (expose a provider over local HTTP for external AI processes), `createRenderThrottle` (decouple render FPS from logic tick rate).
- **Conditional stepping** — `stepUntil(pump, { predicate, maxTicks })` composes an outer loop over a host pump (`EnsoHostPump` fits structurally) and returns `{ reason, ticksAdvanced, snapshot }`, where `reason` is `'condition'` or `'max-ticks'`. Each iteration reads the current `provider.snapshot()` first and then evaluates `predicate`; it calls `stepOnce()` once only when the predicate is false and the budget is not exhausted. `maxTicks` must be a non-negative safe integer (otherwise `RangeError` before any pump step); predicate exceptions propagate unchanged. It replaces only the frame-budget guard and per-step condition re-check — no second sampler or decision state machine, and no replacement for `act` rejection-code accounting or the “advance the pump explicitly after `act`” pairing.
- **Expected-frame observation guard** — `checkExpectedFrame({ expectedFrame, getCurrentFrame, maxLagTicks? })` is a pure, zero-side-effect outer guard whose sole time source is the protocol logical frame `snapshot.frame` read through `getCurrentFrame`. A pass returns `{ ok: true, expectedFrame, currentFrame, lagTicks }`; a rejection returns `{ ok: false, reason: 'stale-observation', expectedFrame, currentFrame, lagTicks, maxLagTicks }`. `maxLagTicks` defaults to `0` and accepts a non-negative safe integer or `Infinity`; `lagTicks = currentFrame - expectedFrame` and the pass condition is `lagTicks >= 0 && (maxLagTicks === Infinity || lagTicks <= maxLagTicks)`, so negative lag is rejected as well. Invalid parameters throw `ExpectedFrameGuardError` (extends `RangeError`) before the getter runs. The guard never calls `act`, `submit` or `stepOnce`. A negative integer `currentFrame` is a safe integer and therefore yields a negative `lagTicks`, which is rejected as `stale-observation`. **Scope:** this guard only addresses stale-observation misalignment when the world advances externally during slow reasoning; it cannot explain or mask single-process map-generation or other logic errors—do not raise `maxLagTicks` to hide such problems.
- **Bridge idempotency key `opId` and real-state query** — `enqueueAct(actions, options?)` and `enqueueReset(seed?, options?)` accept an optional `opId`. `BridgeDeliveryResult` echoes `opId`; first-time results have no `duplicate` key, while an idempotent hit carries `duplicate: true` and reuses the original `cmdId` / `batchId` without enqueuing a second command. Same `opId` with a different payload returns `op-id-conflict`. `queryOp(opId)` returns an `OpQueryResult` in one of five states — `pending`, `applied`, `rejected`, `not-found`, `unknown-expired` — with one-way `pending → applied | rejected` transitions. `maxTrackedOps` defaults to `1024`; only terminal entries are FIFO-evicted into an equally bounded tombstone table, and `pending` entries are never evicted for capacity. Submitting a tombstoned key returns `op-id-expired`; a full table of pending entries returns `op-id-capacity`; malformed keys return `invalid-op-id`. `ack-timeout` only means the bridge stopped waiting (`queryOp` stays `pending` with `timedOut: true`) and never proves the action did not execute; check `queryOp` before retrying. Use `opId` values shaped as `<client-session-id>:<monotonic-sequence>` and never reuse them across sessions or bridge restarts. Omitting `opId` preserves the original behavior and result shape.

### Wiring the composable realtime skeleton into the official host pump, guards, persistence and replay toolchain

The minimal wiring that combines a Provider produced by `createRealtimeEnsoProvider(config)` with the official toolchain (the skeleton's own reference is in the `@mildwinter/enso` README §3.3):

1. **Guards and validation**: with `const guarded = guardProvider(p);`, `validateProvider(p).ok === true` (zero violations) holds and `guardProvider` is idempotent (re-wrapping the same object returns the same guard, no double scanning). The guard only intercepts protocol exits (`snapshot`, `actions`, `act`); non-protocol helpers (`stepFrame`, `restoreSnapshot`, optional `saveExtra` / `loadExtra`) still reach the same state object.
2. **Official host pump (no double stepping)**: `createEnsoHostPump({ provider: guarded, onStep: () => p.stepFrame(1) })` — the pump owns the cadence and `onStep` calls `stepFrame(1)` **exactly once** per fixed step. After `pump.stepOnce()` the game frame advances by exactly one and the six-phase tick settles one fixed step; `pump.advanceTick(n)` equals consecutive `stepOnce()` calls, one `stepFrame(1)` per pump tick. **Never call `stepFrame` a second time inside or outside `onStep`, and never stack a second pump or another `RunLoop`**; when driving manually, call `stepFrame(n)` directly and do not start a pump. The pump already wraps the given Provider with `guardLifecycle`, so calling protocol methods after `pump.dispose()` throws `EnsoLifecycleError`.
3. **Owning the lifecycle handle yourself**: with `const handle = guardLifecycle(guarded)`, call protocol methods through `handle.provider.*` (`dispose()` makes them throw `code: 'provider-disposed'`; repeated `dispose()` is idempotent) and call non-protocol helpers on the base object `p`. The composition order is always `guardLifecycle(guardProvider(p))`.
4. **Mixed-truth save / load / resume**: `act()` only enqueues (`ok: true` does not mean the effect happened); each `stepFrame(1)` hands all unconsumed intents of the current boundary to `onBoundary` once, and `snapshot().state.pendingIntents` always reflects the queue. Saving is `const saved = p.snapshot()`; `p.restoreSnapshot(saved)` atomically restores game truth **and the unconsumed queue** (bad input throws `code: 'invalid-snapshot'` with no half-update), and running the same action / step sequence afterwards yields byte-identical `stableStringify(snapshot())` at every step. **Anything that influences later behaviour, randomness, terminal outcome or checksum (rule flags, counters, projectiles, pending intents) must go into `snapshot()`**; presentation-only extras travel through the paired `saveExtra` / `loadExtra` — `loadExtra` never changes the protocol snapshot and does not disturb `restoreSnapshot`.
5. **Replay envelope closure**: `createEnsoReplayActionRecorder(p, { sourceId })` records the actions that really happened (**including the final step that reaches the terminal state**; nothing is recorded after the terminal state). Build the payload with `initialSnapshot` (the baseline snapshot of `reset(seed)`) + `records` + `finalSnapshot` via `createEnsoProtocolReplayPayload({ initialSnapshot, actions, finalSnapshot, computeChecksum })`, wrap it with `wrapEnsoReplay({ meta, clock, seed, payload })`, and replay with `replayEnsoProtocolReplay(envelope, freshProvider, { advanceTicks: (n) => fresh.stepFrame(n), restoreSnapshot: (s) => fresh.restoreSnapshot(s), computeChecksum })`, which returns `ok: true` with a `finalChecksum` matching the recorded terminal snapshot. Tampering with any action or dropping the final step yields `ok: false` (`checksum-mismatch`). Calling `act` after the terminal state is rejected with `not-playing` by the skeleton, so it enters neither the recorded stream nor the queue.

The example above (the same code block as in the Chinese section) passed strict `tsc` and actually ran. The example uses Node's `node:crypto` to demonstrate SHA-256; browser or pure-frontend hosts should inject their own pure-TypeScript SHA-256 through `computeChecksum`.

Run tests with `pnpm exec vitest run packages/runtime/tests`.
