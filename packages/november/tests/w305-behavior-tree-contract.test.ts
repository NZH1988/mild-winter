/**
 * W-305 · K-43：November 行为树状态外置、Builder fail-fast 与驱动边界回归测试
 *
 * 覆盖工单 §二.4 五项 + 小美裁定 071156f7 要求：
 * 1. 两大脑共享同一棵树实例、各自黑板冷却互不串扰；不同黑板/不同敌人不串扰；同黑板多实例按黑板共享状态；
 * 2. 黑板序列化恢复并重建树后剩余冷却精确保留、不立即重放；
 * 3. selector([a,b]) 与 selector(a,b).end() 等价可执行；sequence/parallel 数组与 rest 归一化；
 * 4. 漏 .end() / 空 composite 在 build() 立即抛含栈深度与节点类型的 Error；
 * 5. 带 BT 敌人存读往返续跑逐帧一致、同 seed 双跑确定；
 * 6. 命名空间前缀 bt.* 不与游戏业务 timers/custom 键冲突；reset(bb) 只清 BT 键；
 * 7. updateAI 只跑 decideAI，不驱动行为树；显式步进才执行树。
 */
import { describe, expect, it } from 'vitest';
import {
  ActionNode,
  BehaviorTreeBuilder,
  DecoratorNode,
  ParallelNode,
  SelectorNode,
  SequenceNode,
  buildBehaviorTreeFromConfig,
} from '../src/ai/behavior-tree';
import type { BehaviorContext, NodeStatus } from '../src/ai/behavior-tree';
import { Blackboard } from '../src/ai/decision';
import { GameEngine } from '../src/engine/core';
import type { AIBlackboard, Entity, LevelConfig } from '../src/types';

const DT = 1 / 60;

function makeBlackboard(overrides: Partial<AIBlackboard> = {}): AIBlackboard {
  return {
    entityId: 'e1',
    homePos: { x: 0, y: 0 },
    patrolPoints: [],
    patrolIndex: 0,
    aggroRange: 200,
    loseRange: 400,
    state: 'idle',
    timers: {},
    custom: {},
    ...overrides,
  };
}

function makeCtx(blackboard: AIBlackboard, overrides: Partial<BehaviorContext> = {}): BehaviorContext {
  return { blackboard, dt: DT, rng: () => 0.5, ...overrides };
}

function makeLevel(): LevelConfig {
  return {
    id: 'w305',
    name: 'w305',
    width: 1600,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'player', pos: { x: 100, y: 100 }, type: 'player' },
      { id: 'enemy', pos: { x: 500, y: 100 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 1600, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1600, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

describe('W-305 · 装饰器状态外置到黑板（命名空间 bt.*）', () => {
  it('同一黑板多次执行 repeater/cooldown：计数与冷却正确累积、到期，DecoratorNode 不自行递减计时器', () => {
    const bb = makeBlackboard();
    const ctx = makeCtx(bb);

    const rep = new DecoratorNode(new ActionNode('a', () => 'success'), 'repeater', { count: 3 });
    expect(rep.repeatKey).toMatch(/^bt\..+\.repeat$/);
    expect(rep.execute(ctx)).toBe('running');
    expect(bb.custom[rep.repeatKey]).toBe(1);
    expect(rep.execute(ctx)).toBe('running');
    expect(bb.custom[rep.repeatKey]).toBe(2);
    expect(rep.execute(ctx)).toBe('success');
    expect(bb.custom[rep.repeatKey]).toBe(0);

    const cd = new DecoratorNode(new ActionNode('fire', () => 'success'), 'cooldown', { frames: 3 });
    expect(cd.cooldownKey).toMatch(/^bt\..+\.cooldown$/);
    expect(cd.execute(ctx)).toBe('success');
    expect(bb.timers[cd.cooldownKey]).toBe(3);
    // 冷却中返回 failure；DecoratorNode 自身不递减，只由 Blackboard.tickTimers 单点推进
    expect(cd.execute(ctx)).toBe('failure');
    expect(bb.timers[cd.cooldownKey]).toBe(3);
    Blackboard.tickTimers(bb);
    expect(bb.timers[cd.cooldownKey]).toBe(2);
    expect(cd.execute(ctx)).toBe('failure');
    Blackboard.tickTimers(bb);
    Blackboard.tickTimers(bb);
    expect(bb.timers[cd.cooldownKey]).toBeUndefined();
    expect(cd.execute(ctx)).toBe('success');
    expect(bb.timers[cd.cooldownKey]).toBe(3);
  });

  it('两大脑共享同一棵树实例：各自黑板冷却互不串扰', () => {
    let fired = 0;
    const tree = new DecoratorNode(new ActionNode('fire', () => { fired += 1; return 'success'; }), 'cooldown', { frames: 5 });
    const bbA = makeBlackboard({ entityId: 'brainA' });
    const bbB = makeBlackboard({ entityId: 'brainB' });
    const ctxA = makeCtx(bbA);
    const ctxB = makeCtx(bbB);

    expect(tree.execute(ctxA)).toBe('success');
    expect(tree.execute(ctxB)).toBe('success');
    expect(fired).toBe(2);
    expect(bbA.timers[tree.cooldownKey]).toBe(5);
    expect(bbB.timers[tree.cooldownKey]).toBe(5);

    Blackboard.tickTimers(bbA);
    expect(bbA.timers[tree.cooldownKey]).toBe(4);
    expect(bbB.timers[tree.cooldownKey]).toBe(5);
    expect(tree.execute(ctxA)).toBe('failure');
    expect(tree.execute(ctxB)).toBe('failure');
    expect(fired).toBe(2);

    // 只让 B 冷却走完：B 可再次触发，A 仍被自己的冷却挡住
    for (let i = 0; i < 5; i += 1) Blackboard.tickTimers(bbB);
    expect(bbB.timers[tree.cooldownKey]).toBeUndefined();
    expect(tree.execute(ctxB)).toBe('success');
    expect(fired).toBe(3);
    expect(tree.execute(ctxA)).toBe('failure');
    expect(fired).toBe(3);
  });

  it('状态按黑板隔离而非按节点实例：不同黑板不串扰，同结构不同树实例共享同一黑板时读到同一份状态', () => {
    const makeTree = () => new DecoratorNode(new ActionNode('fire', () => 'success'), 'cooldown', { frames: 5 });
    const treeA = makeTree();
    const treeB = makeTree();
    expect(treeA.nodeId, '同结构树重建得到稳定 nodeId').toBe(treeB.nodeId);
    expect(treeA.cooldownKey).toBe(treeB.cooldownKey);

    const bb1 = makeBlackboard({ entityId: 'e1' });
    const bb2 = makeBlackboard({ entityId: 'e2' });
    expect(treeA.execute(makeCtx(bb1))).toBe('success');
    expect(treeB.execute(makeCtx(bb2))).toBe('success');

    const bbShared = makeBlackboard({ entityId: 'shared' });
    expect(treeA.execute(makeCtx(bbShared))).toBe('success');
    // 不同实例但同结构、同黑板：状态来自黑板键，因此被冷却挡住（不是实例私有字段）
    expect(treeB.execute(makeCtx(bbShared))).toBe('failure');
  });

  it('外置键使用 bt.* 稳定命名空间，不覆盖游戏侧 timers/custom 业务键；reset(bb) 只清 BT 键', () => {
    const bb = makeBlackboard({
      timers: { idle: 7, attack: 3 },
      custom: { branch: 'patrol', runningStep: 2 },
    });
    const tree = new BehaviorTreeBuilder()
      .parallel(
        [
          new DecoratorNode(new ActionNode('strike', () => 'success'), 'cooldown', { frames: 4 }),
          new DecoratorNode(new ActionNode('loop', () => 'success'), 'repeater', { count: 2 }),
        ],
        1,
        2,
      )
      .build();
    const ctx = makeCtx(bb);

    expect(tree.execute(ctx)).toBe('success');
    expect(bb.timers.idle).toBe(7);
    expect(bb.timers.attack).toBe(3);
    expect(bb.custom.branch).toBe('patrol');
    expect(bb.custom.runningStep).toBe(2);

    const btTimers = Object.keys(bb.timers).filter(key => key !== 'idle' && key !== 'attack');
    const btCustom = Object.keys(bb.custom).filter(key => key !== 'branch' && key !== 'runningStep');
    expect(btTimers.length).toBe(1);
    expect(btCustom.length).toBe(1);
    expect(btTimers.every(key => key.startsWith('bt.'))).toBe(true);
    expect(btCustom.every(key => key.startsWith('bt.'))).toBe(true);

    tree.reset(bb);
    expect(bb.timers.idle).toBe(7);
    expect(bb.timers.attack).toBe(3);
    expect(bb.custom.branch).toBe('patrol');
    expect(bb.custom.runningStep).toBe(2);
    expect(Object.keys(bb.timers).sort()).toEqual(['attack', 'idle']);
    expect(Object.keys(bb.custom).sort()).toEqual(['branch', 'runningStep']);
  });

  it('黑板序列化恢复并重建树后：剩余冷却精确保留、不立即重放，到期后才再次触发', () => {
    const makeTree = (onFire: () => void) => new BehaviorTreeBuilder()
      .selector([new DecoratorNode(new ActionNode('fire', () => { onFire(); return 'success'; }), 'cooldown', { frames: 5 })])
      .build();

    let fired1 = 0;
    const tree1 = makeTree(() => { fired1 += 1; });
    const dec1 = (tree1 as SelectorNode).children[0] as DecoratorNode;
    const bb1 = makeBlackboard({ entityId: 'enemy' });
    const ctx1 = makeCtx(bb1);
    expect(tree1.execute(ctx1)).toBe('success');
    expect(fired1).toBe(1);
    Blackboard.tickTimers(bb1);
    Blackboard.tickTimers(bb1);
    expect(bb1.timers[dec1.cooldownKey]).toBe(3);

    const savedBlackboard = JSON.parse(JSON.stringify(bb1)) as AIBlackboard;

    let fired2 = 0;
    const tree2 = makeTree(() => { fired2 += 1; });
    const dec2 = (tree2 as SelectorNode).children[0] as DecoratorNode;
    const bb2 = JSON.parse(JSON.stringify(savedBlackboard)) as AIBlackboard;
    const ctx2 = makeCtx(bb2);
    expect(dec2.nodeId).toBe(dec1.nodeId);
    expect(bb2.timers[dec2.cooldownKey]).toBe(3);

    // 重建后首次执行不立即重放，剩余冷却精确保留
    expect(tree2.execute(ctx2)).toBe('failure');
    expect(fired2).toBe(0);
    Blackboard.tickTimers(bb2);
    expect(bb2.timers[dec2.cooldownKey]).toBe(2);
    expect(tree2.execute(ctx2)).toBe('failure');
    Blackboard.tickTimers(bb2);
    Blackboard.tickTimers(bb2);
    expect(bb2.timers[dec2.cooldownKey]).toBeUndefined();
    expect(tree2.execute(ctx2)).toBe('success');
    expect(fired2).toBe(1);
  });

  it('buildBehaviorTreeFromConfig 重建同配置树得到稳定 nodeId 与可恢复冷却键', () => {
    const config = {
      type: 'selector',
      children: [{
        type: 'decorator',
        decoratorType: 'cooldown',
        params: { frames: 4 },
        child: { type: 'action', name: 'fire' },
      }],
    };
    const actions = new Map<string, (ctx: BehaviorContext) => NodeStatus>([['fire', () => 'success']]);
    const conditions = new Map<string, (ctx: BehaviorContext) => boolean>();
    const tree1 = buildBehaviorTreeFromConfig(config, actions, conditions)!;
    const tree2 = buildBehaviorTreeFromConfig(config, actions, conditions)!;
    expect(tree1).toBeInstanceOf(SelectorNode);
    const dec1 = (tree1 as SelectorNode).children[0] as DecoratorNode;
    const dec2 = (tree2 as SelectorNode).children[0] as DecoratorNode;
    expect(dec1.nodeId).toBe(dec2.nodeId);
    expect(dec1.cooldownKey).toBe(dec2.cooldownKey);
    const bb = makeBlackboard();
    expect(tree1.execute(makeCtx(bb))).toBe('success');
    expect(bb.timers[dec1.cooldownKey]).toBe(4);
    expect(tree2.execute(makeCtx(bb))).toBe('failure');
  });
});

describe('W-305 · BehaviorTreeBuilder 入参归一与 fail-fast', () => {
  it('selector([a,b]) 与 selector(a,b).end() 产出等价可执行树；sequence/parallel 同样归一化', () => {
    const failAction = new ActionNode('a', () => 'failure');
    const okAction = new ActionNode('b', () => 'success');
    const arrayTree = new BehaviorTreeBuilder().selector([failAction, okAction]).build();
    const restTree = new BehaviorTreeBuilder().selector(
      new ActionNode('a', () => 'failure'),
      new ActionNode('b', () => 'success'),
    ).end().build();
    expect(arrayTree).toBeInstanceOf(SelectorNode);
    expect(restTree).toBeInstanceOf(SelectorNode);
    expect((arrayTree as SelectorNode).children.length).toBe(2);
    expect((restTree as SelectorNode).children.length).toBe(2);
    expect(arrayTree.execute(makeCtx(makeBlackboard()))).toBe('success');
    expect(restTree.execute(makeCtx(makeBlackboard()))).toBe('success');

    const seqArray = new BehaviorTreeBuilder().sequence([new ActionNode('s1', () => 'success'), new ActionNode('s2', () => 'success')]).build();
    const seqRest = new BehaviorTreeBuilder().sequence(new ActionNode('s1', () => 'success'), new ActionNode('s2', () => 'success')).end().build();
    expect(seqArray).toBeInstanceOf(SequenceNode);
    expect(seqRest).toBeInstanceOf(SequenceNode);
    expect(seqArray.execute(makeCtx(makeBlackboard()))).toBe('success');
    expect(seqRest.execute(makeCtx(makeBlackboard()))).toBe('success');

    const parArray = new BehaviorTreeBuilder().parallel([new ActionNode('p1', () => 'success'), new ActionNode('p2', () => 'failure')], 1, 2).build();
    const parRest = new BehaviorTreeBuilder().parallel(new ActionNode('p1', () => 'success'), new ActionNode('p2', () => 'failure')).build();
    expect(parArray).toBeInstanceOf(ParallelNode);
    expect(parRest).toBeInstanceOf(ParallelNode);
    expect(parArray.execute(makeCtx(makeBlackboard()))).toBe('success');
    expect(parRest.execute(makeCtx(makeBlackboard()))).toBe('success');

    // 嵌套链式：漏 .end() 会留下栈深度 2；补齐 .end() 后组装成功
    const nested = new BehaviorTreeBuilder()
      .selector()
      .sequence(new ActionNode('x', () => 'success'), new ActionNode('y', () => 'success'))
      .end()
      .action('z', () => 'failure')
      .end()
      .build();
    expect(nested).toBeInstanceOf(SelectorNode);
    expect((nested as SelectorNode).children.length).toBe(2);
    expect(nested.execute(makeCtx(makeBlackboard()))).toBe('success');
  });

  it('漏 .end()：build() 立即抛含栈深度与节点类型的 Error', () => {
    const builder = new BehaviorTreeBuilder()
      .selector()
      .action('orphan', () => 'success');
    let error: unknown;
    try {
      builder.build();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/stack depth=2/);
    expect(message).toContain('SelectorNode');
    expect(message).toContain('ActionNode');
  });

  it('空 composite（根/嵌套/数组空）与空栈：build() 立即抛含栈深度与节点类型的 Error', () => {
    const expectBuildError = (builder: BehaviorTreeBuilder, pattern: RegExp, typeName: string) => {
      let error: unknown;
      try {
        builder.build();
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toMatch(pattern);
      expect(message).toContain(typeName);
      expect(message).toMatch(/stack depth=\d+/);
    };

    expectBuildError(new BehaviorTreeBuilder().selector().end(), /empty composite/, 'SelectorNode');
    expectBuildError(new BehaviorTreeBuilder().selector([]), /empty composite/, 'SelectorNode');
    expectBuildError(new BehaviorTreeBuilder().selector().sequence().end().end(), /empty composite/, 'SequenceNode');
    expectBuildError(new BehaviorTreeBuilder(), /stack depth=0/, '<empty>');
  });
});

describe('W-305 · 驱动边界与带 BT 敌人存读确定性', () => {
  it('GameEngine.updateAI 只跑 decideAI 预设表，不驱动外部行为树；显式步进才执行树', () => {
    const engine = new GameEngine({ level: makeLevel(), seed: 7 });
    let btCalls = 0;
    const tree = new BehaviorTreeBuilder()
      .action('external-bt', () => { btCalls += 1; return 'success'; })
      .build();
    const enemy = [...engine.state.entities.values()].find(entity => entity.type === 'enemy')!;
    expect(enemy.ai, '预设敌人挂有 entity.ai（由 decideAI 驱动）').toBeTruthy();

    for (let i = 0; i < 5; i += 1) engine.update(DT);
    expect(btCalls, '引擎 updateAI 不会调用 behavior-tree').toBe(0);

    const bb = makeBlackboard({ entityId: enemy.id });
    expect(tree.execute(makeCtx(bb))).toBe('success');
    expect(btCalls).toBe(1);
  });

  function buildBtEnemyTree(): SequenceNode {
    return new BehaviorTreeBuilder()
      .sequence(
        new DecoratorNode(
          new ActionNode('strike', (ctx) => {
            const custom = ctx.blackboard.custom;
            const nextStep = (typeof custom.runningStep === 'number' ? custom.runningStep : 0) + 1;
            if (nextStep < 3) {
              custom.branch = 'windup';
              custom.runningStep = nextStep;
              return 'running';
            }
            custom.branch = 'recover';
            custom.runningStep = 0;
            return 'success';
          }),
          'cooldown',
          { frames: 4 },
        ),
        new ActionNode('after', () => 'success'),
      )
      .end()
      .build() as SequenceNode;
  }

  interface BtEnemyRig {
    readonly engine: GameEngine;
    readonly enemyId: string;
    readonly blackboard: AIBlackboard;
    readonly tree: SequenceNode;
    step(): void;
    record(): { engine: string; checksum: number; blackboard: string };
  }

  function makeBtEnemyRig(seed: number): BtEnemyRig {
    const engine = new GameEngine({ level: makeLevel(), seed });
    const enemy = [...engine.state.entities.values()].find(entity => entity.type === 'enemy')!;
    const enemyId = enemy.id;
    // 自定义 BT 敌人：不挂 entity.ai，避免 decideAI 与显式 BT 双驱动
    delete (enemy as { ai?: AIBlackboard }).ai;
    const blackboard = makeBlackboard({
      entityId: enemyId,
      custom: { branch: 'idle', runningStep: 0 },
    });
    const tree = buildBtEnemyTree();
    return {
      engine,
      enemyId,
      blackboard,
      tree,
      step: () => {
        // 固定步首单点 tickTimers，再显式步进行为树，把 BT 决策写回敌人实体，最后推进引擎物理
        Blackboard.tickTimers(blackboard);
        tree.execute({ blackboard, dt: DT, rng: () => 0.5 });
        const currentEnemy = engine.state.entities.get(enemyId);
        if (currentEnemy) {
          currentEnemy.data = {
            ...currentEnemy.data,
            btBranch: blackboard.custom.branch,
            btRunningStep: blackboard.custom.runningStep,
          };
        }
        engine.update(DT);
      },
      record: () => ({
        engine: JSON.stringify(engine.createSnapshot()),
        checksum: engine.computeChecksum(),
        blackboard: JSON.stringify(blackboard),
      }),
    };
  }

  it('带 BT 敌人存读往返续跑逐帧一致；同 seed 双跑确定', () => {
    const reference = makeBtEnemyRig(42);
    const deterministic = makeBtEnemyRig(42);
    const prefixSteps = 6;
    const totalSteps = 18;

    for (let i = 0; i < prefixSteps; i += 1) {
      reference.step();
      deterministic.step();
      expect(deterministic.record(), `同 seed 双跑第 ${i + 1} 步一致`).toEqual(reference.record());
    }

    const savedEngine = JSON.parse(JSON.stringify(reference.engine.createSnapshot()));
    const savedBlackboard = JSON.parse(JSON.stringify(reference.blackboard)) as AIBlackboard;
    const savedRecord = reference.record();
    expect(savedBlackboard.timers[`bt.${reference.tree.children[0] instanceof DecoratorNode ? (reference.tree.children[0] as DecoratorNode).nodeId : '?'}.cooldown`]).toBeGreaterThan(0);
    expect(savedRecord.blackboard).toBe(JSON.stringify(reference.blackboard));

    const expected: Array<{ engine: string; checksum: number; blackboard: string }> = [];
    for (let i = prefixSteps; i < totalSteps; i += 1) {
      reference.step();
      expected.push(reference.record());
    }

    // 读档：引擎快照 + 黑板 JSON 恢复，并重建一棵全新无状态树
    const loaded = makeBtEnemyRig(42);
    loaded.engine.restoreSnapshot(savedEngine);
    loaded.blackboard.timers = { ...savedBlackboard.timers };
    loaded.blackboard.custom = JSON.parse(JSON.stringify(savedBlackboard.custom));
    const rebuiltTree = buildBtEnemyTree();
    const loadedTree = rebuiltTree;
    expect((loadedTree.children[0] as DecoratorNode).nodeId).toBe((loaded.tree.children[0] as DecoratorNode).nodeId);
    expect(loadedTree.children[0]).toBeInstanceOf(DecoratorNode);

    // 用重建树替换 loaded 的树：重新构造同接口 rig（保持原引擎与恢复后的黑板）
    const loadedRig: BtEnemyRig = {
      engine: loaded.engine,
      enemyId: loaded.enemyId,
      blackboard: loaded.blackboard,
      tree: loadedTree,
      step: () => {
        Blackboard.tickTimers(loaded.blackboard);
        loadedTree.execute({ blackboard: loaded.blackboard, dt: DT, rng: () => 0.5 });
        const currentEnemy = loaded.engine.state.entities.get(loaded.enemyId);
        if (currentEnemy) {
          currentEnemy.data = {
            ...currentEnemy.data,
            btBranch: loaded.blackboard.custom.branch,
            btRunningStep: loaded.blackboard.custom.runningStep,
          };
        }
        loaded.engine.update(DT);
      },
      record: () => ({
        engine: JSON.stringify(loaded.engine.createSnapshot()),
        checksum: loaded.engine.computeChecksum(),
        blackboard: JSON.stringify(loaded.blackboard),
      }),
    };
    expect(loadedRig.record().blackboard).toBe(savedRecord.blackboard);
    expect(loadedRig.record().checksum).toBe(savedRecord.checksum);

    for (let i = 0; i < expected.length; i += 1) {
      loadedRig.step();
      expect(loadedRig.record(), `存读续跑第 ${prefixSteps + i + 1} 步与无中断参照逐帧一致`).toEqual(expected[i]);
    }
  });
});
