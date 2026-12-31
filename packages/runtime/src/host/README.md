# runtime/host · 宿主工具层（W-249 B4/B5 · W-255 官方宿主泵）

> 非协议原语：不改 `EnsoProvider` 五方法、不加第六方法、不把日志/桥状态塞进 `state` 真值快照或 `06` 回放信封。
> 公开入口：`@mildwinter/runtime`（`src/index.ts` 统一导出）。

## W-255 · 官方宿主泵 `createEnsoHostPump`

**解决**：实时制游戏、模板与评测宿主不再各自复制「`EnsoProvider`＋`RunLoop`＋`AiDriver`」胶水；官方最小可组合绑定入口，契约以 `docs/02-运行时规范.md §4.7` 为准。

```ts
import { createEnsoHostPump } from '@mildwinter/runtime';

const pump = createEnsoHostPump({
  provider,                                    // 受 W-237 guardLifecycle 包住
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

## B4 · 动作日志游标包装 `createActionCursor`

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

## B5 · 共享 HTTP ENSO 桥 `createEnsoHttpBridge`

**解决**：把 `serve.mjs` 里的通用时序坑提炼成可复用状态机（纯状态机，不含 HTTP 服务，不引依赖）。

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

- 无页面时**无论 waitMs 是否为 0** 都明确报错、不入队（W-242 B-3 教训）；
- 超时明确 `ack-timeout`（`queued:true`，可能已被消费），晚到回执只记审计、不二次成功；
- 配置提交失败可重试：待确认保留、已提交不动；模式变化确认后原子清掉旧待消费命令（`superseded`）；
- 新页面 hello 推进 `epoch`、清旧队列并让旧等待以 `page-replaced` 结束；旧实例/旧 `pushSeq` 推送一律丢弃；
- `dispose()` 让所有等待以 `disposed` 结束。

**渲染/仿真解耦建议**：固定步推仿真；渲染用 `createRenderThrottle` 自适应降频；回执/状态推送不要等渲染——先 ack 再画下一帧。

## 测试与边界

- 测试：`packages/runtime/tests/host/*.test.ts`（游标分支回放/失败原子；桥无页面/超时/乱序 ack/配置重试/模式与 reset 原子/最小页面集成）。
- 不替代现有 `serve.mjs`；不暴露公网、不做认证；游戏专属路由、模式语义与渲染由宿主自行接线。
