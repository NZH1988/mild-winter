/**
 * 共享层 · `i18n` 模块导出面（W-104）。
 *
 * 公共导出面保持最小（03 §4.3 接口）：I18n / I18nOptions / MissingKeyEvent /
 * MissingKeyHandler / createI18n。实现细节全部收在 create-i18n.ts。
 */

export type {
  I18n,
  I18nOptions,
  MissingKeyEvent,
  MissingKeyHandler,
} from './types';
export { createI18n } from './create-i18n';
