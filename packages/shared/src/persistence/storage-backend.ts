/**
 * storage-backend —— localStorage 后端（浏览器场景）。
 *
 * 构造注入 Storage 实例（03 §3.2 D-009）：本类不触碰 `window.localStorage`
 * 全局变量，由调用方在浏览器入口注入（`new LocalStorageBackend(window.localStorage)`）；
 * Node / 测试环境可注入桩对象（实现 Storage 接口的最小形状即可）。
 *
 * localStorage 没有 keys() API，经 `length` + `key(i)` 枚举；
 * `key(i)` 越界返回 null，枚举时跳过。
 *
 * set 的失败（如配额超限 QuotaExceededError）直接向上抛出——
 * 由 Persistence.save 捕获并翻译为 `backend-write-failed`（失败可解释，
 * 不在后端层静默吞错）。
 */

import type { PersistenceBackend } from './types';

export class LocalStorageBackend implements PersistenceBackend {
  private readonly storage: Storage;

  constructor(storage: Storage) {
    if (
      storage === null ||
      typeof storage !== 'object' ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function' ||
      typeof storage.removeItem !== 'function' ||
      typeof storage.length !== 'number' ||
      typeof storage.key !== 'function'
    ) {
      throw new RangeError(
        'LocalStorageBackend: 构造参数必须是实现 Storage 接口的对象（getItem/setItem/removeItem/length/key）',
      );
    }
    this.storage = storage;
  }

  get(key: string): string | null {
    return this.storage.getItem(key);
  }

  set(key: string, value: string): void {
    this.storage.setItem(key, value);
  }

  remove(key: string): void {
    this.storage.removeItem(key);
  }

  keys(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key !== null) out.push(key);
    }
    return out;
  }
}
