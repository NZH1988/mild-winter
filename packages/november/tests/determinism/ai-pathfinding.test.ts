/**
 * WO-3 · 确定性断言（阶段二 · TRAE宝主笔 / 小美审计）
 *
 * 工单：`docs/工单/工单拆解-CPU玩家行为增强-小美-20261207.md` WO-3 验收
 * 依据：WO-2 第②/⑦节（小甜）+ 小美审计 F1（恒真断言作废，改成下面三条可证伪断言）
 *
 * 三条断言：
 *   1. 同 seed 两次运行结果一致（含寻路 + 起跳）
 *   2. 「存档 → 恢复 → 续跑 N 帧」与「不中断跑 N 帧」逐字段一致
 *   3. 寻路重算前后 rng 状态不变（接线层零 rng 消费）
 *
 * 【不并入默认套件】：用 `npm run test:determinism` 单独跑，保持 217 基线不漂。
 * 关卡里放一堵「跳得过去」的低墙（40px，AI 最大跳高 53.33px），
 * 并断言敌人确实越过了墙 —— 否则这三条断言会在「寻路根本没被触发」的情况下空跑通过。
 */

import { describe, it, expect } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { followNavPath, Perception } from '../../src/ai/decision';
import type { DecisionContext } from '../../src/ai/decision';
import type { Entity, LevelConfig, Vec2 } from '../../src/types';

function jumpableWallLevel(): LevelConfig {
  return {
    id: 'wo3-determinism',
    name: 'WO-3 determinism',
    width: 1200,
    height: 700,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 600, y: 200 }, type: 'player' },
      { id: 'e', pos: { x: 100, y: 200 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [
      { id: 'ground', aabb: { min: { x: 0, y: 500 }, max: { x: 1200, y: 620 } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
      { id: 'wall', aabb: { min: { x: 280, y: 460 }, max: { x: 320, y: 500 } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
    ],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 700 } },
    cameraLerp: 0.1,
    music: '',
  };
}

function makeEngine(seed = 42): GameEngine {
  const engine = new GameEngine({ level: jumpableWallLevel(), seed });
  const enemy = enemyOf(engine);
  enemy.ai!.aggroRange = 900;
  enemy.ai!.loseRange = 1200;
  return engine;
}

function enemyOf(engine: GameEngine): Entity {
  return [...engine.state.entities.values()].find(entity => entity.type === 'enemy')!;
}

function step(engine: GameEngine, frames: number): void {
  for (let i = 0; i < frames; i++) engine.update(1 / 60);
}

function maxEnemyX(engine: GameEngine, frames: number): number {
  let maxX = enemyOf(engine).physics.pos.x;
  for (let i = 0; i < frames; i++) {
    engine.update(1 / 60);
    maxX = Math.max(maxX, enemyOf(engine).physics.pos.x);
  }
  return maxX;
}

/** 逐字段快照：实体位置/速度/朝向/AI 状态 + rng 状态 */
function fields(engine: GameEngine): unknown {
  return {
    frame: engine.state.frame,
    rngState: (engine as any).rng.getState(),
    entities: [...engine.state.entities.values()].map(entity => ({
      id: entity.id,
      pos: { ...entity.physics.pos },
      vel: { ...entity.physics.vel },
      grounded: entity.physics.grounded,
      facing: entity.facing,
      anim: entity.anim?.current,
      aiState: entity.ai?.state,
      targetId: entity.ai?.targetId,
      timers: { ...(entity.ai?.timers ?? {}) },
      custom: { ...(entity.ai?.custom ?? {}) },
    })),
  };
}

function ctxFor(engine: GameEngine, rng: () => number): DecisionContext {
  const self = enemyOf(engine);
  return {
    self,
    blackboard: self.ai!,
    world: {
      entities: engine.state.entities,
      player: engine.state.entities.get('player') ?? null,
      level: engine.state.level,
    },
    dt: 1 / 60,
    rng,
    navGrid: (engine as any).navGrid,
    pathBudget: { remaining: 4 },
    frame: engine.state.frame,
  };
}

describe('WO-3 确定性断言 1：同 seed 两次运行一致', () => {
  it('两次独立运行 240 帧后 checksum 与逐字段状态完全一致，且寻路层确实被触发', () => {
    const a = makeEngine();
    const b = makeEngine();
    const maxX = maxEnemyX(a, 240);
    step(b, 240);

    // 前置：寻路层真的被触发了（否则下面的一致性断言是空跑）。
    // 越墙现在靠「起跳上升期不顶墙」的 AI 侧修复才成立（此前贴墙顶墙跳高只有 17.65px）。
    const enemy = enemyOf(a);
    expect(maxX, '敌人应跳越 x280-320 的 40px 矮墙').toBeGreaterThan(360);
    expect(enemy.ai?.custom.navPath, '路径记忆应已写入（followNavPath 确实被调用）').toBeDefined();
    expect(enemy.ai?.custom.navLastPos, '兜底分支应已运行（navLastPos 已写入）').toBeDefined();
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(fields(a)).toEqual(fields(b));
  });
});

describe('WO-3 确定性断言 2：存档 → 恢复 → 续跑一致', () => {
  it('恢复后续跑 120 帧与不中断续跑 120 帧逐字段一致', () => {
    const original = makeEngine();
    step(original, 120);
    const snapshot = original.createSnapshot();
    step(original, 120);
    const expected = fields(original);
    const expectedChecksum = original.computeChecksum();

    const restored = makeEngine();
    restored.restoreSnapshot(snapshot);
    expect((restored as any).navGrid, '恢复后导航网格应置空').toBeNull();
    step(restored, 120);

    expect((restored as any).navGrid, '续跑时导航网格应已懒重建').not.toBeNull();
    expect(fields(restored)).toEqual(expected);
    expect(restored.computeChecksum()).toBe(expectedChecksum);
  });

  it('导航网格不进快照，路径记忆随实体进快照', () => {
    const engine = makeEngine();
    step(engine, 60);
    const serialized = JSON.stringify(engine.createSnapshot());
    expect(serialized).not.toContain('cellNodes');
    expect(serialized).not.toContain('navGrid');
    // 路径记忆会影响动作（预算不足时沿用旧路径），因此必须随实体进快照
    expect(serialized).toContain('navPath');
  });
});

// ── 断言 4 · 多实体 + 每帧预算边界（小美 12:52 追加） ──────────────────────

/**
 * 6 个 AI 实体 > 每帧预算 K=4：同一帧全部丢失视野、全部需要重算路径。
 * 中途 restoreSnapshot（路径记忆全空）后续跑，必须与不中断续跑逐字段一致。
 *
 * 关卡用平地（无障碍）——A* 在平地上有解、路径非空，预算边界才真的会被触发。
 * 视线不靠关卡遮挡，而是把 aggroRange 压到 400（够不着 1400px 外的玩家），
 * 再显式注入 chase 记忆（targetId + lastSeenTarget），于是 6 个 AI 在同一帧
 * 一起转 search、一起需要重算路径。
 */
function budgetLevel(): LevelConfig {
  return {
    id: 'wo3-budget',
    name: 'WO-3 budget',
    width: 2400,
    height: 700,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 1500, y: 200 }, type: 'player' },
      ...[0, 1, 2, 3, 4, 5].map(i => ({ id: `e${i}`, pos: { x: 100 + i * 50, y: 200 }, type: 'enemy' as const, enemyId: 'slime' })),
    ],
    staticColliders: [
      { id: 'ground', aabb: { min: { x: 0, y: 500 }, max: { x: 2400, y: 620 } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
    ],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2400, y: 700 } },
    cameraLerp: 0.1,
    music: '',
  };
}

function makeBudgetEngine(seed = 42): GameEngine {
  const engine = new GameEngine({ level: budgetLevel(), seed });
  for (const entity of engine.state.entities.values()) {
    if (entity.type !== 'enemy' || !entity.ai) continue;
    entity.ai.aggroRange = 400;
    entity.ai.loseRange = 3000;
  }
  return engine;
}

function enemiesOf(engine: GameEngine): Entity[] {
  return [...engine.state.entities.values()].filter(entity => entity.type === 'enemy');
}

/** 落地后给 6 个 AI 注入 chase 记忆：下一帧它们会同时转 search 并同时需要重算路径 */
function armAllEnemies(engine: GameEngine): void {
  step(engine, 60);
  for (const entity of enemiesOf(engine)) {
    const blackboard = entity.ai!;
    blackboard.state = 'chase';
    blackboard.targetId = 'player';
    blackboard.lastSeenTarget = { x: 1500, y: 500 };
    blackboard.lastSeenFrame = engine.state.frame;
  }
  step(engine, 30);
}

describe('WO-3 确定性断言 4：多实体 + 每帧预算边界', () => {
  it('6 个 AI 同帧需要重算 + 中途恢复快照，续跑与不中断逐字段一致', () => {
    const original = makeBudgetEngine();
    armAllEnemies(original);
    expect(enemiesOf(original).every(entity => entity.ai?.state === 'search'),
      `前置：6 个 AI 应同时进入 search（同帧全部需要重算，超出 K=4 预算），实际 ${JSON.stringify(enemiesOf(original).map(entity => ({
        id: entity.id,
        state: entity.ai?.state,
        pos: { x: Math.round(entity.physics.pos.x), y: Math.round(entity.physics.pos.y) },
        grounded: entity.physics.grounded,
      })))}`).toBe(true);
    expect(enemiesOf(original).length).toBe(6);

    const snapshot = original.createSnapshot();
    step(original, 120);
    const expected = fields(original);
    const expectedChecksum = original.computeChecksum();

    const restored = makeBudgetEngine();
    restored.restoreSnapshot(snapshot);
    step(restored, 120);

    expect(fields(restored)).toEqual(expected);
    expect(restored.computeChecksum()).toBe(expectedChecksum);
  });

  it('前置：预算边界场景下 A* 路径非空（否则预算边界不会被触发）', () => {
    const engine = makeBudgetEngine();
    armAllEnemies(engine);
    const paths = enemiesOf(engine).map(entity => (entity.ai?.custom.navPath as unknown[] | undefined)?.length ?? 0);
    expect(paths.every(length => length > 0), `每个 AI 都应有非空路径，实际 ${JSON.stringify(paths)}`).toBe(true);
  });
});

describe('WO-3 确定性断言 3：寻路重算不消费 rng', () => {
  it('接线层零 rng 消费：连续两次重算（换目标点）rng 调用次数为 0', () => {
    const engine = makeEngine();
    step(engine, 60);

    let rngCalls = 0;
    const ctx = ctxFor(engine, () => { rngCalls++; return 0.5; });
    const first = followNavPath(ctx, { x: 600, y: 500 });
    const second = followNavPath(ctx, { x: 900, y: 500 });

    expect(first, '有导航网格时必须给出动作').not.toBeNull();
    expect(second, '换目标点后必须给出动作').not.toBeNull();
    expect(rngCalls, '寻路重算不得消费 rng').toBe(0);
  });

  it('引擎 rng 状态在寻路重算前后不变', () => {
    const engine = makeEngine();
    step(engine, 60);

    const before = (engine as any).rng.getState();
    const ctx = ctxFor(engine, () => 0.5);
    followNavPath(ctx, { x: 600, y: 500 });
    followNavPath(ctx, { x: 900, y: 500 });
    const after = (engine as any).rng.getState();

    expect(after).toEqual(before);
  });
});

// ── 断言 5 · A* 绕行验证（小美 15:08 收口单） ──────────────────────────
//
// 这是**验证覆盖缺口**的补齐：此前没有任何关卡验证过 A* 真能绕路
// （3b 验的是跳越、薄墙 findPath 返回 []、neon-parry 无障碍）。
//
// 关卡两条硬要求同时满足：
//   1. 墙高 200px（y300-620）> 最大跳高 53.33px → 跳不过去，只能绕；
//   2. 两侧各 4 级 40px 台阶（每级一格 32px）→ 存在可绕行路线。
// 所有碰撞体按 cellSize=32 对齐，避免 clearance 挖空 cell 列导致 4 邻接断连。

const DETOUR_WALL_RIGHT = 416;

function step32(id: string, x1: number, x2: number, top: number) {
  return {
    id,
    aabb: { min: { x: x1, y: top }, max: { x: x2, y: 620 } },
    friction: 0.8,
    restitution: 0,
    oneWay: false,
    oneWayDir: 'up' as const,
    surfaceType: 'ground' as const,
  };
}

function detourLevel(): LevelConfig {
  return {
    id: 'wo3-detour',
    name: 'WO-3 detour',
    width: 1200,
    height: 700,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 700, y: 200 }, type: 'player' },
      { id: 'e', pos: { x: 100, y: 200 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [
      step32('ground-left', 0, 256, 500),
      step32('step-l1', 256, 288, 460),
      step32('step-l2', 288, 320, 420),
      step32('step-l3', 320, 352, 380),
      step32('step-l4', 352, 384, 340),
      step32('wall', 384, 416, 300),
      step32('step-r1', 416, 448, 340),
      step32('step-r2', 448, 480, 380),
      step32('step-r3', 480, 512, 420),
      step32('step-r4', 512, 544, 460),
      step32('ground-right', 544, 1200, 500),
    ],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 700 } },
    cameraLerp: 0.1,
    music: '',
  };
}

function cumulativeLength(path: Vec2[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
  }
  return total;
}

describe('WO-3 断言 5：A* 绕行验证（高墙 + 有可绕路线）', () => {
  it('直线被挡 → A* 产出绕行路径（长度比 > 1.2）→ 实体真的从墙一侧到了另一侧', () => {
    const engine = new GameEngine({ level: detourLevel(), seed: 42 });
    const enemy0 = enemyOf(engine);
    const enemyId = enemy0.id;
    enemy0.ai!.aggroRange = 900;
    enemy0.ai!.loseRange = 1200;

    // 跑到落地并转入 search（视线被高墙挡死），记录第一条 A* 路径
    let recorded: Vec2[] | null = null;
    let losBlocked = false;
    for (let f = 0; f < 240 && !recorded; f++) {
      engine.update(1 / 60);
      const enemy = engine.state.entities.get(enemyId)!;
      const player = engine.state.entities.get('player')!;
      const path = enemy.ai?.custom.navPath as Vec2[] | undefined;
      if (enemy.ai?.state === 'search' && path && path.length >= 2) {
        recorded = path.map(node => ({ ...node }));
        losBlocked = !Perception.lineOfSight(enemy, player, engine.state.level);
      }
    }

    // 前提 1：直线确实不通，否则这条断言是空跑
    expect(recorded, '应记录到 A* 产出的路径').not.toBeNull();
    expect(losBlocked, '直线（视线）应被高墙遮挡').toBe(true);
    // 前提 2：A* 真产出路径，不是走兜底
    expect(recorded!.length, '路径至少 2 个路点').toBeGreaterThanOrEqual(2);

    // 证伪 1：路径确实绕了（几何无关；A* 没生效走直线时比值 ≈ 1.0 会红）
    const straight = Math.hypot(
      recorded![recorded!.length - 1]!.x - recorded![0]!.x,
      recorded![recorded!.length - 1]!.y - recorded![0]!.y,
    );
    const ratio = cumulativeLength(recorded!) / straight;
    expect(ratio, `路径长度比应 > 1.2（A* 绕行生效），实际 ${ratio.toFixed(3)}`).toBeGreaterThan(1.2);

    // 证伪 2：实体确实从障碍一侧到了另一侧
    let maxX = engine.state.entities.get(enemyId)!.physics.pos.x;
    for (let f = 0; f < 1200; f++) {
      engine.update(1 / 60);
      maxX = Math.max(maxX, engine.state.entities.get(enemyId)!.physics.pos.x);
    }
    expect(maxX, `实体应越过墙右边界 x=${DETOUR_WALL_RIGHT}`).toBeGreaterThan(DETOUR_WALL_RIGHT);
  });
});
