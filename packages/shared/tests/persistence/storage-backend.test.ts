/**
 * W-103 收尾 · LocalStorageBackend 最小测试
 *        大王 2026-12-10 21:27 令（小甜 21:28 进场令 20261210-212846-006398）。
 *
 * 背景（小美收尾裁定）：LocalStorageBackend 没有专用测试，是 W-103 唯一没被验证的代码，
 * 不判红，补一条最小测试（小美原话「一条就够，不需要完整覆盖」，进场令列三条）。
 *
 * 边界（进场令 §四）：只写测试、不改实现——实现已复验通过冻结（小浣熊 d594034），
 * 本文件不触碰 src/persistence 下任何文件。
 *
 * 【假 Storage 桩】Native Node 环境（vitest environment: 'node'），零浏览器依赖：
 *   实现 getItem/setItem/removeItem/length/key（storage-backend.ts 构造校验最小形状）
 *   + clear（仅补全 @types/node Storage 类型形状，构造校验不查它）；
 *   内部 Map 存储；failOnSet 注入后 setItem 即抛，模拟 localStorage 配额满（QuotaExceededError）。
 *
 * 三条最小断言（进场令 §二）：
 *   1. 存 → 取一致：backend.set(k, v) 后 backend.get(k) === v；
 *   2. 取不存在的 key → 返回 null，不是抛错；
 *   3. 后端抛错（setItem 配额满）→ 错误向上传递：backend.set 直接抛出原错误对象，
 *      经 Persistence.save 走翻译路径返回 backend-write-failed（index.ts 既定行为）。
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, LocalStorageBackend } from '../../src/persistence';

/**
 * 假 Storage 桩工厂。零浏览器依赖：不碰 window/localStorage 全局变量，
 * 纯 Map 实现，行为对齐 Web Storage 语义（missing key → null、key(i) 越界 → null）。
 */
function createStorageStub(options?: {
  failOnSet?: (key: string) => Error | null;
}): Storage {
  const map = new Map<string, string>();
  return {
    get length(): number {
      return map.size;
    },
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) as string) : null;
    },
    setItem(key: string, value: string): void {
      const err = options?.failOnSet?.(key) ?? null;
      if (err !== null) throw err;
      map.set(key, String(value));
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    key(index: number): string | null {
      // noUncheckedIndexedAccess 下越界为 undefined，对齐 Storage.key 越界返回 null 的语义
      return [...map.keys()][index] ?? null;
    },
    clear(): void {
      map.clear();
    },
  };
}

describe('W-103 收尾 · LocalStorageBackend 最小测试（假 Storage 桩）', () => {
  it('断言 1 · 存 → 取一致：set(k, v) 后 get(k) === v', () => {
    const backend = new LocalStorageBackend(createStorageStub());

    backend.set('slot-a', '{"hp":100}');
    expect(backend.get('slot-a')).toBe('{"hp":100}');
    // 造红对照：set/get 走错存储位置或返回被改写的值，toBe 即红
  });

  it('断言 2 · 取不存在的 key → 返回 null，不是抛错', () => {
    const backend = new LocalStorageBackend(createStorageStub());

    // 不包 try/catch：实现若对 missing key 抛错，测试直接红（抛错=不符合 get 契约）
    expect(backend.get('never-saved')).toBeNull();
    // 造红对照：返回 undefined / 空串 / 抛错，toBeNull 或测试本身即红
  });

  it('断言 3 · setItem 配额满抛错 → 向上传递（直接抛原错误 + 经 Persistence.save 翻译 backend-write-failed）', () => {
    const quotaError = new Error('QuotaExceededError: the quota has been exceeded');
    const backend = new LocalStorageBackend(
      createStorageStub({ failOnSet: () => quotaError }),
    );

    // ① 直接调用 backend.set：原错误对象向上传递、不被吞（types.ts「后端写入失败直接抛出」）。
    //    用 identity 断言（toBe 同一对象）证明是"传递"而不是重新编造的错误。
    let caught: unknown = null;
    try {
      backend.set('slot-b', 'v');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(quotaError);

    // ② 经 Persistence.save：backend.set 抛错被翻译为 backend-write-failed，
    //    detail 保留原错误信息（index.ts 既定行为，此处只验证、不改实现）
    const persistence = createPersistence({
      namespace: 'quotans',
      version: 1,
      backend,
    });
    const result = persistence.save('slot-b', { hp: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('backend-write-failed');
      expect(result.detail).toContain('QuotaExceededError');
    }
    // 造红对照：实现若静默吞错返回 ok:true、reason 换成别的、或 detail 不含原错误信息，对应断言即红
  });
});
