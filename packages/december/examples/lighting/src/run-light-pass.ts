/**
 * 示例 · 光通道的参考驱动（写给实现光通道的人；对照用，不是引擎实现）
 *
 * 把 `docs/光照-第一束光.md` §5.1 的协议逐句落成代码：
 * beginLightPass → 返回 null 就整段跳过 → 否则逐像素调 shadePixel 原位改写 → flush 一次。
 * 每像素通道 shadePixel 由调用方给（引擎里就是 W-204 / W-205 写的那段数学，必须先过黄金向量）。
 * 本文件每像素一次回调、每像素建一个小数组，**只用于对照与测试，不满足「光通道单趟 ≤ 2 ms」预算**；
 * 引擎实现要把公式内联进同一个循环。
 * 本文件在 December 与 November 各有一份，除包名外一字不改（测试钉死）。
 */
import { beginLightPass, type LightPassContext } from '@mildwinter/december';
import type { ShadePixel } from '../../../../../scripts/lib/lighting-contract-kit.mjs';

/**
 * 跑一次光通道。返回是否真的跑了（false = 无光路径，一个字节都没碰）。
 *
 * 每像素通道的调用形状（夹具 runShadeVectors / judgeShadeImplementation 按同一形状调用你的实现）：
 * `(prepared, width, height, x, y, rgba) → rgba`，输入输出都是 4 个数 [r, g, b, a]。
 */
export function runLightPass(context: LightPassContext, width: number, height: number, shadePixel: ShadePixel): boolean {
  const pass = beginLightPass(context, width, height);
  if (pass === null) return false;
  const { data } = pass.surface;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const rgba = [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0, data[offset + 3] ?? 0];
      const out = shadePixel(pass.prepared, width, height, x, y, rgba);
      for (let channel = 0; channel < 4; channel += 1) data[offset + channel] = out[channel] ?? rgba[channel] ?? 0;
    }
  }
  pass.surface.flush();
  return true;
}
