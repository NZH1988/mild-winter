/**
 * 示例 · 宿主怎么给渲染器「受光表面」（阶段十 S10-1）
 *
 * 运行：npx vitest run packages/december/examples/lighting
 * 渲染器不认识画布后端：宿主在 `RenderContext.litSurface` 上注入一个工厂，渲染器在光通道时点调用它。
 * 本文件在 December 与 November 各有一份，除包名外一字不改（测试钉死）。
 */
import { checkLitSurface, type LitSurface } from '@mildwinter/november';

/** 一帧像素的形状：RGBA8、行优先、长度 = width × height × 4。 */
export type RgbaFrameBuffer = Uint8ClampedArray;

/** headless（E3 唯一认定的路径）：缓冲就是帧缓冲本身，光通道原位改写，flush 空操作。 */
export function softwareLitSurface(pixels: RgbaFrameBuffer, width: number, height: number): () => LitSurface {
  const surface: LitSurface = { data: pixels, flush() {} };
  return () => checkLitSurface(surface, width, height);
}

/** 浏览器 canvas 2D 上与像素读写有关的两名成员（结构类型；真实 CanvasRenderingContext2D 满足它，不引 DOM 类型）。 */
export interface PixelAccessContext {
  getImageData(x: number, y: number, width: number, height: number): { readonly data: Uint8ClampedArray };
  putImageData(image: { readonly data: Uint8ClampedArray }, x: number, y: number): void;
}

/** 浏览器：工厂在光通道时点取一帧像素，flush 把改过的像素写回画布（预登记豁免面，只做参考判定）。 */
export function browserLitSurface(ctx: PixelAccessContext, width: number, height: number): () => LitSurface {
  return () => {
    const image = ctx.getImageData(0, 0, width, height);
    const surface: LitSurface = { data: image.data, flush: () => ctx.putImageData(image, 0, 0) };
    return checkLitSurface(surface, width, height);
  };
}

/** 往渲染上下文上补 `litSurface`：要什么光（lighting）与像素在哪（litSurface）总是成对出现。 */
export function withLitSurface<T extends object>(
  context: T,
  surface: () => LitSurface,
): T & { litSurface: () => LitSurface } {
  return { ...context, litSurface: surface };
}
