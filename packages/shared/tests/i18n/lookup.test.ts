/**
 * W-104 · i18n 取词与插值——工单 §七 断言 1 / 2 / 7。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令），
 * 实测跑批由审计方（小浣熊）/代跑人执行。造红构造与预期现象见
 * 《W-104-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/i18n';

/** 测试字典（每个用例独立构造实例，杜绝用例间串扰） */
function build() {
  return createI18n({
    defaultLocale: 'en',
    dictionaries: {
      en: {
        hello: 'Hello',
        greet: 'Hello, {name}!',
        count: 'You have {n} items.',
        pair: '{a} and {b}',
      },
      zh: {
        hello: '你好',
        greet: '你好，{name}！',
      },
    },
  });
}

describe('W-104 · 取词与插值（lookup）', () => {
  it('断言 1 · t(key) 返回当前语言文本（当前语言命中）', () => {
    const i18n = build();
    // 初始 locale = defaultLocale = en
    expect(i18n.t('hello')).toBe('Hello');

    i18n.setLocale('zh');
    expect(i18n.t('hello')).toBe('你好');
    // 造红对照：回退链断裂/字典查错 → 返回 key 本身 → 红
  });

  it('断言 2 · 插值：t("greet", {name:"A"}) → "Hello, A!"（字符串参数）', () => {
    const i18n = build();
    expect(i18n.t('greet', { name: 'A' })).toBe('Hello, A!');
  });

  it('插值补充 · 数字参数 String 化；多参数全替换', () => {
    const i18n = build();
    expect(i18n.t('count', { n: 3 })).toBe('You have 3 items.');
    expect(i18n.t('pair', { a: 'x', b: 'y' })).toBe('x and y');
  });

  it('断言 7 · 缺插值参数 → 保留 {name} 占位符原样（不抛错、不返回空）', () => {
    const i18n = build();
    // 缺 name：占位符保留
    expect(i18n.t('greet')).toBe('Hello, {name}!');
    // 部分缺：提供的替换、缺的保留
    expect(i18n.t('pair', { a: 'x' })).toBe('x and {b}');
    // 提供了文本中不存在的参数：不影响
    expect(i18n.t('hello', { unused: 1 })).toBe('Hello');
    // 造红对照：缺参数时抛错（测试直接红）/ 返回空串（非空断言红）/ 清空占位符（等值断言红）
  });

  it('插值补充 · params 显式传 undefined 值等同缺失，保留占位符', () => {
    const i18n = build();
    expect(i18n.t('greet', { name: undefined as unknown as string })).toBe(
      'Hello, {name}!',
    );
  });
});
