# @mildwinter/december · December（腊月）等距 2.5D 引擎 / Isometric 2.5D Engine

- **版本 / Version**：`0.2.0`
- **快照兼容闸版本**：`DECEMBER_ENGINE_VERSION = '0.9.0'`（同值别名 `DEC_ENGINE_VERSION`）
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/shared`
- **入口 / Entries**：`@mildwinter/december`（引擎本体）与 `@mildwinter/december/enso`（ENSO 适配器子路径）

## 中文说明

### 1. 世界形态与渲染

- **定位**：等距／俯视、平面、八方向与斜向运动的物理引擎（等距 2.5D 形态，`realtime` 连续积分，固定步 `PHYSICS_DT`）。
- **渲染**：`render(ctx, state, options?)` 等距 Canvas 渲染（地形、深度排序 `entityDepthKey`、视差层、精灵表 `loadSpriteSheet` / `SpriteSheet` 动画 `playClip` / `stepAnimation`），支持 2D 光照（`litSurface` 接口与 `@mildwinter/shared/renderer` 重导出的 `directionFrom` / `prepareLighting` / `beginLightPass` / `checkLitSurface`）。
- **物理与碰撞**：AABB／宽相（`aabbFromBody`、`aabbOverlap`、`broadphaseTiles`）、`collideBodyVsTiles`、`integrate`、射线与弹道（`rayAabbEntry`、`segmentAabbEntry`、`sweepProjectile`）、网格寻路 `findPath`。
- **玩法子模块**：战斗（`createCombatState`、`resolveCombat`、`castHitscan`、`evaluateCombo` 连段）、Boss 阶段（`syncBossPhases` / `resolveBossPhaseConfig`）、掉落拾取（`createLootState` / `validateLootState`）、RPG（`RpgProfile` / `RPG_VERSION`）、寻路与 AI 预设（`AI_PRESETS`、`updateAI`）、回合战子模块 `TurnBattle`（独立回放兼容版本 `TURN_BATTLE_VERSION = '0.6.0'`）。
- **确定性存档/回放**：`encodeCampaignSnapshot` / `decodeCampaignSnapshot` / `decemberCampaignCodec` 存档信封与受管 PRNG 回放封装；快照 `version` 装载时校验，不符拒绝。

### 2. ENSO 适配器（`@mildwinter/december/enso`）

- 工厂 `createDecemberEnsoProvider(engine, options)` 或类 `new DecemberEnsoProvider(engine, options)`；常量 `DECENSO_ACTION_KINDS`、错误类 `DecProjectionError` 与 `EnsoInvalidSeedError`（非法种子抛 `code: 'invalid-seed'`）。
- `DecemberEnsoOptions`：
  - `stepSeconds`（**必填**）：由调用方声明的固定步长（秒），写入 `describe().summary`，引擎常量不焊死进契约；
  - `seed`（可选）：初始种子（缺省取引擎当前种子）。
- 语义投影保证：不直接把内部物理簿记字段原样倒进 AI 快照；`actions()` 提供全集，可用性判定在 `act()`（`unknown-kind` / `invalid-params` / `not-playing` / 前置不满足等结构化拒绝）。
- 辅助导出：投影读取器 `readNumber` / `readString` / `readPoint` / `readBossState` 等（主要供适配器与测试复用）。

### 3. 最小可运行示例

```ts
import { GameEngine, PHYSICS_DT, vec3, type IsoLevelConfig } from '@mildwinter/december';
import { createDecemberEnsoProvider, DECENSO_ACTION_KINDS } from '@mildwinter/december/enso';

const width = 8;
const height = 8;
const level: IsoLevelConfig = {
  id: 1, name: 'demo', width, height, tileSize: 64,
  tiles: Array.from({ length: width * height }, () => ({ type: 'floor', height: 0 })),
  spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }],
  depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
};

const engine = new GameEngine(level, 7);
const provider = createDecemberEnsoProvider(engine, { stepSeconds: PHYSICS_DT });

console.log('id:', provider.describe().id, 'kinds:', DECENSO_ACTION_KINDS.length);
console.log('initial frame:', provider.snapshot().frame);
provider.reset({ seed: 7 });
console.log('after reset frame:', provider.snapshot().frame);
```

### 4. 测试与模板

- 本包定向测试：`pnpm exec vitest run packages/december/tests`
- 开箱模板：`templates/engine/december-provider/`（含最小页面与 Provider 接线）。

---

## English

`@mildwinter/december` is the isometric / top-down 2.5D continuous-physics engine of Mild Winter (`realtime`).

- **Engine**: `GameEngine`, tile world (`worldToTile`, `getTileAt`), AABB physics (`aabbOverlap`, `collideBodyVsTiles`, `broadphaseTiles`), raycasts/projectiles (`rayAabbEntry`, `sweepProjectile`), `findPath`, combat (`resolveCombat`, `evaluateCombo`), boss phases, loot, RPG (`RPG_VERSION` `'1.0.0'`) and `TurnBattle` (`TURN_BATTLE_VERSION` `'0.6.0'`).
- **Renderer**: isometric `render(ctx, state)` with depth sorting, parallax layers, sprite sheets and the shared 2D lighting contract (`prepareLighting`, `beginLightPass`, `checkLitSurface`, `directionFrom`). Lighting never mutates simulation state.
- **Persistence / replay**: `encodeCampaignSnapshot`, `decodeCampaignSnapshot`, `decemberCampaignCodec`; snapshot compatibility gate `DECEMBER_ENGINE_VERSION` (`'0.9.0'`, alias `DEC_ENGINE_VERSION`) is checked explicitly on load.
- **ENSO adapter** (`@mildwinter/december/enso`): `createDecemberEnsoProvider(engine, { stepSeconds, seed? })` / `DecemberEnsoProvider` (`DECENSO_ACTION_KINDS`, `DecProjectionError`, `EnsoInvalidSeedError`). `stepSeconds` is declared by the caller so engine constants are not hard-coded into the protocol contract.

Run tests with `pnpm exec vitest run packages/december/tests`.
