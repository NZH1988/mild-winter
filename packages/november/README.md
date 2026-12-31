# @mildwinter/november · November（冬月）侧视 2D 引擎 / Side-View 2D Platform Engine

- **版本 / Version**：`0.2.0`
- **快照兼容闸版本**：`NOV_ENGINE_VERSION = '0.8.2'`
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/runtime`、`@mildwinter/shared`
- **入口 / Entries**：`@mildwinter/november`（引擎本体）与 `@mildwinter/november/enso`（ENSO 适配器子路径）

## 中文说明

### 1. 世界形态与渲染

- **定位**：侧视、重力、平台与平面运动（2D 横版动作、平台跳跃与格斗形态），`realtime` 连续积分；固定步长由 `PHYSICS_DT`（对应 `FRAME_RATE` / `FRAME_DT`）决定，不支持自定义 `fixedDt`（传入不同值会在构造期直接抛错，不静默忽略）。
- **渲染**：`Canvas2DRenderer`（`createRenderer` 工厂），支持 2D 光照契约（`beginLightPass` / `prepareLighting` / `checkLitSurface` / `directionFrom` 重导出自 `@mildwinter/shared/renderer`），光照只改像素不改快照真值。
- **物理与平台**：`integrateBody`、`integratePlatform`、AABB／圆形／多边形碰撞（`aabbAABB`、`circleAABB`、`polygonPolygon`）、单向平台 `checkOneWayPlatform`、推箱 `resolvePushboxes`、射线 `rayAABB` 与 `raycastGrid`。
- **玩法与 AI 子模块**：战斗与手感（顿帧 `tickHitPause`、屏幕震动 `tickScreenShake`、硬直 `calculateHitstun`、击退 `calculateKnockback`、状态效果 `applyStatusEffect`）、格斗子模块 `FightMatch` / `FightActionBuffer`（独立回放版本 `FIGHTING_VERSION = '0.6.0'`）、行为树（`SequenceNode` / `SelectorNode` / `BehaviorTreeBuilder` / `buildBehaviorTreeFromConfig`）、AI 决策与寻路（`decideAI` / `decidePatrol` / `decideRanged` / `bakeNavigationGrid` / `findPath`）、RPG（`RPG_VERSION` `'1.0.0'`）。

### 2. ENSO 适配器（`@mildwinter/november/enso`）

- 工厂 `createNovemberEnsoProvider(engine, options?)` 或类 `new NovemberEnsoProvider(engine, options?)`；常量 `NOVEMSO_ACTION_KINDS`、错误类 `NovProjectionError`、`EnsoInvalidSeedError`（非法种子抛 `code: 'invalid-seed'`）。
- `NovemberEnsoOptions.seed`（可选）：初始种子，缺省取 `engine.state.seed`；`reset({ seed })` 支持同种子重开与合法异种子重建开局。
- 语义投影特性：实体全量透出（不静默截断到 16 个）、`hitPause` 投剩余帧数值、`special` 动作名统一；AI 快照不出现引擎专有簿记键。

### 3. 最小可运行示例

```ts
import { GameEngine, type LevelConfig } from '@mildwinter/november';
import { createNovemberEnsoProvider, NOVEMSO_ACTION_KINDS } from '@mildwinter/november/enso';

const level: LevelConfig = {
  id: 'demo', name: 'demo', width: 2000, height: 600,
  gravity: { x: 0, y: 1500 },
  spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
  staticColliders: [{
    id: 'ground', aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
    friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
  }],
  platforms: [], triggers: [], parallaxLayers: [],
  cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } }, cameraLerp: 0.1, music: 'm',
};

const engine = new GameEngine({ level, seed: 7 });
const provider = createNovemberEnsoProvider(engine);

console.log('id:', provider.describe().id, 'kinds:', NOVEMSO_ACTION_KINDS.length);
console.log('initial frame:', provider.snapshot().frame);
provider.reset();
console.log('after reset frame:', provider.snapshot().frame);
```

### 4. 测试与模板

- 本包定向测试：`pnpm exec vitest run packages/november/tests`
- 开箱模板：`templates/engine/november-provider/`。

---

## English

`@mildwinter/november` is the side-view 2D platform / gravity engine (`realtime`).

- **Fixed timestep**: `PHYSICS_DT` is fixed; passing a conflicting `fixedDt` throws at construction instead of being silently ignored.
- **Physics & gameplay**: `integrateBody`, AABB/circle/polygon collision, one-way platforms, pushboxes, raycasts (`rayAABB`, `raycastGrid`), combat & game feel (`tickHitPause`, `tickScreenShake`, `calculateHitstun`, `applyStatusEffect`), fighting submodule (`FightMatch`, `FIGHTING_VERSION` `'0.6.0'`), behavior trees (`BehaviorTreeBuilder`, `SequenceNode`, `SelectorNode`) and AI navigation (`findPath`, `bakeNavigationGrid`).
- **Rendering**: `Canvas2DRenderer` (`createRenderer`) with 2D lighting support (`prepareLighting`, `beginLightPass`, `checkLitSurface`); lighting is presentation-only.
- **ENSO adapter** (`@mildwinter/november/enso`): `createNovemberEnsoProvider(engine, { seed? })` / `NovemberEnsoProvider` (`NOVEMSO_ACTION_KINDS`, `NovProjectionError`, `EnsoInvalidSeedError`). Snapshots project all entities without silent truncation and hide internal physics bookkeeping keys. Snapshot compatibility gate `NOV_ENGINE_VERSION` is `'0.8.2'`.

Run tests with `pnpm exec vitest run packages/november/tests`.
