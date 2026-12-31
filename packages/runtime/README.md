# @mildwinter/runtime · 固定步运行时与宿主工具 / Fixed-Step Runtime & Host Utilities

- **版本 / Version**：`0.2.0`
- **依赖 / Dependencies**：`@mildwinter/enso`
- **入口 / Entry**：`@mildwinter/runtime`（`./src/index.ts`）
- **定位 / Role**：为 `realtime` 游戏与宿主程序提供固定步推进循环、逻辑时钟、AI/脚本输入源、运行时快照、官方宿主泵、动作游标、HTTP 桥与渲染节流。所有工具都在五方法之外组合，不改协议边界。

## 中文说明

### 1. 核心循环与输入

- `RunLoop`（`stepOnce` / `advance` / `bindHooks`）：固定步循环，`TickHooks` 提供 `consumeIntents`、`step(dt)`、`flushFrameEnd`、`publishSnapshot`、`sampleInput(frame)` 相位钩子；构造参数 `new RunLoop(hooks, config?)` 支持 `tickRate`、`maxCatchUpTicks`、`overflow` 策略（`OverflowPolicy`），溢出或生命周期异常抛 `RunLoopError`。常量 `DEFAULT_RUNLOOP_CONFIG`、`NEAR_TICK_RATIO_EPSILON`。
- `GameClock`：只读逻辑时钟（帧号与时间推进）。
- 输入源：`QueueInputSource` / `ScriptedInputSource`（实现 `InputSource` / `AiInputSource` 接口）、`AiDriver`（按 `SamplingPolicy` 驱动策略采样输入）、`resolveSamplingPolicy` / `shouldSample` 与 `DEFAULT_SAMPLING_POLICY`。

### 2. 运行时快照与官方宿主泵

- 运行时快照：`captureRuntimeSnapshot`、`checkRuntimeSnapshot`、`assertRestorable` 与 `SnapshotError`（携带 pending intent 等运行时状态的快照检查与恢复断言，类型 `RuntimeSnapshot`）。
- 官方宿主泵 `createEnsoHostPump(options)`：把 `EnsoProvider` 与 `RunLoop` / 输入源按固定相位顺序绑定成官方泵，提供 `advance(realDt)`、`stepOnce()`、`advanceTick(count)`、`reset(opts?)`、`dispose()`；采样记录 `samples`、动作记录 `records` 可供外部评测或回放消费。句柄自身满足 `{ provider, advanceTick }` 结构，可交给评测夹具的实时泵接口。错误抛 `EnsoHostPumpError`。
- 可选宿主控制类型（type-only）：`EnsoHostControl`、`EnsoHostControlCapable` 等（不进入五方法协议）。

### 3. 宿主辅助工具

- 动作游标 `createActionCursor`（`ActionCursorError`）：对动作日志做带 checkpoint 校验的游标推进与恢复，适合按动作记录重放或外部控制。
- ENSO HTTP 桥 `createEnsoHttpBridge(options)`：把 Provider 暴露为本地 HTTP 接口，供独立进程的 AI 客户端拉取快照/动作并推送指令（类型 `EnsoHttpBridge`、`EnsoHttpBridgeOptions`、`BridgeStatus` 等）。
- 渲染节流 `createRenderThrottle(options)`：让渲染帧率与固定逻辑步频解耦（`RenderThrottle`）。

### 4. 最小示例（固定步循环）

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

### 5. 测试

- 本包定向测试：`pnpm exec vitest run packages/runtime/tests`

---

## English

`@mildwinter/runtime` provides deterministic fixed-step execution and host-side bindings around an `EnsoProvider` without adding methods to the protocol:

- **`RunLoop`** — fixed-timestep loop with `TickHooks` (`consumeIntents`, `step(dt)`, `flushFrameEnd`, `publishSnapshot`, `sampleInput`), `OverflowPolicy`, `DEFAULT_RUNLOOP_CONFIG`, `RunLoopError`. `GameClock` exposes logical time.
- **Input & AI driving** — `QueueInputSource`, `ScriptedInputSource`, `AiDriver`, `resolveSamplingPolicy`, `shouldSample`, `DEFAULT_SAMPLING_POLICY`.
- **Runtime snapshots** — `captureRuntimeSnapshot`, `checkRuntimeSnapshot`, `assertRestorable`, `SnapshotError`.
- **Official host pump** — `createEnsoHostPump(options)` binds a provider, `RunLoop` and input source into the canonical phase order; returns `{ advance, stepOnce, advanceTick, reset, dispose, samples, records, ... }` (`EnsoHostPumpError` on misuse). Its `{ provider, advanceTick }` shape plugs directly into `playtest` realtime evaluation.
- **Host helpers** — `createActionCursor` (checkpointed action-log replay cursor), `createEnsoHttpBridge` (expose a provider over local HTTP for external AI processes), `createRenderThrottle` (decouple render FPS from logic tick rate).

Run tests with `pnpm exec vitest run packages/runtime/tests`.
