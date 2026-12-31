# January Provider 模板（`--engine january`，W-287 · SB-04）

> 最小 **January（3D）** 游戏起点：真实可编译、可测试的 Provider 接线，**不含玩法**。
> 由 `node scripts/create-game.mjs <name> --engine january` 生成到 `games/<name>/`（本目录文件拷贝进游戏包；模板原位也可独立 `tsc`/跑测）。
> 来源：`docs/发行版Q&A.md` Q12／§六 `SB-04`（脚手架只支持 `december|november`，想要 January 只能手改）。

## 一、生成包长什么样

| 文件 | 作用 |
|---|---|
| `src/placeholder-scene.ts` | `createPlaceholderEngine(seed)`：`createArenaLevel()` + `new GameEngine(level, { seed })`，一局能跑的最小局面（竞技场：地面/掩体/平台 + 玩家与敌人出生点） |
| `src/provider.ts` | `createGameProvider(engine, { seed })`：`guardProvider(createJanuaryEnsoProvider(engine, { seed }))`——五方法全由引擎公开适配器实现，模板只做装配 |
| `src/runtime.ts` | `createGameRuntime({ seed, stepSeconds })`：引擎 + 受守卫 Provider + 固定步 `RunLoop` + `guardLifecycle` 句柄（`dispose()` 成对收口） |
| `src/render-mount.ts` | `createRenderContext({ canvas })` / `drawFrame(ctx, engine)`：`WebGL3DRenderer` + `createEngineRenderFrame(engine)` |
| `page/index.html`、`page/main.ts` | 最小占位样架页面（WebGL 真实渲染器接线；非样机、不充当 R-1/R-2） |
| `tests/enso/provider.test.ts` | 六例：validateProvider 零违规＋守卫接线、describe 五字段、act 受理/拒绝、固定步后快照可序列化且帧号递增、同 seed 相同快照＋`reset({seed})` 回初始、非法 seed 原子失败 |
| `tests/renderer/render-mount.test.ts` | 两例：最小 WebGL mock 下 `drawFrame` 有真实 `drawElements`；`dispose` 释放后不可再画 |

生成器另行写入：`games/<name>/package.json`（依赖见下）、`tsconfig.json`（`extends ../../tsconfig.json`）、`AGENTS.md`（字节复制自 `templates/game/AGENTS.md`），并把 `games/<name>` 登记进 `pnpm-lock.yaml` 的 `importers`。

依赖（`workspace:*`，由生成器写入 `package.json` 与锁文件 importer；无外部 npm 依赖）：
`@mildwinter/january`（含公开 `@mildwinter/january/enso` 入口）、`@mildwinter/enso`、`@mildwinter/runtime`。

## 二、接线依据（全部是公开导出面，零相对 import `packages/...`）

| 用到的东西 | 出处（公开面） |
|---|---|
| `createArenaLevel()`、`GameEngine`、`createEngineRenderFrame()` | `@mildwinter/january`（`packages/january/src/index.ts` barrel） |
| `createJanuaryEnsoProvider()`、`JanuaryEnsoProvider` | `@mildwinter/january/enso`（`packages/january/src/enso/index.ts`，January 的公开 AI 入口） |
| `guardProvider()`、`guardLifecycle()`、`validateProvider()`、`isGuardedProvider()` | `@mildwinter/enso` |
| `RunLoop` | `@mildwinter/runtime` |
| `WebGL3DRenderer`、`MinimalCanvas` | `@mildwinter/january`（渲染器公开类与画布最小形状） |

方案选择：**走公开工厂 `createJanuaryEnsoProvider`**（而非按 `docs/写出侧补遗-自定义规则与ENSO快照.md` 路径 B 自写五方法）——五方法语义、投影与 `reset({seed})` 语义由引擎适配器负责，最清楚也最少出错。要加自己的规则（新字段/新动作）时再按该补遗的路径 A（包装官方 Provider 并进 `state`）或路径 B（游戏层自写 Provider）在游戏层加工，**不改 `packages/*`**。

## 三、怎么跑

```bash
# 1) 生成（仓库根；测试游戏用完记得删干净，别把临时 importer 留在提交里）
node scripts/create-game.mjs my-game --engine january

# 2) 类型检查与测试
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run games/my-game/tests

# 3) 浏览器里看占位场景（真 WebGL）
node scripts/render-sample.mjs --serve --game my-game
```

注意：`node scripts/render-sample.mjs --game my-game`（不带 `--serve`）走的是 **2D 软件画布 → PNG** 路径，只适用于 December/November 的 2D 渲染器；January 走 WebGL，看画面请用 `--serve`。

需要官方宿主泵（六相位、采样策略、动作记录，`docs/02-运行时规范.md §4.7`）时，直接用 `@mildwinter/runtime` 的 `createEnsoHostPump`，把本模板的 `provider` 与 `onStep: (dt) => engine.advance(dt)` 交进去即可——模板不自带私有泵实现。

## 四、边界

- 本模板只教接线：不含玩法、关卡设计、存档、回放或 HUD；「占位场景」不充当 R-1/R-2。
- 不改 `packages/*`、`games/*` 其它游戏、`docs/00–06`、依赖版本；不自造格式（存档/回放走 `docs/06-回放与存档格式.md`）。
- `docs/quickstart-game.md` 与 `docs/发行版Q&A.md` 的 Q12/§六回填由架构师在验收后处理，模板不抢写。

—— W-287 · 小虾 🦐 · 2026-12-29
