/**
 * ENSO 生命周期守卫（W-237 · 阶段十四 · 按 Q2 终裁 3547841）
 *
 * 非侵入句柄：`EnsoProvider` 仍是干净五方法，不增加第六方法；`dispose()` 在句柄上。
 * - 未终结前：句柄 `provider` 的全部调用透明转发给内部 provider，非协议面方法仍绑定可用；
 * - `dispose()` 幂等且不可逆；终结后句柄 `provider` 的五个协议方法（含 describe）一律抛
 *   `EnsoLifecycleError`（name/code `provider-disposed`/message 含 context），优先于任何业务拒绝；
 * - 原裸 provider 不因被包装而改变自身状态；装配层只对外暴露句柄的 `provider`；
 * - 组合顺序：先 `guardProvider(provider)`，再 `guardLifecycle(guarded)` 放最外层；
 * - 本包不 import runtime：宿主释放函数必须成对调用 `loop.dispose()` 与 `life.dispose()`。
 */
import type { EnsoProvider } from './types.js';

/** 生命周期终结后调用协议方法抛出的错（`01 §七` 生命周期守卫小节）。 */
export class EnsoLifecycleError extends Error {
  readonly code = 'provider-disposed' as const;

  constructor(context: string, method: string) {
    super(`ENSO 生命周期错误：${context} 的受管 provider 已 dispose（provider-disposed），不得再调用 ${method}()`);
    this.name = 'EnsoLifecycleError';
  }
}

/** `guardLifecycle` 返回的非侵入句柄：`provider` 是唯一对外协议入口。 */
export interface EnsoLifecycleHandle<T extends EnsoProvider = EnsoProvider> {
  /** 受管的协议 Provider（仍是五方法接口）。 */
  readonly provider: T;
  /** 终止生命周期：幂等，重复调用无副作用。 */
  dispose(): void;
  /** 当前是否已终结。 */
  readonly disposed: boolean;
}

const PROTOCOL_METHODS: ReadonlySet<PropertyKey> = new Set<PropertyKey>([
  'describe',
  'snapshot',
  'actions',
  'act',
  'reset',
]);

/** 给 provider 套上生命周期句柄（不修改原 provider；组合时放最外层）。 */
export function guardLifecycle<T extends EnsoProvider>(provider: T, context?: string): EnsoLifecycleHandle<T> {
  if (provider === null || (typeof provider !== 'object' && typeof provider !== 'function')) {
    throw new TypeError('guardLifecycle 需要一个 provider 对象');
  }
  const label = context ?? 'provider';
  let disposed = false;

  const guarded = new Proxy(provider, {
    get(target, property) {
      if (PROTOCOL_METHODS.has(property)) {
        return (...args: unknown[]): unknown => {
          if (disposed) throw new EnsoLifecycleError(label, String(property));
          const method = Reflect.get(target, property, target) as (...params: unknown[]) => unknown;
          return method.apply(target, args);
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      // 绑定到原对象：类实例私有字段在 Proxy 上访问会 TypeError；非协议面方法保持可用。
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

  return {
    get provider(): T {
      return guarded as T;
    },
    dispose(): void {
      disposed = true;
    },
    get disposed(): boolean {
      return disposed;
    },
  };
}
