# November Provider 写作模板（W-188）

**这个模板教怎么接线，不教玩法。** 它只把「November 引擎公开 API → ENSO 五方法 → 运行时装配 →
渲染/HUD 挂载 → 测试」这条线拉通，场景是空/占位场景（平地 + 玩家出生点），
不含敌人、关卡、规则、胜负或剧情——玩法留给游戏作者（阶段七冷读）。

> 契约对齐：`docs/quickstart-game.md`（W-159/W-160）、`docs/阶段七-写出侧补遗-多引擎与November.md`（W-188）
> 与本模板互为现况。只用 `@mildwinter/november` / `@mildwinter/enso` / `@mildwinter/runtime` 的**公开导出面**，
> 不引用引擎内部实现；不改 `packages/*` 一行。

## 文件

| 文件 | 作用 |
|---|---|
| `src/placeholder-scene.ts` | 用公开构造器建占位场景：`LevelConfig`（800×480 平地）+ 玩家出生点 + `GameEngine` |
| `src/provider.ts` | ENSO 五方法接线：工厂 `createGameProvider(engine, { seed })`，用 `guardProvider` 包快照守卫；五方法由 `NovemberEnsoProvider` 实现 |
| `src/runtime.ts` | 运行时装配：`createGameRuntime` 组合 引擎 + Provider + 固定步 `RunLoop`（默认 `tickRate = 60`，与 November 固定步 1/60 一致）；`createRealtimeHostPump`（W-231，`@deprecated`）自 W-256 起薄转发官方 `createEnsoHostPump` |
| `src/render-mount.ts` | 渲染/HUD 挂载入口：`Canvas2DRenderer` + `engine.render(canvas)`；HUD 只读 state，用 `fillRect` 画条 |
| `tests/enso/provider.test.ts` | 五方法接线测试：validateProvider 零违规 / describe / act 受理与拒绝 / 固定步帧号 / 同 seed 复位 |
| `tests/renderer/render-mount.test.ts` | 渲染测试：非空绘制调用 / 只读 state（快照与校验和不变）/ 重复绘制操作序列一致 |
| `page/index.html` + `page/main.ts` | 最小渲染样架页面（真实 November 渲染器 + 占位场景；**非样机、不充当 R-1/R-2**） |

## 怎么用

- 脚手架（推荐）：仓库根执行 `node scripts/create-game.mjs <name> --engine november`，会创建 `games/<name>/`
  并把本模板复制进去（`AGENTS.md` 由 `templates/game/AGENTS.md` 原样字节复制）。
- 手工复制：把 `src/`、`tests/`、`page/` 复制到你的游戏包，`import` 不用改——
  `@mildwinter/*` 由根 `tsconfig.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` 解析。

```bash
# 类型检查（仓库根）
node node_modules/typescript/bin/tsc --noEmit

# 跑模板/游戏测试
node node_modules/vitest/vitest.mjs run templates/engine/november-provider/tests
node node_modules/vitest/vitest.mjs run games/<name>/tests

# 提交前局部验证（上方 tsc 与本游戏定向测试全绿即可，全量 verify 仅阶段收束跑）
```

## 五方法接线在哪

| ENSO 方法 | 由谁实现 | 模板里的接线点 |
|---|---|---|
| `describe()` | `NovemberEnsoProvider` | `src/provider.ts` 的 `guardProvider` 工厂包装 |
| `snapshot()` | `NovemberEnsoProvider` + 快照出口守卫 | `src/provider.ts`（`guardProvider` 拦截 snapshot 出口） |
| `actions()` | `NovemberEnsoProvider` | 同上；`tests/enso/provider.test.ts` 验证与 `actionKinds` 同源 |
| `act()` | `NovemberEnsoProvider` | 同上；只受理意图，固定步推进由 `src/runtime.ts` 的 RunLoop 调 `engine.update(dt)`（`createRealtimeHostPump` 的官方泵经 `onStep` 做同一件事） |
| `reset({seed})` | `NovemberEnsoProvider` | 同上；同 seed 复位由 `tests/enso/provider.test.ts` 验证 |

约束只在两处由模板显式承担：

- `seed` **由调用方声明**，且必须与引擎当前 seed 一致；换 seed 请新建引擎 + Provider（`NovemberEnsoProvider` 构造会校验）。
- 快照守卫 `guardProvider` 在**装配点**包（W-134 / D-026 丙′），不靠引擎自己在 `snapshot()` 里自查。

## 宿主泵：官方 `createEnsoHostPump` 与旧 `createRealtimeHostPump`（W-256）

阶段十六起，`@mildwinter/runtime` 提供官方宿主泵 `createEnsoHostPump(options)`（`EnsoHostPump` 句柄，`docs/02-运行时规范.md §4.7`）：六相位（consumeIntents → step → flushFrameEnd → publishSnapshot → sampleInput → provider.act）、三入口（`advance` / `stepOnce` / `advanceTick`）、输入 `undefined`／`null`／多动作语义、loop 所有权、`dispose()` 顺序与 `reset()` 全部收在官方句柄上。**新代码请直接用官方工厂。**

`src/runtime.ts` 的旧 `createRealtimeHostPump(options)` 保留同名与旧参数签名（`@deprecated`），内部**薄转发**官方工厂，不再自带 loop / AiDriver / 采样 / 动作记录：

| 旧 options | 官方 config（`EnsoHostPumpOptions`） |
|---|---|
| `seed` | 建占位引擎 + `createGameProvider(engine, { seed })` |
| `stepSeconds` | 同上 + `loopConfig: { tickRate: 1 / stepSeconds }` |
| `source`（`InputSource<EnsoAction>`） | `source`（相位门适配：非 `playing` 不采样；`reset` / `clear` 透传给底层源） |
| `samplingPolicy` | `samplingPolicy`（原样透传，缺省 `{ sampleEveryNthTick: 1 }` 由官方解析） |
| `onConsumeIntents`（旧回调不收参数） | `onConsumeIntents: () => onConsumeIntents()`（相位 1，官方帧号不往旧回调传） |
| （固定，旧 API 无对应项） | `inputSourceId: 'ai'`、`label: 'november-provider-template'`、`onStep: (dt) => engine.update(dt)` |

- **所有权**：`createGameProvider(...)` 交官方工厂经 `guardLifecycle` 包住并交回受管代理；官方句柄自建并拥有 `RunLoop`（不传 `loop`，`loopOwnership` 官方缺省 `'owned'`）；`dispose()` 走官方 `02 §8.3` 顺序。模板不另建 loop / 生命周期句柄、不代销毁、不存第二份记录。
- **旧观测面 `records`**：由官方 `records` 逐条投影派生（`{frame, sourceId: 'ai' | 'host', action, kind, reason?}`），不另存副本；`hostPump.provider`、`pump.provider`、`official.provider` 同一实例（同局）。
- **新增能力（旧 options 不暴露）**：`onFlushFrameEnd`（相位 3 帧末 flush 挂接）、`onPublishSnapshot`（相位 4 快照挂接）、`onAction` / `samples` 观测、同帧多动作 `EnsoAction[]`、`undefined`（本帧无新采样）与 `null` / `[]`（采样到空动作）区分、`advance` / `stepOnce` / `reset` / `latestSnapshot` / `disposed`——从旧句柄的 `official` 取同一官方句柄，或直接改用 `createEnsoHostPump`。
- **防假收敛证据**：`tests/runtime/w256-official-pump.test.ts` 用 `vi.mock` 计数官方工厂 + 「旧 options ↔ 手写官方工厂」逐帧快照等价；桩化官方工厂或破坏其相位时，本模板 `tests/runtime/host-pump.test.ts` 同步变红（造红记录见 `docs/工单/W-256-施工自检报告-小虾-20261226.md`）。
## November 公开面要点（只写公开 API，详细见补遗）

- 引擎构造：`new GameEngine({ level, seed })`；`seed` 必须是安全整数；固定步 1/60；`update(dt)` 累积推进，`stepOnce()` 仅暂停时精确一步。
- ENSO：`NovemberEnsoProvider(engine, { seed })`；`act()` 只受理意图，推进由 `engine.update` / `stepOnce`；`snapshot().frame` 是引擎逻辑帧。
- 运动结果：`engine.getCharacterMotion('player')` 的 `move(desired)` 会**推进一个真实固定步**并返回 `{ moved, blocked, onGround }`；`lastMotion` 额外带 `desired`，不进快照/checksum。非有限 `desired` 抛 `RangeError`。
- 输入改键：`new InputManager({ keymap })` / `setKeymap` / `getKeymap` / `resetKeymap`；默认逐键等价；`InputManager` 是浏览器输入适配器，**Node/headless 测试不要构造它**，用 `engine.injectInput` / `setAIGameInput`。
- 渲染：`Canvas2DRenderer` + `engine.setRenderer` + `engine.render(canvas)`；公开 `MinimalCanvasRenderingContext2D` 不含 `fillText/font`，最小 HUD 用 `fillRect` 画条即可。

## 渲染样架与出图

```bash
# 浏览器打开最小样架页面（真实 November 渲染器画占位场景；不算样机、不充当 R-1/R-2）
node scripts/render-sample.mjs --serve --game <name>
```

说明：占位页/占位帧只是接线证明，**不宣称 R-1/R-2，不把占位图当样机证据**；
真实游戏的 R-1 页面与 R-2 确定性出图仍归样机单，按 `docs/阶段四-写出侧补遗-R2与模板边界.md`
的 G-1/G-2/G-3 与 `docs/阶段七-写出侧补遗-多引擎与November.md` §四执行。

## 光照（可选，阶段十 W-204/W-205/W-208）

模板默认**不接光**（占位场景与既有锚不变）。要给世界层加一盏灯：调 `engine.render(canvas, { lighting, litSurface })`（`lighting: LightRig`，`litSurface: () => LitSurface` 由宿主注入整帧像素；两键原样透传到渲染器）；不传 `lighting` 或传 `null` 即无光路径（画面逐字节回落无光锚），HUD（`renderUI`）在光之后画不受光，光不进 state/快照。能力只有四项：环境光 + 一个方向光 + 受光/未受光 + 开关。

- 入门、API 索引、默认值/边界/失败语义：`docs/光照-入口-AI与开发者.md`
- 契约与公式权威页：`docs/光照-第一束光.md`；November 专用说明：`docs/光照-November-引擎实现说明-豆包-20261221.md`
- 真实样例出图/复算命令：`docs/光照-样例应用指南-Loomy-20261221.md`
- 可选预设（2D 像素 / 3D 低模）：`docs/光照-预设-quickstart.md`

## 下一步（由游戏作者写）

1. 读游戏包根的 `AGENTS.md`（技术要点 + HUD 默认基线）与 `docs/quickstart-game.md`；
   November 的公开面与多引擎读法看 `docs/阶段七-写出侧补遗-多引擎与November.md`。
2. 在 `src/` 写你的玩法/关卡/规则（替换占位场景），保留公开面接线与快照纪律。
3. 在 `tests/` 写你的玩法测试与确定性断言；提交前跑全仓 `tsc --noEmit` 与本游戏定向测试 `vitest run games/<name>/tests`。
