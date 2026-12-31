/**
 * December 战役存档信封 · W-116 §5.2-3 重写
 *
 * 旧仓版本（11 行）调的是 `encodeCampaignSnapshot(snapshot)`——单参数、内部隐藏 codec。
 * W-115 把 codec 摘成注入点后该用例变成 TypeError（小浣熊 F-1 实测）。
 * 这里按 W-116 的接线重写，钉住四件事：
 *   ① 信封 + 标准 codec 对真快照往返后深相等，且还原值能喂回引擎；
 *   ② 版本校验在编码侧（不进 codec）、在解码侧（不许非法值穿过）；
 *   ③ codec 仍是注入点；
 *   ④ **W-126-A 已闭环（D-025 采甲，2026-12-12）**：`entityFromSpawn` 等构造点分支展开，
 *      不再写 `undefined` 键——真快照可直接用标准 codec 保存，且存档往返保持确定性指纹一致。
 *      旧的「已知缺陷」拒绝性断言已按裁决改写为正向钉（见文件末尾用例）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core.js';
import { DecemberEnsoProvider } from '../src/enso/index.js';
import {
  DECEMBER_CAMPAIGN_ENGINE_VERSION,
  decodeCampaignSnapshot,
  encodeCampaignSnapshot,
  type CampaignSnapshot,
  type DecemberCampaignCodec,
} from '../src/index.js';
import { testLevel, input } from './fixtures.js';
import { PHYSICS_DT } from '../src/types.js';

/**
 * 把快照变成 JSON 安全值（JSON 深拷贝）。W-126-A 闭环后真快照本身已不含 undefined 键，
 * 此处不再是「绕过引擎缺陷」的洗值——其余用例仍用它做深拷贝兜底，保持信封/`codec` 行为测试独立。
 */
const jsonSafe = (snapshot: CampaignSnapshot): CampaignSnapshot =>
  JSON.parse(JSON.stringify(snapshot)) as CampaignSnapshot;

const plainCodec = (): DecemberCampaignCodec => {
  const encode = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
  return { encode, decode: encode };
};

describe('December 战役存档快照', () => {
  it('信封 + 标准 codec：真快照直接往返后深相等，且能喂回引擎', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.step();
    engine.step();
    const snapshot = engine.createSnapshot();

    const restored = decodeCampaignSnapshot(encodeCampaignSnapshot(snapshot));
    expect(restored).toEqual(snapshot);

    const target = new GameEngine(testLevel(), 7);
    target.restoreSnapshot(restored);
    expect(target.state.time).toBe(engine.state.time);
    /**
     * W-126-A 已闭环（D-025 采甲）：构造点不再写 `undefined` 键，`canonicalize`
     * 不再把「键存在但 undefined」算进指纹——存档往返后确定性指纹保持一致。
     */
    expect(target.computeChecksum()).toBe(engine.computeChecksum());
  });

  it('拒绝错误引擎版本（编码侧先拦，不进 codec）', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const snapshot = jsonSafe(engine.createSnapshot());
    const wrong = { ...snapshot, version: '0.7.0' } as unknown as CampaignSnapshot;
    expect(DECEMBER_CAMPAIGN_ENGINE_VERSION).toBe(snapshot.version);
    expect(() => encodeCampaignSnapshot(wrong)).toThrow(/版本不匹配/);
  });

  it('解码侧拒绝版本不符与非法值', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const encoded = encodeCampaignSnapshot(jsonSafe(engine.createSnapshot()));

    const { version: _version, ...withoutVersion } = encoded as Record<string, unknown>;
    expect(() => decodeCampaignSnapshot(withoutVersion)).toThrow(/存档快照无效/);
    expect(() => decodeCampaignSnapshot({ ...(encoded as object), version: '0.7.0' })).toThrow(/存档快照无效/);
    expect(() => decodeCampaignSnapshot(null)).toThrow(/存档快照无效/);
  });

  it('undefined 不再被静默吞掉：标准 codec 直接抛错（W-108 口径）', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const snapshot = { ...jsonSafe(engine.createSnapshot()), metadata: { optional: undefined } } as unknown as CampaignSnapshot;
    expect(() => encodeCampaignSnapshot(snapshot)).toThrow(/undefined/);
  });

  it('codec 仍是注入点：换 codec 后信封版本校验照旧生效', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const snapshot = jsonSafe(engine.createSnapshot());
    const restored = decodeCampaignSnapshot(encodeCampaignSnapshot(snapshot, plainCodec()), plainCodec());
    expect(restored.version).toBe(snapshot.version);

    const wrong = { ...snapshot, version: '0.7.0' } as unknown as CampaignSnapshot;
    expect(() => encodeCampaignSnapshot(wrong, plainCodec())).toThrow(/版本不匹配/);
  });

/**
   * W-126-A 闭环后的正向钉：真快照（不经 jsonSafe 洗）能直接被标准 codec 保存，
   * 编码-解码往返后与原文深相等，喂回引擎后确定性指纹一致。
   * 旧断言「拒绝 state.entities[0].ai 为 undefined」已随 D-025 采甲（构造点分支展开、
   * 不再写 undefined 键）按裁决改写，不是删除——同一场景，断言从「必拒」翻成「必过」。
   */
  it('W-126-A：真快照可直接用标准 codec 保存并往返', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const snapshot = engine.createSnapshot();
    const encoded = encodeCampaignSnapshot(snapshot);
    const restored = decodeCampaignSnapshot(encoded);
    expect(restored).toEqual(snapshot);

    const target = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    target.restoreSnapshot(restored);
    expect(target.computeChecksum()).toBe(engine.computeChecksum());
  });

  /**
   * W-126-A 1b：含敌/掉落/道具的关卡也能直接存档往返（不再写 undefined 键）。
   * 关卡里有 enemy、item、loot 三类 spawnPoints，验证它们的实体实例化与字段
   * 都不产生 undefined own 键，标准 codec 能直接保存且往返保持 checksum 一致。
   */
  it('W-126-A 1b：含敌/掉落/道具的关卡可直接存档往返', () => {
    const levelWithExtras = testLevel({
      spawnPoints: [
        { id: 'player', type: 'player', pos: { x: 64, y: 64, z: 32 } },
        { id: 'enemy1', type: 'enemy', pos: { x: 300, y: 64, z: 32 }, enemyId: 'goblin' },
        { id: 'item1', type: 'item', pos: { x: 200, y: 64, z: 32 } },
        { id: 'loot1', type: 'loot', pos: { x: 400, y: 64, z: 32 }, loot: { kind: 'gold', quantity: 5 } },
      ],
    });
    const engine = new GameEngine(levelWithExtras, 7);
    engine.step();
    engine.step();
    const snapshot = engine.createSnapshot();

    const encoded = encodeCampaignSnapshot(snapshot);
    const restored = decodeCampaignSnapshot(encoded);
    expect(restored).toEqual(snapshot);

    const target = new GameEngine(levelWithExtras, 7);
    target.restoreSnapshot(restored);
    expect(target.computeChecksum()).toBe(engine.computeChecksum());
  });

  /**
   * W-126-A 1c：AI 动过后（aigameInput 非 null）仍能直接存档往返。
   * setAIGameInput 注入输入后 step，aigameInput 持有边沿位（jump/attack 等），
   * consumeAIGameEdges 用 delete 清边沿而非写 undefined——快照里无 undefined own 键，
   * 标准 codec 能直接保存且往返保持 checksum 一致。
   */
  it('W-126-A 1c：AI 动过后仍可直接存档往返', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.setAIGameInput(input({ move: { x: 1, y: 0 }, jump: true, attack: true }));
    engine.step();
    // 此时 aigameInput 持有边沿位，经 consumeAIGameEdges 后用 delete 清理
    const snapshot = engine.createSnapshot();

    const encoded = encodeCampaignSnapshot(snapshot);
    const restored = decodeCampaignSnapshot(encoded);
    expect(restored).toEqual(snapshot);

    const target = new GameEngine(testLevel(), 7);
    target.restoreSnapshot(restored);
    expect(target.computeChecksum()).toBe(engine.computeChecksum());
  });

  /**
   * W-126-A 1f：一帧内 act 两次（中间不 step）后快照仍可直接存档。
   * 真实用法：ENSO 一帧发多个意图，provider.act() 每次都 pushInput()→setAIGameInput；
   * 第二次起 `next.skillId ||= this.aigameInput.skillId` 在两边都无值时写 undefined，
   * 赋值即建 own 键 → 快照被标准 codec 拒收（1c 因 step 里 delete 而测不到，同 1d 的遮蔽）。
   */
  it('W-126-A 1f：一帧内 act 两次（中间不 step）后快照仍可直接存档', () => {
    const engine = new GameEngine(testLevel(), 7);
    const provider = new DecemberEnsoProvider(engine, { stepSeconds: PHYSICS_DT });
    provider.act({ kind: 'move', params: { x: 1, y: 0 } });
    provider.act({ kind: 'attack' });
    // 中间不 step：此时 aigameInput 仍是第二次 act 的结果
    const snapshot = engine.createSnapshot();
    expect(snapshot.aigameInput).not.toBeNull();
    expect(Object.hasOwn(snapshot.aigameInput!, 'skillId')).toBe(false);
    expect('skillId' in snapshot.aigameInput!).toBe(false);

    const encoded = encodeCampaignSnapshot(snapshot);
    const restored = decodeCampaignSnapshot(encoded);
    expect(restored).toEqual(snapshot);
  });
});
