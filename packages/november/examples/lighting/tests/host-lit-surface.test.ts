/**
 * 示例测试：宿主怎么注入受光表面。
 */

import { describe, expect, it } from 'vitest';
import { browserLitSurface, softwareLitSurface, withLitSurface } from '../src/host-lit-surface';
import type { RenderContext } from '@mildwinter/november';

describe('示例 · 宿主注入受光表面', () => {
  it('软件画布：工厂每次返回同一块缓冲，flush 空操作；尺寸不符当场抛错', () => {
    const pixels = new Uint8ClampedArray(4 * 3 * 4);
    const factory = softwareLitSurface(pixels, 4, 3);
    expect(factory().data).toBe(pixels);
    expect(() => factory().flush()).not.toThrow();
    expect(() => softwareLitSurface(new Uint8ClampedArray(16), 4, 3)()).toThrow(RangeError);
  });

  it('浏览器：工厂在光通道时点取一帧像素，flush 才写回', () => {
    const written: Uint8ClampedArray[] = [];
    const ctx = {
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: { data: Uint8ClampedArray }) => { written.push(image.data); },
    };
    const surface = browserLitSurface(ctx, 2, 2)();
    surface.data[0] = 200;
    expect(written).toEqual([]);
    surface.flush();
    expect(written).toEqual([surface.data]);
    expect(surface.data[0]).toBe(200);
  });

  it('withLitSurface：把工厂补到渲染上下文上，要什么光与像素在哪成对出现', () => {
    const base: Pick<RenderContext, 'lighting'> = { lighting: { ambient: [0.5, 0.5, 0.5] } };
    const context = withLitSurface(base, softwareLitSurface(new Uint8ClampedArray(16), 2, 2));
    expect(context.lighting?.ambient).toEqual([0.5, 0.5, 0.5]);
    expect(typeof context.litSurface).toBe('function');
  });
});
