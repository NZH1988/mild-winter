# Provider 模板 · 使用说明

三份文件，一个最小骨架：

| 文件 | 作用 |
|---|---|
| `provider.ts` | 填 TODO 就能用的 `EnsoProvider`（最小可跑，带 TODO 注释） |
| `provider.test.ts` | 验证模板可用的最小测试（4 条） |
| `README.md` | 本文件：怎么用、为什么这么写 |

模板**只给骨架，不带完整游戏逻辑**；也不绕过协议——五方法、版本校验、确定性语义一概照 `docs/01-ENSO协议规范.md` §4 走。

---

## 怎么用（复制到项目后即可跑）

1. 建目录：`<你的游戏>/src/` 和 `<你的游戏>/tests/`。
2. 复制：`provider.ts` → `<你的游戏>/src/provider.ts`；`provider.test.ts` → `<你的游戏>/tests/provider.test.ts`。
3. 改 `provider.ts` 里所有 `TODO`：动作全集 `KINDS`、`id`、`timeModel`、`summary`、`snapshot().state`、`actions()`、`act()` 结算、`reset()` 的种子复位。
4. 验证（在仓库根执行）：

```bash
node node_modules/vitest/vitest.mjs run <你的游戏>/tests/provider.test.ts
node node_modules/typescript/bin/tsc --noEmit
```

看到 `4 passed`、tsc 无输出即可。日常提交前跑全仓 `tsc --noEmit` 与本包定向测试（`vitest run <明确测试路径>`）即可，全量 `verify` 只在阶段收束运行。

**为什么 import 不用改**：`@mildwinter/enso` 是 pnpm workspace 包名，复制到任意包下都由 workspace 解析，与目录深度无关。测试文件必须放 `tests/` 子目录——本仓 vitest 只收录 `packages/*/tests/**/*.test.ts` 与 `packages/*/examples/**/tests/**/*.test.ts`，放错目录不会被跑到。

---

## 为什么这么写（五方法逐条）

- **`describe()`**：`ensoVersion` 直接引用 `ENSO_VERSION` 常量，不写死字符串；`actionKinds` 从 `KINDS` 展开，与 `actions()` 同源，避免"声明了却发不出"的漂移。做不到确定性就如实写 `deterministic: false`——不许沉默地不确定。
- **`snapshot()`**：逐字段显式构造，`state` 只放完整、可 JSON 序列化的事实；表现数据（颜色、纹理、动画进度）一律不进。
- **`actions()`**：只读、按当前状态枚举可执行动作；空数组表示"无事可做"而非错误。
- **`act()`**：返回 `ok` 只表示受理。回合制在决策点直接结算；实时制要把意图排队、下一固定步消费（真实样例见 `packages/enso/examples/bouncing-ball/src/provider.ts`）。拒绝必须带标准原因码（`not-playing` / `unknown-kind` / `not-available` / `invalid-params` / `precondition` …），自定义原因用 `x-` 前缀。
- **`reset()`**：清状态、清意图、复位随机源；同 seed 必得同样开局。

---

## 八个最小反例（最该教的地方）

骨架保持最小，但下面几种情形在真实项目里最容易摔。反例素材全部取自真仓库 `docs/语义投影正反例.md`，不是编的教学例。

**1. 集合出口要显式排序**（否则 AI 读到的顺序依赖引擎遍历序）：

```ts
// 反例：entities: activeEntities.map(...)   ← 顺序不确定
// 正例：
entities: [...activeEntities].sort((a, b) => a.id - b.id).map((e) => ({ id: e.id, hp: e.hp })),
```

**2. 可选字段不能写 `undefined`**（键存在但值为 undefined 会让标准 codec 整份拒收；W-126 里栽过四次）：

```ts
// 反例：{ aimTarget: value }   ← value 可能是 undefined
// 正例：条件展开，没值就不写这个键
{ score: this.#score, ...(value !== undefined ? { aimTarget: value } : {}) },
```

**3. 嵌套对象要逐字段映射，不能整对象扩散**（整扩散会让引擎加一个键就静默改变 AI 契约）：

```ts
// 反例：position: { ...entity.pos }
// 正例：
position: { x: entity.pos.x, y: entity.pos.y },
```

**4. 语义单位写进字段名**（`cooldown` 这种名字 AI 猜不出单位）：

```ts
// 反例：{ cooldown: 87 }        ← 87 是什么？帧？秒？
// 正例：
{ cooldownSeconds: 87 / 60 },   // 或 { cooldownFrames: 87 } / { dashReady: false }
```

**5. 不要从引擎 `meta` 袋里用类型断言掏状态**（引擎重构 `meta` 结构时不报错，只静默吐 `undefined`）：

```ts
// 反例：bossPhase: (entity.meta.boss as { phase?: number }).phase
// 正例：把该事实提升为引擎/游戏的一等状态，适配器直读一等字段
bossPhase: entity.bossPhase,
```

**6. 兜底中间 schema 要取出即校验、失败即抛**（引擎短期改不动时的桥，不是家）：

```ts
// 反例：读 meta 内部再套类型断言硬转，失败静默出 undefined
// 正例：定义稳定中间 schema，逐字段严格校验，失败即抛，并给引擎侧开升级工单
const raw = entity.meta?.boss;
if (!raw || typeof raw.phase !== 'number') throw new Error('boss phase 不可读'); // 不许吐半份事实
bossPhase: raw.phase,
```

**7. 引擎常量不得焊进契约**（`PHYSICS_DT` 是引擎实现细节，改步长就改了 AI 的帧号体系）：

```ts
// 反例：frame: Math.round(engine.state.time / PHYSICS_DT)
// 正例：Provider 自己维护逻辑帧计数，或直读一等决策点序号；换算只留在引擎内部
frame: this.#frame,   // 逻辑时钟由 Provider 定义（01 §4.2）
```

**8. 赋值建键同样算写进去**（W-126 四处里三处是这种，比字面量更贵）：

```ts
// 反例：obj.field = undefined        ← 键被创建，值为 undefined
// 反例：obj.field ||= inherited       ← inherited 为 undefined 时照样建键
// 反例：{ ...a, ...b }                ← b 里的 undefined 键一并合并进来
// 正例：没值就 delete，或干脆不写这个键；构造时用条件展开
obj.aimTarget = value;
if (obj.aimTarget === undefined) delete obj.aimTarget;   // 或一开始就不写
state: { score: s, ...(value !== undefined ? { aimTarget: value } : {}) },
```

反例素材全部取自真仓库 `docs/语义投影正反例.md`（规则一/二/四/五/六）与 W-126 四次 `undefined` 落点，不是教学编的。这几条合起来仍是一份骨架——不是"怎么开始"，是"开始之后哪里会摔"；都属"模板不得绕过协议"的自然延伸，不是新增功能。
