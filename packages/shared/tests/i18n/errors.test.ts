/**
 * W-104 · i18n 失败语义——工单 §七 断言 6 + 工单 §六（t 空 key 抛错）+ 构造期校验。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 造红构造与预期现象见《W-104-自检报告-Loomy-20261210.md》。
 */

import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/i18n';

function build() {
  return createI18n({
    defaultLocale: 'en',
    dictionaries: {
      en: { hello: 'Hello' },
      zh: { hello: '你好' },
    },
  });
}

describe('W-104 · 失败语义（errors）', () => {
  it('断言 6 · setLocale("未注册") → 抛 RangeError（不得静默保留旧语言假装成功）', () => {
    const i18n = build();
    i18n.setLocale('zh');

    expect(() => i18n.setLocale('fr')).toThrow(RangeError);
    expect(() => i18n.setLocale('EN')).toThrow(RangeError); // 大小写敏感，未注册即未注册
    expect(() => i18n.setLocale('')).toThrow(RangeError);

    // 抛错后不得有副作用：语言保持 zh 且继续正常工作
    expect(i18n.locale).toBe('zh');
    expect(i18n.t('hello')).toBe('你好');
    // 造红对照：静默保留旧语言并假装成功（不抛错）→ toThrow 红；
    // 抛错但污染状态（locale 变了或字典被改）→ 后两条断言红
  });

  it('失败语义补充 · t 空 key 抛 RangeError（工单 §六）；非 string key 同样抛', () => {
    const i18n = build();
    expect(() => i18n.t('')).toThrow(RangeError);
    expect(() => i18n.t(undefined as unknown as string)).toThrow(RangeError);
    expect(() => i18n.t(null as unknown as string)).toThrow(RangeError);
    expect(() => i18n.t(42 as unknown as string)).toThrow(RangeError);
    // 造红对照：空 key 静默返回 key 本身（空串）→ 违反「永不返回空串」硬保证 → toThrow 红
  });

  it('构造期校验 · defaultLocale 未在 dictionaries 注册 → RangeError（拒绝构造）', () => {
    expect(() =>
      createI18n({
        defaultLocale: 'fr', // 未注册——回退第二级会整体失效
        dictionaries: { en: { hello: 'Hello' } },
      }),
    ).toThrow(RangeError);
    // 造红对照：静默接受 → 二级回退永远落空、退化成两级 → 语义错误但难以察觉，故构造期拒绝
  });

  it('构造期校验 · defaultLocale 空 / dictionaries 非对象 / 词条值非 string → RangeError', () => {
    expect(() =>
      createI18n({
        defaultLocale: '',
        dictionaries: { en: {} },
      }),
    ).toThrow(RangeError);
    expect(() =>
      createI18n({
        defaultLocale: 'en',
        dictionaries: null as unknown as Record<string, Record<string, string>>,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createI18n({
        defaultLocale: 'en',
        dictionaries: { en: { bad: 42 as unknown as string } },
      }),
    ).toThrow(RangeError);
  });
});
