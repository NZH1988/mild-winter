/**
 * W-126-A 1d / 1e（D-025 采甲）——回放可存档 + 固定步清边沿的测试承载
 *
 * 1d 根因：`input/index.ts` 的 `mergeInputs` 无条件写 `skillId`/`look` 键，
 *   两边都 undefined 时产出「键存在、值为 undefined」的脏 input；`recordStep` 原样记进
 *   `replay.inputs`，标准 codec（`saveValueCodec`：W-108 口径）按假成功拒收。
 * 1e：`core.ts` 固定步循环里清边沿的那处分支展开（不写 look/skillId）此前无测试钉住，
 *   造红时全绿未红。本文件用「一次 update 跨两个固定步」把第二步的录制输入钉死。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import { PHYSICS_DT } from '../../src/types.js';
import { decemberCampaignCodec } from '../../src/persistence.js';
import { emptyInput, mergeInputs } from '../../src/input/index.js';
import { input, testLevel } from '../fixtures.js';
import { payloadOf } from '../envelope-helpers.js';

/** 值为 undefined 的 own 键名——JSON / tagged-codec 都会把这种键当假成功拒收。 */
const undefinedKeys = (value: unknown): string[] =>
  value && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v === undefined)
        .map(([k]) => k)
    : [];

describe('W-126-A 1d：回放可存档', () => {
  it('根因行：mergeInputs 不再写出 undefined 可选键', () => {
    const merged = mergeInputs(emptyInput(), emptyInput());
    expect(Object.hasOwn(merged, 'look')).toBe(false);
    expect(Object.hasOwn(merged, 'skillId')).toBe(false);
    expect(undefinedKeys(merged)).toEqual([]);
    // 有值时必须保留（剔除只针对 undefined）
    const withLook = mergeInputs(emptyInput(), input({ look: { x: 1, y: 0 }, skillId: 'slash' }));
    expect(withLook.look).toEqual({ x: 1, y: 0 });
    expect(withLook.skillId).toBe('slash');
  });

  it('update() 多步 + AI 输入后：replay.inputs 不含 undefined 值，整份 ReplayData 可被标准 codec 往返', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.startReplayRecording();
    for (let i = 0; i < 8; i++) {
      engine.setAIGameInput(input({ move: { x: 1, y: 0 }, attack: i % 2 === 0, jump: i % 3 === 0 }));
      engine.update(PHYSICS_DT * 2);
    }
    const replay = payloadOf(engine.stopRecording());

    expect(replay.inputs.length).toBeGreaterThanOrEqual(8);
    for (const frame of replay.inputs) {
      expect(undefinedKeys(frame)).toEqual([]);
    }

    // 整份 ReplayData 走仓库标准 codec（saveValueCodec，W-108 口径）编码 / 解码往返
    const encoded = decemberCampaignCodec.encode(replay);
    const decoded = decemberCampaignCodec.decode(encoded) as typeof replay;
    expect(decoded.inputs).toEqual(replay.inputs);
    expect(decoded.finalChecksum).toBe(replay.finalChecksum);
  });
});

describe('W-126-A 1e：固定步清边沿的分支展开有测试承载', () => {
  it('一次 update 跨两个固定步：第二步的录制输入不含 look / skillId 键（回退即红）', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.startReplayRecording();
    engine.setAIGameInput(input({ attack: true, jump: true }));
    engine.update(PHYSICS_DT * 2);

    const replay = payloadOf(engine.stopRecording());
    expect(replay.inputs.length).toBe(2);

    const second = replay.inputs[1]!;
    // 只写已知键：look / skillId 不得被显式写成 undefined（回退成分支展开前的写法即红）
    expect(Object.hasOwn(second, 'look')).toBe(false);
    expect(Object.hasOwn(second, 'skillId')).toBe(false);
    expect(undefinedKeys(second)).toEqual([]);
    // 边沿确实被清了（行为面）
    expect(second.attack).toBe(false);
    expect(second.jump).toBe(false);
  });
});
