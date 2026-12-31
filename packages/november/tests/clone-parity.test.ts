/**
 * W-133 验收 3 常驻用例 —— 同一个坏值注入，**November 与 January 必须行为一致（两边都响）**
 *
 * 【为什么这条要单独放 November】
 * 本单的病根是「同一概念在不同引擎行为不同」：November 的快照走 `structuredClone`（保真，
 * 坏值活到 codec 被拒收＝响的），January 走 `JSON.parse(stableStringify(...))`（洗白，
 * 坏值在到 codec 之前就没了＝哑的）。W-133 把 January 改成保真后，**两边必须同构**：
 * 同一处注入、同一条断言、同样的拒收类文案。
 *
 * 【分工】本文件与 `packages/january/tests/clone-fidelity.test.ts` 是**同一组用例的两个引擎副本**：
 *   January 那份验「修好了没有」，本文件验「November 本来就是这样，修完仍然这样」。
 * 两份都不做跨包 import（january 的包依赖里没有 november，反之亦然；为一条用例改依赖图不值）。
 * 判据仍是 `packages/shared/src/persistence/tagged-codec.ts` 的拒收类原文。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { encodeCampaignSnapshot } from '../src/persistence';
import { saveValueCodec, createPersistence, MemoryBackend } from '@mildwinter/shared/persistence';
import type { LevelConfig } from '../src/types';

const BUTTONS = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy',
  'guard', 'reload', 'skill1', 'skill2', 'skill3', 'skill4', 'interact', 'special',
] as const;

function idleFrame(frame: number): any {
  const buttons: Record<string, { pressed: boolean; heldFrames: number }> = {};
  for (const name of BUTTONS) buttons[name] = { pressed: false, heldFrames: 0 };
  return { frame, buttons, stick: { x: 0, y: 0 } };
}

function makeLevel(): LevelConfig {
  return {
    id: 'clone-parity',
    name: 'clone-parity',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

function drivenEngine(): GameEngine {
  const engine = new GameEngine({ level: makeLevel(), seed: 13 });
  for (let i = 0; i < 3; i += 1) {
    engine.injectInput(idleFrame(engine.state.frame));
    engine.update(1 / 60);
  }
  return engine;
}

/** 注入点：`state.stats`（GameStats 是普通可变对象、属快照内容，且引擎每帧都往里写），
 *  不需要伪造状态形状。November 的 Entity 没有 `meta` 字段，故不像 January 那份注在实体上。 */
function statsOf(engine: GameEngine): Record<string, unknown> {
  return engine.state.stats as unknown as Record<string, unknown>;
}

function snapshotOf(engine: GameEngine) {
  return engine.createSnapshot();
}

/** November 的快照是**扁平**形状（`stats` 直接在顶层，core.ts:1992-2022），
 *  与 January 的 `{ state, config, ... }` 信封不同——这点别照抄对方的路径。 */
function snapshotStats(snapshot: { stats: unknown }): Record<string, unknown> {
  return snapshot.stats as Record<string, unknown>;
}

describe('W-133 验收 3 · November 侧：坏值保真 + 存档必响（与 January 同构）', () => {
  it('基线（防空转）：干净引擎的快照可过标准 codec', () => {
    expect(() => encodeCampaignSnapshot(snapshotOf(drivenEngine()), saveValueCodec)).not.toThrow();
  });

  it('注入 Infinity → 快照保真带着 Infinity，标准 codec 拒收', () => {
    const engine = drivenEngine();
    statsOf(engine).targetDistance = Number.POSITIVE_INFINITY;
    const snapshot = snapshotOf(engine);

    expect(snapshotStats(snapshot).targetDistance).toBe(Number.POSITIVE_INFINITY);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/NaN\/Infinity/);
  });

  it('注入 Map（非 string 键）→ 快照保真为 Map，标准 codec 拒收', () => {
    const engine = drivenEngine();
    statsOf(engine).lookup = new Map<number, string>([[1, 'a']]);
    const snapshot = snapshotOf(engine);

    expect(snapshotStats(snapshot).lookup).toBeInstanceOf(Map);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/非 string/);
    const result = createPersistence({ namespace: 'november', version: 1, backend: new MemoryBackend() })
      .save('w133-parity', snapshot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain('非 string');
  });

  it('注入 undefined 键 → 快照保留该键（值 undefined），标准 codec 拒收', () => {
    const engine = drivenEngine();
    statsOf(engine).optionalTarget = undefined;
    const snapshot = snapshotOf(engine);

    const meta = snapshotStats(snapshot);
    expect('optionalTarget' in meta).toBe(true);
    expect(meta.optionalTarget).toBe(undefined);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/undefined\/function\/symbol/);
  });
});
