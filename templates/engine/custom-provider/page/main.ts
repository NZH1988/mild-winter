/**
 * custom 模板 · 最小页面说明（纯逻辑骨架，无 2D/3D 渲染强制）
 *
 * 本文件只做页面说明与占位。自定义规则作者按需在此接入渲染、输入与
 * 宿主泵；ENSO 五方法全部在 src/provider.ts 里完成，与页面无关。
 */

import { createCustomProvider } from '../src/index.js';

const provider = createCustomProvider();
console.log('[custom-provider]', JSON.stringify(provider.describe(), null, 2));
