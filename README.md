# Mild Winter · 暖冬栈

> **ENSO 的意义高于一切。** Mild Winter 是一个围绕 **ENSO（AI 可玩化协议）** 建立的游戏开发栈：不是先有技术栈再给它加一层 AI 接口，而是为了让游戏能被 AI 通过统一、确定、可复算的五个方法驱动，才建立这整套协议、运行时、引擎适配与共享层。

- **开源许可**：MIT License（见 [`LICENSE`](LICENSE)）
- **栈发布版本**：`0.2.0`（根 `package.json` 与栈组件包 `package.json` 一致）
- **ENSO 协议版本**：`1.0`（`ENSO_VERSION`）
- **运行环境**：Node.js `>=20`（`package.json` `engines`），包管理器 `pnpm@11.28.5`

> **English summary**: Mild Winter is a deterministic game stack built around **ENSO 1.0**, a five-method protocol (`describe`, `snapshot`, `actions`, `act`, `reset`) that lets external AI agents or strategies play games without reaching into engine internals. This repository contains the engine-agnostic ENSO protocol package, fixed-step runtime with host pump and HTTP bridge, three physics engines (November 2D side-view, December isometric 2.5D, January 3D WebGL) with ENSO adapters, the first member of the non-physics Sleet engine family (`match3`), shared utilities (managed PRNG, canonicalization, persistence, lighting contract), an evaluation runner, Provider scaffolding, asset compliance validation, and local verification gates. All packages in this repository are private workspace packages.

---

## 一、核心设计：五个方法管住一款游戏

ENSO 把「游戏能被玩家（人或 AI）怎样玩」收敛为一个 `EnsoProvider` 接口的五个方法：

| 方法 | 作用（现行契约） |
|---|---|
| `describe()` | 返回静态元信息 `EnsoDescriptor`：游戏 id、`ensoVersion`、时间模型（`realtime` 或 `turn-based`）、动作全集与规则说明 `summary` |
| `snapshot()` | 返回当前可 JSON 序列化的观测快照 `EnsoSnapshot`（帧号、阶段 `status`、规则状态投影 `state`） |
| `actions()` | 返回当前可执行的合法动作集合 `EnsoAction[]`（供 AI 与外部工具枚举） |
| `act(action)` | 提交一个动作，返回 `EnsoResult`（`ok: true` 或带结构化拒绝原因 `rejected` 的失败结果，如 `unknown-kind` / `invalid-params` / `not-playing` / `not-available` 等） |
| `reset(opts?)` | 以同 seed 或指定新 seed 重开一局，回到干净的初始状态 |

两条已经落到代码里的硬边界：

1. **协议包不依赖任何引擎**：`@mildwinter/enso` 的 `package.json` 只依赖 `@mildwinter/shared`，定义协议类型、校验器、包装器与回放信封工具，引擎通过适配器（各引擎的 `/enso` 子路径）接入 ENSO。
2. **真值与表现分离**：光照、渲染参数只从表现层入口进入，不写入引擎 state、协议 snapshot、回放或存档；快照与回放使用版本字段（协议版本、格式版本、PRNG 算法版本、引擎快照兼容版本）在装载时做显式校验，版本不符即拒绝，不猜测、不强行兼容。

---

## 二、仓库里已经实装的包

所有源码都在 `packages/` 下，通过 pnpm workspace 以 `@mildwinter/*` 包名互相引用。

> 各组件的中英双语说明与顶层升级规则都在包内 README 里（随包分发）：
> [`packages/README.md`](packages/README.md)（顶层设计与升级说明，含现行版本与兼容闸总表）｜[`enso`](packages/enso/README.md) · [`runtime`](packages/runtime/README.md) · [`shared`](packages/shared/README.md) · [`december`](packages/december/README.md) · [`november`](packages/november/README.md) · [`january`](packages/january/README.md) · [`sleet-match3`](packages/sleet-match3/README.md) · [`playtest`](packages/playtest/README.md) · [`_eval`](packages/_eval/README.md)

### 1. 协议与运行时底座

| 包 | 目录 | 已实装的公开能力 |
|---|---|---|
| `@mildwinter/enso` | `packages/enso` | `EnsoProvider` 五方法与全部协议类型（`ENSO_VERSION = '1.0'`）；`validateProvider` 及 `checkDescriptor` / `checkSnapshot` / `checkActions` / `checkSerializable` 静态校验；`guardProvider`（包裹五方法做形状与结果校验并抛带错误码的协议异常）、`guardLifecycle`（成对释放保护：释放后旧 provider 引用五方法抛 `EnsoLifecycleError`，`loop.stepOnce()` 抛 `RunLoopError`）；`EnsoReplay` 信封 `wrapEnsoReplay` / `unwrapEnsoReplay` / `validateEnsoReplay`；浏览器安全协议回放重演器 `replayEnsoProtocolReplay` 与录制器 `getRecords()` / 可选终局透传 / 显式畸形动作策略。另附 Provider 模板 `packages/enso/templates/provider-template` |
| `@mildwinter/runtime` | `packages/runtime` | 固定步 `RunLoop`（`stepOnce` / `advance`、溢出策略 `OverflowPolicy`、`RunLoopError`）；`GameClock` 与 `AiDriver`；输入源 `QueueInputSource` / `ScriptedInputSource` 与采样策略；官方六相位宿主泵 `createEnsoHostPump`（采样记录 `samples`、动作记录 `records`、`advanceTick` 推进）；运行时快照 `captureRuntimeSnapshot` / `checkRuntimeSnapshot` / `assertRestorable`；动作游标 `createActionCursor`（带游标 checkpoint 校验）；**ENSO HTTP 桥 `createEnsoHttpBridge`**（把 Provider 暴露为本地 HTTP 接口供外部进程驱动；业务幂等键 `opId` 与 `queryOp` 五状态真实回执查询）；条件推进 `stepUntil`（在宿主泵外层推进到条件成立或 `maxTicks` 上限）；期望帧观测守卫 `checkExpectedFrame`（以协议逻辑帧 `snapshot.frame` 为基准的纯判定陈旧观测拒绝） |

### 2. 三个物理引擎与各自的 ENSO 适配器

三个物理引擎固定按「连续物理积分」归入物理引擎族（`realtime` 时间模型），各自只负责自己擅长的物理形态（引擎分类与适配范围见 `04-引擎契约.md`）：

| 引擎（中文名） | 包与 ENSO 适配入口 | 世界形态（现行实现） | 渲染器与已实装特性 |
|---|---|---|---|
| **November（冬月）** | `@mildwinter/november`；适配器 `@mildwinter/november/enso`（`createNovemberEnsoProvider` / `NovemberEnsoProvider`） | 侧视、重力、平台与平面运动（2D 横版动作、平台跳跃、格斗形态）；含格斗子模块 `combat/fighting.ts`（独立回放版本 `FIGHTING_VERSION = '0.6.0'`） | `Canvas2DRenderer`（`render` 接光照 `litSurface` 接口）；快照 `version` 为 `NOV_ENGINE_VERSION = '0.9.0'`；受管 PRNG 回放信封（`replay-envelope.ts`） |
| **December（腊月）** | `@mildwinter/december`；适配器 `@mildwinter/december/enso`（`createDecemberEnsoProvider` / `DecemberEnsoProvider`） | 等距／俯视、平面、八方向与斜向运动（等距 2.5D 形态）；含回合战子模块 `engine/turn-battle.ts`（独立回放版本 `TURN_BATTLE_VERSION = '0.6.0'`） | 等距渲染 `render(ctx, state)`（地形、深度排序、视差层、精灵表动画 `SpriteSheet`）；快照 `version` 为 `DEC_ENGINE_VERSION = '0.9.0'`（同时导出别名 `DECEMBER_ENGINE_VERSION`）；受管 PRNG 回放信封 |
| **January（正月）** | `@mildwinter/january`；适配器 `@mildwinter/january/enso`（`createJanuaryEnsoProvider` / `JanuaryEnsoProvider`） | 3D 透视、体积、地面与射线（物理碰撞 `createBoxCollider` 等、AABB 射线查询 `rayAabb`） | `WebGL3DRenderer`（真实 WebGL 3D 渲染、`RenderOptions.lighting` 接 3D 灯光契约）；GLB 模型解析与绘制（`renderer/model.ts`）及纯代码建模与 GLB 打包工具目录 `packages/january/src/model-tools/`；快照 `version` 为 `JAN_ENGINE_VERSION = '0.5.4'`，快照含 `RPG_VERSION` 校验 |

三个引擎各自都具备：固定步 `GameEngine`、确定性快照与 `computeChecksum()`、原生存档/回放版本拒绝校验（`snapshot-version-mismatch` / `replay-version-unsupported`）、接入 `@mildwinter/shared/prng` 受管随机源、以及带 `prngAlgorithmVersion` 的回放信封封装（`replay-envelope.ts`）。

### 3. Sleet（雨夹雪）非物理规则引擎集合

Sleet 收录**没有连续物理积分、按离散规则变化**的规则内核（典型为 `turn-based`），用途是检验 ENSO 协议对非物理形态的表达力。目前已实装首个成员：

- **`@mildwinter/sleet-match3`**（`packages/sleet-match3`）——三消规则内核与 ENSO Provider：
  - **纯函数规则内核**：`findMatches`、`findValidSwaps`、`isAdjacent`、`classifySwap`、`applyAction` 结算入口、`collapse` / `resolveBoard` / `settleState`（级联消除与下落补新到稳态）、`shuffleBoardBounded`（死局有限次数/有限试洗上限洗牌）、`computeHint` 只读提示；
  - **纯 JSON 状态**：`cloneBoard`、`assertStateJsonRoundtrip`、`isSteadyState`、`enumerateSwaps` / `legalSwapCount`；
  - **ENSO 适配与回放**：`createMatch3Provider(config, seed?)` 提供 `turn-based` Provider（唯一动作 `swap`，参数 `{ fromX, fromY, toX, toY }`；拒绝原因分 `unknown-kind` / `invalid-params` / `not-playing` / `not-available` 全序；级联消除在单次 `act` 内原子完成到稳态，`frame` 每成功 `act` 加 1）；以及 `recordMatch3Replay` / `replayMatch3` / `assertMatch3ReplayFile` 回放记录与重演校验。

### 4. 共享层与评测夹具

`@mildwinter/shared`（`packages/shared`）通过 `package.json` 的 `exports` 暴露 13 个受控子路径：

| 子路径 | 已实装内容 |
|---|---|
| `@mildwinter/shared/prng` | 受管随机源 `createRandom`（mulberry32 位流 + Lemire 无偏闭区间整数映射），供三引擎与 Sleet 统一使用 |
| `@mildwinter/shared/time` | 逻辑时钟工厂 `createGameClock` 与逻辑时间类型 |
| `@mildwinter/shared/canonicalize` | 规范化序列化、快照/信封哈希校验与战役信封外层完整性（`integrityChecksum` 与 `integrity: { formatVersion: 1, algorithm: 'shared-canonicalize-fnv1a' }`） |
| `@mildwinter/shared/sha256` | 浏览器/Node 同构纯 TS SHA-256（`sha256Hex` / `sha256Bytes`），零 `node:*`/`Buffer`/第三方依赖，供回放与存档信封在浏览器中计算校验值 |
| `@mildwinter/shared/errors` | 共享错误码表 `SHARED_ERROR_CODES`、错误码规范化与归类（`canonicalEngineErrorCode` 等） |
| `@mildwinter/shared/renderer` | December / November 共用的 **2D 光照契约**唯一实现（`directionFrom`、`prepareLighting`、`beginLightPass`、`checkLitSurface` 等 12 个导出；两引擎的 `lighting-contract.ts` 均重导出该实现） |
| `@mildwinter/shared/persistence` | 本地存档工厂 `createPersistence` 与值编解码 `saveValueCodec` |
| `@mildwinter/shared/rpg` | RPG 属性/装备/成长类型与状态常量（`RPG_VERSION = '1.0.0'`） |
| `@mildwinter/shared/i18n` | 最小多语言文本接口 `I18n` 与 `createI18n` 工厂（缺失键回调 `MissingKeyHandler`） |
| `@mildwinter/shared/audio` | 音频工厂 `createAudio`、WebAudio 后端 `WebAudioBackend` 与无声空实现 `NullAudioBackend` |
| `@mildwinter/shared/pointer-input` | 虚拟摇杆/动作按钮与指针输入控制器 `PointerInputController` |
| `@mildwinter/shared/minimal-dom` | 最小 Canvas/图片接口与显式图片加载工厂 `loadImageElement`（headless 无 DOM 环境可注入替换） |
| `@mildwinter/shared/projection-guards` | 快照状态投影守卫 `asRecord` / `readNumber` / `readString` 等安全取值函数 |

**评测夹具 `@mildwinter/playtest`**（`packages/playtest`）——不依赖三引擎本体的策略评测工具：
- `GameRegistry` 与 `StrategyRegistry` 注册表，把「游戏实例」与「策略插件（`PlayerStrategyPlugin`）」解耦注册；
- `runEvaluation` 驱动评测：支持 `turn-based` 游戏在 `act` 内原子结算步进，也支持 realtime 游戏通过游戏插件回调 `createWithPump(seed)` 返回 `{ provider, advanceTick }` 推进帧；另提供 `diagnoseTurnBasedTermination` 与 `evaluateTurnBasedTrials` 做回合制多试验终止归因评估，以及 `referenceFrostDash` / `referenceFrostLane` / `waitPolicy` / `randomPolicy` 四个内置策略；按 `maxSteps` 决策预算截停，完整记录 `actions`（含 `accepted` / `rejected` 及拒绝原因统计 `rejectedReasons`）、终局 `outcome`（`won` / `lost` / `budget-exhausted`）与确定性 `recordHash`（同配置双跑 `recordHash` 与 `serializeRunRecord` 完全一致）；
- 如实输出 `06-action-record-log` 旁侧记录并显式标注 `missing` 字段（公开五方法不暴露引擎私有快照与 `prngAlgorithmVersion` 时，不冒充完整 `ReplayFile`）。
- 浏览器安全子路径 `@mildwinter/playtest/action-params`：零 import 的动作参数形状守卫（`validateEnsoActionParams` / `validateEnsoActionShape` 与同名字面类型），与包根同一实现；只需守卫时不要从会引入 `node:crypto` 的包根导入。

### 5. 光照能力（2D 与 3D 均已实装并带像素锚）

- **2D 光照契约（December / November）**：一盏环境光 + 一盏方向光（`LightRig`），`prepareLighting` 做整数 Q16 定点量化，`lighting` 为 `null` 时走原样无光路径；带光渲染只改像素输出、不改快照与校验和（`lighting` 不进入真值）。契约黄金向量与判定夹具在 `scripts/lib/lighting-contract-kit.mjs`（及 `lighting-contract-vectors.mjs`、`lighting-oracle.mjs`）。
- **3D 光照（January）**：`WebGL3DRenderer.render(frame, { lighting })` 与 `renderFrameToCanvas` 实装 3D 环境光 + 方向光（契约版本 `JANUARY_3D_RIG_CONTRACT_VERSION = 'january-3d-lighting/1'`），`lighting: null` 逐字节回落无光基线。
- **可执行光照预设**：`samples/lighting-presets/pixel-2d/render.mjs`（2D）与 `samples/lighting-presets/lowpoly-3d/render.mjs`（January 低模 3D）——纯代码程序化场景、零外部贴图素材，固定使用 G1 批准基线系统 **Edge `159.0.4402.78` + SwiftShader** 软件渲染，输出可逐字节复算的 PNG 锚；运行时的临时 bundle 与浏览器 profile 建在系统临时目录并在结束时自动重试清理。

### 6. 非包形态的工程资产

- **Provider 模板**（`templates/engine/` 下四套，各自含 `src/`、`tests/` 和 `page/`）：`december-provider`、`november-provider`、`january-provider`（最小 3D WebGL 页面接线）、`custom-provider`（纯 ENSO 自写 Provider 骨架，只依赖 `@mildwinter/enso`）。
- **只读公开快照样本**：`fixtures/frost-dash`（阶段四样本原样入仓；默认测试配置显式排除 `fixtures/**`，门禁 5 扫描面也有自检防止误把它扫进业务代码统计）。
- **门禁与工具脚本**（`scripts/`）：
  - `scripts/create-game.mjs`：游戏包脚手架，生成 `package.json`、`tsconfig.json`、Provider 源码、测试与最小 `page/` 页面并同步登记 `pnpm-lock.yaml` importer；
  - `scripts/render-sample.mjs`：真实渲染器出占位帧 PNG（软件画布）或 `--serve` 启动本地预览页（打包 `page/main.ts`）；
  - `scripts/validate-assets.mjs`（配 `scripts/lib/asset-compliance.mjs`）：素材来源合规校验，核对 `.meta.json` 出生证明 schema、体积预算（单素材 ≤512KB、单游戏 ≤20MB）与授权字段；
  - `scripts/mutation-check.mjs`（配 `mutation-equivalences.json`）：变异测试执行与等价变异核对脚本；
  - `scripts/verify.mjs`：本地门禁编排脚本（详见第四节）；
  - `scripts/tests/version-registry.test.mjs`：版本总表对账与根目录白名单守卫测试（纯只读）。

---

## 三、最小示例：写一个能被 ENSO 驱动的小状态机

下面这段代码直接实现了 `EnsoProvider` 的五个方法（一个 0～3 的计数器：`add` 加一，`count` 达到 3 后 `actions()` 返回空、`act` 返回 `not-available`，`reset` 归零），并用 `@mildwinter/enso` 的 `validateProvider` 和 `guardProvider` 做协议校验。所有类型与函数均来自已实装的 `@mildwinter/enso` 公开导出（本段代码已实跑通过，输出 `count` 从 `0` 变为 `1`、`frame` 从 `0` 变为 `1`）：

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

> 注：`EnsoFrame` 是品牌类型（`number & { ... }`），自定义 Provider 写 `frame` 时用 `count as EnsoFrame` 显式标注。
>
> 想直接接入物理引擎时，使用各引擎适配包：如 `@mildwinter/december/enso` 的 `createDecemberEnsoProvider`、`@mildwinter/november/enso` 的 `createNovemberEnsoProvider`、`@mildwinter/january/enso` 的 `createJanuaryEnsoProvider`；三消可直接用 `packages/sleet-match3` 的 `createMatch3Provider`。

---

## 四、快速开始与验证命令

### 安装

```bash
pnpm install
```

### 常用命令（与根 `package.json` 的 scripts 一一对应）

| 命令 | 实际执行 | 用途 |
|---|---|---|
| `pnpm typecheck` | `tsc --noEmit` | 全仓 TypeScript 类型检查（约数秒，日常必跑） |
| `pnpm exec vitest run <明确测试文件路径>` | 定向运行指定测试文件 | **日常开发与工单自检的标准测试方式**，例如 `pnpm exec vitest run scripts/tests/version-registry.test.mjs` |
| `pnpm test` | `vitest run` | 运行默认配置收编的全量 vitest 测试（日常不跑） |
| `pnpm verify` | `node scripts/verify.mjs` | 运行门禁 1–3 |
| `pnpm verify:full` | `node scripts/verify.mjs --full` | 运行完整门禁 1–6（仅用于阶段收束一次性验证，不日常重复跑） |

本仓现行验证纪律：工单施工自检、独立审计与日常修复只跑 **`pnpm typecheck` ＋ 带明确路径的定向 `vitest run`**；完整全量 `verify:full` 只在一个阶段全部在册工单闭环后运行一次。`verify:full` 的六道门禁为：

1. **依赖一致性（只读）**：核对 `pnpm-lock.yaml` importer 与各包 `package.json` 依赖逐项一致；
2. **类型 `tsc --noEmit`**：全仓 TypeScript 编译检查；
3. **测试 `vitest run`**：运行 vitest 收编测试；
4. **确定性（同 seed 双跑）**：收集 `determinism.test.ts` 等确定性套件做同种子重复运行比对；
5. **禁裸随机（静态扫描）**：扫描业务源码中的裸 `Math.random` / `Date.now` / `performance.now`（白名单外命中即红，`fixtures/` 只读快照区不在扫描面内）；
6. **门禁 5 扫描面自检**：在临时假仓验证 `fixtures/` 一旦误入扫描面即触发红线，防扫描规则被悄悄弱化。

### 新建一个 Provider 游戏包（脚手架）

在仓库根执行：

```bash
# --engine 可选 december（缺省）/ november / january / custom
node scripts/create-game.mjs my-game --engine november
```

- 在 `games/my-game/` 生成 `package.json`（初始版本 `0.1.0`）、`tsconfig.json`、`src/` Provider 与渲染接线、`tests/` 与最小浏览器页面 `page/index.html`、`page/main.ts`，并把通用避坑与 HUD 约定模板复制为 仓库章程文件；
- 自动在 `pnpm-lock.yaml` 中登记 `games/my-game` importer 以通过门禁 1；
- 查看页面：`node scripts/render-sample.mjs --serve --game my-game`（终端打印 `http://127.0.0.1:<port>/` 地址）；出一张占位帧 PNG：`node scripts/render-sample.mjs --game my-game --out render.png`；
- 定向跑该包测试：`pnpm exec vitest run games/my-game/tests`。

### 光照预设出图与素材合规校验

```bash
# 2D 预设（December / November 光照契约；默认参数即冻结锚）
node samples/lighting-presets/pixel-2d/render.mjs --out pixel-2d.png
# 3D 低模预设（January WebGL3DRenderer，需本机系统 Edge 159.0.4402.78）
node samples/lighting-presets/lowpoly-3d/render.mjs --out lowpoly-3d.png

# 素材出生证明与体积预算校验
node scripts/validate-assets.mjs <你的素材目录>
```

### 版本号怎么查

- 栈发布版本（`0.2.0`）与所有协议/兼容/格式版本的总表见 [`packages/README.md`](packages/README.md) 第四节「现行版本与兼容闸总表」，由各组件包 `package.json` 与源码常量保持一致；
- 运行时兼容闸版本（快照/回放 `version` 比对字段）现行：`NOV_ENGINE_VERSION` `0.9.0`、`DEC_ENGINE_VERSION` `0.9.0`、`JAN_ENGINE_VERSION` `0.5.4`、`RPG_VERSION` `1.0.0`、`TURN_BATTLE_VERSION` `0.6.0`、`FIGHTING_VERSION` `0.6.0`；公开仓已对外发布，影响确定性轨迹、固定步时序、计时/触发/输入或 AI 行为的变更必须升对应引擎兼容闸版本，旧原生记录明确拒收、不自动迁移、不猜解（升级规则见 [`packages/README.md`](packages/README.md) 第五节）。

---

## 五、目录结构

```text
.
├── packages/            # 栈组件包（enso / runtime / shared / december / november / january / playtest / sleet-match3，另含历史实验占位 _eval）
├── templates/           # 四套 Provider 模板（december / november / january / custom-provider）与游戏 AGENTS 模板
├── scripts/             # 脚手架、出图、素材合规、变异测试、本地门禁与脚本测试（scripts/tests/）
├── samples/             # 可执行光照预设（pixel-2d、lowpoly-3d）
├── fixtures/            # 只读公开快照样本（frost-dash）
└── games/               # 脚手架临时生成目录（栈仓不常驻成品游戏包）
```

**游戏包与栈仓的边界（现行规则）**：本仓只承载栈本身（协议、运行时、引擎、共享层、逻辑内核与脚手架）。测试用游戏在验证完成后**定期成批迁出**至 AIGames 的引擎实验区；AIGames 侧另持有一份栈副本供旧仓换引擎与旧游戏回归测试，验证出的栈改进以候选 K 项形式经审查吸收回本仓。因此 `games/` 目录默认只有脚手架说明文件。

---

---

## 六、文档导航（随包组件说明）

> 顶层设计与升级规则、以及每个组件的详细接口与代码示例，都写在 `packages/` 内对应 README 中，不依赖外部文档目录。

- [`packages/README.md`](packages/README.md) — 顶层架构不变量、三类引擎关系、现行版本与兼容闸总表、版本升级规则
- [`enso`](packages/enso/README.md) — ENSO 协议层：五方法、校验与守卫、回放信封
- [`runtime`](packages/runtime/README.md) — 固定步运行时与宿主工具（RunLoop、宿主泵、HTTP 桥、条件推进、观测守卫、桥业务幂等）
- [`shared`](packages/shared/README.md) — 共享工具层 13 个受控子路径与导出清单
- [`december`](packages/december/README.md) — December 等距 2.5D 引擎与 ENSO 适配器
- [`november`](packages/november/README.md) — November 侧视 2D 平台引擎与 ENSO 适配器
- [`january`](packages/january/README.md) — January 3D WebGL 引擎、纯代码建模与 ENSO 适配器
- [`sleet-match3`](packages/sleet-match3/README.md) — Sleet 三消规则内核、turn-based Provider 与 65 关内容包
- [`playtest`](packages/playtest/README.md) — ENSO 策略评测夹具与回合制归因评估
- [`_eval`](packages/_eval/README.md) — 非产品实验脚手架 _eval 说明
- [`LICENSE`](LICENSE) — MIT 开源许可证全文
