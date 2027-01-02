# @mildwinter/november · November（冬月）侧视 2D 引擎 / Side-View 2D Platform Engine

- **版本 / Version**：`0.2.0`
- **快照兼容闸版本**：`NOV_ENGINE_VERSION = '0.9.0'`
- **依赖 / Dependencies**：`@mildwinter/enso`、`@mildwinter/runtime`、`@mildwinter/shared`
- **入口 / Entries**：`@mildwinter/november`（引擎本体）与 `@mildwinter/november/enso`（ENSO 适配器子路径）

> **版本兼容闸（现行）**：November 行为兼容闸版本为 `0.9.0`。旧 `0.8.2` 原生快照与回放记录需由 `0.8.2` 旧引擎读取／重演；`0.9.0` 引擎明确拒收，并保留既有错误类型与错误码（`replay-version-unsupported`／`snapshot-invalid`），在消息中写明记录版本与当前引擎版本。不自动迁移、不猜解、不提供兼容垫片。`replayFormatVersion` 仍为 `1`、`ensoVersion` 仍为 `1.0`，PRNG 标识与包发布版本独立；协议快照分支不记录运行时引擎版本，只按结构化首分歧诊断。
>
> **Compatibility gate (current):** The November behavior compatibility gate is `0.9.0`. Native snapshots and replays recorded under `0.8.2` require the legacy `0.8.2` engine; the `0.9.0` engine explicitly rejects them using the existing error types and codes (`replay-version-unsupported` / `snapshot-invalid`) and reports both the recorded version and the current engine version in the message. No automatic migration, guessing, or compatibility shim is provided. `replayFormatVersion` remains `1` and `ensoVersion` remains `1.0`; the PRNG identifier and package release versions are tracked independently. The protocol snapshot branch records no runtime engine version and reports structured first-divergence diagnostics only.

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
- **ENSO adapter** (`@mildwinter/november/enso`): `createNovemberEnsoProvider(engine, { seed? })` / `NovemberEnsoProvider` (`NOVEMSO_ACTION_KINDS`, `NovProjectionError`, `EnsoInvalidSeedError`). Snapshots project all entities without silent truncation and hide internal physics bookkeeping keys. Snapshot compatibility gate `NOV_ENGINE_VERSION` is `'0.9.0'`.

Run tests with `pnpm exec vitest run packages/november/tests`.

---

## 冲刺（dash）速度窗口 / Dash Speed Window

### 中文

- **速度**：冲刺速度 `400 px/s`（普通走速 `200 px/s`）。
- **有效窗口**：一次冲刺的速度窗口为 **15 固定步**（`PHYSICS_DT = 1/60`）＝触发帧 1 步（`dash` 按下当步置速并切到 `dash` 动画）＋`dash` 动画存续 14 步（帧表时长 `1 + 6 + 3 + 4`）。窗口内每步位移约 `6.66 px`（`400 × (1 − 0.001) × 1/60`），单次冲刺总位移约 `99.9 px`。
- **方向**：窗口内速度方向恒取触发时的 `player.facing`；窗口内按住反方向既不改向，也不会被走速覆写。
- **结束与边界**：窗口结束后回归走速（有方向输入，`200 px/s`）或停步（无方向输入，`0`）；取消（轻/重攻击、跳跃等切换动画）或受击（`hurt` 等切换动画）后窗口立即结束；`dash` 动画前 3 帧为无敌受击盒并在首帧触发无敌帧，末帧为普通受击盒；硬直/击停/冻结/眩晕锁定期间不重新施加冲刺速度。
- **契约**：速度窗口完全由既有 `dash` 动画状态（`anim.current === 'dash'`）派生，**不新增持久字段、快照字段、配置项或公开 API**；不改默认键位；当前 November 兼容闸为 `0.9.0`、回放格式版本为 `1`；旧 `0.8.2` 原生记录需旧引擎，`0.9.0` 明确拒收（见「版本兼容闸」）。

### English

- **Speed**: dash speed is `400 px/s` (normal walk speed is `200 px/s`).
- **Active window**: one dash keeps its speed for **15 fixed steps** (`PHYSICS_DT = 1/60`): 1 trigger step (the step where `dash` is pressed, which sets velocity and starts the `dash` animation) plus 14 steps of the `dash` animation (frame durations `1 + 6 + 3 + 4`). Each step moves about `6.66 px` (`400 × (1 − 0.001) × 1/60`), about `99.9 px` in total per dash.
- **Direction**: during the window velocity always follows `player.facing` captured at the trigger step; holding the opposite direction neither turns the dash nor overrides its speed with walk speed.
- **Exit and boundaries**: after the window the player returns to walking (`200 px/s` while a direction is held) or stops (`0` with no direction input); cancelling (light/heavy attack, jump, etc. switching animation) or getting hit (`hurt`, etc.) ends the window immediately; the first 3 frames of `dash` use invulnerable hurtboxes and the first frame triggers invincibility frames, while the last frame uses the normal hurtbox; hitstun/hitstop/freeze/stun locks do not re-apply dash speed.
- **Contract**: the speed window is derived purely from the existing `dash` animation state (`anim.current === 'dash'`); **no persistent fields, snapshot fields, options or public API were added**; default key bindings are unchanged; the current November compatibility gate is `0.9.0` and the replay format version is `1`; legacy `0.8.2` native records require the legacy engine and are explicitly rejected by `0.9.0` (see “Compatibility gate”).

### 示例 / Example

```ts
import { GameEngine, PHYSICS_DT, type ButtonName, type ButtonState, type InputFrame, type LevelConfig } from '@mildwinter/november';

const level: LevelConfig = {
  id: 'dash-demo', name: 'dash-demo', width: 2000, height: 600,
  gravity: { x: 0, y: 1500 },
  spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
  staticColliders: [{
    id: 'ground', aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
    friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
  }],
  platforms: [], triggers: [], parallaxLayers: [],
  cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } }, cameraLerp: 0.1, music: 'm',
};

const BUTTONS: ButtonName[] = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload',
  'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu',
];

const frame = (pressed: Partial<Record<ButtonName, boolean>> = {}): InputFrame => ({
  frame: 0,
  buttons: Object.fromEntries(BUTTONS.map(name => [name, {
    pressed: pressed[name] === true, released: false, held: pressed[name] === true, heldFrames: 1,
  }])) as Record<ButtonName, ButtonState>,
  stick: { x: 0, y: 0 },
});

const engine = new GameEngine({ level, seed: 7 });
const posX = (): number => engine.state.entities.get('player')!.physics.pos.x;

engine.setAIGameInput(frame({ dash: true }));
const start = posX();
for (let step = 0; step < 15; step += 1) {
  engine.update(PHYSICS_DT);
  engine.setAIGameInput(frame());
}
console.log('15-step dash displacement:', (posX() - start).toFixed(2)); // 99.90
```

---

## 输入态存读重建 / Persistent Input State Rebuild

### 中文

- **自动重建**：`engine.restoreSnapshot(saved)` 后，Provider 在下一次 `snapshot()` / `act()` / `captureControl()` 时按快照内既有 `aigameInput` 重建持续输入态 `held` 与 `analogMove`，不残留读档前按键或摇杆；无需先 `reset()` 或额外调用 `restoreControl()`。
- **原始摇杆值**：`aigameInput.rawStick` 保存未叠加方向键、未归一化的原始 `analogMove`；重建时用 `held` 方向贡献加候选 `analogMove` 归一化后校验 `aigameInput.stick`，因此方向键与模拟摇杆叠加导致长度超过 1 时也能精确还原 `state.input.move`。
- **旧快照/缺失字段**：`rawStick` 缺失或为旧格式（与 `stick` 同值）时，按 `stick − held 方向贡献` 退化重建，保证续跑得到同一 `stick`。
- **显式控制路径优先**：`restoreControl(state)` 传入的 `state.input` 优先于引擎侧旧输入帧；随后的 `snapshot()` / `act()` 不会用旧帧覆盖显式恢复值。
- **幂等与清空**：同一快照多次 `restoreSnapshot()` 或多次读取 `snapshot()` 结果一致、幂等；`reset()` 清空 `held`/`analogMove`（与恢复初始空输入档一致）；恢复含输入的快照后再 `reset()` 同样清空。
- **回放起点边界（`initialSnapshot`）**：用标准协议回放重演器以**非起点的中途快照 `initialSnapshot`** 启动重演时，官方 Provider 公开面未提供把协议 `EnsoSnapshot` 直接还原为引擎 `DeterministicSnapshot` 的转换桥；缺少恢复钩子时重演器会按回放契约返回 `corrupt`。从 `seed` 起点的常规信封录制→重演路径不受影响（信封校验、终态一致与篡改检出均已验证）。
- **契约**：不新增持久字段、快照字段或公开 API；不改快照字段 schema、五方法签名、引擎实现、默认键位；当前 November 兼容闸为 `0.9.0`、回放格式版本为 `1`（旧 `0.8.2` 原生记录需旧引擎、`0.9.0` 明确拒收）。

### English

- **Automatic rebuild**: after `engine.restoreSnapshot(saved)`, the provider rebuilds persistent input state `held` and `analogMove` from the snapshot's existing `aigameInput` on the next `snapshot()` / `act()` / `captureControl()`, so stale keys or stick from before loading never leak through; no prior `reset()` or extra `restoreControl()` is required.
- **Raw stick value**: `aigameInput.rawStick` stores the raw `analogMove` without held-direction contribution or normalization. Rebuild verifies `normalize(held-axis + candidate analogMove)` against `aigameInput.stick`, so `state.input.move` is restored exactly even when held directions plus analog stick exceed unit length.
- **Legacy snapshots / missing field**: when `rawStick` is absent or in the legacy shape (equal to `stick`), rebuild falls back to `stick − held-axis contribution`, preserving the same effective `stick` for continuation.
- **Explicit control path wins**: `restoreControl(state)` keeps the caller-supplied `state.input` authoritative over the engine-side old input frame; following `snapshot()` / `act()` calls do not overwrite it with the old frame.
- **Idempotent and reset**: restoring the same snapshot or reading `snapshot()` multiple times is idempotent; `reset()` clears `held`/`analogMove` (matching an initial empty-input snapshot), and calling `reset()` after restoring an input-bearing snapshot clears it as well.
- **Replay start-point boundary (`initialSnapshot`)**: when a standard protocol replay runner starts from a **non-initial checkpoint passed as `initialSnapshot`**, the stock provider exposes no public bridge converting a protocol `EnsoSnapshot` back into an engine `DeterministicSnapshot`; without that recovery hook the runner returns `corrupt` per replay contract. Normal `seed`-origin envelope record-and-replay is unaffected (envelope checks, final-state equality and tamper detection are verified).
- **Contract**: no persistent fields, snapshot fields or public API were added; snapshot field schema, five-method signatures, engine implementation and default key bindings are unchanged; the current November compatibility gate is `0.9.0` and the replay format version is `1` (legacy `0.8.2` native records require the legacy engine and are explicitly rejected by `0.9.0`).

### 示例 / Example

```ts
import { GameEngine, PHYSICS_DT, type LevelConfig } from '@mildwinter/november';
import { createNovemberEnsoProvider } from '@mildwinter/november/enso';

const level: LevelConfig = {
  id: 'input-restore-demo', name: 'input-restore-demo', width: 2000, height: 600,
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

provider.act({ kind: 'right' });
provider.act({ kind: 'guard' });
provider.act({ kind: 'move', params: { x: 0.7, y: -0.4 } });
for (let i = 0; i < 3; i += 1) engine.update(PHYSICS_DT);
const saved = engine.createSnapshot();

provider.act({ kind: 'left' });
provider.act({ kind: 'move', params: { x: -0.9, y: 0.8 } });
for (let i = 0; i < 2; i += 1) engine.update(PHYSICS_DT);

engine.restoreSnapshot(saved);
const input = provider.snapshot().state['input'] as {
  held: string[];
  move: { x: number; y: number };
};
console.log('held after restore:', input.held.join(','));
console.log('move after restore:', input.move.x.toFixed(2), input.move.y.toFixed(2));
provider.reset();
const cleared = provider.snapshot().state['input'] as { held: string[] };
console.log('held after reset:', cleared.held.length === 0 ? '(empty)' : cleared.held.join(','));
```


## 计时器与触发器推进语义 / Timer & Trigger Advancement Semantics

### 中文

**AI 黑板计时器**

- 每个固定步**只推进一次**：由 `Blackboard.tickTimers(bb)` 单点递减（`v - 1`）。
- **零界语义统一**：递减后 `<= 0` 即**移除该键**——不存在第二套"夹到 0 并保留键"的规则。
- 读取一律用 `Blackboard.getTimer(bb, key)`，其实现为 `bb.timers[key] || 0`，**缺键即 0**；因此键被移除不影响调用方读到的数值。
- 快照中的 `timers` 仍是普通 `Record<string, number>`；上述规则**不改变键形**。
- **hitPause 期间停走**：引擎处于 hitPause（击停）时子步循环跳过推进，黑板计时器**暂停递减**（引擎 `frame` 同步冻结），hitPause 结束后恢复每步 −1 推进。

**触发器冷却（`processTriggers`）**

- `cooldown` 每个固定步递减 1，且**先于** `once` 的短路判断执行：`once` 触发后（`active = false`）冷却依然照常推进到 0，不会被永久冻结。
- 状态更新采用**不可变**写法：返回新的 `Map` 与新的状态对象，**不修改**调用方传入的旧 `Map` 与旧状态对象。

**兼容性**

- 旧存档：`timers` 键形不变、可正常读取；行为上冷却时长回到标称值（此前受"每步减两次"影响，实际约为标称的一半）。
- 旧回放：若录制时依赖旧"每步 −2"的计时节奏，重演终态可能与录制值不一致（`checksum` 校验失败）；旧 `0.8.2` 原生记录需旧引擎，`0.9.0` 明确拒收（见「版本兼容闸」）。本版不提供自动迁移或兼容垫片；`replayFormatVersion` 仍为 `1`，该行为差异已纳入 November 兼容闸 `0.9.0`。

### English

**AI blackboard timers**

- Advanced exactly once per fixed step, by `Blackboard.tickTimers(bb)` alone (`v - 1`).
- Unified zero-bound semantics: a key is **removed** once its value reaches `<= 0`; there is no second "clamp to 0 and keep the key" rule.
- Always read through `Blackboard.getTimer(bb, key)`, implemented as `bb.timers[key] || 0` — a **missing key reads as 0**, so removal never changes what callers observe.
- `timers` inside snapshots stays a plain `Record<string, number>`; the above does **not** change its key shape.
- **Paused during hitPause**: while the engine is in hitPause (hit-stop), the sub-step loop skips advancement, so blackboard timers **do not decrement** (engine `frame` is frozen too) and resume `-1` per fixed step once hitPause ends.

**Trigger cooldowns (`processTriggers`)**

- `cooldown` decrements by 1 every fixed step, and this happens **before** the `once` short-circuit: a fired `once` trigger (`active = false`) keeps advancing its cooldown down to 0 instead of freezing.
- State updates are **immutable**: a fresh `Map` with fresh state objects is returned; the caller's old `Map` and old state objects are never mutated.

**Compatibility**

- Old saves: the `timers` key shape is unchanged and loads normally; behaviourally, cooldowns now last their nominal length (previously the double decrement made them roughly half).
- Old replays: if a recording relied on the old "minus two per step" cadence, a replay may end in a different final state (`checksum` mismatch); legacy `0.8.2` native records require the legacy engine and are explicitly rejected by `0.9.0` (see “Compatibility gate”). No automatic migration or compatibility shim is shipped; `replayFormatVersion` remains `1`, and this behavior is covered by the `0.9.0` November compatibility gate.

### 示例 / Example

```ts
import { Blackboard, processTriggers } from '@mildwinter/november';
import type { AIBlackboard, Trigger, TriggerState } from '@mildwinter/november';

// 计时器：单点递减 + <=0 移除键
const bb = {
  entityId: 'npc', homePos: { x: 0, y: 0 }, patrolPoints: [], patrolIndex: 0,
  aggroRange: 200, loseRange: 400, state: 'patrol',
  timers: { attack: 2 },
  custom: {},
} satisfies AIBlackboard;

Blackboard.tickTimers(bb); // 2 → 1
Blackboard.tickTimers(bb); // 1 → 0，键被移除
console.log('attack' in bb.timers, Blackboard.getTimer(bb, 'attack')); // false 0

// 触发器：once 触发后冷却照常推进，且不改调用方旧状态
const trigger: Trigger = {
  id: 'gate', aabb: { min: { x: 0, y: 0 }, max: { x: 1, y: 1 } },
  type: 'once', condition: { type: 'flag', flag: 'never', value: true }, actions: [], cooldown: 40,
};
const oldState: TriggerState = { triggerId: 'gate', cooldown: 40, active: false, lastActivatedFrame: 0 };
const oldStates = new Map([['gate', oldState]]);
const world = {
  entities: new Map(), flags: new Map(), frame: 1,
  spawnPoints: new Map(), pendingSpawns: [], audio: null,
  cameraShake: null, onCustomAction: null, pendingDialogue: '',
};
const next = processTriggers(new Map([['gate', trigger]]), oldStates, new Map(), world);
console.log(next.get('gate')?.cooldown, oldState.cooldown); // 39 40（旧对象未被改）
```

---

## 行为树状态外置与构建器校验 / Behavior Tree State Externalization & Builder Fail-Fast

### 中文

- **状态外置到黑板**：`DecoratorNode` 自身不再保存实例可变状态；冷却剩余写入 `blackboard.timers['bt.<nodeId>.cooldown']`，repeat 计数写入 `blackboard.custom['bt.<nodeId>.repeat']`。所有行为树内部键统一以 `bt.` 命名空间开头，避免覆盖游戏/AI 业务 `timers`/`custom` 键。
- **计时器单点递减**：`bt.<nodeId>.cooldown` 使用标准黑板计时器语义，只由 `Blackboard.tickTimers(blackboard)` 每个固定步递减一次（`<= 0` 移除键）；`DecoratorNode` 自身不再递减，避免双递减。命中冷却返回 `failure`；子节点返回 `success`/`failure` 时写入 `params.frames ?? 60`（`<= 0` 不保留键）；子节点 `running` 不进入冷却。推荐固定步顺序：先 `Blackboard.tickTimers(bb)`，再 `tree.execute({ blackboard: bb, dt, rng })`。
- **repeat 计数**：子节点返回 `success`/`failure` 时读取 `bt.<nodeId>.repeat` 加一；达到 `params.count > 0` 时计数清零并返回子节点状态；未达标则写回计数、`child.reset(blackboard)` 并返回 `running`；`count <= 0` 表示无限重复。
- **重置**：`tree.reset(blackboard)` 递归重置子树并只删除本树 `bt.*` 键，不触碰业务键；无参 `reset()` 只重置子树（节点自身无状态可清）。
- **外键区分与显式 id 边界**：`ActionNode`/`ConditionNode` 构造函数仅 `(name, fn)` 两个参数（无 id 参数），其结构指纹只取 `name`、不含函数体；经组合节点（`Sequence`/`Selector`/`Parallel`）、Builder 或配置构建的树会按「整树结构 hash＋结构路径」为 `DecoratorNode` 分配 `nodeId`，因此同树内同名但函数体不同的兄弟节点获得不同 `nodeId` 与外置键、不共享状态。只有**独立构造、未参与组合/Builder 路径分配的 `DecoratorNode`** 保留构造默认 id（由装饰器类型、`params` 与 child 名称决定）：若两个同类型同参数的独立装饰器包裹同名 child，默认 `nodeId` 相同，需区分时请通过 `DecoratorNode` 第 4 个构造函数参数显式传入不同 `nodeId`。
- **确定性 nodeId**：节点 id 由整树结构 hash + 结构路径确定性分配（Builder、组合节点、配置构建均使用同一规则），同结构重建得到相同 `nodeId` 与黑板键；无随机/时钟依赖。`DecoratorNode` 构造函数第 4 参数可显式指定稳定 id 并优先保留；直接构造的独立装饰器也有内容确定性默认 id。多大脑共享同一棵树实例时各用各自黑板隔离；同结构不同树实例共享同一黑板时按黑板键共享状态（状态属于黑板而非节点实例）。
- **三事实（驱动与持久化边界）**：
  1. 树节点不保存跨 tick 执行游标；跨 tick 连续动作须把阶段/步号写入黑板（如 `custom.branch` / `custom.runningStep`），由下一次 `execute` 读回继续；
  2. `GameEngine.updateAI` 每帧只运行 `decideAI` 预设表，不调用行为树；行为树须由游戏会话/Provider 显式步进。自定义行为树实体不要同时挂 `entity.ai`，避免 `decideAI` 与显式步进双驱动同一实体；
  3. 自写独立黑板（未挂 `entity.ai`）不会进入引擎实体快照，须由游戏存档自行打包恢复；恢复后可深拷贝黑板并重建无状态树，`bt.*` 冷却/计数键原样保留，读档不会立即重放冷却。
- **Builder 入参归一与 fail-fast**：`sequence`/`selector`/`parallel` 同时支持 `Node[]` 单参数与 `...Node[]` rest 并归一化（`selector([a, b])` 与 `selector(a, b).end()` 等价可执行）；`build()` 强制栈深度为 1 且所有 composite 非空，漏 `.end()` 或空 composite 立即抛含栈深度与节点类型的 `Error`，不再静默返回空根节点。
- **契约**：不新增持久字段或快照字段；不改引擎、预设表、快照 schema 或默认键位；当前 November 兼容闸为 `0.9.0`、回放格式版本为 `1`；`DecoratorNode` 新增可读 `nodeId`/`cooldownKey`/`repeatKey`，构造函数新增可选第 4 参数，`reset(blackboard?)` 可选参数向后兼容既有 `reset()` 调用。

### English

- **State externalized to blackboard**: `DecoratorNode` keeps no mutable instance state; remaining cooldown is stored in `blackboard.timers['bt.<nodeId>.cooldown']` and repeat count in `blackboard.custom['bt.<nodeId>.repeat']`. All behavior-tree internal keys use the `bt.` namespace so game/AI business `timers`/`custom` keys are never overwritten.
- **Single-point timer decrement**: `bt.<nodeId>.cooldown` follows standard blackboard timer semantics and is decremented only by `Blackboard.tickTimers(blackboard)` once per fixed step (`<= 0` removes the key); `DecoratorNode` never decrements it itself, preventing double decrement. While cooling down it returns `failure`; when the child returns `success`/`failure` it writes `params.frames ?? 60` (`<= 0` keeps no key); a `running` child does not start cooldown. Recommended fixed-step order: `Blackboard.tickTimers(bb)` first, then `tree.execute({ blackboard: bb, dt, rng })`.
- **Repeat counter**: when the child returns `success`/`failure`, read `bt.<nodeId>.repeat` and increment; once `params.count > 0` is reached, reset the counter to 0 and return the child status; otherwise write the count, call `child.reset(blackboard)` and return `running`; `count <= 0` repeats indefinitely.
- **Reset**: `tree.reset(blackboard)` recursively resets the subtree and deletes only this tree's `bt.*` keys, leaving business keys untouched; `reset()` without a blackboard resets the subtree only (the node itself holds no state).
- **External-key scoping and explicit id boundary**: `ActionNode`/`ConditionNode` constructors take only two arguments `(name, fn)` (no id parameter), and their structural fingerprint uses only `name`, not the function body. Trees built via composite nodes (`Sequence`/`Selector`/`Parallel`), Builder or config builder assign `DecoratorNode.nodeId` from whole-tree structural hash plus structural path, so same-name siblings with different function bodies get distinct `nodeId`s and externalized keys rather than sharing state. Only **standalone `DecoratorNode`s constructed independently (outside composite/Builder path assignment)** keep their constructor default id (derived from decorator type, `params` and child name): two standalone decorators with the same type and `params` wrapping a same-named child then share a default `nodeId`, so pass distinct `nodeId`s via the optional 4th `DecoratorNode` constructor argument to distinguish them.
- **Deterministic nodeId**: node ids are deterministically derived from the whole-tree structural hash plus structural path (Builder, composite constructors and config builder share the rule), so rebuilding the same structure yields the same `nodeId` and blackboard keys with no randomness or clock dependency. The optional 4th `DecoratorNode` constructor argument can pin an explicit stable id and is preserved; standalone decorators also get a deterministic content-based default id. Multiple brains sharing one tree instance are isolated by their own blackboards; separate tree instances with identical structure sharing one blackboard share state through blackboard keys (state belongs to the blackboard, not the node instance).
- **Three facts (driving and persistence boundaries)**:
  1. Tree nodes keep no cross-tick execution cursor; continuous actions must write their phase/step to the blackboard (e.g. `custom.branch` / `custom.runningStep`) and read it back on the next `execute`;
  2. `GameEngine.updateAI` only runs the `decideAI` preset table each frame and never invokes behavior trees; trees must be stepped explicitly by the game session/Provider. Custom behavior-tree entities must not also mount `entity.ai`, or `decideAI` and explicit stepping will double-drive the same entity;
  3. An independent blackboard (not attached to `entity.ai`) is not part of the engine entity snapshot and must be packaged/restored by the game save; after loading, deep-copy the blackboard and rebuild a stateless tree; `bt.*` cooldown/counter keys are preserved exactly and cooldowns never replay immediately.
- **Builder normalization and fail-fast**: `sequence`/`selector`/`parallel` accept both a single `Node[]` argument and `...Node[]` rest arguments and normalize them (`selector([a, b])` and `selector(a, b).end()` build equivalent executable trees); `build()` enforces stack depth 1 and non-empty composites, throwing an `Error` containing stack depth and node type on a missing `.end()` or empty composite instead of silently returning an empty root.
- **Contract**: no persistent or snapshot fields were added; engine, preset table, snapshot schema and default key bindings are unchanged; the current November compatibility gate is `0.9.0` and the replay format version is `1`; `DecoratorNode` adds readable `nodeId`/`cooldownKey`/`repeatKey`, an optional 4th constructor argument, and an optional `reset(blackboard?)` argument that stays compatible with existing `reset()` calls.

### 示例 / Example

```ts
import { ActionNode, BehaviorTreeBuilder, Blackboard, DecoratorNode } from '@mildwinter/november';
import type { AIBlackboard, BehaviorContext } from '@mildwinter/november';

const bb: AIBlackboard = {
  entityId: 'bt-enemy', homePos: { x: 0, y: 0 }, patrolPoints: [], patrolIndex: 0,
  aggroRange: 200, loseRange: 400, state: 'idle',
  timers: {}, custom: {},
};
const ctx: BehaviorContext = { blackboard: bb, dt: 1 / 60, rng: () => 0.5 };

const strike = new DecoratorNode(
  new ActionNode('strike', (c) => {
    const custom = c.blackboard.custom;
    const step = (typeof custom.runningStep === 'number' ? custom.runningStep : 0) + 1;
    if (step < 3) {
      custom.branch = 'windup';
      custom.runningStep = step;
      return 'running';
    }
    custom.branch = 'recover';
    custom.runningStep = 0;
    return 'success';
  }),
  'cooldown',
  { frames: 4 },
);
const tree = new BehaviorTreeBuilder()
  .sequence(strike, new ActionNode('follow-up', () => 'success'))
  .end()
  .build();

// 每个固定步：先单点 tickTimers，再显式步进行为树
Blackboard.tickTimers(bb);
const first = tree.execute(ctx); // 第 1 步：strike running -> sequence running
Blackboard.tickTimers(bb);
const second = tree.execute(ctx); // 第 2 步：strike running -> sequence running
Blackboard.tickTimers(bb);
const third = tree.execute(ctx); // 第 3 步：strike success -> 写 cooldown=4 -> follow-up success

console.log('statuses:', first, second, third); // running running success
console.log('cooldown:', bb.timers[strike.cooldownKey]); // 4
console.log('branch:', bb.custom.branch); // recover
```
