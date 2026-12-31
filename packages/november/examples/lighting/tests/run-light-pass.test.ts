/**
 * 示例测试：光通道参考驱动的协议行为。这里的每像素通道是**测试替身**（把 RGB 减半），不是光照公式。
 */

import { describe, expect, it } from 'vitest';
import type { LightRig, LitSurface } from '@mildwinter/november';
import { runLightPass } from '../src/run-light-pass';

type Call = { x: number; y: number; rgba: number[] };

/** 测试替身：把 RGB 减半，并记下每次调用。 */
function halvingSpy(calls: Call[]) {
  return (_prepared: unknown, _width: number, _height: number, x: number, y: number, rgba: readonly number[]) => {
    calls.push({ x, y, rgba: [...rgba] });
    return [Math.floor((rgba[0] ?? 0) / 2), Math.floor((rgba[1] ?? 0) / 2), Math.floor((rgba[2] ?? 0) / 2), rgba[3] ?? 0];
  };
}

/** 一块全 200 的画布，外加会数「取了几次像素、flush 了几次」的受光表面工厂。 */
function scene(width: number, height: number) {
  const pixels = new Uint8ClampedArray(width * height * 4).fill(200);
  let flushes = 0;
  let fetches = 0;
  const surface: LitSurface = { data: pixels, flush: () => { flushes += 1; } };
  const litSurface = (): LitSurface => {
    fetches += 1;
    return surface;
  };
  return { pixels, litSurface, flushes: () => flushes, fetches: () => fetches };
}

describe('示例 · 光通道参考驱动', () => {
  it('无光路径：不写 lighting / 写 null 都返回 false，工厂没被调用，一个字节都没碰', () => {
    const stage = scene(3, 2);
    const before = Uint8ClampedArray.from(stage.pixels);
    const calls: Call[] = [];
    expect(runLightPass({ litSurface: stage.litSurface }, 3, 2, halvingSpy(calls))).toBe(false);
    expect(runLightPass({ lighting: null, litSurface: stage.litSurface }, 3, 2, halvingSpy(calls))).toBe(false);
    expect(calls).toEqual([]);
    expect(stage.fetches()).toBe(0);
    expect(stage.pixels).toEqual(before);
  });

  it('有光路径：行优先逐像素调用（x、y 与像素序号对得上），原位改写，取像素一次、flush 一次', () => {
    const stage = scene(3, 2);
    const calls: Call[] = [];
    expect(runLightPass({ lighting: { ambient: [0.5, 0.5, 0.5] }, litSurface: stage.litSurface }, 3, 2, halvingSpy(calls))).toBe(true);
    expect(calls.map((call) => `${call.x},${call.y}`)).toEqual(['0,0', '1,0', '2,0', '0,1', '1,1', '2,1']);
    expect(calls[4]?.rgba).toEqual([200, 200, 200, 200]);
    expect([...stage.pixels]).toEqual(Array.from({ length: 6 }, () => [100, 100, 100, 200]).flat());
    expect(stage.fetches()).toBe(1);
    expect(stage.flushes()).toBe(1);
  });

  it('坏灯 / 缺受光表面：抛错，且没有任何像素被改写、没有 flush', () => {
    const stage = scene(2, 2);
    const before = Uint8ClampedArray.from(stage.pixels);
    const calls: Call[] = [];
    // 拼错的字段在编译期就会被类型拒绝；这里故意绕过类型，看运行时是否同样失败关闭
    const typo: unknown = { intensitiy: 1 };
    expect(() => runLightPass({ lighting: typo as LightRig, litSurface: stage.litSurface }, 2, 2, halvingSpy(calls))).toThrow(TypeError);
    expect(() => runLightPass({ lighting: { ambient: [0.5, 0.5, 0.5] } }, 2, 2, halvingSpy(calls))).toThrow('没有 litSurface');
    expect(calls).toEqual([]);
    expect(stage.pixels).toEqual(before);
    expect(stage.flushes()).toBe(0);
  });

  it('中性灯 {} 配恒等通道：整帧逐字节不变——但它走的是有光路径，照样需要 litSurface', () => {
    const stage = scene(2, 2);
    const before = Uint8ClampedArray.from(stage.pixels);
    const identity = (_prepared: unknown, _width: number, _height: number, _x: number, _y: number, rgba: readonly number[]) => [...rgba];
    expect(runLightPass({ lighting: {}, litSurface: stage.litSurface }, 2, 2, identity)).toBe(true);
    expect(stage.pixels).toEqual(before);
    expect(stage.flushes()).toBe(1);
    expect(() => runLightPass({ lighting: {} }, 2, 2, identity)).toThrow(TypeError);
  });
});
