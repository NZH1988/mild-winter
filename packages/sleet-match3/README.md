# @mildwinter/sleet-match3 · Sleet 三消规则内核与 ENSO Provider / Match-3 Rule Kernel

- **版本 / Version**：`0.2.0`
- **PRNG 算法标识**：`MATCH3_PRNG_ALGORITHM_VERSION = 'shared-mulberry32-lemitre-v2'`（底座为 `@mildwinter/shared/prng` 的 `createRandom`）
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/shared`
- **入口 / Entry**：`@mildwinter/sleet-match3`（`./src/index.ts`）

## 中文说明

### 1. 定位与收录关系

本包是 **Sleet（雨夹雪）非物理规则引擎族**的首个成员：**没有连续物理积分**，棋盘按离散的交换动作结算并级联到稳态。它同时提供：
1. **纯函数规则内核**（`src/kernel/`）：纯 JSON 状态 `Match3State`、受管 RNG、无渲染/无 DOM 依赖；
2. **`turn-based` ENSO Provider**（`src/provider/`）：`createMatch3Provider(config, seed?)`；
3. **协议回放辅助**（`src/replay/`）：记录、重演校验与信封包装；
4. **65 关内容包**（`src/content/`）：`LEVEL_TOTAL = 65` 的内置关卡生成与可解性/贪心模拟工具。

### 2. 内核规则与导出（只列真实导出）

- **棋盘与匹配**：`findMatches`（识别 `>=3` 连并合并十字/T 形 run）、`findValidSwaps`、`enumerateSwaps`、`legalSwapCount`、`isAdjacent`、`swapBoard`、`swapCreatesMatch`、`classifySwap`、`hasAnyMatch`、`boardHasNoMatchAndSwap`。
- **结算与下落**：`applyAction`、`resolveBoard`（消除计分与覆盖物扣层）、`collapse`（按列压缩 + 顶部补新）、`settleState`（级联结算到稳态）、`shuffleBoardBounded`（死局有限次数/有限试洗上限洗牌）。
- **计分**：`matchScore`、`swapGain` 与默认计分参数 `DEFAULT_SCORING`（计分公式参数化到 `config.scoring`）；覆盖物命中加分与移除规则在 `resolveBoard` 内实现。
- **状态与提示**：`cloneBoard`、`configFromState`、`createInitialState`、`assertStateJsonRoundtrip`、`isSteadyState`、`computeHint`（贪心眼前收益最大的只读提示）、`toSwapAction`、`KERNEL_REJECT_REASONS`、常量 `EMPTY` 与 `MAX_SEED`。
- **配置 `Match3Config`**：`width` / `height`、`gemTypes`（3～8 种）、`targetScore`、`maxMoves`（0 表示不限步）、`maxShuffles`（0 表示禁止洗牌）、`levelId`、`difficulty`（`'easy' | 'medium' | 'hard' | 'expert'`）、`seed`（`[0, Number.MAX_SAFE_INTEGER]`，初始化按 `seed >>> 0` 折叠）、可选 `obstacles` / `scoring` / `maxShuffleAttempts`（默认 60）/ `initialBoardAttempts`（默认 40）/ `cellRefillGuards`（默认 60）。
- **终局顺序与原因**：先判 `won`（分数达标，`endReason: 'target-score'`，最后一步压线赢有效）→ 再判步数耗尽（`moves-exhausted`）→ 再处理死局洗牌（洗牌额度与试洗均耗尽则 `lost` / `deadlock`）。

### 3. ENSO Provider 契约

- `createMatch3Provider(config, seed?)` 返回标准 `EnsoProvider`（`describe().id` 为 `MATCH3_PROVIDER_ID`，`timeModel` 为 `'turn-based'`）。
- **动作**：唯一动作 `kind: 'swap'`，参数 `{ fromX, fromY, toX, toY }`。
- **拒绝原因全序**：`unknown-kind`（非 `swap`）→ `invalid-params`（参数缺失/非整数/越界/非相邻等非法参数）→ `not-playing`（已终局）→ `not-available`（相邻但交换不成连等当前不可受理动作）。前序命中即返回对应拒绝，不串位。
- **原子步进**：级联消除、下落补新、死局洗牌全部在单次 `act` 内完成到稳态；每成功 `act` 一次 `frame` 加 1（动画中间态不暴露给协议快照）。

### 4. 回放与关卡内容

- 回放：`recordMatch3Replay` / `replayMatch3` / `validateMatch3Replay` / `assertMatch3ReplayFile` / `wrapMatch3Replay` / `unwrapMatch3Replay` / `stableStringifyReplayFile` 与元信息/时钟工厂 `createMatch3ReplayMeta` / `createMatch3ReplayClock`。
- 内容包：`getLevel(id)` / `generateLevel(...)` / `generateAllLevels()` / `DIFFICULTY_SPEC` / `DIFFICULTY_ORDER` / `LEVEL_COUNTS` / `LEVEL_TOTAL` / `TARGET_SCORE_RATIO` / `DEFAULT_BASE_SEED`，以及可解性检查 `isSolvable` 和确定性贪心模拟 `simulateGreedy`（可用于关卡自检与回合制策略基线）。

### 5. 最小可运行示例

```ts
import { createMatch3Provider } from '@mildwinter/sleet-match3';

const p = createMatch3Provider({
  width: 8, height: 8, gemTypes: 6,
  targetScore: 500, maxMoves: 20, maxShuffles: 3,
  levelId: 1, difficulty: 'easy', seed: 42,
}, 42);

const legal = p.actions();
const first = legal[0];
console.log('offered actions:', legal.length, 'phase:', p.snapshot().status.phase);
if (first) {
  const res = p.act(first);
  console.log('act ok:', res.ok, 'frame after act:', p.snapshot().frame);
}
p.reset({ seed: 42 });
console.log('frame after reset:', p.snapshot().frame);
```

### 6. 测试

- 本包定向测试：`pnpm exec vitest run packages/sleet-match3/tests`

---

## English

`@mildwinter/sleet-match3` is the first member of the Sleet non-physics (discrete rule) family: a pure-function match-3 kernel, a `turn-based` ENSO provider, protocol replay helpers and a built-in 65-level content pack (`LEVEL_TOTAL = 65`).

- **Pure JSON kernel**: `findMatches`, `findValidSwaps`, `classifySwap`, `applyAction`, `resolveBoard`, `collapse`, `settleState`, `shuffleBoardBounded` (bounded attempts), `computeHint` (read-only), `cloneBoard`, `assertStateJsonRoundtrip`. All randomness goes through `createRandom` (`shared-mulberry32-lemitre-v2`).
- **`createMatch3Provider(config, seed?)`**: `turn-based` `EnsoProvider` with a single action kind `swap` (`{ fromX, fromY, toX, toY }`). Cascades, refills and deadlock shuffles settle atomically inside one `act`; `frame` increments by 1 per successful `act`. Rejection precedence: `unknown-kind` → `invalid-params` → `not-playing` → `not-available`.
- **Win/end order**: `won` (`target-score`, exact last-move win counts) → `moves-exhausted` → deadlock shuffle → `lost` (`deadlock`).
- **Content & replay**: `getLevel`, `generateLevel`, `generateAllLevels`, `DIFFICULTY_SPEC`, `isSolvable`, `simulateGreedy`, and `recordMatch3Replay` / `replayMatch3` / `wrapMatch3Replay` / `unwrapMatch3Replay` / `validateMatch3Replay`.

Run tests with `pnpm exec vitest run packages/sleet-match3/tests`.
