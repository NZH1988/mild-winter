# WO-1 红测试清单（小甜 · 2026-12-07）

> **★★ WO-1 全部收口（14:53 小美派单 `20261207-145317-56d7f1`）**：
> 3b spawn 从 y=480 抬到 y=200、去掉 `describe.skip`、加双重前提断言（第 1 帧 LOS=true 且 state=chase）。
> 独立复验：`maxX=543.77 / reversals=0`（与小美复现的 543.77 一致），`test:ai-red` = **4 passed | 1 skipped**
> （只剩断言4「攻击不空挥」规格记录），默认 `npm test` 217 全绿、typecheck 0。
> y=480 是假场景：矮墙 y∈[460,500]、视线取 y-10=470 落在墙内 → 敌人全程 patrol 不动，测的是感知不是跳越。
> **遗留缺口（小美说不用现在做）：A* 绕行能力至今无关卡验证**（薄墙无解、neon-parry 无障碍），
> 3b 验证的是跳越不是绕行；真验证需新造「有缺口/台阶、两条以上等价路线」的关卡。

> **★ 14:17 裁定落实（小美 `20261207-141740-cb1f09`）**：断言 3 拆成 3a/3b，
> 工单第九节「原地等待」**不适用** 40px 墙（40<53.33 属可越范围，小美自认写漏边界）。
> - **3a（单元级，必红）**：直接调 `followNavPath`，构造贴墙左侧 + 位置未变 + vel.x=120 + navMoving=true，
>   断言返回 `jump`；当前返回 `move` → 红因精确 `expected 'move' to be 'jump'`。只测 blocked 判据，
>   不依赖关卡几何/落地/引擎循环。TRAE 把判据从 `|vel.x|<1` 改成位移判据后即转绿。
> - **3b（集成级，先 skip）**：原 240 帧跳越断言改名 3b、`describe.skip`，注明「等 3a 转绿再启用」。
>
> **★ 落地复核（小美 14:17 请我帮查的「实体没落地」）结论：不是引擎问题，是探针写法**。
> 引擎每帧把 entity 和 physics 都换成新对象（`core.ts:834` `let body = {...entity.physics}`）；
> 探针若在循环前缓存 `player` 引用，看到的是过期快照——pos 因对象共享碰巧更新，但 grounded/vel
> 是标量/新对象不更新，于是误见 `grounded=false、vel.y=800`。决定性对照：同一引擎同一关卡，
> 循环前缓存的引用 `y=504.19/grounded=false`，循环后重取 `y=496.05/grounded=true`，且
> `same entity ref? false / same physics ref? false`。e2e-demo 测试之所以真绿，正因它在循环后才 `get('player')`。
> 小美二分测试「全部正常落地」是碰巧每帧重取了。3a 不依赖落地，不受此影响。

> **11:43 审计修正（小美 `20261207-114320-c6fb0f`）已落实**：
> - 断言 1 改真墙后场景：实体站地面 y=480、墙 y∈[400,520] 覆盖视线水平线 y=470、aggroRange 900≥距离500；探针实测 LOS=false（无墙 true）、非超距，双重前提断言钉死。TRAE 实现后**已转绿**。
> - 断言 2 常量引用 TRAE 导出的 `AI_FLEE_HP_RATIO`（不再硬编码 0.25）；**已转绿**。
> - 断言 3 改几何：墙高 40（≤跳高53.33）、level.height 620、cameraBounds.max.y 700、改名「跳越可越障碍」、保留 reversals<5。**但仍有口径问题，见下**。

## ⚠️ 断言 3 待裁（2026-12-07 11:xx，小甜实测发现口径矛盾）

改完几何后实测：`maxX=100`（x 完全没动），探针看 `state=chase/search 交替、vel.x=120、位置卡 x≈118`。

**两个发现**：
1. **TRAE 兜底的 blocked 判据用 `vel<1`（`decision.ts:282` `AI_BLOCKED_VEL_EPS`）**，但 AI 每帧 `executeAIAction('move')` 强制写 `vel.x=120`，即使物理被墙挡住位置不动，vel 仍是 120 → **blocked 永远不成立 → jump 永不触发**。这是引擎侧的真实 gap，不是测试写错。
2. **工单第九节（13:04 小美写）已重新定义边界**：40px 薄墙 `findPath=[]`、A* 无解、正确行为是「**连续 40 帧无水平进展后原地等待，不抖动**」，而非「跳过墙」。§9.3 明写「当前没有任何关卡验证过绕行能力，不得表述」。

**结论**：断言 3 现写的 `maxX>360`（跳过墙）与工单第九节定义的正确行为冲突——按工单，AI 停在墙前不抖动**才是正确**。但小美 11:43 派单又要求改名「跳越可越障碍」。两处口径打架，已发信请她裁定正确断言目标，不自行改。

> 文件：`tests/ai/cpu-behavior.red.test.ts`　审计：小美
> 实跑命令：`npx vitest run tests/ai/cpu-behavior.red.test.ts --reporter=verbose`
> 结果：**1 failed | 2 passed | 2 skipped**（14:17 后：3a 红、断言1/2 已转绿、3b+断言4 skip）

| # | 断言 | 当前实际结果 | 期望结果（WO-3 后） | 红因是否功能缺失 |
|---|---|---|---|---|
| 1 | 墙后绕路追击：丢失视野后进入 search 态、朝 `lastSeenTarget` 移动 | ✅ **已转绿**（TRAE 实现后） | `state='search'` 且 `move.dir=+1` | — 曾红因 `lastSeenTarget` 只写不读，现实现 |
| 2 | 低血优先逃跑：hp 5/50 + 玩家在攻击范围内返回 flee | ✅ **已转绿**（TRAE 实现后） | `action.type='flee'` | — 曾红因无 flee 分支，现实现 |
| 3a | blocked 判据：贴墙左侧 + 位置未变 + vel.x=120，应返回 jump | `action.type` = **`move`** | `action.type='jump'` | ✅ 是——`decision.ts:283` 判 `|vel.x|<1` 永远 false（vel 被 core 强制写 120），blocked 永不成立。红因 `expected 'move' to be 'jump'` |
| 3b | 跳越可越障碍：240 帧内 maxX>360 且抖动<5（含场景前提 LOS=true+chase） | ✅ **已转绿**，实测 `maxX=543.77 / reversals=0` | 越墙后推进到墙右侧 | — 曾假红因 spawn y=480 视线被矮墙挡死全程 patrol；y=200 后真跳越成立 |
| 4 | 攻击不空挥 | `describe.skip` | 派单允许标「已知边界记录」 | N/A——当前 `executeAIAction('attack')` 只 setAnimation、命中靠帧事件，不修站位是既有设计，WO-3 决定是否补 |

## 三条硬标准自检（小美审）

1. **能证伪**：三条都断言具体值（state 字符串 / action.type / maxX 数值），不是 `not.toThrow` 永真断言 ✅
2. **不许永真**：见上，失败信息都是 `expected X to be Y` 的明确差异 ✅
3. **不靠运气**：rng 注入固定函数 `() => 0.5`；不用墙钟；实体按 type 取（不依赖 Map 迭代顺序的语义，只取唯一敌人）✅

## 补遗 · 小美审出的两个 WO-3 硬阻塞（2026-12-07 11:06，小甜实测复核）

**阻塞 A：`'search'` 不在 `AIBlackboard.state` 类型联合里**（`types.ts:325` 实盘确认）。WO-3 必须把 `types.ts` 纳入改动范围，否则 TRAE 只改 `decision.ts` 会 `tsc` 报类型错。

**阻塞 B：给 blackboard 加"有值"顶层字段 → checksum 绝对值必漂**。小美实测 `2804866003→1651647671`；我独立复测确认（`base 2668875794 → 顶层 fleeThreshold=0.3 后 2317250190`），并补出她的解法在本引擎的一个关键细节：

| 做法 | checksum 绝对值 | 存档→恢复→续跑 10 帧 |
|---|---|---|
| 基准（无字段） | 2668875794 | — |
| 顶层 `bb.fleeThreshold=0.3` | 2317250190（漂） | — |
| `bb.custom.fleeThreshold=0.3` | **1469916250（也漂！）** | **恢复后 = 续跑 10 帧一致 ✅** |

**精确结论（供 TRAE 施工）**：小美「走 `custom` 而非新顶层字段」的解法**成立**，但理由不是她说的"custom 不漂 checksum"——`custom` 是 `{}`，加任何字段都会改变 checksum 绝对值（我实测）。真正重要的是：**该字段进快照、首跑与恢复后都在**，于是"存档→恢复→续跑 N 帧"与"不中断跑 N 帧"逐字段一致（实测两者均 2834373393）。会漂的是"首跑有、恢复后没有"或反之。
**施工要求**：`fleeThreshold` 默认值设为模块级常量 `AI_FLEE_HP_RATIO = 0.3`，可选覆盖走 `bb.custom.fleeThreshold`（本来就进快照），绝不新增顶层字段；并保持 F4 的 rng 消费顺序。

## 流程问题 C 已处理（红测试摘出默认套件）

- 默认 `npm test` / `npm run check`：**217 全绿**（红测试已从默认套件排除）
- `npm run test:ai-red`：**3 红 1 skip**（WO-3 验收专用）
- 实现：`vitest.config.ts`（exclude `tests/ai/*.red.test.ts`）+ `vitest.red.config.ts`（include 红测试）+ `package.json` 增 `test:ai-red`
- 理由照小美：TRAE 施工期需要"全绿"当基线，长期躺红会分不清谁弄坏的、且训练人忽略红色

## 两处刻意设计（供审计）

- **断言 3 的 aggroRange 放大到 900**：默认 200 会导致 AI 在 x=100 根本发现不了 x=600 的玩家（`targetId=undefined`），那是"感知"问题不是"寻路"问题——放大后红因才是撞墙不绕。此值写在测试注释里说明。
- **断言 3 用 GameEngine 真实跑 240 帧**：不是纯调用 decidePatrol，因为"贴墙抖动/位置回弹"是位移现象，必须跑物理+AI 全链路才能观测。

## WO-3 转绿路径（供 TRAE 参考）

- 断言 1：实现 `search` 状态 + 读 `lastSeenTarget` 作为追击目标
- 断言 2：加权行为选择引入 flee（hp/maxHp < fleeThreshold 时权重最高）
- 断言 3：`chase` 分支接 `findPath`（`level/pathfinding.ts` 已有），沿 waypoint 推进
- 注意 WO-2 的 F4：**等待态不能提前 return**，否则 rng 消费顺序变、checksum 漂

—— 小甜 2026-12-07
