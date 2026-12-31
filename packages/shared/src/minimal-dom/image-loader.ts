/**
 * shared/minimal-dom · 显式图片加载工厂（W-177 · D-037 ②；W-228 · N-3 改参数注入）。
 *
 * 三引擎原本各自写一遍「new Image() → onload/onerror → Promise」（Dec loadSpriteSheet /
 * Nov loadImage / Jan loadTexture），语义相同、失败语义各异（裸 reject / 带 id 的 Error）。
 * 本工厂收成一份：成功 resolve 图片元素；失败 reject 带 url 上下文的 Error（显式失败语义，
 * D-037 裁准口径）；构造注入可整体替换（测试塞假 loader / 特殊环境自定义）；
 * headless 下无 Image 即 ReferenceError——诚实失败，不塞假实现（W-115/W-118 同口径）。
 *
 * 本模块**不持真值**：W-228（N-3）起构造注入走**参数**（`opts.factory`），
 * **无包级可变状态、无包级全局 setter**（原「设置工厂／还原工厂」两个包级全局导出已移除，
 * 依 `03` §3.2「禁止模块级可变变量保存当前实现、禁止包级全局 setter」）；
 * 生产路径走默认浏览器构造，行为与三引擎原实现一致（同 seed/输入 → 同结果）。
 */
import type { MinimalLoadedImage } from './types.js';

/** 图片元素构造器形状：无参构造，返回图片元素（默认实现即浏览器 `new Image()`）。 */
export type ImageElementFactory = () => MinimalLoadedImage;

export interface LoadImageElementOptions {
  /** Jan 纹理路径用（'anonymous'）；2D 路径不需要设。 */
  crossOrigin?: string;
  /**
   * 构造注入（W-228）：本次调用专属的图片元素构造器。
   * 缺省用默认工厂 `() => new Image()`；每次调用各自取用，不保存「当前实现」。
   */
  factory?: ImageElementFactory;
}

// 浏览器专属路径：运行期取浏览器全局 Image；headless 下该名字不存在，
// `new Image()` ReferenceError 是诚实失败（W-115/W-118 的 declare 口径，仓内 lib 无 DOM）。
declare const Image: { new (): MinimalLoadedImage };

/**
 * 默认工厂：浏览器 `new Image()`。
 * headless（无 Image）下该调用同步抛 ReferenceError——诚实失败、不塞假实现。
 */
function defaultImageElementFactory(): MinimalLoadedImage {
  return new Image();
}

/**
 * 加载一张图片（显式工厂；D-037 ②；W-228 改 `opts.factory` 参数注入）。
 * - 成功：resolve 图片元素（onload 后 width/height 可用）；
 * - 失败：reject 带 url 上下文的 Error（显式失败语义）；
 * - headless（无 Image）：默认工厂抛 ReferenceError，诚实失败、不塞假实现。
 */
export function loadImageElement(
  url: string,
  opts?: LoadImageElementOptions,
): Promise<MinimalLoadedImage> {
  const factory = opts?.factory ?? defaultImageElementFactory;
  const image = factory();
  return new Promise<MinimalLoadedImage>((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = (event) => {
      reject(new Error(`loadImageElement 加载失败: ${url}`));
      void event;
    };
    if (opts?.crossOrigin !== undefined) {
      image.crossOrigin = opts.crossOrigin;
    }
    image.src = url;
  });
}
