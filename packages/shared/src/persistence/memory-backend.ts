/**
 * memory-backend —— 内存后端（Map 存储）。
 *
 * 定位：测试与进程内场景的轻量后端（工单 §二「内存后端（测试用）」）。
 * 全部状态活在实例字段里，无模块级可变变量、无隐式单例（03 §3.2）；
 * 多实例天然隔离（isolation.test.ts 的对照面之一）。
 */

import type { PersistenceBackend } from './types';

export class MemoryBackend implements PersistenceBackend {
  private readonly store = new Map<string, string>();

  get(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.store.set(key, value);
  }

  remove(key: string): void {
    this.store.delete(key);
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}
