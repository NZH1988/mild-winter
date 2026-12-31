/**
 * W-133 验收 1/2 常驻用例 —— 快照克隆必须**保真**，坏值必须**响**（不得静默变形）
 *
 * 【判据核心不是"现在有没有坏值"，而是"机制还在不在"】
 * MCode 已实测「January 当前洗白敏感路径 = 0 条」——**今天没有数据损失不代表机制无害**：
 * 机制在，将来谁往 `state` 写一个 `Infinity`，快照就静默变 `null`，而所有断言仍然绿。
 * 所以本文件**注入坏值**来证明：
 *   ① 克隆保真（坏值活着到快照里，没有被洗掉）；
 *   ② 快照路径**响**（标准 codec 拒收 / persistence 返回 serialize-failed）。
 * 只有①②都成立才算修好；只断言"当前快照干净"等于没验（那正是本单要治的病）。
 *
 * 【修法：工单 §三 甲案】`packages/january/src/prng.ts` 的 `cloneFidelity`
 * 由 `JSON.parse(stableStringify(...))`（JSON 往返洗白）改为 `structuredClone`（保真）。
 * 旧行为：`undefined` 键被滤掉、`Infinity`/`NaN` → `null`、`Map`/`Set` → `{}`、`Date` → 字符串。
 * 新行为与 November / December / `@mildwinter/shared` 的 rpg 拷贝口径一致：坏值活到 codec 面前被拒收。
 *
 * 【拒收判据＝源码，不是人列举】`packages/shared/src/persistence/tagged-codec.ts`
 *   L163-171 undefined/function/symbol · L172-175 BigInt · L177-181 NaN/Infinity
 *   L182-186 Date · L187-191 RegExp · L201-204 循环引用 · L150-154 symbol 键 · L232-241 Map 非 string 键
 * 改 codec 请改上面这份清单，不要靠"记得"（W-118 教训：验收条款要引可查事实，不要枚举坏值）。
 *
 * 【与 W-120 验收 7 的分工】W-120 验的是"当前状态干净、快照可存"（现状）；
 * 本文件验的是"机制会不会把坏值洗白"（能力）——两者都在，缺一不可。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, createArenaLevel } from '../src/engine/core.js';
import { DEFAULT_CLIPS } from '../src/animation/index.js';
import { chase, attack, idle } from '../src/ai/index.js';
import { emptyInput } from '../src/types.js';
import { cloneFidelity, stableStringify } from '../src/prng.js';
import { encodeCampaignSnapshot } from '../src/persistence.js';
import { saveValueCodec, createPersistence, MemoryBackend } from '@mildwinter/shared/persistence';

/* ───────────────── 夹具 ───────────────── */

function buildEngine(): GameEngine {
  return new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
}

/** 跑几帧，让 state 有实际内容（RNG、动画、物理都已写过一轮）。 */
function drivenEngine(): GameEngine {
  const engine = buildEngine();
  for (let i = 0; i < 5; i++) engine.step(emptyInput());
  return engine;
}

/** 注入点：玩家实体的 `meta` 是 `Record<string, unknown>`，是引擎合法承载自定义数据的地方
 *  （也是 W-118 那类「AI 往黑板写派生量」最接近的现实路径），不需要伪造状态形状。 */
function playerMeta(engine: GameEngine): Record<string, unknown> {
  const player = engine.state.entities.find(entity => entity.type === 'player');
  if (!player) throw new Error('夹具应有玩家实体');
  return player.meta;
}

function snapshotPlayerMeta(snapshot: ReturnType<GameEngine['getSnapshot']>): Record<string, unknown> {
  const player = (snapshot.state as { entities: Array<{ type: string; meta: Record<string, unknown> }> })
    .entities.find(entity => entity.type === 'player');
  if (!player) throw new Error('快照里应有玩家实体');
  return player.meta;
}

function newPersistence() {
  return createPersistence({ namespace: 'january', version: 1, backend: new MemoryBackend() });
}

/* ───────────────── 验收 1：克隆本身保真 ───────────────── */

describe('W-133 验收 1 · cloneFidelity 不再做 JSON 往返', () => {
  it('undefined 键保留（旧实现会被 stableStringify 的 filter 整个滤掉）', () => {
    const cloned = cloneFidelity({ kept: 1, dropped: undefined } as Record<string, unknown>);
    expect('dropped' in cloned, 'undefined 键必须保留：键消失＝让读的人猜是没实现还是被洗掉').toBe(true);
    expect(cloned.dropped).toBe(undefined);
  });

  it('Infinity / NaN 保真（旧实现静默变 null）', () => {
    const cloned = cloneFidelity({ inf: Number.POSITIVE_INFINITY, nan: Number.NaN });
    expect(cloned.inf).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isNaN(cloned.nan)).toBe(true);
  });

  it('Map / Set 保真（旧实现静默变 {}）', () => {
    const cloned = cloneFidelity({ map: new Map([[1, 'a']]), set: new Set(['x']) });
    expect(cloned.map).toBeInstanceOf(Map);
    expect(cloned.set).toBeInstanceOf(Set);
    expect(cloned.map.get(1)).toBe('a');
  });

  it('不抛异常也不会被 JSON 拦下的值：Date 保真、循环引用可克隆', () => {
    const cyclic: Record<string, unknown> = { name: 'c' };
    cyclic.self = cyclic;
    const cloned = cloneFidelity(cyclic);
    expect(cloned.self).toBe(cloned);
    expect(cloneFidelity({ at: new Date(0) }).at).toBeInstanceOf(Date);
  });

  it('对照：同一批值走 JSON 往返确实变形 —— 差值来自机制，不是随机结果', () => {
    // 这不是"测旧代码"，是把「JSON 往返不可用于保真克隆」**留在用例里当对照**：
    // 若哪天有人把 cloneFidelity 改回 JSON 往返，上面 4 条会立刻红，
    // 而这条对照说明红的原因（往返必然变形）而不是"实现换了个写法"。
    //
    // 【W-136（D-026 三）口径变更 · 本条随之更新】
    // 旧口径下 `stableStringify` 会**洗白**：undefined 键被 filter 掉（`'dropped' in washed === false`）、
    // 非有限数塌成 `'null'`（`washed.inf === null`）。
    // 新口径改为 shared 显式标记：undefined → `['undefined']`、非有限数 → `['number', ...]`，
    // 键**保留**、坏值**可区分**——但**显式标记本身就是变形**：`Infinity` 读回是数组而非 Infinity，
    // `undefined` 读回是数组而非 undefined。所以「JSON 往返不可用于保真克隆」这个结论在新口径下
    // 依然成立，只是红的形状从"洗掉"变成"变成数组"。防退价值不变：
    // 若 cloneFidelity 被改回 JSON 往返，上面 4 条（Infinity / NaN / Map / Set / Date / 循环引用）
    // 仍会立刻红。
    const washed = JSON.parse(stableStringify({ kept: 1, dropped: undefined, inf: Number.POSITIVE_INFINITY })) as Record<string, unknown>;
    expect('dropped' in washed).toBe(true);              // 旧口径：键被滤掉；新口径：键保留
    expect(washed.dropped).toEqual(['undefined']);       // 但值已变形：不再是 undefined
    expect(washed.inf).toEqual(['number', 'Infinity']);  // 不再是 null，也不再是 Infinity
    expect(washed.kept).toBe(1);                         // 干净值不受影响
  });
});

/* ───────────────── 验收 2：快照路径必须响 ───────────────── */

describe('W-133 验收 2 · 往 state 注入坏值 → 快照不得静默变形，存档必须响', () => {
  it('基线（防空转）：干净引擎的快照可过标准 codec、persistence 返回 ok', () => {
    const snapshot = drivenEngine().getSnapshot();
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).not.toThrow();
    expect(newPersistence().save('w133-clean', snapshot)).toEqual({ ok: true, slot: 'w133-clean' });
  });

  it('注入 Infinity → 快照保真带着 Infinity，标准 codec 拒收（NaN/Infinity）', () => {
    const engine = drivenEngine();
    playerMeta(engine).targetDistance = Number.POSITIVE_INFINITY;
    const snapshot = engine.getSnapshot();

    // ① 保真：不能被洗成 null（洗白＝红）
    expect(snapshotPlayerMeta(snapshot).targetDistance, 'Infinity 被洗成 null 就是本单要治的病').toBe(Number.POSITIVE_INFINITY);
    // ② 响
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/NaN\/Infinity/);
    const result = newPersistence().save('w133-infinity', snapshot);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('serialize-failed');
      expect(result.detail).toContain('NaN/Infinity');
    }
  });

  it('注入 NaN → 同样保真并拒收', () => {
    const engine = drivenEngine();
    playerMeta(engine).accuracy = Number.NaN;
    const snapshot = engine.getSnapshot();

    expect(Number.isNaN(snapshotPlayerMeta(snapshot).accuracy as number)).toBe(true);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/NaN\/Infinity/);
  });

  it('注入 Map（非 string 键）→ 快照保真为 Map，标准 codec 拒收（非 string 键）', () => {
    const engine = drivenEngine();
    playerMeta(engine).lookup = new Map<number, string>([[1, 'a']]);
    const snapshot = engine.getSnapshot();

    expect(snapshotPlayerMeta(snapshot).lookup, 'Map 被洗成 {} 就是静默丢数据').toBeInstanceOf(Map);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/非 string/);
    const result = newPersistence().save('w133-map', snapshot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain('非 string');
  });

  it('注入 undefined 键 → 快照保留该键（值 undefined），标准 codec 拒收（undefined）', () => {
    const engine = drivenEngine();
    playerMeta(engine).optionalTarget = undefined;
    const snapshot = engine.getSnapshot();

    const meta = snapshotPlayerMeta(snapshot);
    expect('optionalTarget' in meta, 'undefined 键消失＝读的人无从判断"没实现"还是"被洗掉"').toBe(true);
    expect(meta.optionalTarget).toBe(undefined);
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow(/undefined\/function\/symbol/);
    const result = newPersistence().save('w133-undefined', snapshot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toContain('undefined/function/symbol');
  });

  it('Set（codec 支持 tagged 编码）→ 不再静默变成 {}，而是被保真存下来', () => {
    // 这一条不是"响"，是"不丢"：codec 对 Set 有 tagged 表示（L206-229），
    // 旧实现把 Set 洗成 {} 后 codec 照样放行——**存得下、值是错的**，比拒收更隐蔽。
    const engine = drivenEngine();
    playerMeta(engine).visited = new Set<string>(['a', 'b']);
    const snapshot = engine.getSnapshot();
    expect(snapshotPlayerMeta(snapshot).visited).toBeInstanceOf(Set);

    const encoded = encodeCampaignSnapshot(snapshot, saveValueCodec);
    const decoded = saveValueCodec.decode(encoded) as { state: { entities: Array<{ type: string; meta: Record<string, unknown> }> } };
    const decodedMeta = decoded.state.entities.find(entity => entity.type === 'player')?.meta;
    expect(decodedMeta?.visited).toEqual(new Set(['a', 'b']));
  });
});
