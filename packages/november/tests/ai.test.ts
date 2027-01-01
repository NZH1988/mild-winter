/** AI 层测试：行为树节点语义、装饰器状态、决策函数可复现 */

import { describe, it, expect } from 'vitest';
import { SequenceNode, SelectorNode, ParallelNode, DecoratorNode, ActionNode, ConditionNode, BehaviorTreeBuilder } from '../src/ai/behavior-tree';
import type { BehaviorContext } from '../src/ai/behavior-tree';
import { decideAI, decidePatrol, Blackboard } from '../src/ai/decision';
import { createPatrolBlackboard } from '../src/ai/presets';
import type { Entity, AIBlackboard } from '../src/types';

function makeCtx(overrides: Partial<BehaviorContext> = {}): BehaviorContext {
  return {
    blackboard: {} as AIBlackboard,
    dt: 1 / 60,
    rng: () => 0.5,
    ...overrides,
  };
}

function makeEntity(overrides: Partial<Entity> = {}): Entity {
  return {
    id: 'e1',
    type: 'enemy',
    physics: {
      id: 'e1', pos: { x: 0, y: 0 }, prevPos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 }, acc: { x: 0, y: 0 },
      aabb: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
      localAABB: { min: { x: -10, y: -10 }, max: { x: 10, y: 10 } },
      mass: 1, invMass: 1, restitution: 0, friction: 0.8,
      grounded: true, wasGrounded: true, coyoteFrames: 0, jumpBufferFrames: 0,
      ignorePlatforms: [], collisionFilter: { category: 0x0002, mask: 0xFFFD, group: 0 },
    },
    anim: { current: 'idle', frameIndex: 0, frameTime: 0, speed: 1, eventsFired: new Set(), hitTargets: new Set(), cancelWindow: false, hitPauseRemaining: 0, hitPauseTimer: 0 },
    combat: { hp: 50, maxHp: 50, mp: 0, maxMp: 0, attack: 10, defense: 5, critRate: 0.1, moveSpeedMultiplier: 1, meter: 0, maxMeter: 0, guard: 30, maxGuard: 30, guarding: false, guardStunFrames: 0, cooldowns: {}, invincFrames: 0, armorFrames: 0, hitstunFrames: 0, hitstopFrames: 0, knockdown: false, airborne: false, comboCount: 0, statusEffects: [] },
    facing: 1,
    data: {},
    tags: ['enemy'],
    active: true,
    zIndex: 5,
    ...overrides,
  };
}

describe('行为树 - 组合节点', () => {
  it('Sequence 全 success 才 success', () => {
    const seq = new SequenceNode([
      new ActionNode('a', () => 'success'),
      new ActionNode('b', () => 'success'),
    ]);
    expect(seq.execute(makeCtx())).toBe('success');
  });

  it('Sequence 遇 failure 短路', () => {
    let bCalled = false;
    const seq = new SequenceNode([
      new ActionNode('a', () => 'failure'),
      new ActionNode('b', () => { bCalled = true; return 'success'; }),
    ]);
    expect(seq.execute(makeCtx())).toBe('failure');
    expect(bCalled).toBe(false);
  });

  it('Selector 第一个非 failure 即返回', () => {
    const sel = new SelectorNode([
      new ActionNode('a', () => 'failure'),
      new ActionNode('b', () => 'success'),
      new ActionNode('c', () => 'success'),
    ]);
    expect(sel.execute(makeCtx())).toBe('success');
  });

  it('Parallel 达到 success 阈值返回 success', () => {
    const par = new ParallelNode([
      new ActionNode('a', () => 'success'),
      new ActionNode('b', () => 'failure'),
    ], 1, 2);
    expect(par.execute(makeCtx())).toBe('success');
  });
});

describe('行为树 - 装饰器', () => {
  it('inverter 反转结果', () => {
    const inv = new DecoratorNode(new ActionNode('a', () => 'success'), 'inverter');
    expect(inv.execute(makeCtx())).toBe('failure');
  });

  it('repeater 重复 N 次后返回', () => {
    const rep = new DecoratorNode(new ActionNode('a', () => 'success'), 'repeater', { count: 3 });
    const ctx = makeCtx();
    expect(rep.execute(ctx)).toBe('running'); // 第 1 次
    expect(rep.execute(ctx)).toBe('running'); // 第 2 次
    expect(rep.execute(ctx)).toBe('success'); // 第 3 次达标
  });

  it('cooldown 冷却中返回 failure', () => {
    const cd = new DecoratorNode(new ActionNode('a', () => 'success'), 'cooldown', { frames: 5 });
    const ctx = makeCtx();
    expect(cd.execute(ctx)).toBe('success'); // 首次执行成功，进入冷却
    expect(cd.execute(ctx)).toBe('failure'); // 冷却中
  });

  it('until-fail 遇 failure 返回 success', () => {
    const uf = new DecoratorNode(new ActionNode('a', () => 'failure'), 'until-fail');
    expect(uf.execute(makeCtx())).toBe('success');
  });
});

describe('行为树 - 构建器', () => {
  it('链式构建 sequence 包含 action', () => {
    const tree = new BehaviorTreeBuilder()
      .sequence(
        new ConditionNode('c', () => true),
        new ActionNode('a', () => 'success'),
      )
      .build();
    expect(tree).not.toBeNull();
    expect(tree!.execute(makeCtx())).toBe('success');
  });
});

describe('AI 决策', () => {
  it('巡逻敌人在玩家远时 patrol', () => {
    const enemy = makeEntity();
    const player = makeEntity({ id: 'player', type: 'player', physics: { ...makeEntity().physics, pos: { x: 1000, y: 0 } } });
    const bb = createPatrolBlackboard(enemy, { aggroRange: 200 });
    const action = decidePatrol({
      self: enemy,
      blackboard: bb,
      world: { entities: new Map([['player', player]]), player, level: {} as any },
      dt: 1 / 60,
      rng: () => 0.5,
    });
    // 距离 1000 > aggroRange 200，应保持 patrol
    expect(['patrol', 'wait', 'idle', 'move']).toContain(action.type);
  });

  it('巡逻敌人发现玩家后 chase', () => {
    const enemy = makeEntity({ physics: { ...makeEntity().physics, pos: { x: 0, y: 0 } } });
    const player = makeEntity({ id: 'player', type: 'player', physics: { ...makeEntity().physics, pos: { x: 100, y: 0 } } });
    const bb = createPatrolBlackboard(enemy, { aggroRange: 200 });
    const action = decidePatrol({
      self: enemy,
      blackboard: bb,
      world: { entities: new Map([['player', player]]), player, level: {} as any },
      dt: 1 / 60,
      rng: () => 0.5,
    });
    expect(bb.state).toBe('chase');
    expect(bb.targetId).toBe('player');
  });

  it('decideAI 按 aiType 分发', () => {
    const enemy = makeEntity();
    const bb = createPatrolBlackboard(enemy);
    bb.custom.aiType = 'passive';
    const action = decideAI({
      self: enemy,
      blackboard: bb,
      world: { entities: new Map(), player: null, level: {} as any },
      dt: 1 / 60,
      rng: () => 0.5,
    });
    expect(action.type).toBe('idle');
  });

  it('Blackboard 计时器 tick 递减', () => {
    const bb = createPatrolBlackboard(makeEntity());
    Blackboard.setTimer(bb, 'test', 3);
    Blackboard.tickTimers(bb);
    expect(Blackboard.getTimer(bb, 'test')).toBe(2);
    Blackboard.tickTimers(bb);
    Blackboard.tickTimers(bb);
    Blackboard.tickTimers(bb);
    expect(Blackboard.getTimer(bb, 'test')).toBe(0);
  });
});
