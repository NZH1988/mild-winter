/**
 * 行为树节点、黑板、装饰器
 *
 * W-305 / K-43 状态外置契约：
 * - 节点自身是无实例可变状态的纯行为描述；`DecoratorNode` 的冷却剩余与 repeat 计数外置到
 *   `ctx.blackboard` 的稳定 `bt.*` 命名空间键（`bt.<nodeId>.cooldown` 于 `timers`，
 *   `bt.<nodeId>.repeat` 于 `custom`），多大脑共享同一棵树实例时各用各自黑板互不串扰。
 * - 节点 id 由构造参数/Builder 确定性分配（禁随机 id）；同一结构树重建得到同一组 id。
 * - 黑板计时器遵循单点递减：`bt.*.cooldown` 只由 `Blackboard.tickTimers(blackboard)` 每固定步
 *   递减一次（`<=0` 移除键），`DecoratorNode` 自身不再递减，避免双递减。
 *
 * 行为树三事实（驱动与持久化边界）：
 * 1. 树节点不保存跨 tick 执行游标；跨 tick 连续动作须把阶段/步号写入黑板（如
 *    `custom.branch` / `custom.runningStep`），由下一次 `execute` 读回决定从哪继续：
 *      const step = (ctx.blackboard.custom.runningStep ?? 0) + 1;
 *      if (step < 3) { ctx.blackboard.custom.branch = 'windup'; ctx.blackboard.custom.runningStep = step; return 'running'; }
 *      ctx.blackboard.custom.branch = 'recover'; ctx.blackboard.custom.runningStep = 0; return 'success';
 * 2. `GameEngine.updateAI` 每帧只运行 `ai/decision.ts` 的 `decideAI` 预设表，完全不调用本文件
 *    的行为树；行为树须由游戏会话/Provider 显式步进（每个固定步一次：先 `Blackboard.tickTimers(bb)`，
 *    再 `tree.execute({ blackboard: bb, dt, rng })`）。自定义 BT 实体不要同时挂 `entity.ai`，
 *    否则会与 `decideAI` 双驱动同一实体（如同时写 `vel.x`）。
 * 3. 自写独立黑板（未挂 `entity.ai`）不会进入引擎实体快照，须由游戏存档自行打包恢复；恢复后
 *    可深拷贝黑板并重建无状态树，`bt.*` 计时/计数键随黑板原样保留，读档不会立即重放冷却。
 */

import type { AIBlackboard, BehaviorNode, DecoratorType } from '../types';

export type NodeStatus = 'success' | 'failure' | 'running';

export interface BehaviorContext {
  blackboard: AIBlackboard;
  dt: number;
  rng: () => number;
}

const BT_KEY_PREFIX = 'bt.';

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stableValueKey(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  const valueType = typeof value;
  if (valueType === 'number') return `n:${String(value)}`;
  if (valueType === 'string') return `s:${JSON.stringify(value)}`;
  if (valueType === 'boolean') return `b:${String(value)}`;
  if (valueType === 'undefined') return 'u';
  if (valueType === 'function') return `f:${(value as { name?: string }).name ?? ''}`;
  if (valueType === 'bigint') return `i:${String(value)}`;
  if (valueType === 'symbol') return `y:${String(value)}`;
  if (Array.isArray(value)) {
    if (seen.has(value)) return 'circular';
    seen.add(value);
    const result = `[${value.map(item => stableValueKey(item, seen)).join(',')}]`;
    seen.delete(value);
    return result;
  }
  if (valueType === 'object') {
    const objectValue = value as Record<string, unknown>;
    if (seen.has(objectValue)) return 'circular';
    seen.add(objectValue);
    const result = `{${Object.keys(objectValue).sort().map(key => `${JSON.stringify(key)}:${stableValueKey(objectValue[key], seen)}`).join(',')}}`;
    seen.delete(objectValue);
    return result;
  }
  return String(value);
}

function sanitizeNodeId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/g, '_');
  return cleaned.length > 0 ? cleaned : 'node';
}

function ensureBlackboardContainers(blackboard: AIBlackboard): {
  timers: Record<string, number>;
  custom: Record<string, any>;
} {
  const mutable = blackboard as { timers?: Record<string, number>; custom?: Record<string, any> };
  if (!mutable.timers || typeof mutable.timers !== 'object') mutable.timers = {};
  if (!mutable.custom || typeof mutable.custom !== 'object') mutable.custom = {};
  return { timers: mutable.timers, custom: mutable.custom };
}

function readBtTimer(blackboard: AIBlackboard, key: string): number {
  const value = ensureBlackboardContainers(blackboard).timers[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function writeBtTimer(blackboard: AIBlackboard, key: string, frames: number): void {
  const { timers } = ensureBlackboardContainers(blackboard);
  if (Number.isFinite(frames) && frames > 0) timers[key] = frames;
  else delete timers[key];
}

function readBtCounter(blackboard: AIBlackboard, key: string): number {
  const value = ensureBlackboardContainers(blackboard).custom[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function writeBtCounter(blackboard: AIBlackboard, key: string, value: number): void {
  ensureBlackboardContainers(blackboard).custom[key] = value;
}

function deleteBtBlackboardKeys(blackboard: AIBlackboard, keys: readonly string[]): void {
  const mutable = blackboard as { timers?: Record<string, number>; custom?: Record<string, any> };
  if (mutable.timers && typeof mutable.timers === 'object') {
    for (const key of keys) delete mutable.timers[key];
  }
  if (mutable.custom && typeof mutable.custom === 'object') {
    for (const key of keys) delete mutable.custom[key];
  }
}

/** 行为树节点基类（纯行为描述，无实例可变状态） */
export abstract class BehaviorNodeBase {
  abstract execute(ctx: BehaviorContext): NodeStatus;
  abstract reset(blackboard?: AIBlackboard): void;
}

/** 组合节点 */
export class SequenceNode extends BehaviorNodeBase {
  constructor(public children: BehaviorNodeBase[]) {
    super();
    assignStableNodeIds(this);
  }

  execute(ctx: BehaviorContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status !== 'success') return status;
    }
    return 'success';
  }

  reset(blackboard?: AIBlackboard) {
    this.children.forEach(child => child.reset(blackboard));
  }
}

export class SelectorNode extends BehaviorNodeBase {
  constructor(public children: BehaviorNodeBase[]) {
    super();
    assignStableNodeIds(this);
  }

  execute(ctx: BehaviorContext): NodeStatus {
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status !== 'failure') return status;
    }
    return 'failure';
  }

  reset(blackboard?: AIBlackboard) {
    this.children.forEach(child => child.reset(blackboard));
  }
}

export class ParallelNode extends BehaviorNodeBase {
  constructor(
    public children: BehaviorNodeBase[],
    public successThreshold: number = 1,
    public failureThreshold: number = 1
  ) {
    super();
    assignStableNodeIds(this);
  }

  execute(ctx: BehaviorContext): NodeStatus {
    let success = 0;
    let failure = 0;
    for (const child of this.children) {
      const status = child.execute(ctx);
      if (status === 'success') success += 1;
      else if (status === 'failure') failure += 1;
    }
    if (success >= this.successThreshold) return 'success';
    if (failure >= this.failureThreshold) return 'failure';
    return 'running';
  }

  reset(blackboard?: AIBlackboard) {
    this.children.forEach(child => child.reset(blackboard));
  }
}

/**
 * 装饰器节点 —— 无实例可变状态。
 * - cooldown 剩余：`blackboard.timers['bt.<nodeId>.cooldown']`（由 `Blackboard.tickTimers` 单点递减）
 * - repeater 计数：`blackboard.custom['bt.<nodeId>.repeat']`
 */
export class DecoratorNode extends BehaviorNodeBase {
  public nodeId: string;
  private readonly explicitNodeId: boolean;

  constructor(
    public child: BehaviorNodeBase,
    public type: DecoratorType,
    public params: Record<string, any> = {},
    nodeId?: string
  ) {
    super();
    const provided = typeof nodeId === 'string' && nodeId.trim().length > 0 ? sanitizeNodeId(nodeId.trim()) : undefined;
    this.explicitNodeId = provided !== undefined;
    this.nodeId = provided ?? `n${fnv1a(decoratorStructuralKey(child, type, params))}`;
  }

  /** 稳定命名空间下的冷却计时器键：`bt.<nodeId>.cooldown` */
  get cooldownKey(): string {
    return `${BT_KEY_PREFIX}${this.nodeId}.cooldown`;
  }

  /** 稳定命名空间下的 repeat 计数键：`bt.<nodeId>.repeat` */
  get repeatKey(): string {
    return `${BT_KEY_PREFIX}${this.nodeId}.repeat`;
  }

  /** @internal 由组合节点/Builder 按结构路径确定性分配 id；显式 id 保持不变 */
  assignStableNodeId(id: string): void {
    if (this.explicitNodeId) return;
    this.nodeId = sanitizeNodeId(id);
  }

  execute(ctx: BehaviorContext): NodeStatus {
    if (this.type === 'cooldown') {
      const timerKey = this.cooldownKey;
      if (readBtTimer(ctx.blackboard, timerKey) > 0) return 'failure';
      const status = this.child.execute(ctx);
      if (status === 'success' || status === 'failure') {
        const rawFrames = this.params.frames ?? 60;
        const frames = typeof rawFrames === 'number' && Number.isFinite(rawFrames) ? rawFrames : 60;
        writeBtTimer(ctx.blackboard, timerKey, frames);
      }
      return status;
    }

    const status = this.child.execute(ctx);
    switch (this.type) {
      case 'inverter':
        return status === 'success' ? 'failure' : status === 'failure' ? 'success' : 'running';
      case 'repeater': {
        const count = this.params.count ?? -1;
        if (status === 'success' || status === 'failure') {
          const counterKey = this.repeatKey;
          const next = readBtCounter(ctx.blackboard, counterKey) + 1;
          if (count > 0 && next >= count) {
            writeBtCounter(ctx.blackboard, counterKey, 0);
            return status;
          }
          writeBtCounter(ctx.blackboard, counterKey, next);
          this.child.reset(ctx.blackboard);
          return 'running';
        }
        return status;
      }
      case 'until-fail':
        return status === 'failure' ? 'success' : status;
      case 'until-success':
        return status === 'success' ? 'failure' : status;
      default:
        return status;
    }
  }

  reset(blackboard?: AIBlackboard) {
    this.child.reset(blackboard);
    if (blackboard) deleteBtBlackboardKeys(blackboard, [this.cooldownKey, this.repeatKey]);
  }
}

/** 动作节点 */
export class ActionNode extends BehaviorNodeBase {
  constructor(
    public name: string,
    public executeFn: (ctx: BehaviorContext) => NodeStatus
  ) {
    super();
  }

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
  ) {
    super();
  }

  execute(ctx: BehaviorContext): NodeStatus {
    return this.checkFn(ctx) ? 'success' : 'failure';
  }

  reset() {}
}

function isCompositeNode(node: BehaviorNodeBase): node is SequenceNode | SelectorNode | ParallelNode {
  return node instanceof SequenceNode || node instanceof SelectorNode || node instanceof ParallelNode;
}

function decoratorStructuralKey(
  child: BehaviorNodeBase,
  type: DecoratorType,
  params: Record<string, any> | undefined
): string {
  return `D(${String(type)};${stableValueKey(params ?? {}, new Set())};${structuralKey(child)})`;
}

function structuralKey(node: BehaviorNodeBase): string {
  if (node instanceof SequenceNode) return `S(${node.children.map(structuralKey).join(',')})`;
  if (node instanceof SelectorNode) return `Q(${node.children.map(structuralKey).join(',')})`;
  if (node instanceof ParallelNode) {
    return `P(${node.children.map(structuralKey).join(',')};${String(node.successThreshold)};${String(node.failureThreshold)})`;
  }
  if (node instanceof DecoratorNode) return decoratorStructuralKey(node.child, node.type, node.params);
  if (node instanceof ActionNode) return `A(${JSON.stringify(node.name)})`;
  if (node instanceof ConditionNode) return `C(${JSON.stringify(node.name)})`;
  return `?(${node.constructor.name})`;
}

/** 按整棵树的确定性结构 hash + 路径为所有自动 id 装饰器分配稳定 nodeId（显式 id 保留） */
function assignStableNodeIds(root: BehaviorNodeBase): void {
  const rootId = `n${fnv1a(structuralKey(root))}`;
  const visit = (node: BehaviorNodeBase, path: string): void => {
    if (node instanceof DecoratorNode) {
      node.assignStableNodeId(path);
      visit(node.child, `${path}.child`);
    } else if (isCompositeNode(node)) {
      node.children.forEach((child, index) => visit(child, `${path}.${index}`));
    }
  };
  visit(root, rootId);
}

function normalizeCompositeChildren(args: ReadonlyArray<BehaviorNodeBase | BehaviorNodeBase[]>): BehaviorNodeBase[] {
  if (args.length === 1 && Array.isArray(args[0])) return args[0].slice();
  const children: BehaviorNodeBase[] = [];
  for (const arg of args) {
    if (Array.isArray(arg)) children.push(...arg);
    else if (arg !== undefined) children.push(arg);
  }
  return children;
}

function validateCompositeTree(node: BehaviorNodeBase, stackDepth: number, path: string): void {
  if (isCompositeNode(node)) {
    if (node.children.length === 0) {
      throw new Error(
        `BehaviorTreeBuilder.build() failed: empty composite at ${path}; stack depth=${stackDepth}, nodeType=${node.constructor.name}, children=0. Add at least one child before build().`
      );
    }
    node.children.forEach((child, index) => validateCompositeTree(child, stackDepth, `${path}.${index}`));
  } else if (node instanceof DecoratorNode) {
    validateCompositeTree(node.child, stackDepth, `${path}.child`);
  }
}

/**
 * 行为树构建器 —— 链式调用，build() 时组装为树。
 * 复合节点方法同时支持 `selector([a, b])` 与 `selector(a, b)`；
 * `build()` 强制 `stack.length === 1` 且每个 composite 非空，不满足立即抛含栈深度与节点类型的 Error。
 */
export class BehaviorTreeBuilder {
  private stack: BehaviorNodeBase[] = [];

  sequence(children: BehaviorNodeBase[]): this;
  sequence(...children: BehaviorNodeBase[]): this;
  sequence(...args: Array<BehaviorNodeBase | BehaviorNodeBase[]>): this {
    this.stack.push(new SequenceNode(normalizeCompositeChildren(args)));
    return this;
  }

  selector(children: BehaviorNodeBase[]): this;
  selector(...children: BehaviorNodeBase[]): this;
  selector(...args: Array<BehaviorNodeBase | BehaviorNodeBase[]>): this {
    this.stack.push(new SelectorNode(normalizeCompositeChildren(args)));
    return this;
  }

  parallel(children: BehaviorNodeBase[], successThreshold?: number, failureThreshold?: number): this;
  parallel(...children: BehaviorNodeBase[]): this;
  parallel(...args: Array<BehaviorNodeBase | number>): this;
  parallel(...args: Array<BehaviorNodeBase | BehaviorNodeBase[] | number | undefined>): this {
    const children: BehaviorNodeBase[] = [];
    const thresholds: number[] = [];
    if (args.length > 0 && Array.isArray(args[0])) {
      children.push(...args[0]);
      for (let i = 1; i < args.length; i += 1) {
        const arg = args[i];
        if (typeof arg === 'number') thresholds.push(arg);
        else if (Array.isArray(arg)) children.push(...arg);
        else if (arg !== undefined) children.push(arg as BehaviorNodeBase);
      }
    } else {
      for (const arg of args) {
        if (typeof arg === 'number') thresholds.push(arg);
        else if (Array.isArray(arg)) children.push(...arg);
        else if (arg !== undefined) children.push(arg as BehaviorNodeBase);
      }
    }
    this.stack.push(new ParallelNode(children, thresholds[0], thresholds[1]));
    return this;
  }

  decorator(child: BehaviorNodeBase, type: DecoratorType, params?: Record<string, any>, nodeId?: string): this {
    this.stack.push(new DecoratorNode(child, type, params, nodeId));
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
    const parent = this.stack[this.stack.length - 2];
    if (!parent || !isCompositeNode(parent)) return this;
    const child = this.stack.pop()!;
    parent.children.push(child);
    return this;
  }

  build(): BehaviorNodeBase {
    const stackDepth = this.stack.length;
    if (stackDepth !== 1) {
      const nodeTypes = stackDepth === 0 ? '<empty>' : this.stack.map(node => node.constructor.name).join(', ');
      throw new Error(
        `BehaviorTreeBuilder.build() failed: stack depth=${stackDepth} (expected 1), nodeType=[${nodeTypes}]. Check for a missing .end() or extra root nodes.`
      );
    }
    const root = this.stack[0]!;
    validateCompositeTree(root, stackDepth, 'root');
    assignStableNodeIds(root);
    return root;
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
  const root = buildNode(config);
  if (root) assignStableNodeIds(root);
  return root;
}
