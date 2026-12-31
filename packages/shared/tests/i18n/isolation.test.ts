/**
 * W-104 · i18n 多实例语言隔离——工单 §七 断言 8。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-104-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/i18n';

const sharedSource = {
  en: { hello: 'Hello' },
  zh: { hello: '你好' },
  ja: { hello: 'こんにちは' },
};

describe('W-104 · 多实例语言隔离（isolation）', () => {
  it('断言 8 · 两个实例不同语言互不影响（共享状态即互相污染 → 红）', () => {
    const zhApp = createI18n({ defaultLocale: 'en', dictionaries: sharedSource });
    const jaApp = createI18n({ defaultLocale: 'en', dictionaries: sharedSource });

    zhApp.setLocale('zh');
    jaApp.setLocale('ja');

    // 各自语言各自取词
    expect(zhApp.t('hello')).toBe('你好');
    expect(jaApp.t('hello')).toBe('こんにちは');

    // 切换互不串扰
    zhApp.setLocale('en');
    expect(jaApp.locale).toBe('ja'); // B 的当前语言不受 A 切换影响
    expect(jaApp.t('hello')).toBe('こんにちは');
    expect(zhApp.t('hello')).toBe('Hello');
    // 造红对照：模块级字典/全局当前语言 → A 切换污染 B → 红
  });

  it('隔离补充 · 构造后修改传入字典对象，不影响已建实例（防御性拷贝）', () => {
    // P0-2 修法（小美方案 A，20261210-203909 重裁实测 tsc 0）：
    //   外层不用 Record 标注——本仓 noUncheckedIndexedAccess 下 Record 点号访问
    //   等价于索引访问（返回 V | undefined），赋值行撞 TS18048；外层按字面量推断
    //   得精确属性（非 undefined）；内层 as Record<string, string> 修原 TS2339
    //   （可加新键）。初版 Record 标注修法作废，见 K-007 与 W-103 报告 §七
    const source = {
      en: { hello: 'Hello' } as Record<string, string>,
      zh: { hello: '你好' } as Record<string, string>,
    };
    const i18n = createI18n({ defaultLocale: 'en', dictionaries: source });

    // 调用方构造后篡改字典
    source.zh.hello = '被污染了';
    source.en.newKey = '新词条';

    i18n.setLocale('zh');
    expect(i18n.t('hello')).toBe('你好'); // 仍是构造时的副本
    expect(i18n.t('newKey')).toBe('newKey'); // 新词条对实例不可见（构造期快照）
    // 造红对照：引用共享（不拷贝）→ 篡改渗入实例 → 红
  });

  it('隔离补充 · 字典集合不同的两实例并存（实例集合 = 闭包状态，无模块级注册表）', () => {
    const onlyEn = createI18n({
      defaultLocale: 'en',
      dictionaries: { en: { hello: 'Hello' } },
    });
    const zhJa = createI18n({
      defaultLocale: 'zh',
      dictionaries: sharedSource,
    });

    expect(onlyEn.locale).toBe('en');
    expect(zhJa.locale).toBe('zh');
    expect(() => onlyEn.setLocale('ja')).toThrow(RangeError); // 只对 zhJa 注册
    expect(() => zhJa.setLocale('ja')).not.toThrow();
    expect(zhJa.t('hello')).toBe('こんにちは');
  });
});
