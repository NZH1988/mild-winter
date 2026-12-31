/**
 * 示例 · 用判定夹具验证一盏灯（写给写测试 / 取证的人）
 *
 * 夹具 `scripts/lib/lighting-contract-kit.mjs` 只返回结论对象、不抛错；怎么判由调用方决定。
 * 本文件在 December 与 November 各有一份，逐字相同（测试钉死）。
 */
import {
  diffFrames,
  runShadeVectors,
  sameBytes,
  sameFields,
  sameFrameSemantics,
  type Bytes,
  type Rect,
  type ShadePixel,
} from '../../../../../scripts/lib/lighting-contract-kit.mjs';

/** E3 ①：同环境、同输入两次独立渲染的 PNG 逐字节相同。 */
export function judgeDoubleRun(pngA: Bytes, pngB: Bytes): boolean {
  return sameBytes(pngA, pngB).equal;
}

/** E2：带光 vs 无光——changed > 0 说明光真的改了画面；unlitChanged = 0 说明未受光区域（如 HUD）一字节没变。 */
export function judgeLitDiff(
  unlit: Uint8ClampedArray,
  lit: Uint8ClampedArray,
  width: number,
  height: number,
  unlitRegion: Rect,
): { changed: number; unlitChanged: number } {
  const verdict = diffFrames(unlit, lit, width, height, { unlit: unlitRegion });
  return { changed: verdict.changed, unlitChanged: verdict.regions.unlit?.changed ?? -1 };
}

/** E3 ②：同一输入带光 / 不带光各跑一局，快照文本、校验和、phase、帧号必须逐键相同。返回不一致的键，空数组 = 通过。 */
export function judgeTruthUnchanged(
  runWithLight: Readonly<Record<string, unknown>>,
  runWithoutLight: Readonly<Record<string, unknown>>,
): string[] {
  return sameFields(runWithLight, runWithoutLight).differing.map((item) => item.key);
}

/** O-2：两次对照必须是同一样例 / seed / 帧 / phase。返回不一致的键，空数组 = 通过。 */
export function judgeSameFrame(
  evidenceA: Readonly<Record<string, unknown>>,
  evidenceB: Readonly<Record<string, unknown>>,
): string[] {
  return sameFrameSemantics(evidenceA, evidenceB).differing.map((item) => item.key);
}

/** 引擎的每像素通道实现必须逐条过黄金向量。返回没过的向量名，空数组 = 全过。 */
export function judgeShadeImplementation(shadePixel: ShadePixel): string[] {
  return runShadeVectors(shadePixel).failed.map((item) => item.name);
}
