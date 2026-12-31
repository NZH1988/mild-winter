# @mildwinter/january · January（正月）3D WebGL 引擎 / 3D WebGL Engine

- **版本 / Version**：`0.2.0`
- **快照兼容闸版本**：`JAN_ENGINE_VERSION = '0.5.4'`（快照另含 `RPG_VERSION = '1.0.0'` 校验）
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/shared`
- **入口 / Entries**：`@mildwinter/january`（引擎本体、渲染、建模与物理）与 `@mildwinter/january/enso`（ENSO 适配器子路径）

## 中文说明

### 1. 世界形态、物理与渲染

- **定位**：3D 透视、体积、地面与射线的物理引擎（`realtime` 连续积分）。`new GameEngine(level, options)` 的 `options.seed` **必填**（安全整数），引擎不内置默认种子。
- **物理**：`createPhysicsBody`、`integrateBody`、`resolveBodyColliders`、`sweepAabb` / `sweepObbAabb`（OBB/AABB 分离轴 `obbAabbOverlap` / `obbVertices`）、AABB 射线查询 `rayAabb`（**必须传有限的 `maxDistance`**，缺省无界距离会产生无效数值）、`rayFromCamera`、视线判断 `hasLineOfSight`。
- **渲染**：`WebGL3DRenderer`（真实 WebGL 渲染，`render(frame, { lighting })` 与 `renderFrameToCanvas`）、GLB 解析 `parseGLB` / `readGLBJson` 与模型绘制（`setModel` 支持替换模型并正确管理资源）；3D 光照契约 `JANUARY_3D_RIG_CONTRACT_VERSION = 'january-3d-lighting/1'`（`prepareLighting3D`，`lighting: null` 逐字节回落无光基线）。
- **纯代码建模与 GLB 工具（`src/model-tools/`，由根入口导出）**：`buildGLB` / `parseGLB`（导出与解析 GLB 二进制，含 `GLB_UINT16_VERTEX_LIMIT` 顶点上限提示）、`boxMesh`、`torus`、`pipeBetween`、`tubeAlong`、`meshFromParts`、`polishMesh`、`transformMesh` 等几何处理与取景工具（`orbitReviewShots` 等）。单图元控制在 `MODEL_MAX_SUBMESH_VERTICES` 上限内即可零外部素材生成 3D 模型。
- **玩法子模块**：战斗与技能（`resolveCombat`、`activeAttackHitboxes`、`tryUseSkill`、`startReload`、`tickWeaponState`）、相机（`createCamera3D`、`cameraOrbit`、`resolveCameraPose`）、AI 行为（`chase` / `attack` / `flee` / `patrol` / `idle` 与 `updateAI`）、RPG（`RpgProfile`）。

### 2. ENSO 适配器（`@mildwinter/january/enso`）

- 工厂 `createJanuaryEnsoProvider(engine, options?)` 或类 `new JanuaryEnsoProvider(engine, options?)`；常量 `JAN_ENSO_ACTION_KINDS`、错误类 `JanProjectionError`、`EnsoInvalidSeedError`。
- `JanuaryEnsoOptions.seed`（可选）：初始种子，缺省取引擎 `rngSeed`；`reset({ seed })` 支持异种子重建开局（引擎初始化时校验 seed 为安全整数，非法种子抛错）。
- 语义投影特性：3D 瞄准射线正名（投影为向量而非整块相机内部状态）、`hitPause` 投数值、实体全量透出；投影出口零 `undefined`。

### 3. 最小可运行示例

```ts
import { GameEngine, DEFAULT_CLIPS, chase, attack, idle } from '@mildwinter/january';
import { createJanuaryEnsoProvider, JAN_ENSO_ACTION_KINDS } from '@mildwinter/january/enso';

const level = {
  id: 1, name: 'demo', seed: 1,
  bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 12, z: 40 } },
  navCellSize: 1, gravity: 20, timeLimit: 600,
  spawnPoints: [{ id: 'p', type: 'player', pos: { x: 10, y: 1, z: 10 } }],
  colliders: [{ id: 1, kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 0.5, z: 40 } }],
  triggers: [], ambientColor: [0.2, 0.2, 0.2, 1],
  fogColor: [0.1, 0.1, 0.1, 1], fogNear: 1, fogFar: 200,
};

const engine = new GameEngine(level as never, {
  seed: 7, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle], winWhenEnemiesDefeated: false,
});
const provider = createJanuaryEnsoProvider(engine);

console.log('id:', provider.describe().id, 'kinds:', JAN_ENSO_ACTION_KINDS.length);
console.log('initial frame:', provider.snapshot().frame);
provider.reset({ seed: 7 });
console.log('after reset frame:', provider.snapshot().frame);
```

### 4. 测试与模板

- 本包定向测试：`pnpm exec vitest run packages/january/tests`
- 最小 3D WebGL 接线模板：`templates/engine/january-provider/`；光照预设出图示例见仓库根 `samples/lighting-presets/lowpoly-3d/`。

---

## English

`@mildwinter/january` is the 3D WebGL physics engine (`realtime`) of Mild Winter.

- **Construction**: `new GameEngine(level, { seed, ... })` requires an explicit integer `seed` in `GameEngineOptions`. Snapshot compatibility gate `JAN_ENGINE_VERSION` is `'0.5.4'`.
- **Physics**: body integration (`createPhysicsBody`, `integrateBody`), OBB/AABB sweep tests (`sweepObbAabb`, `obbAabbOverlap`), and AABB raycasts (`rayAabb` — pass a finite `maxDistance`; an unbounded distance yields invalid numbers).
- **Rendering & lighting**: `WebGL3DRenderer` with `render(frame, { lighting })` and `renderFrameToCanvas`; 3D lighting contract `january-3d-lighting/1` (`prepareLighting3D`, `JANUARY_3D_RIG_CONTRACT_VERSION`), with `lighting: null` falling back byte-for-byte to the unlit baseline. `setModel` replaces models cleanly.
- **Code-driven 3D modeling & GLB** (`model-tools`, exported from package root): `buildGLB`, `parseGLB`, `readGLBJson`, `boxMesh`, `torus`, `pipeBetween`, `tubeAlong`, `meshFromParts`, `polishMesh`, `transformMesh` — generate GLB models purely from code without external art assets.
- **ENSO adapter** (`@mildwinter/january/enso`): `createJanuaryEnsoProvider(engine, { seed? })` / `JanuaryEnsoProvider` (`JAN_ENSO_ACTION_KINDS`, `JanProjectionError`, `EnsoInvalidSeedError`). Semantic projection exposes aim rays cleanly without dumping raw camera internals.

Run tests with `pnpm exec vitest run packages/january/tests`.
