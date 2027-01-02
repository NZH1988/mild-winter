# runtime/host · 宿主工具层（官方宿主泵 · 动作游标 · HTTP 桥 · 条件推进 · 观测守卫 · 桥业务幂等）

> 非协议原语：不改 `EnsoProvider` 五方法、不加第六方法、不把日志/桥状态塞进 `state` 真值快照或 `06` 回放信封。
> 公开入口：`@mildwinter/runtime`（`src/index.ts` 统一导出）。

## 官方宿主泵 `createEnsoHostPump`

**解决**：实时制游戏、模板与评测宿主不再各自复制「`EnsoProvider`＋`RunLoop`＋`AiDriver`」胶水；官方最小可组合绑定入口。

```ts
import { createEnsoHostPump } from '@mildwinter/runtime';

const pump = createEnsoHostPump({
  provider,                                    // 经 guardLifecycle 包住
  source: { sample: (frame, snapshot) => ... }, // EnsoAction | readonly EnsoAction[] | null | undefined
  samplingPolicy: { sampleEveryNthTick: 1 },
  onConsumeIntents: (frame) => { /* 相位 1 */ },
  onStep: (dt, frame) => { /* 相位 2 */ },
  onFlushFrameEnd: (frame) => { /* 相位 3 挂接 */ },
  onPublishSnapshot: (snapshot, frame) => { /* 相位 4 观察 */ },
});

pump.advance(realDeltaSeconds); // 或 pump.stepOnce() / pump.advanceTick(count)
// 句柄自身即 { provider, advanceTick } 结构，可直接交 playtest.createWithPump（不新增 playtest 依赖）
pump.reset({ seed });           // provider + RunLoop + 泵状态 + 输入源游标同清
pump.dispose();                 // 幂等；先停泵/自有 loop → 释放生命周期句柄 → 清回调与钩子
```

**语义要点**：

- 每 tick 严格六相位：`consumeIntents → step(dt) → flushFrameEnd → publishSnapshot → sampleInput(AiDriver.sampleAt) → provider.act`；tick F 采样动作留待 F+1 第 1 步消费，**绝不同 tick 生效**；三入口共用 `RunLoop` 同一 `executeOneTick` 路径，`advanceTick` 不碰累积器。
- 输入：`undefined`（无新采样）直接跳过；`null` / `[]` 为采样空动作（`samples` 记录区分）；同帧多条动作按确定顺序逐条 `provider.act`；`records` / `onAction` 可观测受理与拒绝。
- 所有权：自建 `RunLoop` 归泵所有并随 `dispose()` 释放；外部注入 `loop` 必须显式声明 `loopOwnership: 'owned' | 'external'`（未声明拒绝创建），`'external'` 不代销毁并在销毁时归还先前钩子。
- 销毁后：泵受管方法抛 `EnsoHostPumpError`（`code: 'pump-disposed'`）；`pump.provider` 五方法按 `guardLifecycle` 抛 `EnsoLifecycleError`（`provider-disposed`）。

## 动作日志游标包装 `createActionCursor`

**解决**：存档→继续→读档回分支时，日志必须截断到存档点、待消费队列清空、seq/派生计数重置；漏一处分支回放必炸。

```ts
import { createActionCursor } from '@mildwinter/runtime';

const cursor = createActionCursor({
  records: () => rt.actionRecords(),                 // [{frame, seq, ...}]，frame 非递减、seq 严格递增
  truncate: (len) => rt.truncateActionRecords(len),  // 只缩短；合法输入不得抛错
  clearPending: () => rt.clearPendingIntents(),      // 可选
  resetDerived: (lastSeq) => rt.resetSeqCounter(lastSeq), // 可选；-1 表示初始
  captureState: () => rt.sim.createCheckpoint(),     // 纯 JSON
  restoreState: (cp) => rt.sim.restoreCheckpoint(cp),// 必须自身原子
  validateCheckpoint: (cp) => { /* 可选，写操作前预检 */ },
});

const box = cursor.capture(); // { cursorVersion:1, frame, logLength, lastSeq, state }
cursor.restore(box);          // { removed, frame, lastSeq, logLength }
```

**保证**：

- 所有校验（checkpoint 形状、当前日志与游标一致性、宿主预检）都在第一次写操作前完成；
- 唯一可能失败的写操作是 `restoreState` 且排在清理/截断之前 → 失败不会留半更新；
- 重复恢复同一 checkpoint 幂等（`removed=0`）；恢复到更短的历史/不一致历史会明确拒绝（`log-shorter`/`log-mismatch`）。

## 共享 HTTP ENSO 桥 `createEnsoHttpBridge`

**解决**：把实时游戏服务端里的通用时序坑提炼成可复用状态机（纯状态机，不含 HTTP 服务，不引依赖）。

```ts
import { createEnsoHttpBridge } from '@mildwinter/runtime';

const bridge = createEnsoHttpBridge({
  now: () => Date.now(), // 墙钟由宿主注入（桥是纯状态机，src 层禁裸墙钟）
  initialConfig: { controlMode: 'policy', speedMultiplier: 1, paused: false },
});
// 页面 -> 桥
bridge.hello({ pageInstanceId, descriptor });            // 新实例：旧队列/旧待确认配置作废
bridge.pull(sinceCmdId);                                 // 按 cmdId 升序返回未消费命令
bridge.push({ pageInstanceId, pushSeq, snapshot, status, acks }); // 旧实例/旧 seq 丢弃
bridge.ackConfig({ pageInstanceId, configSeq, applied }); // 配置确认（applied=true 才落账）
// 客户端 -> 桥
await bridge.enqueueAct(actions, { waitMs: 1200 });      // 无页面：明确 browser-not-connected（含 waitMs=0）
await bridge.enqueueReset(seed, { waitMs: 1500 });       // reset 成功回执后清旧队列/旧快照
bridge.submitConfig({ controlMode: 'external' });        // 先校验；applied 确认前不落账，可重试
```

**语义要点**：

- 无页面时**无论 waitMs 是否为 0** 都明确报错、不入队（避免假在线或假成功）；
- 超时明确 `ack-timeout`（`queued:true`，可能已被消费）；带 `opId` 时登记保持 `pending` 并带 `timedOut:true`（超时不等于被拒绝），晚到回执只记审计并按 `batchId→opId` 落定终态、不二次成功；
- 配置提交失败可重试：待确认保留、已提交不动；模式变化确认后原子清掉旧待消费命令（`superseded`）；
- 新页面 hello 推进 `epoch`、清旧队列并让旧等待以 `page-replaced` 结束；旧实例/旧 `pushSeq` 推送一律丢弃；
- `dispose()` 让所有等待以 `disposed` 结束。

**渲染/仿真解耦建议**：固定步推仿真；渲染用 `createRenderThrottle` 自适应降频；回执/状态推送不要等渲染——先 ack 再画下一帧。

## 条件推进 `stepUntil`

**解决**：游戏与评测宿主反复自写「推进到条件成立」循环，并自备帧数上限与每步重查条件；`stepUntil` 在既有宿主泵外层收口这两处样板，不新增 `EnsoProvider` 第六方法、不内建第二套采样器／决策状态机、不改宿主泵与引擎。

- **形状**：`stepUntil(pump, { predicate, maxTicks })` → `{ reason, ticksAdvanced, snapshot }`；`reason` 仅 `'condition' | 'max-ticks'`；`StepUntilPump` 最小结构 `{ provider: { snapshot(): EnsoSnapshot }; stepOnce(): TickContext }`，`EnsoHostPump` 天然兼容。
- **循环语义**：每轮**先**取 `pump.provider.snapshot()` 再求 `predicate(snapshot)`；成立立即返回 `'condition'`（初始满足 `ticksAdvanced = 0`）；未成立且 `ticksAdvanced < maxTicks` 才 `stepOnce()` 一次再复查；第 N tick 满足且 `N === maxTicks` 仍返回 `'condition'`、`ticksAdvanced = N`；`maxTicks = 0` 且初始不满足返回 `'max-ticks'`、0 步。
- **参数校验**：`maxTicks` 必须为 ≥0 的安全整数，负数／小数／`NaN`／`Infinity` 在动泵前抛 `RangeError`（一次泵都不推）；`predicate` 非函数与泵结构不满足在动泵前抛 `TypeError`；`predicate` 自身抛出的异常原样上抛、不被吞。
- **诚实边界**：只替代「帧数上限守卫」与「每步重查条件」两处样板；**不替代** `act` 业务拒绝码记账，**不替代**「`act` 之后必须显式推进泵」的配对语义；不要求快照带 `checksum`；按节拍决策由调用方在 `predicate` 内按 `snapshot.frame` 自行组合（泵已有 `samplingPolicy.sampleEveryNthTick`）。
- 可运行示例（示例 `state['phase']` 仅示意，实际字段以具体 Provider 的 `state` 形状为准）见[包根 README](../../README.md) 的「宿主控制面工具示例」。

## 期望帧观测守卫 `checkExpectedFrame`

**解决**：慢推理期间世界可能被外部推进，基于旧观测产出的动作即使仍被受理（`ok:true`）也已错位。守卫在写入前判定「决策所基于的帧」是否仍在允许滞后窗口内；**先守卫、通过后才由调用方写入**，拒绝时不调用 `act` / `submit` / `stepOnce` 或任何写入方法。

- **形状**：`checkExpectedFrame({ expectedFrame, getCurrentFrame, maxLagTicks? })`；通过返回 `{ ok:true, expectedFrame, currentFrame, lagTicks }`，拒绝返回 `{ ok:false, reason:'stale-observation', expectedFrame, currentFrame, lagTicks, maxLagTicks }`。
- **唯一时间基准**：协议逻辑帧 `snapshot.frame`，由注入的 `getCurrentFrame` 读取（典型 `() => provider.snapshot().frame`）；不读引擎内部业务 tick、不读墙钟。
- **参数边界**：`expectedFrame` 必须为非负安全整数；`maxLagTicks` 默认 `0`，合法值为非负安全整数或 `Infinity`（`Infinity` 只关闭上限、不关闭负滞后检查）。参数校验全部先于调用 `getCurrentFrame`；非法参数抛 `ExpectedFrameGuardError`（继承 `RangeError`，带 `.field` / `.detail`），不包装成 `ok:false`；回调自身抛错原样透传。`getCurrentFrame` 必须返回安全整数：非有限数或非安全整数抛参数错误；**负整数读数为安全整数，产生负 lag，按 `stale-observation` 拒绝**（时间倒流或拿错世界实例，绝不误判通过）。
- **判定**：`lagTicks = currentFrame - expectedFrame`；通过当且仅当 `lagTicks >= 0 && (maxLagTicks === Infinity || lagTicks <= maxLagTicks)`；负 lag 一律拒绝，返回对象每次新建的普通对象。
- **诚实边界**：防的是「慢推理期间世界被外部推进导致基于旧观测决策错位」；**不能**解释或掩盖单进程地图生成逻辑 bug（若单进程内无外部推进也出现世界错乱，应排查生成逻辑，不要调大 `maxLagTicks` 掩盖）。拒绝结果是宿主层结果联合，不新增或修改 `01` 协议错误码表。
- 可运行示例见[包根 README](../../README.md) 的「宿主控制面工具示例」。

## HTTP 桥业务幂等键 `opId` 与真实状态查询 `queryOp`

**解决**：桥每次 `enqueue` 都生成新 `cmdId`／`batchId`，`recentAcks` 只按数值 `batchId` 去重重复 ack；客户端超时后重发同一业务命令会取得全新 `batchId` 并二次入队。`opId` 是**既有入队口之前的前置闸＋登记表**，复用桥既有命令队列、命令生命周期与终态 ack 结果；不造第二套命令队列或状态机。

- **公开入口**：`enqueueAct(actions, options?)` / `enqueueReset(seed?, options?)` 的 options 支持 `readonly opId?: string`；不改 `BridgePushInput` / `BridgeAck`。`BridgeDeliveryResult` 新增可选 `opId`（带 `opId` 调用结果回显）与 `duplicate`（首次处理不带 `duplicate` 键；命中幂等去重带 `duplicate:true`）。不传 `opId` 时行为与结果形态与旧版一致、零额外字段。
- **格式与前置拒绝**：`opId` 须为非空（`trim()` 后非空）字符串且长度 ≤128，否则返回 `invalid-op-id`（`queued:false`）且不登记。`BridgeErrorCode` 新增四个桥本地码（非 `01` 协议错误码）：`invalid-op-id`、`op-id-conflict`（同键但 `type`＋稳定键序载荷串不同）、`op-id-capacity`（表满且全 `pending` 无终态可淘汰）、`op-id-expired`（命中墓碑，禁止当新命令受理，原墓碑记录保留）。
- **分支顺序**：① 校验 `opId` 格式 → ② 检查墓碑（命中 `op-id-expired`）→ ③ 活动登记命中（先比 `type`＋稳定键序载荷 JSON 串：不同 `op-id-conflict`；相同且 `pending` 立即返回原 `cmdId`／`batchId`＋`duplicate:true` 且不新建 timer/waiter；已终态返回缓存结果＋`duplicate:true`）→ ④ 新键走既有前置校验（`disposed`／参数／连接／队列容量／`op-id-capacity`）→ ⑤ `commands.push` 实际入队成功后才登记 `pending` 并按既有 `waitMs` 逻辑等待或立即返回句柄。入队前任何拒绝（含前置拒绝与四个 op-id 码）一律不占键位、不改墓碑。
- **`queryOp(opId): OpQueryResult`** 不抛异常（非法查询入参按 `{ status:'not-found', opId: String(opId) }` 返回）；`status` 五值：`pending`（已实际入队未获终态确认，含 `waitMs=0` 与 `ack-timeout` 后仍在队列等晚到 ack；若原等待器超时则带 `timedOut:true`）、`applied`（真实 `ok:true` ack，`result` 为缓存终态结果的浅拷贝）、`rejected`（真实 `ok:false` ack，或命令未收 ack 但被 `clearCommands`／页面更换／模式切换／`dispose` 明确作废，带真实原因）、`not-found`（从未实际入队登记，或超老墓碑键已被淘汰）、`unknown-expired`（命中墓碑表，结果未知，禁止盲目自动重发，必须先读世界真值对账）。
- **单向状态机**：`pending → applied | rejected` 只允许迁移一次，终态一旦落定永不翻转；`ack-timeout` 只是桥停止等待，**不等于被拒绝，也永远不证明动作未执行**。更新挂在桥维护的 `batchId → opId` 映射上：在 ack 结算（`deliveryFromAck` 之后）与清队／`dispose` 路径同步，**兼容 `waitMs=0` 与超时后晚到 ack**，不挂在 waiter 生命周期上。
- **有界与淘汰**：`EnsoHttpBridgeOptions.maxTrackedOps` 默认 `1024`，须为正整数，否则创建桥抛 `RangeError`。活动登记表与墓碑表同受 `maxTrackedOps` 上限；只按 FIFO 淘汰最老的已终结（`applied`／`rejected`）项（命中不刷新顺序），淘汰项移入墓碑表，超限淘汰最老墓碑；`pending` 永不因容量淘汰；满员全 `pending` 时新键返回 `op-id-capacity` 且不入队。载荷比较为本地稳定键序 JSON 串（普通 JSON 对象递归键排序、数组保序）的精确相等比较，不引 `@mildwinter/shared` 或哈希依赖。
- **调用约定与诚实边界**：`opId` 必须使用 `<客户端会话唯一ID>:<单调递增序号>` 格式，跨会话或跨桥实例重启绝不复用同一 `opId`；墓碑表受内存上限约束，被淘汰的超老键 `queryOp` 返回 `not-found`；`waitMs` 只是等待回执的时限，`ack-timeout` 后应先 `queryOp` 核对状态而不是盲目重发。可运行示例见包根 `packages/runtime/README.md`「宿主控制面工具示例」。

## 测试与边界

- 测试：`packages/runtime/tests/host/*.test.ts`（游标分支回放/失败原子；桥无页面/超时/乱序 ack/配置重试/模式与 reset 原子/最小页面集成；`step-until`；`observation-guard`；`enso-http-bridge-opid`）。
- 不替代宿主自己的 HTTP 服务；不暴露公网、不做认证；游戏专属路由、模式语义与渲染由宿主自行接线。
