/**
 * W-205 · 阶段十 S10-2b · November 的每像素光通道（「第一束光」实现）
 *
 * 规格：`docs/光照-第一束光.md` §5.2。
 * - 只做整数运算：不用 `Math.sqrt` / 三角函数 / 指数等超越函数；不调用 `directionFrom`
 *   （方向在声明期或 CLI 已由 `directionFrom` 归一化，再经 `prepareLighting` 量化成 Q16 整数）。
 * - 行优先扫 `surface.data`，步长 4；A = 0 的像素四个字节都不动；A 不变。
 * - 一次性原位改写整帧，收尾 `surface.flush()` 在**本函数内**恰好一次（W-269 HB-07；调用方不再手动 flush）。
 * - `applyLightPass` 是生产实现本身；测试用黄金向量直接驱动它，不另写一份数学。
 * - 预算 ≤2 ms/趟（768×480）：方向梯度的 floor(s/W) 用逐列整数递推（每行仅一次除法）；
 *   每通道系数 q(u) 先建 65537 项 Uint16 查找表（整数累加构建），内层只做查表与乘移。
 */

import type { LightPass } from './lighting-contract';

/** 对一整帧执行一次光通道（跳过 A=0）。 */
export function applyLightPass(pass: LightPass, width: number, height: number): void {
  const surface = pass.surface;
  const { data } = surface;
  const { ambient, directional } = pass.prepared;

  // 只有环境光（含中性灯 {}）：q 每通道是常数，省掉方向项。
  if (directional === null) {
    const qR = ambient[0];
    const qG = ambient[1];
    const qB = ambient[2];
    if (qR === 256 && qG === 256 && qB === 256) {
      // W-269 HB-07：flush 归属在 apply 内——中性灯也走有光路径，仍恰好 flush 一次。
      surface.flush();
      return;
    }
    const total = data.length;
    for (let offset = 0; offset < total; offset += 4) {
      if (data[offset + 3] === 0) continue;
      data[offset] = (data[offset]! * qR) >> 8;
      data[offset + 1] = (data[offset + 1]! * qG) >> 8;
      data[offset + 2] = (data[offset + 2]! * qB) >> 8;
    }
    surface.flush();
    return;
  }

  const dirX = directional.dirX;
  const dirY = directional.dirY;
  const scaleR = directional.scale[0];
  const scaleG = directional.scale[1];
  const scaleB = directional.scale[2];
  const ambR = ambient[0];
  const ambG = ambient[1];
  const ambB = ambient[2];

  // q_c(u) = min(256, ambient[c] + floor(scale[c] * u / 65536))，u = 0..65536。
  // 用整数累加构建：acc 每步 +scale[c]，acc >> 16 即 floor(scale[c]*u/65536)。
  const lutR = new Uint16Array(65537);
  const lutG = new Uint16Array(65537);
  const lutB = new Uint16Array(65537);
  let accR = 0;
  let accG = 0;
  let accB = 0;
  for (let u = 0; u <= 65536; u += 1) {
    const qR = ambR + (accR >> 16);
    const qG = ambG + (accG >> 16);
    const qB = ambB + (accB >> 16);
    lutR[u] = qR > 256 ? 256 : qR;
    lutG[u] = qG > 256 ? 256 : qG;
    lutB[u] = qB > 256 ? 256 : qB;
    accR += scaleR;
    accG += scaleG;
    accB += scaleB;
  }

  // s(x,y) = dirX*(2x−W) + dirY*(2y−H)；每行起点 s0 = -dirX*W + dirY*(2y−H)，
  // 每列递增 step = 2*dirX。维护 q = floor(s/W)、r = s − q*W（0 ≤ r < W）：
  // 每像素只做加法与一次进位判断，避免 368,640 次除法（热路径预算 ≤2 ms）。
  const step = dirX + dirX;
  const stepQ = Math.floor(step / width);
  const stepR = step - stepQ * width;
  const rowStep = dirY + dirY;
  const firstRow = -dirY * height;
  const firstCol = -dirX * width;

  let offset = 0;
  let rowTerm = firstRow;
  for (let y = 0; y < height; y += 1) {
    const s0 = firstCol + rowTerm;
    let q = Math.floor(s0 / width);
    let r = s0 - q * width;
    for (let x = 0; x < width; x += 1) {
      if (data[offset + 3] !== 0) {
        let u = 0;
        if (q > 0) u = q > 65536 ? 65536 : q;
        const qR = lutR[u]!;
        const qG = lutG[u]!;
        const qB = lutB[u]!;
        data[offset] = (data[offset]! * qR) >> 8;
        data[offset + 1] = (data[offset + 1]! * qG) >> 8;
        data[offset + 2] = (data[offset + 2]! * qB) >> 8;
      }
      offset += 4;
      q += stepQ;
      r += stepR;
      if (r >= width) {
        r -= width;
        q += 1;
      }
    }
    rowTerm += rowStep;
  }
  surface.flush();
}