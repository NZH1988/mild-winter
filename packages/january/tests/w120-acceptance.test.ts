/**
 * W-120 · 验收 7 —— 快照可过标准 codec，且递归任意深度**无任何 codec 拒收类**。
 *
 * 【这条用例的由来：W-118 审计阻断项】
 * W-118 独立审计（小虾）判不通过，阻断项是验收 7：当时的验收 7 只写「无 undefined」，
 * **漏了 NaN/Infinity** —— 标准 codec 的拒收类远不止 undefined 一类
 * （November 敌人关卡第 1 帧起快照里就有 `ai.custom.targetDistance = Infinity`，
 *  标准 codec 直接拒收）。
 * 小美 2026-12-13 15:40 的修法口径：**「验收 7 改为引 codec 源码全部拒收类，不自己列举」**。
 * 本用例照这条口径重写 —— 拒收类逐条对齐 `packages/shared/src/persistence/tagged-codec.ts`。
 *
 * 【为什么必须查「活的 state」而不能只查快照】
 * January 的快照路径是 `cloneSerializable`（= `JSON.parse(stableStringify(...))`，JSON 洗白）：
 *   - 对象属性里的 undefined → **该键整个被滤掉**；
 *   - Infinity / NaN → **静默变成 null**（假成功）；
 *   - Map / Set / Date → **静默变成 {}**（丢数据）；
 *   - 数组元素位上的 undefined/function/symbol → 变成 null。
 * 也就是说：**只把快照喂 codec，这条断言几乎恒绿**（November 被打中的正是这个形态，
 * 它的快照走 structuredClone，保真，所以 Infinity 原样进了快照）。
 * 真正的把关在**活的 state**：未经洗白，直接喂 codec。
 * 本用例两条都查：活 state（零拒收类 + 直接喂 codec）与快照（零拒收类 + persistence 接受）。
 *
 * 【为什么这条进仓（常驻回归）】
 * W-118 的教训：引擎本体搬进来却「零常驻回归」，改坏了没人知道
 * （W-115 的 F-1 → W-116 补搬测试 → W-132 还要再补 November 的 19 个）。
 * 以后谁再往状态里写一个拒收类的值，这条立刻红。
 *
 * 【夹具】本用例在仓内跑真实实现（packages/january/src + @mildwinter/shared/persistence）。
 * 仓外另有一份同口径探针（D:\Work\TEST\W120\reject-scan，junction 指向仓内真实实现），
 * 用来做「反向证明」：往 state 里注入每一类，标准 codec 必须逐类拒收。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, createArenaLevel } from '../src/engine/core.js';
import { DEFAULT_CLIPS } from '../src/animation/index.js';
import { chase, attack, idle } from '../src/ai/index.js';
import { emptyInput } from '../src/types.js';
import { encodeCampaignSnapshot } from '../src/persistence.js';
import { saveValueCodec, createPersistence, MemoryBackend } from '@mildwinter/shared/persistence';

/* ── 拒收类：逐条对齐 packages/shared/src/persistence/tagged-codec.ts ──
 * undefined / function / symbol → :163-170
 * bigint                       → :172-175
 * NaN / Infinity               → :177-180
 * Date                         → :182-185
 * RegExp                       → :187-190
 * 循环引用                      → :201-202
 * symbol 键属性                 → :150-152
 * Map 的非 string 键            → :235-239
 */
type RejectClass =
  | 'undefined' | 'function' | 'symbol' | 'bigint' | 'non-finite'
  | 'Date' | 'RegExp' | 'cycle' | 'symbol-key' | 'map-nonstring-key';

interface Hit { path: string; cls: RejectClass }

function scanRejects(root: unknown): Hit[] {
  const hits: Hit[] = [];
  const seen = new Set<object>();

  const walk = (value: unknown, path: string): void => {
    if (value === undefined) { hits.push({ path, cls: 'undefined' }); return; }
    if (typeof value === 'function') { hits.push({ path, cls: 'function' }); return; }
    if (typeof value === 'symbol') { hits.push({ path, cls: 'symbol' }); return; }
    if (typeof value === 'bigint') { hits.push({ path, cls: 'bigint' }); return; }
    if (typeof value === 'number' && !Number.isFinite(value)) { hits.push({ path, cls: 'non-finite' }); return; }
    if (value instanceof Date) { hits.push({ path, cls: 'Date' }); return; }
    if (value instanceof RegExp) { hits.push({ path, cls: 'RegExp' }); return; }
    if (value === null || typeof value !== 'object') return;
    if (seen.has(value)) { hits.push({ path, cls: 'cycle' }); return; }
    seen.add(value);

    if (value instanceof Map) {
      for (const [key, item] of value.entries()) {
        if (typeof key !== 'string') hits.push({ path: `${path}<mapKey:${String(key)}>`, cls: 'map-nonstring-key' });
        walk(key, `${path}<mapKey:${String(key)}>`);
        walk(item, `${path}<mapVal:${String(key)}>`);
      }
      return;
    }
    if (value instanceof Set) {
      let i = 0;
      for (const item of value.values()) { walk(item, `${path}<set:${i}>`); i += 1; }
      return;
    }
    if (Array.isArray(value)) {
      // 用 for 不用 forEach：forEach 会跳过稀疏数组的空位，空位同样是「没有值」
      for (let i = 0; i < value.length; i++) walk(value[i], `${path}[${i}]`);
      return;
    }
    if (Object.getOwnPropertySymbols(value as object).length > 0) {
      hits.push({ path, cls: 'symbol-key' });
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      walk(item, `${path}.${key}`);
    }
  };

  walk(root, '$');
  return hits;
}

/* ── 场景 ── */

/** 敌人关卡：第 1 帧起就有敌人 AI（November 审计正是在这一步抓到的）。 */
function enemyFrameOne(): GameEngine {
  const engine = buildEngine();
  engine.step(emptyInput());
  return engine;
}

function buildEngine(): GameEngine {
  return new GameEngine(createArenaLevel(), { seed: createArenaLevel().seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
}

/** 把引擎推到「有 AI 目标 / 有弹道 / 有落地跳跃」的状态。 */
function driveEngine(): GameEngine {
  const engine = buildEngine();
  const move = { ...emptyInput(), move: { x: 0.4, y: -0.2 } };
  for (let i = 0; i < 120; i++) engine.step(move);
  engine.queueInput({ ...emptyInput(), attack: true });
  for (let i = 0; i < 30; i++) engine.step({ ...emptyInput(), attack: true });
  engine.queueInput({ ...emptyInput(), jump: true });
  for (let i = 0; i < 60; i++) engine.step();
  return engine;
}

/* ── 用例 ── */

describe('W-120 · 验收 7 —— 快照递归无拒收类 + 标准 codec 可过', () => {
  it('活的模拟状态（敌人关卡第 1 帧）：递归任意深度无任何 codec 拒收类', () => {
    const engine = enemyFrameOne();
    expect(scanRejects(engine.state)).toEqual([]);
  });

  it('活的模拟状态（跑 210 帧后）：递归任意深度无任何 codec 拒收类', () => {
    const engine = driveEngine();
    expect(scanRejects(engine.state)).toEqual([]);
  });

  it('引擎快照（getSnapshot）：递归任意深度无任何 codec 拒收类', () => {
    const engine = driveEngine();
    expect(scanRejects(engine.getSnapshot())).toEqual([]);
  });

  it('标准 codec 直接吃活的 state（绕开快照的 JSON 洗白）：不抛', () => {
    // 这条是本组用例的真正把关：快照走 cloneSerializable 会把 Infinity/NaN 洗成 null、
    // 把 undefined 键滤掉，只查快照会被架空；活的 state 必须自己干净。
    const engine = driveEngine();
    expect(() => saveValueCodec.encode(engine.state)).not.toThrow();
  });

  it('标准 codec：encodeCampaignSnapshot(engine.getSnapshot(), saveValueCodec) 不抛', () => {
    const engine = driveEngine();
    const snapshot = engine.getSnapshot();
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).not.toThrow();
  });

  it('标准 persistence：save 返回 ok（内部深扫对拒收类会拒绝并给路径）', () => {
    const engine = driveEngine();
    const persistence = createPersistence({
      namespace: 'january',
      version: 1,
      backend: new MemoryBackend(),
    });
    const result = persistence.save('w120-acceptance', engine.getSnapshot());
    expect(result).toEqual({ ok: true, slot: 'w120-acceptance' });
    expect(persistence.load('w120-acceptance').ok).toBe(true);
  });

  it('反证：把 undefined 塞回快照后，标准 codec 必须拒绝（证明上面不是恒真）', () => {
    const engine = driveEngine();
    const snapshot = engine.getSnapshot() as unknown as Record<string, unknown>;
    (snapshot as { probe?: unknown }).probe = { nested: [1, undefined] };
    const persistence = createPersistence({
      namespace: 'january',
      version: 1,
      backend: new MemoryBackend(),
    });
    const result = persistence.save('w120-negative', snapshot);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('serialize-failed');
      expect(result.detail).toContain('undefined');
    }
  });

  it('反证：拒收类逐类验证 —— 每类塞进 state，标准 codec 都必须拒收（不只 undefined）', () => {
    // W-118 审计的教训：只覆盖「我想到的坏值」是不够的。这里把 codec 源码里的
    // 拒收类逐条拿来对，扫不出来的类才算真的扫过。
    const engine = enemyFrameOne();
    const probes: Array<[string, unknown, string]> = [
      ['Infinity', { probe: Number.POSITIVE_INFINITY }, 'NaN/Infinity'],
      ['-Infinity', { probe: Number.NEGATIVE_INFINITY }, 'NaN/Infinity'],
      ['NaN', { probe: Number.NaN }, 'NaN/Infinity'],
      ['undefined', { probe: undefined }, 'undefined/function/symbol'],
      ['Date', { probe: new Date(0) }, 'Date'],
      ['RegExp', { probe: /x/ }, 'RegExp'],
      ['bigint', { probe: 10n }, 'BigInt'],
    ];
    for (const [label, probe, keyword] of probes) {
      const state = { ...engine.state, probe } as unknown as Record<string, unknown>;
      let message = '';
      try {
        saveValueCodec.encode(state);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, `${label} 应当被拒收（codec 必须抛错）`).toContain(keyword);
    }
  });
});
