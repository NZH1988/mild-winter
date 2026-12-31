/**
 * 示例测试：夹具判定怎么用（给写测试 / 取证的人）。
 */

import { describe, expect, it } from 'vitest';
import { judgeDoubleRun, judgeLitDiff, judgeSameFrame, judgeShadeImplementation, judgeTruthUnchanged } from '../src/verify-lighting';

describe('示例 · 用夹具验证', () => {
  it('双跑：两份 PNG 逐字节相同才算过', () => {
    const png = Uint8ClampedArray.from([137, 80, 78, 71, 1, 2, 3]);
    expect(judgeDoubleRun(png, Uint8ClampedArray.from(png))).toBe(true);
    expect(judgeDoubleRun(png, Uint8ClampedArray.from([137, 80, 78, 71, 1, 2, 4]))).toBe(false);
  });

  it('带光 vs 无光：世界层有像素变了，HUD 区域一字节没变', () => {
    const unlit = new Uint8ClampedArray(4 * 2 * 4).fill(50);
    const lit = Uint8ClampedArray.from(unlit);
    lit[(1 * 4 + 3) * 4] = 90;                            // (3,1)：世界层
    const hud = { x: 0, y: 0, width: 2, height: 1 };
    expect(judgeLitDiff(unlit, lit, 4, 2, hud)).toEqual({ changed: 1, unlitChanged: 0 });
    const hudTouched = Uint8ClampedArray.from(lit);
    hudTouched[2] = 99;                                  // (0,0)：HUD 区域
    expect(judgeLitDiff(unlit, hudTouched, 4, 2, hud)).toEqual({ changed: 2, unlitChanged: 1 });
  });

  it('真值不变 / 同帧同语义：返回不一致的键，空数组 = 通过', () => {
    const base = { snapshot: '{"hp":100}', checksum: 42, phase: 'playing', frame: 30 };
    expect(judgeTruthUnchanged(base, { ...base })).toEqual([]);
    expect(judgeTruthUnchanged(base, { ...base, checksum: 41 })).toEqual(['checksum']);
    const evidence = { sample: 'demo', seed: 7, frame: 60, phase: 'playing', sha256: 'a' };
    expect(judgeSameFrame(evidence, { ...evidence, sha256: 'b' })).toEqual([]);
    expect(judgeSameFrame(evidence, { ...evidence, frame: 61 })).toEqual(['frame']);
  });

  it('每像素实现过黄金向量：改坏的实现被逐条点名', () => {
    expect(judgeShadeImplementation(() => [0, 0, 0, 0]).length).toBe(22);
  });
});
