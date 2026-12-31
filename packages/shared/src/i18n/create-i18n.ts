/**
 * create-i18n —— I18n 实现（W-104）。
 *
 * 【三个设计判断的实现落位（工单 §八，理由详见自检报告 §二）】
 *   1. 回退链：当前 locale →（仅当与 defaultLocale 不同时）defaultLocale →
 *      返回 key 本身（原样返回，不做插值——key 是标识符不是文案，插值会改写它）；
 *      终止条件 = 三级走完，永不返回空串（空串词条按未注册处理）。
 *   2. 缺插值参数：保留 `{name}` 占位符原样——抛错会让游戏崩，返回空会让文本残缺，
 *      保留占位符人能看出参数没传、AI 也能从文本读出占位符（工单 §六）。
 *   3. 多实例隔离：全部状态（当前语言 + 字典副本）活在实例闭包里，
 *      无模块级字典、无全局 setter；构造时对传入字典做逐 locale 浅拷贝，
 *      调用方后续改动不影响实例。
 *
 * 【失败语义】构造参数非法 / defaultLocale 未注册 / t 空 key / setLocale 未注册语言
 *   一律抛 RangeError（不静默）——家族失败语义风格（W-102 同款）。
 */

import type { I18n, I18nOptions, MissingKeyEvent } from './types';

/** 插值占位符：{name}，name 限 [A-Za-z0-9_]（不含 `{` `}` 本身，无转义语义） */
const INTERPOLATION_PATTERN = /\{([A-Za-z0-9_]+)\}/g;

/**
 * 参数插值：params 提供的键替换占位符；缺失的键保留 `{name}` 原样。
 * params === undefined 时原文返回（占位符原样保留）。
 */
function interpolate(
  text: string,
  params: Record<string, string | number> | undefined,
): string {
  if (params === undefined) return text;
  return text.replace(INTERPOLATION_PATTERN, (whole: string, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

export function createI18n(options: I18nOptions): I18n {
  // ── 构造期校验（失败语义：一律 RangeError，不静默）──
  if (
    typeof options.defaultLocale !== 'string' ||
    options.defaultLocale.length === 0
  ) {
    throw new RangeError(
      `createI18n: defaultLocale 必须是非空字符串，收到 ${String(options.defaultLocale)}`,
    );
  }
  if (typeof options.dictionaries !== 'object' || options.dictionaries === null) {
    throw new RangeError('createI18n: dictionaries 必须是对象');
  }

  // 防御性拷贝（逐 locale 浅拷贝）：多实例隔离的一部分——
  // 调用方在构造后修改传入字典不得影响已建实例
  const dictionaries: Record<string, Record<string, string>> = {};
  for (const [locale, dict] of Object.entries(options.dictionaries)) {
    if (typeof dict !== 'object' || dict === null) {
      throw new RangeError(
        `createI18n: dictionaries[${locale}] 必须是对象，收到 ${String(dict)}`,
      );
    }
    const copy: Record<string, string> = {};
    for (const [key, value] of Object.entries(dict)) {
      if (typeof value !== 'string') {
        throw new RangeError(
          `createI18n: 词条 ${locale}/${key} 值必须是 string，收到 ${typeof value}`,
        );
      }
      copy[key] = value;
    }
    dictionaries[locale] = copy;
  }
  if (!Object.hasOwn(dictionaries, options.defaultLocale)) {
    throw new RangeError(
      `createI18n: defaultLocale "${options.defaultLocale}" 未在 dictionaries 注册——回退链第二级会整体失效，拒绝构造`,
    );
  }

  const onMissingKey = options.onMissingKey;
  let current = options.defaultLocale;

  /** 查词：空串词条视为未注册（硬保证「永不返回空串」；空翻译属注册错误） */
  const lookup = (locale: string, key: string): string | undefined => {
    const value = dictionaries[locale]?.[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };

  const notifyMissing = (event: MissingKeyEvent): void => {
    if (onMissingKey !== undefined) onMissingKey(event);
  };

  return {
    t(key: string, params?: Record<string, string | number>): string {
      if (typeof key !== 'string' || key.length === 0) {
        throw new RangeError(`t: key 必须是非空字符串，收到 ${String(key)}`);
      }

      // 第一级：当前 locale
      const inCurrent = lookup(current, key);
      if (inCurrent !== undefined) return interpolate(inCurrent, params);

      // 第二级：defaultLocale（当前语言已与默认相同时无需重复查——必不命中）
      if (current !== options.defaultLocale) {
        const inDefault = lookup(options.defaultLocale, key);
        if (inDefault !== undefined) {
          notifyMissing({ key, locale: current, outcome: 'default-locale' });
          return interpolate(inDefault, params);
        }
      }

      // 第三级：返回 key 本身（原样返回，不插值——key 是标识符不是文案）
      notifyMissing({ key, locale: current, outcome: 'key-itself' });
      return key;
    },

    setLocale(locale: string): void {
      if (typeof locale !== 'string' || !Object.hasOwn(dictionaries, locale)) {
        throw new RangeError(
          `setLocale: 语言 "${String(locale)}" 未注册（已注册：${Object.keys(dictionaries).join(', ') || '无'}）——不得静默保留旧语言假装成功`,
        );
      }
      // 调用返回后立即生效：current 是闭包变量，locale getter 与 t 均直读
      current = locale;
    },

    get locale(): string {
      return current;
    },
  };
}
