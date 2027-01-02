# packages · 顶层设计与升级说明 / Top-Level Architecture & Upgrade Notes

> **ENSO 的意义高于一切。** Mild Winter 不是先有技术栈再给它加一层 AI 接口，而是为了让游戏能被外部 AI 通过统一、确定、可复算的五个方法驱动，才建立这整套协议、运行时、引擎适配与共享层。
>
> **ENSO comes first.** Mild Winter is built so that a game can be driven by an external AI through one deterministic, reproducible five-method contract — not a traditional engine with an AI wrapper bolted on later.

---

## 一、顶层不变量（现行设计原则） / Core Invariants

1. **五个方法就是协议边界**：一款游戏接入栈后，对 AI 只暴露 `describe()`、`snapshot()`、`actions()`、`act(action)`、`reset(opts?)` 五个方法（`EnsoProvider`）。不增第六个必需方法；宿主泵、存档、光照等能力都在五方法之外组合。
   The five methods (`describe`, `snapshot`, `actions`, `act`, `reset`) are the entire protocol boundary; no sixth required method exists.
2. **协议不依赖任何引擎**：`@mildwinter/enso` 只定义协议类型、静态校验、出口守卫、生命周期守卫与回放信封，它的运行时依赖只有 `@mildwinter/shared`（错误码与规范化等纯工具），不 import 任何引擎或渲染器。
   The protocol package never depends on an engine, renderer, or browser DOM.
3. **真值与表现分离**：光照、渲染参数只从渲染入口进入（如 2D `litSurface` / `beginLightPass`、3D `render(frame, { lighting })`），不写入引擎 state、协议 snapshot、回放或存档。带光渲染只改像素输出，不改快照与 `computeChecksum()`。
   Lighting and rendering options are presentation-only: they change pixels, never simulation state, snapshots, checksums, or replays.
4. **真值可 JSON 往返、数值有限**：协议快照与状态必须能无损 JSON 序列化/反序列化；非有限数（`NaN` / `Infinity`）在协议出口守卫处被拒绝，引擎专有内部字段（物理体内部簿记、组件缓存等）不直接投到 AI 快照键上。
   Snapshots are pure JSON; non-finite numbers are rejected by guards; engine-internal bookkeeping keys are not projected into AI state.
5. **确定性随机只走受管 PRNG**：业务源码禁裸 `Math.random` / `Date.now` / `performance.now`，统一使用 `@mildwinter/shared/prng` 的 `createRandom(seed)`；回放信封记录 `prngAlgorithmVersion`，算法变了换版本号，不跨算法混算。
   Randomness uses the managed PRNG only; replay envelopes pin `prngAlgorithmVersion` so random streams never silently mix across algorithms.
6. **兼容闸显式失败，不猜测兼容**：快照与回放装载时先校验版本字段（`version` / `ensoVersion` / `replayFormatVersion` / `prngAlgorithmVersion` 等），不符即抛结构化拒绝（如 `snapshot-version-mismatch` / `replay-version-unsupported`），不强行读取旧布局。
   Snapshot and replay loaders validate explicit version fields and reject mismatches with structured errors rather than guessing.

---

## 二、分层与组件清单 / Packages and Layers

本目录（`packages/`）下所有包都通过 pnpm workspace 以 `@mildwinter/*` 互相引用。点击包名进入该组件的中英双语说明与代码示例。

| 包（README 链接） | npm 包名 | `package.json` 版本 | 角色 | 入口子路径（`exports`） |
|---|---|---|---|---|
| [`enso/`](enso/README.md) | `@mildwinter/enso` | `0.2.0` | ENSO 协议层：五方法类型、静态校验、出口/生命周期守卫、回放信封、标准回放载荷/录制器与浏览器安全协议回放重演器（`ENSO_VERSION = '1.0'`）；**不依赖引擎** | `.` |
| [`runtime/`](runtime/README.md) | `@mildwinter/runtime` | `0.2.0` | 固定步运行时与宿主层：`RunLoop`、`GameClock`、AI 输入源、运行时快照、官方宿主泵、动作游标、ENSO HTTP 桥（业务 `opId` 幂等与 `queryOp` 真实状态查询）、条件推进 `stepUntil`、期望帧观测守卫 `checkExpectedFrame`、渲染节流 | `.` |
| [`shared/`](shared/README.md) | `@mildwinter/shared` | `0.2.0` | 共享工具层（13 个受控子路径）：受管 PRNG、逻辑时间、规范化序列化/完整性校验、同构 SHA-256、统一错误码、2D 光照契约、存档、RPG、i18n、音频、指针输入、最小 DOM、投影守卫 | `./time` `./prng` `./i18n` `./persistence` `./audio` `./rpg` `./pointer-input` `./canonicalize` `./sha256` `./minimal-dom` `./errors` `./projection-guards` `./renderer` |
| [`december/`](december/README.md) | `@mildwinter/december` | `0.2.0` | **December（腊月）**：等距 2.5D 物理引擎（俯视/八方向、平面积分）+ ENSO 适配器 + 回合战子模块 + 2D 渲染 | `.` `./enso` |
| [`november/`](november/README.md) | `@mildwinter/november` | `0.2.0` | **November（冬月）**：侧视 2D 平台/重力物理引擎 + ENSO 适配器 + 格斗子模块 + 行为树/AI 寻路 + `Canvas2DRenderer` | `.` `./enso` |
| [`january/`](january/README.md) | `@mildwinter/january` | `0.2.0` | **January（正月）**：3D WebGL 物理引擎 + ENSO 适配器 + `WebGL3DRenderer` + 纯代码建模与 GLB 打包/解析（`model-tools`） | `.` `./enso` |
| [`sleet-match3/`](sleet-match3/README.md) | `@mildwinter/sleet-match3` | `0.2.0` | **Sleet 首成员**：三消纯函数规则内核 + `turn-based` ENSO Provider + 65 关内容包 + 协议回放辅助 | `.` |
| [`playtest/`](playtest/README.md) | `@mildwinter/playtest` | `0.2.0` | 策略评测夹具（非引擎）：游戏/策略注册表、单局确定性评测记录、turn-based 多试验归因评估；含浏览器安全参数守卫子路径；**不依赖三引擎** | `.` `./action-params` |
| `_eval/` | `@mildwinter/eval` | `0.0.0` | 非产品实验占位包（早期假引擎评估脚手架）；默认测试配置显式排除其历史测试 | 无（内部源码） |

> 包内另有非顶层目录的源码说明文件（如 `runtime/src/host/README.md`）与模板（`../templates/engine/` 下四套 Provider 模板），属于工程内部资料；组件能力以各包入口 `src/index.ts` / `package.json` 的 `exports` 和上方 README 为准。

---

## 三、三类引擎的关系与收录判据 / Engine Families

1. **物理引擎族（`realtime`，连续物理积分）**：November、December、January。
   - 三者按**世界形态与运动模型**分工，不是互相替代的高低配：
     - November：侧视、重力、跳跃/平台（2D 横版动作、格斗形态）；
     - December：等距／俯视、平面八方向（等距 2.5D 动作、俯视 RPG）；
     - January：3D 透视、体积、地面与射线（3D 空间碰撞、第三人称/俯视 3D）。
   - 三者各自具备固定步引擎、确定性快照与 `computeChecksum()`、受管 PRNG 与带 `prngAlgorithmVersion` 的回放信封；AI 接入统一走各包的 `/enso` 子路径适配器（`createNovemberEnsoProvider` / `createDecemberEnsoProvider` / `createJanuaryEnsoProvider`）。
2. **Sleet（雨夹雪）非物理规则族（无连续物理积分、离散规则推进，典型 `turn-based`）**：
   - 收录判据：规则状态由离散决策直接结算，不依赖逐帧连续物理积分；单次 `act` 内部原子结算到下一个决策稳态。
   - 用途：检验 ENSO 协议对非物理形态（棋类、三消、卡牌、回合策略）的表达力。当前已实装首成员 `@mildwinter/sleet-match3`。
3. **自定义纯规则游戏（Custom Provider）**：不强制使用任何物理引擎——只要用 `@mildwinter/enso` 实现五方法（参考 `templates/engine/custom-provider`），即可复用协议校验、宿主工具与回放信封。栈鼓励通过标准五方法接入，而不是把非物理玩法硬塞进物理引擎。

---

## 四、现行版本与兼容闸总表 / Current Versions and Compatibility Gates

> 本表只载现行有效值。栈发布版本（`package.json` 的 `version`）与运行时兼容闸版本（写进快照/回放 `version` 字段并装载比对的常量）**严格分开管理**。

| 类别 | 项目 | 现行值 | 权威常量位置 |
|---|---|---|---|
| 发布版本 | 栈发布版本（根与各栈组件包） | `0.2.0` | 根与各包 `package.json` `version` |
| 协议版本 | ENSO 协议版本 | `1.0` | `enso` `ENSO_VERSION` |
| 兼容闸版本 | November 兼容闸版本 | `0.9.0` | `NOV_ENGINE_VERSION` |
| 兼容闸版本 | December 兼容闸版本 | `0.9.0` | `DECEMBER_ENGINE_VERSION`（别名 `DEC_ENGINE_VERSION`） |
| 兼容闸版本 | January 兼容闸版本 | `0.5.4` | `JAN_ENGINE_VERSION` |
| 兼容闸版本 | RPG 模块兼容版本 | `1.0.0` | `RPG_VERSION`（`@mildwinter/shared/rpg`） |
| 兼容闸版本 | 回合战回放兼容版本 | `0.6.0` | `TURN_BATTLE_VERSION`（December） |
| 兼容闸版本 | 格斗回放兼容版本 | `0.6.0` | `FIGHTING_VERSION`（November） |
| 契约版本 | 3D 光照契约版本 | `january-3d-lighting/1` | `JANUARY_3D_RIG_CONTRACT_VERSION`（January） |
| 格式版本 | 回放文件格式版本 | `1` | 三引擎 `replay-envelope.ts` `*_REPLAY_FORMAT_VERSION` |
| 随机算法 | December PRNG 算法标识 | `december-mulberry32-lemitre-v2` | December `replay-envelope.ts` |
| 随机算法 | November PRNG 算法标识 | `november-mulberry32-lemitre-v2` | November `replay-envelope.ts` |
| 随机算法 | January PRNG 算法标识 | `january-mulberry32-lemitre-v2` | January `replay-envelope.ts` |
| 随机算法 | 纯逻辑共享 PRNG 算法标识 | `shared-mulberry32-lemitre-v2` | 使用 `shared/prng` 的纯逻辑 Provider 声明 |

补充口径：

- **回放三元组**：回放信封同时携带 `ensoVersion`（`1.0`）、`replayFormatVersion`（`1`）和 `prngAlgorithmVersion`，三个版本号分别管协议形状、信封格式与随机算法，互不代替。
- **兼容闸现行口径**：November 行为兼容闸版本为 `0.9.0`。旧 `0.8.2` 原生快照与回放记录需由 `0.8.2` 旧引擎读取／重演；`0.9.0` 引擎明确拒收，并保留既有错误类型与错误码（`replay-version-unsupported`／`snapshot-invalid`），在消息中写明记录版本与当前引擎版本。不自动迁移、不猜解、不提供兼容垫片。`replayFormatVersion` 仍为 `1`、`ensoVersion` 仍为 `1.0`，PRNG 标识与包发布版本独立；协议快照分支不记录运行时引擎版本，只按结构化首分歧诊断。
- **栈快照版本写法**：`mw-<根包version>+<git短SHA>`（例如 `mw-0.2.0+abcdef1`），版本号标识里程碑基线，短 SHA 锁定精确源码快照。
- **不随栈发布版本变动的包**：`_eval` 为 `0.0.0` 实验占位包；教学示例（`shared/examples/*`）为 `0.1.0`；脚手架新生成的游戏包默认 `0.1.0`，游戏自身版本独立演进。

---

## 五、顶层升级规则（版本如何演进） / Upgrade Rules

1. **包发布版本与兼容闸分离**：公开仓已对外发布，一律默认存在外部用户与外部回放录制，不得以「未对外启用／无外部存量」豁免兼容评估。纯文档、行为等价的内部整理或不改变既有路径行为的纯工具导出不 bump 兼容闸（须附可核对的等价证据）；改变确定性轨迹、固定步时序、计时／触发／输入语义、AI／行为树状态语义等行为时，即使快照字段形状不变，也必须 bump 对应引擎兼容闸版本；改快照字段结构或 `checksum` 输入口径时另立契约提案与迁移方案。立项与终裁记录必须写明「行为版本影响」与「旧回放预期」；旧原生记录按对应版本明确拒收，不自动迁移、不猜解。
2. **协议版本 `ENSO_VERSION`**：只有五方法签名、必填字段或核心语义发生不兼容变更时才升协议版本；新增纯可选能力优先通过类型可选字段或包层扩展完成，不轻改协议主版本。
3. **引擎常量不焊进契约**：需要引擎步长的适配器由调用方显式声明（如 December 的 `DecemberEnsoOptions.stepSeconds` 必填），使协议 `describe().summary` 如实描述采样节奏，而不把某个引擎内部常量硬编码进通用契约。
4. **PRNG 与确定性升级**：改变随机位流生成或整数映射算法时，必须更换 `prngAlgorithmVersion` 标识并升级回放版本校验；业务改动若改变了随机消费顺序，会导致同 seed 后续序列变化，须在变更说明与测试中显式覆盖。
5. **依赖方向不可倒置**：升级时保持「`shared`（纯工具）← `enso`（协议）← `runtime` / 引擎适配器 / `sleet-*`」的单向依赖；`playtest` 只依赖 `enso` 公开面与 `shared/canonicalize`，不反向依赖三引擎。修改后先跑 `pnpm typecheck` 和相关包的定向测试（如 `pnpm exec vitest run packages/<包名>/tests`）。
6. **表现层升级不进真值**：新增光照参数、后处理或渲染选项时，走渲染函数的可选参数或预设对象，默认 `null` / 未传时输出与无光基线保持一致，绝不把灯光或相机滤镜写进 `state`。

---

## English Reference Summary

- **Architecture**: `enso` (protocol, engine-free) is the core. `shared` provides pure utilities (managed PRNG, canonical JSON + integrity checksums, error codes, persistence, 2D lighting contract, etc.). `runtime` provides fixed-timestep execution and host-side helpers. Three continuous-physics engines (`december` isometric 2.5D, `november` 2D side-view, `january` 3D WebGL) each expose an `/enso` adapter subpath. `sleet-match3` is the first discrete-rule (`turn-based`) Sleet kernel. `playtest` evaluates strategies purely over the five-method interface. `_eval` is a non-product `0.0.0` placeholder.
- **Compatibility gates vs package versions**: All stack component packages are versioned `0.2.0` while ENSO protocol is `1.0`. Compatibility-gate constants (`NOV_ENGINE_VERSION` `0.9.0`, `DECEMBER_ENGINE_VERSION` `0.9.0`, `JAN_ENGINE_VERSION` `0.5.4`, `RPG_VERSION` `1.0.0`, `TURN_BATTLE_VERSION` `0.6.0`, `FIGHTING_VERSION` `0.6.0`) are written into snapshot/replay payloads and checked on load. The November behavior gate is `0.9.0`; legacy `0.8.2` native records require the legacy engine and are explicitly rejected by `0.9.0` (`replay-version-unsupported` / `snapshot-invalid`), with no automatic migration or compatibility shim. The registry is publicly released, so external recordings are the default. Do not bump gates for docs, behavior-preserving refactors or purely additive tools with verifiable equivalence evidence; bump the corresponding engine gate for any change to deterministic trajectories, fixed-step timing, timer/trigger/input semantics or AI/behavior-tree state semantics, even when the snapshot shape is unchanged (schema or checksum-input changes need a separate contract proposal and migration plan). Every behavior-affecting proposal and final decision record must state its behavior-version impact and old-replay expectations.
- **Replay identity**: envelopes pin `ensoVersion`, `replayFormatVersion`, and `prngAlgorithmVersion` independently.
- **Browser-safe tools**: `@mildwinter/shared/sha256` exposes pure-TS `sha256Hex` / `sha256Bytes`; `@mildwinter/enso` exports the browser-safe `replayEnsoProtocolReplay` with structured first-divergence diagnostics plus recorder extensions (`getRecords()`, optional terminal pass-through and explicit malformed-action policy); `@mildwinter/playtest/action-params` is a zero-import, browser-safe guard subpath. None of these pulls `node:*` into the browser graph.
- **Dependency rule**: changes flow `shared` → `enso` → `runtime` / engine adapters / `sleet-*`; `playtest` never imports engine implementations. Always run `pnpm typecheck` plus targeted `vitest run <explicit paths>` after changes.
