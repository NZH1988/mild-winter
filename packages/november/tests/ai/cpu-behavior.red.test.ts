/**
 * WO-1 · CPU 玩家行为级证伪断言（阶段一 · 红测试）
 *
 * 主笔：小甜　审计：小美　工单：docs/工单/工单拆解-CPU玩家行为增强-小美-20261207.md
 *
 * 【重要】这些断言现在的职责是「红」——证明当前 November AI 缺这些行为。
 * 每条失败信息必须是「功能缺失」，不是「测试写错」。WO-3（TRAE宝）实现后逐条转绿。
 *
 * 三条硬标准（小美审）：
 *   1. 能证伪 —— 区分「实现了」与「没实现」，不用 not.toThrow 永真断言
 *   2. 不许永真 —— 每条都断言具体动作/位移，不是「不抛异常」
 *   3. 不靠运气 —— 不用 Math.random、不用墙钟、不依赖 Map/Set 迭代顺序；rng 注入固定函数
 *
 * 断言 4「攻击不空挥」按派单允许标为「已知边界记录」，故写成 describe.skip 的
 * 规格说明（WO-3 决定补不补），不计入「必须红」的三条。
 */

import { describe, it, expect } from 'vitest';
import { decideAI, decidePatrol, Perception, followNavPath, Blackboard, AI_FLEE_HP_RATIO } from '../../src/ai/decision';
import type { DecisionContext } from '../../src/ai/decision';
import { createPatrolBlackboard } from '../../src/ai/presets';
import { bakeNavigationGrid as bakeGrid } from '../../src/level/pathfinding';
import { GameEngine } from '../../src/engine/core';
import type { Entity, AIBlackboard, InputFrame, LevelConfig, Vec2 } from '../../src/types';

// ── 测试夹具 ─────────────────────────────────────────────────────────

function makeEntity(id: string, x: number, y: number, overrides: Partial<Entity> = {}): Entity {
  return {
    id,
    type: id === 'player' ? 'player' : 'enemy',
    physics: {
      id, pos: { x, y }, prevPos: { x, y },
      vel: { x: 0, y: 0 }, acc: { x: 0, y: 0 },
      aabb: { min: { x: -12, y: -16 }, max: { x: 12, y: 0 } },
      localAABB: { min: { x: -12, y: -16 }, max: { x: 12, y: 0 } },
      mass: 1, invMass: 1, restitution: 0, friction: 0.8,
      grounded: true, wasGrounded: true, coyoteFrames: 0, jumpBufferFrames: 0,
      ignorePlatforms: [], collisionFilter: { category: 0x0002, mask: 0xFFFD, group: 0 },
    },
    anim: { current: 'idle', frameIndex: 0, frameTime: 0, speed: 1, eventsFired: new Set(), hitTargets: new Set(), cancelWindow: false, hitPauseRemaining: 0, hitPauseTimer: 0 },
    combat: { hp: 50, maxHp: 50, mp: 0, maxMp: 0, attack: 10, defense: 5, critRate: 0, moveSpeedMultiplier: 1, meter: 0, maxMeter: 0, guard: 30, maxGuard: 30, guarding: false, guardStunFrames: 0, cooldowns: {}, invincFrames: 0, armorFrames: 0, hitstunFrames: 0, hitstopFrames: 0, knockdown: false, airborne: false, comboCount: 0, statusEffects: [] },
    facing: 1,
    data: {},
    tags: [id === 'player' ? 'player' : 'enemy'],
    active: true,
    zIndex: 5,
    ...overrides,
  };
}

function makeLevel(colliders: LevelConfig['staticColliders']): LevelConfig {
  return {
    id: 'wo1', name: 'WO-1 red', width: 1200, height: 400,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [], staticColliders: colliders, platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 400 } },
    cameraLerp: 0.1, music: '',
  };
}

/** 固定 rng：永远返回 0.5，消除运气因素（小美硬标准 3） */
const fixedRng = () => 0.5;

function ctxFor(self: Entity, bb: AIBlackboard, player: Entity | null, level: LevelConfig): DecisionContext {
  const entities = new Map<string, Entity>();
  entities.set(self.id, self);
  if (player) entities.set(player.id, player);
  return {
    self, blackboard: bb,
    world: { entities, player, level },
    dt: 1 / 60, rng: fixedRng,
  };
}

/**
 * WO-1 审计修正（小美 2026-12-07 11:43）：真墙后场景。
 * 旧版墙 y∈[0,120]、实体 y=0，而 lineOfSight 取 y-10 → 视线从墙顶上方掠过，
 * 实际是「超距 500>aggro 200」触发 search，不是墙后，且实体站在墙体内。
 * 新版：实体站地面 y=480（脚底），视线水平线 y=470；墙 x∈[280,320], y∈[400,520]
 * 完整覆盖该水平线，探针实测 LOS=false（无墙时 true）。
 */
function wallLevel(): LevelConfig {
  return makeLevel([{
    id: 'wall',
    aabb: { min: { x: 280, y: 400 }, max: { x: 320, y: 520 } },
    friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
  }]);
}

// ── 断言 1 · 墙后绕路追击 ────────────────────────────────────────────

describe('WO-1 红断言 1：墙后绕路追击（真墙后场景，小美 11:43 修正）', () => {
  it('视线被墙挡住后朝 lastSeenTarget 逼近，且触发原因不是超距', () => {
    // 场景（几何探针验证过 LOS=false）：敌人 (100,480)、玩家 (600,480) 都站地面；
    // 墙 x280-320/y400-520 完整覆盖视线水平线 y=470。
    const enemy = makeEntity('e1', 100, 480);
    const player = makeEntity('player', 600, 480);
    // 关键：aggroRange 900 ≥ 距离 500，确保进 search 的唯一原因是「视线被墙挡」，
    // 不是旧版那个「超距 500>aggro 200」的假触发。
    const bb = createPatrolBlackboard(enemy, { aggroRange: 900, loseRange: 1200 });
    bb.state = 'chase';
    bb.targetId = 'player';
    bb.lastSeenTarget = { x: 600, y: 480 };  // 最后目击点在墙那边
    bb.lastSeenFrame = 1;
    const level = wallLevel();

    // 先证明前提：视线确实被挡（把"名字测的"和"实际测的"钉在一起，防再出假绿）
    expect(Perception.lineOfSight(enemy, player, level), '前提：墙必须真的挡住视线').toBe(false);
    expect(Math.hypot(600 - 100, 480 - 480)).toBeLessThan(bb.aggroRange); // 前提：非超距

    const action = decidePatrol(ctxFor(enemy, bb, player, level));

    // 证伪点：正确行为是进入 search 态并朝 lastSeenTarget(600,480) 移动 → dir=+1。
    // WO-3 实现后应转绿；若只实现了「超距搜索」没实现「视线遮挡搜索」，这条仍红。
    expect(bb.state, '视线被挡（非超距）后应进入 search 态').toBe('search');
    expect(action.type === 'move' && action.dir === 1,
      '应朝 lastSeenTarget 方向(+1)移动搜索，而不是掉头或原地').toBe(true);
  });
});

// ── 断言 2 · 低血优先逃跑 ────────────────────────────────────────────

describe('WO-1 红断言 2：低血优先逃跑（当前必红）', () => {
  it('hp 低于阈值且玩家在攻击范围内时，返回 flee 而不是 attack', () => {
    const enemy = makeEntity('e1', 0, 0);
    enemy.combat!.maxHp = 50;
    enemy.combat!.hp = Math.floor(50 * AI_FLEE_HP_RATIO) - 5; // 10（=20%），低于导出阈值 30%
    const player = makeEntity('player', 30, 0); // 在攻击范围内（hDist=30）
    const bb = createPatrolBlackboard(enemy, { aggroRange: 200 });
    // 小美 11:43：引用 TRAE 导出的常量，不硬编码——避免「实现写 0.3、测试写 0.25」永远绿
    bb.custom.fleeThreshold = AI_FLEE_HP_RATIO;
    bb.state = 'chase';
    bb.targetId = 'player';

    const action = decideAI(ctxFor(enemy, bb, player, makeLevel([])));

    // 证伪点：加权行为选择下 flee 权重最高（January 的 flee weight=100 > attack=80），
    // 应优先返回 flee。现状 November 是 switch state、无 hp 判定、无 flee 分支 →
    // 会走 chase→attack，断言红。
    expect(action.type, '低血且玩家在范围内应优先逃跑(flee)，而不是硬拼(attack)').toBe('flee');
  });
});

// ── 断言 3 · 跳越可越障碍（小美 14:17 裁定拆成 3a 单元级 + 3b 集成级） ────
//
// 3a（单元级，必红）：直接调 followNavPath，钉死 blocked 判据。
//   场景：实体紧贴矮墙左侧、位置未变、vel.x=120（core.ts:1563 每帧强制写），
//   navMoving=true、grounded=true → 正确应判「被挡→起跳」。
//   当前 decision.ts:283 用 |vel.x|<1 判 blocked，vel 永远 120 → 不起跳 → 返回 move。
//   不依赖关卡几何/落地/引擎循环，红因精确指向判据，TRAE 改位移判据后即转绿。
//
// 3b（集成级，先 skip）：完整引擎跑 240 帧验证真跳越 + 不抖动。
//   依赖落地/视线/物理多变量，小美 14:17 裁定「等 3a 转绿后再启用」。

describe('WO-1 红断言 3a：blocked 判据——贴墙被挡应起跳（单元级，必红）', () => {
  it('vel.x=120 但位置未变时被挡，应返回 jump 而非继续 move', () => {
    // 构造最小决策上下文：40px 矮墙关卡、导航网格、实体贴墙左侧。
    const GROUND_TOP = 500;
    const level = makeLevel([
      { id: 'ground', aabb: { min: { x: 0, y: GROUND_TOP }, max: { x: 1200, y: 620 } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
      { id: 'lowwall', aabb: { min: { x: 280, y: GROUND_TOP - 40 }, max: { x: 320, y: GROUND_TOP } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
    ]);
    level.height = 620;
    level.cameraBounds = { min: { x: 0, y: 0 }, max: { x: 1200, y: 700 } };
    const grid = bakeGrid(level);

    // 实体紧贴墙左侧 x=266（墙左边界 280，半宽 14 → 恰好贴墙），脚下 y=496。
    // vel.x=120 是 core.ts:1563 case 'move' 每帧强制写入的值——即使物理把位置挡住，
    // vel 仍保留 120，这正是 TRAE 兜底判据失真的事实基础。
    const self = makeEntity('enemy', 266, 496);
    self.physics.grounded = true;
    self.physics.vel.x = 120;
    const bb = createPatrolBlackboard(self, {});
    Blackboard.set(bb, 'navMoving', true); // wasMoving=true：上一帧在移动

    const ctx: DecisionContext = {
      self, blackboard: bb,
      world: { entities: new Map([['enemy', self]]), player: null, level },
      dt: 1 / 60, rng: () => 0.5,
      navGrid: grid, pathBudget: { remaining: 4 }, frame: 0,
    };

    const action = followNavPath(ctx, { x: 600, y: 496 });

    // 证伪点：被挡（位置没动但 vel.x=120）应返回 jump 起跳越墙。
    // 当前 decision.ts:283 判 |vel.x|<1 永远 false → 返回 move dir=1 继续推墙 → 红。
    // TRAE 把判据改成「位移」后（pos vs prevPos 无进展），此断言即转绿。
    expect(action?.type, '贴墙被挡（位置未变+vel.x=120）应判起跳，而非继续往墙里推').toBe('jump');
  });
});

describe('WO-1 红断言 3b：跳越可越障碍、不贴墙抖动（集成级，3a 转绿后启用）', () => {
  it('直线路径被矮墙挡住时，M 帧内跳越并推进，不出现贴墙抖动', () => {
    // 小美审计修正：旧版墙高 200px > 跳高 53.33px（400²/(2×1500)），物理上根本跳不过，
    // 且 level.height=400 与地面 y=500-620 自相矛盾。改法（她 11:22/11:43 裁定）：
    //   - 墙高 ≤40px（留 13px 余量）
    //   - cameraBounds.max.y ≥700、level.height ≥620（几何自洽）
    //   - 名字从「绕过墙」改成「跳越可越障碍」——名字要与实际测的东西对上
    //   - 保留 reversals<5 抖动检测
    const GROUND_TOP = 500;
    const WALL_HEIGHT = 40; // ≤ 跳高 53.33，留余量
    const level = makeLevel([
      { id: 'ground', aabb: { min: { x: 0, y: GROUND_TOP }, max: { x: 1200, y: 620 } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
      { id: 'lowwall', aabb: { min: { x: 280, y: GROUND_TOP - WALL_HEIGHT }, max: { x: 320, y: GROUND_TOP } }, friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground' },
    ]);
    level.height = 620;
    level.cameraBounds = { min: { x: 0, y: 0 }, max: { x: 1200, y: 700 } };
    // 小美 14:53 派单修正：spawn 必须抬到空中 y=200，不能用 y=480。
    // 原因：矮墙 y∈[460,500]，lineOfSight 取 y-10。若 spawn y=480 → 视线 y=470 落在墙内，
    // 敌人从第一帧就看不见玩家，全程 patrol、x 一动不动 —— 名字叫「跳越」实际测的是「感知」。
    // y=200 才是真实验路径：① 第 1 帧在空中视线 (100,190)→(600,190) 在墙顶之上畅通 → 进 chase；
    // ② 落地后视线被墙挡 → 转 search；③ 走向 lastSeenTarget 到墙前被挡 → 兜底起跳 → 越墙。
    level.spawnPoints = [
      { id: 'p', pos: { x: 600, y: 200 }, type: 'player' },
      { id: 'e', pos: { x: 100, y: 200 }, type: 'enemy', enemyId: 'slime' },
    ];

    const engine = new GameEngine({ level, seed: 42 });
    // 玩家静止：禁用玩家输入，让 AI 单方面追击
    // W-132：旧仓写的是 `(engine as any).injectedInput = undefined;` —— 本仓不用 as any 绕过，
    // 改成「已知私有字段」的类型断言，值写成该字段真实类型允许的 null
    // （`injectedInput: InputFrame | null`；读法是 `if (injected)` 真值判断，null 与 undefined 同义）。
    (engine as unknown as { injectedInput: InputFrame | null }).injectedInput = null;
    // 敌人 id 由引擎拼成 `enemy_<enemyId>_<index>`（core.ts:463），按 type 取第一个即可
    const enemy0 = [...engine.state.entities.values()].find(e => e.type === 'enemy')!;
    const enemyId = enemy0.id;
    // 场景前提：玩家在 x=600、敌人在 x=100，距离 500 > 默认 aggroRange 200，
    // 不调大会导致「AI 根本没发现玩家」→ 假红（测的是感知不是寻路）。
    // 这里显式放大仇恨半径，确保 AI 进入 chase，红因才是「撞墙不绕」。
    enemy0.ai!.aggroRange = 900;
    enemy0.ai!.loseRange = 1200;
    const startX = enemy0.physics.pos.x;

    // 场景前提钉死（小美「双重前提」思路）：第 1 帧敌人在空中必须真的看见玩家、进 chase。
    // 若后人把 spawn 改回 y=480，这里会先红在前提，而不是后面含糊地红在 maxX——
    // 防止「名字叫跳越、实际空跑」的假场景。
    engine.update(1 / 60);
    const first = engine.state.entities.get(enemyId)!;
    expect(Perception.lineOfSight(first, engine.state.entities.get('player')!, level),
      '场景前提：spawn 在空中时视线应越过墙顶畅通（否则测的是感知不是跳越）').toBe(true);
    expect(first.ai!.state, '场景前提：第 1 帧应已发现玩家进入 chase').toBe('chase');
    const M = 240; // 4 秒观察窗（测试时长，非引擎常量 AI_STUCK_FRAMES=40）
    let maxX = first.physics.pos.x;
    let reversals = 0;
    let prevX = maxX;
    // 第 1 帧已在上面消费，这里从第 2 帧接上，总观察帧数仍为 M
    for (let i = 1; i < M; i++) {
      engine.update(1 / 60);
      const e = engine.state.entities.get(enemyId)!;
      if (!e.active) break;
      maxX = Math.max(maxX, e.physics.pos.x);
      // 贴墙抖动检测：方向反复翻转（左右横跳）超过阈值即判呆滞
      if (Math.sign(e.physics.pos.x - prevX) !== Math.sign(prevX - startX) && Math.abs(e.physics.pos.x - prevX) > 0.5) reversals++;
      prevX = e.physics.pos.x;
    }

    // 证伪点：矮墙 x280-320/y460-500（高 40，物理可跳越）。
    // 正确行为：AI 跳越后 x 推进过墙（>360）；缺陷行为：直线撞墙停在墙前或贴墙抖动。
    expect(maxX, 'M 帧内 AI 应跳越 x280-320 的 40px 矮墙、推进到墙右侧(x>360)').toBeGreaterThan(360);
    expect(reversals, '不应出现贴墙左右抖动').toBeLessThan(5);
  });
});

// ── 断言 4 · 攻击不空挥（已知边界记录，不计入必红三条） ──────────────

describe.skip('WO-1 红断言 4：攻击不空挥（规格记录，WO-3 决定是否实现）', () => {
  it('目标在攻击判定外时不得进入攻击帧；进入后目标离开应有站位调整', () => {
    // 已知边界（当前引擎语义）：executeAIAction('attack') 只 setAnimation，
    // 命中靠动画帧事件结算；decision.ts 攻击判定 hDist<50 出手后不再调站位。
    // 因此「CPU 空挥」是当前设计的已知限制，不是 bug。
    // WO-3 若补站位修正，本条从 skip 转为可执行断言。
    expect(true).toBe(true);
  });
});
