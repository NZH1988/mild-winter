/**
 * December 光通道的每像素实现（W-204 · 阶段十 S10-2a）
 *
 * 规范公式见 `docs/光照-第一束光.md` §5.2；本文件只做「把 `PreparedLighting` 应用到整帧像素」这一件事：
 * - 校验 / 量化 / 失败关闭归 `./lighting-contract.js`（`beginLightPass`），这里只收已经量化好的整数灯；
 * - **热路径不调用 `directionFrom`**（归一化只发生在声明期 / CLI）；不使用 `Math.sqrt`、`sin`、`cos`、`exp`
 *   等超越函数——每像素都是安全整数上的加法、乘法、移位与整数除法（`Math.floor(a / b)`）；
 * - 每帧单趟、行优先、原位改写 `surface.data`，A = 0 的像素四个字节都不动，A 不变；写完 `flush()` 一次。
 *
 * 本文件不从包根导出（公开面仍是 `lighting-contract.ts` 的 12 个名字）；测试按相对路径直接引用。
 */

import type { LightPass, PreparedLighting } from './lighting-contract.js';

const MAX_GRADIENT = 65536;
const MAX_COEFFICIENT = 256;

/** 运行平台是否小端（`Uint32Array` 视图按 r|g<<8|b<<16|a<<24 打包像素的前提）；非小端走逐字节回退。 */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** 每通道系数 q = min(256, ambient + floor(scale × u ÷ 65536))；u 为 Q16 屏幕梯度（0..65536）。 */
function coefficient(ambient: number, scale: number, u: number): number {
  const q = ambient + ((scale * u) >> 16);
  return q > MAX_COEFFICIENT ? MAX_COEFFICIENT : q;
}

/**
 * 每像素通道（与黄金向量同一调用形状）：`(prepared, width, height, x, y, rgba) → [r, g, b, a]`。
 * 与 `applyLightPass` 的整帧循环逐条同式；供 22 条每像素黄金向量（`runShadeVectors`）与实现测试直接调用。
 */
export function shadePixel(
  prepared: PreparedLighting,
  width: number,
  height: number,
  x: number,
  y: number,
  rgba: readonly number[],
): readonly [number, number, number, number] {
  const r = rgba[0] ?? 0;
  const g = rgba[1] ?? 0;
  const b = rgba[2] ?? 0;
  const alpha = rgba[3] ?? 0;
  if (alpha === 0) return [r, g, b, alpha];

  const directional = prepared.directional;
  let u = 0;
  if (directional !== null) {
    const s = directional.dirX * (2 * x - width) + directional.dirY * (2 * y - height);
    if (s > 0) {
      u = Math.floor(s / width);
      if (u > MAX_GRADIENT) u = MAX_GRADIENT;
    }
  }
  const scale = directional === null ? null : directional.scale;
  const qr = coefficient(prepared.ambient[0], scale === null ? 0 : scale[0], u);
  const qg = coefficient(prepared.ambient[1], scale === null ? 0 : scale[1], u);
  const qb = coefficient(prepared.ambient[2], scale === null ? 0 : scale[2], u);
  return [(r * qr) >> 8, (g * qg) >> 8, (b * qb) >> 8, alpha];
}

/**
 * 把一次已校验的光通道应用到整帧（单趟、原位改写），最后调用一次 `surface.flush()`。
 * 无光路径由调用方在 `beginLightPass` 返回 `null` 时整段跳过，不会走到这里。
 */
export function applyLightPass(pass: LightPass, width: number, height: number): void {
  const { prepared, surface } = pass;
  const data = surface.data;
  const ambient = prepared.ambient;
  const ambR = ambient[0];
  const ambG = ambient[1];
  const ambB = ambient[2];
  const directional = prepared.directional;

  if (directional === null) {
    // 没有方向光：u 恒为 0，每通道系数就是 ambient（0..256）——不需要逐像素求梯度。
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 3] === 0) continue;
      data[offset] = (data[offset]! * ambR) >> 8;
      data[offset + 1] = (data[offset + 1]! * ambG) >> 8;
      data[offset + 2] = (data[offset + 2]! * ambB) >> 8;
    }
    surface.flush();
    return;
  }

  const dirX = directional.dirX;
  const dirY = directional.dirY;
  const scR = directional.scale[0];
  const scG = directional.scale[1];
  const scB = directional.scale[2];
  const pixelCount = width * height;

  // 行内 s(x) = dirX × (2x − W) + dirY × (2y − H)，对 x 是斜率 slope = 2 × dirX 的线性函数；
  // 一帧里每行按 s 分成三段：
  //   ① s ≤ 0            → u = 0，三通道系数恒为 q0 = min(256, ambient)（= ambient，契约保证 0..256）；
  //   ② 0 < s < 65536·W  → u = floor(s ÷ W) ∈ [0, 65535]，逐像素算 q = min(256, ambient + (scale × u >> 16))；
  //   ③ s ≥ 65536·W      → u = 65536（封顶），系数恒为 q1 = min(256, ambient + scale)。
  // 三段边界由 sAt0、slope、W 整数算出（与逐像素 Math.floor 结果逐位相同）；
  // slope > 0 时顺序是 ①→②→③，slope < 0 时是 ③→②→①，slope = 0 时整行同属一段。
  // 小端平台上把像素按 32 位读写（一次读、一次写、位运算取三通道）；非小端走下方逐字节回退。
  const useWordView =
    LITTLE_ENDIAN && data.byteOffset % 4 === 0 && data.length >= pixelCount * 4;
  const words = useWordView ? new Uint32Array(data.buffer, data.byteOffset, pixelCount) : null;

  // 三个常量段的通道系数（封顶 256）。
  const q0r = ambR > MAX_COEFFICIENT ? MAX_COEFFICIENT : ambR;
  const q0g = ambG > MAX_COEFFICIENT ? MAX_COEFFICIENT : ambG;
  const q0b = ambB > MAX_COEFFICIENT ? MAX_COEFFICIENT : ambB;
  const q1rRaw = ambR + scR;
  const q1gRaw = ambG + scG;
  const q1bRaw = ambB + scB;
  const q1r = q1rRaw > MAX_COEFFICIENT ? MAX_COEFFICIENT : q1rRaw;
  const q1g = q1gRaw > MAX_COEFFICIENT ? MAX_COEFFICIENT : q1gRaw;
  const q1b = q1bRaw > MAX_COEFFICIENT ? MAX_COEFFICIENT : q1bRaw;

  const sMax = MAX_GRADIENT * width;
  const slope = 2 * dirX;
  let rowTerm = -dirY * height;

  if (words === null) {
    // 回退路径（非小端 / 未对齐 / 缓冲短于 W×H×4）：逐像素直算，与 `shadePixel` 同式。
    let offset = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1, offset += 4) {
        if (offset + 3 >= data.length) continue;
        if (data[offset + 3] === 0) continue;
        const s = dirX * (2 * x - width) + dirY * (2 * y - height);
        let u = 0;
        if (s > 0) {
          u = Math.floor(s / width);
          if (u > MAX_GRADIENT) u = MAX_GRADIENT;
        }
        let qr = ambR + ((scR * u) >> 16);
        if (qr > MAX_COEFFICIENT) qr = MAX_COEFFICIENT;
        let qg = ambG + ((scG * u) >> 16);
        if (qg > MAX_COEFFICIENT) qg = MAX_COEFFICIENT;
        let qb = ambB + ((scB * u) >> 16);
        if (qb > MAX_COEFFICIENT) qb = MAX_COEFFICIENT;
        data[offset] = (data[offset]! * qr) >> 8;
        data[offset + 1] = (data[offset + 1]! * qg) >> 8;
        data[offset + 2] = (data[offset + 2]! * qb) >> 8;
      }
    }
    surface.flush();
    return;
  }

  for (let y = 0; y < height; y += 1) {
    const sAt0 = -dirX * width + rowTerm;
    const sAtEnd = sAt0 + slope * (width - 1);
    let zeroCount = 0;
    let satCount = 0;
    if (slope > 0) {
      if (sAt0 <= 0) zeroCount = Math.min(width, Math.floor(-sAt0 / slope) + 1);
      if (sAtEnd >= sMax) {
        const firstSat = Math.ceil((sMax - sAt0) / slope);
        satCount = firstSat <= 0 ? width : firstSat >= width ? 0 : width - firstSat;
      }
    } else if (slope < 0) {
      const magnitude = -slope;
      if (sAtEnd <= 0) {
        const firstZero = Math.ceil(sAt0 / magnitude);
        zeroCount = firstZero <= 0 ? width : firstZero >= width ? 0 : width - firstZero;
      }
      if (sAt0 >= sMax) {
        const count = Math.floor((sAt0 - sMax) / magnitude) + 1;
        satCount = count < 0 ? 0 : count > width ? width : count;
      }
    } else if (sAt0 <= 0) {
      zeroCount = width;
    } else if (sAt0 >= sMax) {
      satCount = width;
    }
    const midCount = width - zeroCount - satCount;

    let index = y * width;
    let midStart: number;
    if (slope >= 0) {
      for (let k = zeroCount; k > 0; k -= 1, index += 1) {
        const p = words[index]!;
        const a = p >>> 24;
        if (a === 0) continue;
        words[index] =
          (a << 24) |
          (((((p >>> 16) & 255) * q0b) >> 8) << 16) |
          (((((p >>> 8) & 255) * q0g) >> 8) << 8) |
          (((p & 255) * q0r) >> 8);
      }
      midStart = zeroCount;
    } else {
      for (let k = satCount; k > 0; k -= 1, index += 1) {
        const p = words[index]!;
        const a = p >>> 24;
        if (a === 0) continue;
        words[index] =
          (a << 24) |
          (((((p >>> 16) & 255) * q1b) >> 8) << 16) |
          (((((p >>> 8) & 255) * q1g) >> 8) << 8) |
          (((p & 255) * q1r) >> 8);
      }
      midStart = satCount;
    }
    let s = sAt0 + slope * midStart;
    for (let k = midCount; k > 0; k -= 1, index += 1, s += slope) {
      const u = Math.floor(s / width);
      const p = words[index]!;
      const a = p >>> 24;
      if (a === 0) continue;
      let qr = ambR + ((scR * u) >> 16);
      if (qr > MAX_COEFFICIENT) qr = MAX_COEFFICIENT;
      let qg = ambG + ((scG * u) >> 16);
      if (qg > MAX_COEFFICIENT) qg = MAX_COEFFICIENT;
      let qb = ambB + ((scB * u) >> 16);
      if (qb > MAX_COEFFICIENT) qb = MAX_COEFFICIENT;
      words[index] =
        (a << 24) |
        (((((p >>> 16) & 255) * qb) >> 8) << 16) |
        (((((p >>> 8) & 255) * qg) >> 8) << 8) |
        (((p & 255) * qr) >> 8);
    }
    if (slope >= 0) {
      for (let k = satCount; k > 0; k -= 1, index += 1) {
        const p = words[index]!;
        const a = p >>> 24;
        if (a === 0) continue;
        words[index] =
          (a << 24) |
          (((((p >>> 16) & 255) * q1b) >> 8) << 16) |
          (((((p >>> 8) & 255) * q1g) >> 8) << 8) |
          (((p & 255) * q1r) >> 8);
      }
    } else {
      for (let k = zeroCount; k > 0; k -= 1, index += 1) {
        const p = words[index]!;
        const a = p >>> 24;
        if (a === 0) continue;
        words[index] =
          (a << 24) |
          (((((p >>> 16) & 255) * q0b) >> 8) << 16) |
          (((((p >>> 8) & 255) * q0g) >> 8) << 8) |
          (((p & 255) * q0r) >> 8);
      }
    }
    rowTerm += 2 * dirY;
  }
  surface.flush();
}
