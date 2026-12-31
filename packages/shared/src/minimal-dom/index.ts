/**
 * shared/minimal-dom · 出口（W-177 · D-037 裁准收窄版）。
 * 叶子模块：本目录不依赖 shared 其余模块与 enso/runtime/引擎；三引擎单向引用。
 */
export type {
  MinimalKeyboardEvent,
  MinimalGamepad,
  MinimalLoadedImage,
  MinimalCanvasImageSource,
  MinimalCanvas2DBase,
} from './types.js';
export {
  loadImageElement,
} from './image-loader.js';
export type { ImageElementFactory, LoadImageElementOptions } from './image-loader.js';
