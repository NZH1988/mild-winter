/**
 * W-104 · i18n 三级回退——工单 §七 断言 3 / 4。
 *
 * 【断言 3 前置】先断言该 key 在当前语言字典确实不存在（排除拼写错误假绿）
 * ——工单 §七前置要求，用实例字典的只读拷贝核对。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-104-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/i18n';

describe('W-104 · 三级回退（fallback）', () => {
  it('断言 3 · 当前语言缺 → defaultLocale；defaultLocale 也缺 → 返回 key 本身', () => {
    const source = {
      en: { hello: 'Hello' },
      zh: {}, // zh 有意不含 hello / never-registered
    };
    const i18n = createI18n({
      defaultLocale: 'en',
      dictionaries: source,
    });
    i18n.setLocale('zh');

    // 前置：key 在当前语言（zh）确实不存在（排除拼写错误假绿）
    expect(Object.hasOwn(source.zh, 'hello')).toBe(false);
    expect(Object.hasOwn(source.zh, 'never-registered')).toBe(false);

    // 第一级缺 → 第二级（defaultLocale=en）命中
    expect(i18n.t('hello')).toBe('Hello');

    // 第二级也缺 → 第三级：返回 key 本身（原样，不插值）
    expect(Object.hasOwn(source.en, 'never-registered')).toBe(false);
    expect(i18n.t('never-registered')).toBe('never-registered');
    // 造红对照：第三级返回空串 → 红；返回 undefined → 类型断言红；做插值改写 key → 红
  });

  it('回退补充 · 空串词条视为未注册，不得短路回退链（设计判断见自检报告 §二）', () => {
    const i18n = createI18n({
      defaultLocale: 'en',
      dictionaries: {
        en: { hello: 'Hello' },
        zh: { hello: '' }, // zh 注册了空串——若按"已注册"短路，返回空串违反硬保证
      },
    });
    i18n.setLocale('zh');
    expect(i18n.t('hello')).toBe('Hello'); // 越过空串词条回退到 en
    // 造红对照：空串词条被当作命中 → 返回 '' → 等值断言红
  });

  it('断言 4 · t 对任何输入都不得返回 ""（遍历一组 key 断言非空）', () => {
    const i18n = createI18n({
      defaultLocale: 'en',
      dictionaries: {
        en: { hello: 'Hello', greet: 'Hi {name}', emptyValue: '' },
        zh: { hello: '你好', emptyValue: '', greet: '嗨 {name}' },
      },
    });

    const keys = [
      'hello', // 两语言都有
      'greet', // 带占位符，缺参数（占位符保留，仍非空）
      'emptyValue', // 两语言都注册为空串（必须按未注册处理 → 回退/返回 key）
      'missing-everywhere', // 三级回退到 key 本身
    ];

    for (const locale of ['en', 'zh'] as const) {
      i18n.setLocale(locale);
      for (const key of keys) {
        const text = i18n.t(key);
        expect(text.length).toBeGreaterThan(0); // 任何输入不得返回空串
        expect(text).not.toBe('');
      }
      // 带参数路径同样不得返回空串
      expect(i18n.t('greet', { name: 'A' }).length).toBeGreaterThan(0);
      expect(i18n.t('emptyValue', { name: 'A' }).length).toBeGreaterThan(0);
    }
  });

  it('回退补充 · 缺词警告 onMissingKey 按回退去向回调一次（构造注入，零全局副作用）', () => {
    const events: Array<{ key: string; locale: string; outcome: string }> = [];
    const i18n = createI18n({
      defaultLocale: 'en',
      dictionaries: {
        en: { hello: 'Hello' },
        zh: {},
      },
      onMissingKey: (event) => events.push({ ...event }),
    });
    i18n.setLocale('zh');

    i18n.t('hello'); // 回退到 default-locale
    i18n.t('gone'); // 回退到 key-itself
    i18n.t('hello'); // 再次缺词，仍回调（每次 t 一条）

    expect(events).toEqual([
      { key: 'hello', locale: 'zh', outcome: 'default-locale' },
      { key: 'gone', locale: 'zh', outcome: 'key-itself' },
      { key: 'hello', locale: 'zh', outcome: 'default-locale' },
    ]);
    // 造红对照：不回调 / 多回调 / outcome 标错，均在 toEqual 上红
  });
});
