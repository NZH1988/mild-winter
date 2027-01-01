/**
 * ENSO 协议合规检查。
 *
 * 「协议不是文档，是能运行的检查。」
 * 这些函数只依赖协议本身，不依赖任何引擎。
 */

import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoProvider,
  type EnsoSnapshot,
} from './types.js';

export type Violation =
  | 'not-serializable'
  | 'contains-function'
  | 'circular-reference'
  | 'invalid-snapshot-shape'
  | 'invalid-status-phase'
  | 'version-mismatch'
  | 'empty-descriptor-id'
  | 'empty-action-kinds'
  | 'frame-not-integer'
  | 'frame-negative'
  | 'empty-action-kind'
  | 'action-kind-undeclared'
  | 'missing-provider-method'
  | 'invalid-actions-result'
  | 'invalid-action-params'
  | 'invalid-act-result'
  | 'missing-reject-reason'
  | 'unexpected-reject-reason'
  | 'unexpected-events-field'
  | 'unknown-reject-reason';

export interface CheckResult {
  readonly ok: boolean;
  readonly violations: readonly Violation[];
  /** 人类可读说明，与 violations 一一对应。 */
  readonly details: readonly string[];
}

const PASS = (): CheckResult => ({ ok: true, violations: [], details: [] });

/**
 * 检查一个值是否可 JSON 序列化且不含函数 / 循环引用。
 *
 * 这是 `snapshot()` 不变量 1 的可执行形式。
 *
 * 【DAG 与环的区别（2026-12-11 修 M1）】
 * 旧实现用 `WeakSet` 记录「所有访问过的节点」，导致共享子对象被误判为环：
 *   `const s = {hp:1}; checkSerializable({a: s, b: s})` → 误报 circular-reference。
 * DAG 里同一节点可由多条路径到达，但**它不在自己的祖先链上**——那不是环。
 *
 * 现改为**祖先栈**：进入时加入、退出时移除。真环必然在自己的祖先链上，抓得住；
 * DAG 的共享节点不在自己的祖先链上，不误判。
 *
 * 【容器盲区修复（W-137 · 2026-12-13 · 小美自做）】
 * 旧实现只 `Array.isArray` 分叉、其余一律 `Object.entries`。而 **`Object.entries`
 * 对 `Map` / `Set` / `Date` / `RegExp` 返回空数组**（它们没有自有可枚举属性），
 * 于是这些值被当成「没有子节点的普通对象」**直接放行**：
 *   `new Map([['hp', Infinity]])` → 旧实现零违规、标准 codec 却能把 Map 存下去
 *   ⇒ 内存里的坏值**两道防线都看不见**（这是本单修的核心，比"出得去"更糟）。
 *
 * 修法依据一条硬约束：**`checkSerializable` 的通过集合，应与「标准 codec 能否往返」等价。**
 * 两者同属协议层、服务同一目的；不等价就有两种病——
 *   检查过 / codec 不过（坏值拖到存档才响）；
 *   codec 过 / 检查不彻底（**容器内部的坏值谁也看不见**）。
 * 故按 `tagged-codec.ts` 的实际能力对齐：
 *   - `Set`   → 递归遍历元素（codec `:207-229` 就是逐个走）
 *   - `Map`   → 非 string 键报（codec `:232-241` 同样拒绝）；string 键递归遍历值
 *   - `Date` / `RegExp` → 报（codec `:182` / `:187` 拒收）
 */
export function checkSerializable(value: unknown): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];
  const ancestors = new WeakSet<object>();

  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'function') {
      violations.push('contains-function');
      details.push(`${path} 是函数（函数不可序列化）`);
      return;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'number' && !Number.isFinite(node)) {
        violations.push('not-serializable');
        details.push(`${path} 是非有限数字 ${String(node)}（JSON 会变成 null）`);
      }
      if (node === undefined) {
        violations.push('not-serializable');
        details.push(`${path} 是 undefined（JSON 会丢掉该键）`);
      }
      // W-137 R-1：codec `:168` 把 undefined / function / symbol 同列拒收；
      // `:172` 单独拒 BigInt。旧实现只覆盖了前两类里的一部分，这两类会一路放行到存档。
      if (typeof node === 'bigint') {
        violations.push('not-serializable');
        details.push(`${path} 是 BigInt（JSON.stringify 会抛 TypeError；标准 codec 拒收）`);
      }
      if (typeof node === 'symbol') {
        violations.push('not-serializable');
        details.push(`${path} 是 symbol（JSON 会静默省略；标准 codec 拒收）`);
      }
      return;
    }
    if (ancestors.has(node)) {
      violations.push('circular-reference');
      details.push(`${path} 存在循环引用（回到了自己的祖先）`);
      return;
    }

    // W-137：Date / RegExp 不是容器，但标准 codec 拒收它们。
    // 提前报、不进 ancestors（它们没有子节点可走）。
    if (node instanceof Date) {
      violations.push('not-serializable');
      details.push(`${path} 是 Date（JSON.stringify 会静默转为字符串，类型丢失；标准 codec 拒收）`);
      return;
    }
    if (node instanceof RegExp) {
      violations.push('not-serializable');
      details.push(`${path} 是 RegExp（JSON.stringify 会静默变为空对象 {}；标准 codec 拒收）`);
      return;
    }

    ancestors.add(node);
    if (Array.isArray(node)) {
      // W-137 R-1：codec `:280` 用**索引循环**走数组，空洞取到 undefined → 拒收。
      // 旧实现的 `forEach` **跳过空洞**，稀疏数组因此能蒙过去。
      for (let i = 0; i < node.length; i += 1) walk(node[i], `${path}[${i}]`);
    } else if (node instanceof Set) {
      // W-137：codec 会逐个序列化 Set 元素，这里必须同样走进去。
      let i = 0;
      for (const item of node) {
        walk(item, `${path}（Set 元素 [${i}]）`);
        i += 1;
      }
    } else if (node instanceof Map) {
      // W-137：非 string 键 codec 会拒收（JSON 键域只有字符串），这里同口径先报；
      // 值必须递归——这是「Map 装着坏值、两道防线都看不见」的唯一堵法。
      for (const [key, child] of node) {
        const keyLabel = typeof key === 'string' ? JSON.stringify(key) : String(key);
        if (typeof key !== 'string') {
          violations.push('not-serializable');
          details.push(
            `${path} 的 Map 键 ${keyLabel} 非 string（${typeof key}）——JSON 键域只有字符串，非 string 键序列化后类型信息必丢；标准 codec 拒收`,
          );
        }
        walk(child, `${path}（Map 值 [${keyLabel}]）`);
      }
    } else {
      // W-137 R-1：codec `:150` 用 `Object.getOwnPropertySymbols` 检出 symbol 键属性并拒收；
      // `Object.entries` 只走字符串键，symbol 键天然被它漏掉。
      const symbols = Object.getOwnPropertySymbols(node);
      if (symbols.length > 0) {
        violations.push('not-serializable');
        details.push(
          `${path} 含 symbol 键属性 ${symbols.map(String).join(', ')}（JSON.stringify 会静默丢弃；标准 codec 拒收）`,
        );
      }
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        walk(child, `${path}.${key}`);
      }
    }
    // 退出时移除：这是 DAG 与环的唯一区别所在
    ancestors.delete(node);
  };

  walk(value, '$');
  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

const SNAPSHOT_PHASES: ReadonlySet<unknown> = new Set(['playing', 'won', 'lost', 'paused']);

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * ENSO 快照的纯 JSON 结构检查。
 *
 * 与 checkSerializable 的「标准 tagged-codec 可往返」口径不同：快照按 `01 §4.2`
 * 不变量 1 必须是纯 JSON 数据。Set/Map/Date/RegExp/自定义类实例即使内部全是
 * 普通值也不能通过本检查——JSON.stringify 会把 Set/Map 变成 {}、让类实例丢原型。
 * 保留 checkSerializable 原口径服务存档 codec；只收紧快照出口。
 */
function checkJsonSnapshotValue(value: unknown): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];
  const ancestors = new WeakSet<object>();

  const walk = (node: unknown, path: string): void => {
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return;
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        violations.push('not-serializable');
        details.push(`${path} 是非有限数字 ${String(node)}（JSON 会变成 null；ENSO 快照不接受）`);
      }
      return;
    }
    if (typeof node === 'undefined') {
      violations.push('not-serializable');
      details.push(`${path} 是 undefined（JSON 会丢掉该键；ENSO 快照不接受）`);
      return;
    }
    if (typeof node === 'function') {
      violations.push('contains-function');
      details.push(`${path} 是函数（快照不含函数）`);
      return;
    }
    if (typeof node === 'bigint' || typeof node === 'symbol') {
      violations.push('not-serializable');
      details.push(`${path} 是 ${typeof node}（纯 JSON 无此类型）`);
      return;
    }
    if (typeof node !== 'object') return; // only remaining primitives reachable here (never hit today)
    if (ancestors.has(node)) {
      violations.push('circular-reference');
      details.push(`${path} 存在循环引用（回到了自己的祖先）`);
      return;
    }

    if (Array.isArray(node)) {
      if (Object.getPrototypeOf(node) !== Array.prototype) {
        violations.push('not-serializable');
        details.push(`${path} 是 Array 的类实例（JSON 往返会丢自定义原型；ENSO 快照只接普通数组）`);
        return;
      }
      ancestors.add(node);
      for (let i = 0; i < node.length; i += 1) walk(node[i], `${path}[${i}]`);
      for (const key of Object.keys(node)) {
        if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= node.length) {
          violations.push('not-serializable');
          details.push(`${path}.${key} 是数组的额外属性（JSON 不序列化，往返会丢）`);
        }
      }
      if (Object.getOwnPropertySymbols(node).length > 0) {
        violations.push('not-serializable');
        details.push(`${path} 数组上有 symbol 键属性（JSON 会静默丢弃）`);
      }
      ancestors.delete(node);
      return;
    }

    const proto: unknown = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) {
      const ctor = (node as { constructor?: { name?: unknown } }).constructor;
      const name = typeof ctor?.name === 'string' && ctor.name.length > 0 ? ctor.name : '非普通原型对象';
      violations.push('not-serializable');
      details.push(`${path} 是 ${name} 实例（Set/Map/Date/RegExp/自定义类等非纯 JSON 对象；ENSO 快照不接受）`);
      return;
    }

    ancestors.add(node);
    if (Object.getOwnPropertySymbols(node).length > 0) {
      violations.push('not-serializable');
      details.push(`${path} 含 symbol 键属性（JSON 会静默丢弃）`);
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      walk(child, `${path}.${key}`);
    }
    ancestors.delete(node);
  };

  walk(value, '$');
  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

/** 检查快照的基本形状不变量（含纯 JSON 快照结构，见 `01 §4.2`）。 */
export function checkSnapshot(snapshot: EnsoSnapshot): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];
  const raw: unknown = snapshot;

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      violations: ['invalid-snapshot-shape'],
      details: ['快照必须是含 status/state 的普通对象'],
    };
  }
  const candidate = raw as { frame?: unknown; status?: unknown; state?: unknown };

  if (!Number.isInteger(candidate.frame)) {
    violations.push('frame-not-integer');
    details.push(`frame 必须是整数，实际 ${String(candidate.frame)}`);
  } else if ((candidate.frame as number) < 0) {
    violations.push('frame-negative');
    details.push(`frame 不得为负，实际 ${String(candidate.frame)}`);
  }

  if (!isPlainJsonObject(candidate.status)) {
    violations.push('invalid-snapshot-shape');
    details.push('status 必须是普通对象（不能缺失、不能为 null/数组/类实例）');
  } else {
    if (!SNAPSHOT_PHASES.has(candidate.status['phase'])) {
      violations.push('invalid-status-phase');
      details.push(`status.phase 必须是 playing/won/lost/paused 之一，实际 ${String(candidate.status['phase'])}`);
    }
    if (candidate.status['reason'] !== undefined && typeof candidate.status['reason'] !== 'string') {
      violations.push('invalid-snapshot-shape');
      details.push('status.reason 若存在必须是 string');
    }
  }
  if (!isPlainJsonObject(candidate.state)) {
    violations.push('invalid-snapshot-shape');
    details.push('state 必须是普通对象（不能缺失、不能为 null/数组/类实例）');
  }

  const serial = checkJsonSnapshotValue(raw);
  violations.push(...serial.violations);
  details.push(...serial.details);

  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

/** 检查动作是否都在 `describe().actionKinds` 声明的范围内。 */
export function checkActions(
  actions: readonly EnsoAction[],
  declaredKinds: readonly string[],
): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];
  const declared = new Set(declaredKinds);

  if (!Array.isArray(actions)) {
    violations.push('invalid-actions-result');
    details.push(`actions() 必须返回数组，实际 ${actions === null ? 'null' : typeof actions}`);
    return { ok: false, violations, details };
  }

  for (const [index, action] of (actions as readonly unknown[]).entries()) {
    if (!isPlainJsonObject(action)) {
      violations.push('invalid-actions-result');
      details.push(
        `actions()[${index}] 必须是普通对象，实际 ${action === null ? 'null' : Array.isArray(action) ? 'array' : typeof action}`,
      );
      continue;
    }
    const kind = action.kind;
    if (typeof kind !== 'string') {
      violations.push('invalid-actions-result');
      details.push(`actions()[${index}].kind 必须是 string，实际 ${typeof kind}`);
      continue;
    }
    if (kind === '') {
      violations.push('empty-action-kind');
      details.push(`actions()[${index}].kind 不得为空字符串`);
      continue;
    }
    if (!declared.has(kind)) {
      violations.push('action-kind-undeclared');
      details.push(`动作 kind "${kind}" 未在 describe().actionKinds 中声明`);
    }
    if (Object.prototype.hasOwnProperty.call(action, 'params')) {
      const params = action['params'];
      const paramsPath = `actions()[${index}].params`;
      if (!isPlainJsonObject(params)) {
        violations.push('invalid-action-params');
        details.push(
          `${paramsPath} 若存在必须是普通对象，实际 ${params === null ? 'null' : Array.isArray(params) ? 'array' : typeof params}`,
        );
      } else {
        const serial = checkJsonSnapshotValue(params);
        if (!serial.ok) {
          violations.push('invalid-action-params');
          details.push(`${paramsPath} ${serial.details.join('；')}`);
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(action, 'label') && typeof action['label'] !== 'string') {
      violations.push('invalid-actions-result');
      details.push(`actions()[${index}].label 若存在必须是 string，实际 ${typeof action['label']}`);
    }
  }

  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

const STANDARD_REJECT_REASONS: ReadonlySet<string> = new Set([
  'not-playing',
  'unknown-kind',
  'not-available',
  'invalid-params',
  'precondition',
  'rate-limited',
]);

function isValidRejectReason(value: unknown): boolean {
  return typeof value === 'string' && (STANDARD_REJECT_REASONS.has(value) || /^x-.+$/.test(value));
}

/**
 * W-240：检查 `act()` 返回结果（不合法时由 `guardProvider` 在每次调用后抛出
 * `EnsoResultRejectedError`）。合法拒绝码：六个标准字面量＋`/^x-.+/` 自定义码。
 */
export function checkActResult(result: unknown): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];
  if (!isPlainJsonObject(result)) {
    return {
      ok: false,
      violations: ['invalid-act-result'],
      details: [`act() 必须返回普通对象，实际 ${result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result}`],
    };
  }

  const hasOwn = (key: string): boolean => Object.prototype.hasOwnProperty.call(result, key);
  const ok = result['ok'];
  if (typeof ok !== 'boolean') {
    violations.push('invalid-act-result');
    details.push(`act().ok 必须是 boolean，实际 ${typeof ok}`);
  } else if (ok === false) {
    if (!hasOwn('rejected') || result['rejected'] === undefined) {
      violations.push('missing-reject-reason');
      details.push('act().ok 为 false 时必须携带 rejected 原因码');
    } else if (!isValidRejectReason(result['rejected'])) {
      violations.push('unknown-reject-reason');
      details.push(`act().rejected 不是合法拒绝码：${String(result['rejected'])}`);
    }
  } else if (hasOwn('rejected') && result['rejected'] !== undefined) {
    violations.push('unexpected-reject-reason');
    details.push(`act().ok 为 true 时不得携带有效 rejected（实际 ${String(result['rejected'])}）`);
  }

  if (hasOwn('events')) {
    violations.push('unexpected-events-field');
    details.push('act().events 不得存在（即使是 undefined 或空数组）');
  }

  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

/**
 * 检查 `describe()` 自身是否合格。
 *
 * 为什么要单独查：`describe()` 是 AI 面对陌生游戏的第一份说明书。
 * 它的 `id` 为空、或 `actionKinds` 为空，都会让 AI 无法建立初始理解，
 * 但这类缺陷不会触发任何运行时错误——只会静默地让 AI 变笨。
 *
 * 来源：W-002 独立审计发现（小浣熊 `7fa8a15`）——
 * 变异「`describe.id` 置空」未能让验收 #1 变红，说明校验器漏了这两条。
 */
export function checkDescriptor(descriptor: {
  readonly id: string;
  readonly actionKinds: readonly string[];
}): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];

  if (descriptor.id.trim() === '') {
    violations.push('empty-descriptor-id');
    details.push('describe().id 不得为空——AI 用它跨版本比较与识别游戏');
  }

  if (descriptor.actionKinds.length === 0) {
    violations.push('empty-action-kinds');
    details.push(
      'describe().actionKinds 不得为空——空集会让 AI 认为"这个游戏永远无事可做"',
    );
  }

  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}

/**
 * 挂载前的一次性校验。
 *
 * 规范 §7「失败语义」：版本不匹配必须拒绝挂载，不降级、不猜测。
 */
export function validateProvider(provider: EnsoProvider): CheckResult {
  const violations: Violation[] = [];
  const details: string[] = [];

  const REQUIRED_METHODS = ['describe', 'snapshot', 'actions', 'act', 'reset'] as const;
  if (provider === null || provider === undefined) {
    for (const method of REQUIRED_METHODS) {
      violations.push('missing-provider-method');
      details.push(`Provider 缺少必需方法 ${method}()`);
    }
    return { ok: false, violations, details };
  }
  const methodBag = provider as unknown as Record<string, unknown>;
  for (const method of REQUIRED_METHODS) {
    if (typeof methodBag[method] !== 'function') {
      violations.push('missing-provider-method');
      details.push(`Provider 缺少必需方法 ${method}()`);
    }
  }
  if (violations.length > 0) return { ok: false, violations, details };

  const descriptor = provider.describe();

  const descCheck = checkDescriptor(descriptor);
  violations.push(...descCheck.violations);
  details.push(...descCheck.details);

  if (descriptor.ensoVersion !== ENSO_VERSION) {
    violations.push('version-mismatch');
    details.push(
      `协议版本不匹配：Provider 声明 "${descriptor.ensoVersion}"，本运行时要求 "${ENSO_VERSION}"`,
    );
  }

  const snapshot = checkSnapshot(provider.snapshot());
  violations.push(...snapshot.violations);
  details.push(...snapshot.details);

  const actions = checkActions(provider.actions(), descriptor.actionKinds);
  violations.push(...actions.violations);
  details.push(...actions.details);

  return violations.length === 0 ? PASS() : { ok: false, violations, details };
}
