/**
 * i18n 公共接口 —— 03 §4.3 写死；W-104（国际化）。
 *
 * 本模块提供字典注册、取词、插值、缺词回退与语言切换：
 *   - 三级回退写死：当前 locale → defaultLocale → 返回 key 本身，**永不返回空串**
 *     （03 §4.3：AI 读到空会误判为「无文字」；返回 key 至少知道「这里有个词，没翻译」）；
 *   - setLocale 切到未注册语言必须抛错，不得静默保留旧语言假装成功；
 *   - 缺插值参数保留 `{name}` 占位符原样（不抛错、不返回空——见工单 §六设计判断）。
 *
 * 依赖叶子：不依赖任何其他共享模块（03 §3.1 DAG，i18n 独立）。
 */

/** 缺词事件：开发期缺词警告的载荷（03 §4.3 职责），经构造注入回调交付，库本体零全局副作用 */
export interface MissingKeyEvent {
  /** 触发回退的 key */
  readonly key: string;
  /** 发起查找的 locale（即当时的当前语言） */
  readonly locale: string;
  /** 本次 t() 实际回退去向 */
  readonly outcome: 'default-locale' | 'key-itself';
}

export type MissingKeyHandler = (event: MissingKeyEvent) => void;

export interface I18nOptions {
  /** 默认语言：回退链第二级；必须已在 dictionaries 注册（否则二级整体失效——构造期拒绝，见 create-i18n） */
  readonly defaultLocale: string;
  /** 初始字典：locale → (key → 文本)。空串词条视为未注册（硬保证「永不返回空串」） */
  readonly dictionaries: Record<string, Record<string, string>>;
  /** 开发期缺词警告（可选，构造注入）：当前语言缺词触发回退时回调一次 */
  readonly onMissingKey?: MissingKeyHandler;
}

export interface I18n {
  t(key: string, params?: Record<string, string | number>): string;
  /** 调用返回后，后续取词立即使用新语言 */
  setLocale(locale: string): void;
  readonly locale: string;
}
