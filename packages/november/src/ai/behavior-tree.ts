/** 行为树节点、黑板、装饰器 */

import type { AIBlackboard, BehaviorNode, DecoratorType } from '../types';

export type NodeStatus = 'success' | 'failure' | 'running';

export interface BehaviorContext {
  blackboard: AIBlackboard;
  dt: number;
  rng: () => number;
}

/** 行为树节点基类 */
export abstract class BehaviorNodeBase {
  abstract execute(ctx: BehaviorContext): NodeStatus;
  abstract reset(): void;
}

/** 组合节点 */
export class SequenceNode extends BehaviorNodeBase {
  constructor(public children: BehaviorNodeBase[]) { super(); }
  
  execute(ctx: BehaviorContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status !== 'success') return status;
    }
    return 'success';
  }
  
  reset() { this.children.forEach(c => c.reset()); }
}

export class SelectorNode extends BehaviorNodeBase {
  constructor(public children: BehaviorNodeBase[]) { super(); }
  
  execute(ctx: BehaviorContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status !== 'failure') return status;
    }
    return 'failure';
  }
  
  reset() { this.children.forEach(c => c.reset()); }
}

export class ParallelNode extends BehaviorNodeBase {
  constructor(
    public children: BehaviorNodeBase[],
    public successThreshold: number = 1,
    public failureThreshold: number = 1
  ) { super(); }
  
  execute(ctx: BehaviorContext): NodeStatus {
    let success = 0, failure = 0, running = 0;
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status === 'success') success++;
      else if (status === 'failure') failure++;
      else running++;
    }
    if (success >= this.successThreshold) return 'success';
    if (failure >= this.failureThreshold) return 'failure';
    return 'running';
  }
  
  reset() { this.children.forEach(c => c.reset()); }
}

/** 装饰器节点 —— repeater/cooldown 带内部状态记录 */
export class DecoratorNode extends BehaviorNodeBase {
  private repeatCount = 0;
  private cooldownTimer = 0;

  constructor(
    public child: BehaviorNodeBase,
    public type: DecoratorType,
    public params: Record<string, any> = {}
  ) { super(); }

  execute(ctx: BehaviorContext): NodeStatus {
    // cooldown：冷却中直接返回 failure
    if (this.type === 'cooldown' && this.cooldownTimer > 0) {
      this.cooldownTimer--;
      return 'failure';
    }

    const status = this.child.execute(ctx);

    switch (this.type) {
      case 'inverter':
        return status === 'success' ? 'failure' : status === 'failure' ? 'success' : 'running';
      case 'repeater': {
        const count = this.params.count ?? -1; // -1 = 无限循环
        if (status === 'success' || status === 'failure') {
          this.repeatCount++;
          if (count > 0 && this.repeatCount >= count) {
            this.repeatCount = 0;
            return status;
          }
          // 重置子节点继续下一轮
          this.child.reset();
          return 'running';
        }
        return status;
      }
      case 'until-fail':
        return status === 'failure' ? 'success' : status;
      case 'until-success':
        return status === 'success' ? 'failure' : status;
      case 'cooldown': {
        const cdFrames = this.params.frames ?? 60;
        if (status === 'success' || status === 'failure') {
          this.cooldownTimer = cdFrames;
        }
        return status;
      }
      default:
        return status;
    }
  }

  reset() {
    this.child.reset();
    this.repeatCount = 0;
    this.cooldownTimer = 0;
  }
}

/** 动作节点 */
export class ActionNode extends BehaviorNodeBase {
  constructor(
    public name: string,
    public executeFn: (ctx: BehaviorContext) => NodeStatus
  ) { super(); }
  
  execute(ctx: BehaviorContext): NodeStatus {
    return this.executeFn(ctx);
  }
  
  reset() {}
}

/** 条件节点 */
export class ConditionNode extends BehaviorNodeBase {
  constructor(
    public name: string,
    public checkFn: (ctx: BehaviorContext) => boolean
  ) { super(); }
  
  execute(ctx: BehaviorContext): NodeStatus {
    return this.checkFn(ctx) ? 'success' : 'failure';
  }
  
  reset() {}
}

/** 行为树构建器 —— 链式调用，build() 时组装为树 */
export class BehaviorTreeBuilder {
  private stack: BehaviorNodeBase[] = [];

  sequence(...children: BehaviorNodeBase[]): this {
    this.stack.push(new SequenceNode(children));
    return this;
  }

  selector(...children: BehaviorNodeBase[]): this {
    this.stack.push(new SelectorNode(children));
    return this;
  }

  parallel(children: BehaviorNodeBase[], successThreshold?: number, failureThreshold?: number): this {
    this.stack.push(new ParallelNode(children, successThreshold, failureThreshold));
    return this;
  }

  decorator(child: BehaviorNodeBase, type: DecoratorType, params?: Record<string, any>): this {
    this.stack.push(new DecoratorNode(child, type, params));
    return this;
  }

  action(name: string, fn: (ctx: BehaviorContext) => NodeStatus): this {
    this.stack.push(new ActionNode(name, fn));
    return this;
  }

  condition(name: string, fn: (ctx: BehaviorContext) => boolean): this {
    this.stack.push(new ConditionNode(name, fn));
    return this;
  }

  /** 结束当前组合节点，把栈顶子节点挂到父组合节点 */
  end(): this {
    if (this.stack.length < 2) return this;
    const child = this.stack.pop()!;
    const parent = this.stack[this.stack.length - 1];
    if (parent instanceof SequenceNode) parent.children.push(child);
    else if (parent instanceof SelectorNode) parent.children.push(child);
    else if (parent instanceof ParallelNode) parent.children.push(child);
    return this;
  }

  build(): BehaviorNodeBase | null {
    return this.stack[0] ?? null;
  }
}

/** 从 JSON 配置构建行为树 */
export function buildBehaviorTreeFromConfig(config: any, actionMap: Map<string, (ctx: BehaviorContext) => NodeStatus>, conditionMap: Map<string, (ctx: BehaviorContext) => boolean>): BehaviorNodeBase | null {
  function buildNode(nodeConfig: any): BehaviorNodeBase | null {
    switch (nodeConfig.type) {
      case 'sequence':
        return new SequenceNode((nodeConfig.children || []).map(buildNode).filter(Boolean) as any);
      case 'selector':
        return new SelectorNode((nodeConfig.children || []).map(buildNode).filter(Boolean) as any);
      case 'parallel':
        return new ParallelNode(
          (nodeConfig.children || []).map(buildNode).filter(Boolean) as any,
          nodeConfig.successThreshold,
          nodeConfig.failureThreshold
        );
      case 'decorator':
        const child = buildNode(nodeConfig.child);
        if (!child) return null;
        return new DecoratorNode(child, nodeConfig.decoratorType, nodeConfig.params);
      case 'action':
        const actionFn = actionMap.get(nodeConfig.name);
        return actionFn ? new ActionNode(nodeConfig.name, actionFn) : null;
      case 'condition':
        const condFn = conditionMap.get(nodeConfig.name);
        return condFn ? new ConditionNode(nodeConfig.name, condFn) : null;
      default:
        return null;
    }
  }
  return buildNode(config);
}