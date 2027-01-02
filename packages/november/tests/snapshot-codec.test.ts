/**
 * W-118 验收 7 常驻用例（审计阻断项的回归网）
 *
 * 【为什么有这个文件】审计（小虾 `fb05e5e`）判出阻断项：
 * `ai/presets.ts` 在"无目标"时写 `bb.custom.targetDistance = Infinity`，
 * `Infinity` 是 codec 拒收类 → **任何带敌人的关卡跑满 1 帧，快照就存不下来**。
 * 施工方当时的夹具只验了"已锁定"一个态，恰好绕开了这条路径（工单 §五·七 已记）。
 *
 * 【修法是"无目标 → 显式 null"（小美 2026-12-13 16:02 裁 B）】不写 Infinity（codec 拒收）、
 * 也不删键（删键＝要让 AI 猜"键没了是没目标、没实现、还是被洗掉"）。注意 checksum 会因此变
 * ——`canonicalize()` 对非有限数做显式标记，Infinity 与 null 在 checksum 里不是同一个值。
 *
 * 【按工单 §五 第 7 条的现行口径写（小美三次修正后）】
 *   7a · 扫**活的 state**（不是只扫快照——快照可能把坏值洗白）
 *   7b · **多态**：未锁定 / 已锁定 / 丢目标，三态各扫一遍
 *   7c · 快照过标准 codec：`encodeCampaignSnapshot(createSnapshot(), saveValueCodec)` 不抛
 *
 * 【拒收类的唯一判据】`packages/shared/src/persistence/tagged-codec.ts`（不信人列举）：
 *   L163-191  undefined / function / symbol / BigInt / NaN·Infinity / Date / RegExp
 *   L150      symbol 键属性
 *   L201      循环引用
 *   L236      Map 非 string 键
 * 本文件的扫描器逐条对应上述行号；**改 codec 请改这里**，不要靠"记得"。
 *
 * 反证用例（§四）保证本文件不是空转：往一份深拷贝里注入各类坏值，
 * 扫描器必须逐类命中、codec 必须抛。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { encodeCampaignSnapshot, decodeCampaignSnapshot } from '../src/persistence';
import { saveValueCodec } from '@mildwinter/shared/persistence';
import type { LevelConfig } from '../src/types';

/* ───────────────── codec 拒收类扫描器（判据＝tagged-codec.ts） ───────────────── */

type Violation = { path: string; reason: string };

function scanCodecViolations(root: unknown): Violation[] {
  const hits: Violation[] = [];
  const seen = new Set<object>();

  const walk = (value: unknown, path: string): void => {
    // tagged-codec.ts:163-171
    if (value === undefined) { hits.push({ path, reason: 'undefined' }); return; }
    if (typeof value === 'function') { hits.push({ path, reason: 'function' }); return; }
    if (typeof value === 'symbol') { hits.push({ path, reason: 'symbol' }); return; }
    // tagged-codec.ts:172-176
    if (typeof value === 'bigint') { hits.push({ path, reason: 'BigInt' }); return; }
    // tagged-codec.ts:177-181
    if (typeof value === 'number' && !Number.isFinite(value)) {
      hits.push({ path, reason: `非有限数 ${String(value)}` });
      return;
    }
    // tagged-codec.ts:182-191
    if (value instanceof Date) { hits.push({ path, reason: 'Date' }); return; }
    if (value instanceof RegExp) { hits.push({ path, reason: 'RegExp' }); return; }

    if (value === null || typeof value !== 'object') return;
    const obj = value as object;
    // tagged-codec.ts:201-204
    if (seen.has(obj)) { hits.push({ path, reason: '循环引用' }); return; }
    seen.add(obj);

    if (obj instanceof Set) {
      let i = 0;
      for (const item of obj) { walk(item, `${path}（Set 元素 [${i}]）`); i += 1; }
      seen.delete(obj);
      return;
    }
    if (obj instanceof Map) {
      // tagged-codec.ts:236 —— 非 string 键即拒收
      for (const [key] of obj) {
        if (typeof key !== 'string') { hits.push({ path, reason: `Map 键 ${String(key)} 非 string` }); }
      }
      for (const [key, item] of obj) { walk(item, `${path}（Map 值 key=${String(key)}）`); }
      seen.delete(obj);
      return;
    }
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i += 1) {
        if (!(i in obj)) hits.push({ path: `${path}[${i}]`, reason: '稀疏空位（＝undefined）' });
        else walk(obj[i], `${path}[${i}]`);
      }
      seen.delete(obj);
      return;
    }
    // tagged-codec.ts:150 —— symbol 键属性
    if (Object.getOwnPropertySymbols(obj).length > 0) {
      hits.push({ path, reason: 'symbol 键属性' });
    }
    for (const key of Object.keys(obj)) {
      walk((obj as Record<string, unknown>)[key], `${path}.${key}`);
    }
    seen.delete(obj);
  };

  walk(root, '$');
  return hits;
}

/* ───────────────── 夹具 ───────────────── */

const BUTTONS = [
  'left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy',
  'guard', 'reload', 'skill1', 'skill2', 'skill3', 'skill4', 'interact', 'special',
] as const;

/** 全键零输入帧：不使用 getEmptyInput()，避免依赖"空 buttons 字典"这个内部实现细节 */
function idleFrame(frame: number): any {
  const buttons: Record<string, { pressed: boolean; heldFrames: number }> = {};
  for (const name of BUTTONS) buttons[name] = { pressed: false, heldFrames: 0 };
  return { frame, buttons, stick: { x: 0, y: 0 } };
}

function makeLevel(spawnPoints: LevelConfig['spawnPoints']): LevelConfig {
  return {
    id: 'cs',
    name: 'cs',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints,
    staticColliders: [{
      id: 'g',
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

const PLAYER_SPAWN = { id: 'player', pos: { x: 300, y: 100 }, type: 'player' as const };
const enemySpawn = (x: number) => ({ id: 'enemy', pos: { x, y: 100 }, type: 'enemy' as const, enemyId: 'grunt' });

const DT = 1 / 60;

function step(engine: GameEngine, frames: number): void {
  for (let i = 0; i < frames; i += 1) {
    engine.injectInput(idleFrame(engine.state.frame));
    engine.update(DT);
  }
}

function enemyOf(engine: GameEngine): any {
  return [...engine.state.entities.values()].find(entity => entity.type === 'enemy');
}

/** 7a + 7c 合并断言：活的 state 零拒收类，且快照过标准 codec、解回来还是同一版本 */
function expectStateCleanAndSnapshotEncodable(engine: GameEngine, label: string): void {
  const violations = scanCodecViolations(engine.state);
  const detail = violations.map(v => `${v.path}(${v.reason})`).join(' , ');
  expect(violations, `${label}：活的 state 含 codec 拒收类 → ${detail}`).toEqual([]);

  const snapshot = engine.createSnapshot();
  expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec), `${label}：快照过不了标准 codec`).not.toThrow();
  const decoded = decodeCampaignSnapshot(encodeCampaignSnapshot(snapshot, saveValueCodec), saveValueCodec);
  expect(decoded.version).toBe(snapshot.version);
}

/* ───────────────── 7b · 三态 ───────────────── */

describe('W-118 验收 7 · 快照与 codec 对齐（多态）', () => {
  it('7a+7c · 态一「敌人存在但未锁定」：跑 1 帧即干净可存', () => {
    const engine = new GameEngine({ level: makeLevel([PLAYER_SPAWN, enemySpawn(1200)]), seed: 11 });
    const enemy = enemyOf(engine);
    expect(enemy, '夹具应有敌人').toBeDefined();

    step(engine, 1);

    // 这一态就是审计阻断项的现场：修复前这里必然出现 custom.targetDistance = Infinity（codec 拒收类）
    expect(enemy.ai.state).not.toBe('chase');
    // 小美 2026-12-13 16:02 裁 B：无目标写成**显式 null**——不删键（删键＝checksum 变＝行为变，
    // 且逼 AI 猜"键没了是没目标、没实现、还是被洗掉"），也绝不写 Infinity（codec 拒收）。
    expect('targetDistance' in enemy.ai.custom, '无目标必须是显式事实（键在、值 null）').toBe(true);
    expect(enemy.ai.custom.targetDistance, '无目标不能写 Infinity').toBe(null);
    // checksum 是回放/存档对齐的硬指标，但**它不可能与"写 Infinity"那版逐字相同**：
    // `canonicalize()`（engine/core.ts:38）对非有限数做显式标记 `['number', String(value)]`，
    // 所以 Infinity 与 null 在 checksum 里是两种值，不是 JSON 里的同一个 null。
    // W-149 前实测三态：Infinity = 2592599946 / 删键 = 572113223 / null = 4275801620（本夹具）。
    // W-149：`facing` 从 `Entity.data` 散袋升为 `Entity.facing` 正式字段 → 快照表示变更
    // （每实体 data 少一键、顶层多一键），故 checksum 契约值 4275801620 → 1850145484；
    // 「无目标写成显式 null」的语义不变（键在、值 null）。
    // W-227：快照纯 JSON 安全——`anim.eventsFired`／`anim.hitTargets`（及同名根因的
    // `projectile.hitTargets`）由原生 Set 改写成**排序去重字符串数组** → 快照表示变更，
    // checksum 契约值 1850145484 → 3969230980（旧口径：Set 经 canonicalize 的 Set 分支；
    // 新口径：同内容的有序字符串数组）。「无目标写成显式 null」的语义不变。
    // W-307：November 行为兼容闸 `NOV_ENGINE_VERSION` 从 `0.8.2` 纠偏为 `0.9.0`；快照顶层
    // `version` 字段参与 `checksumOf(snapshot)`，快照体其余字段逐键不变，故本夹具 checksum
    // 契约值 3969230980 → 354190309（版本当值变化，非快照表示或行为回归）。
    // 这个常量变了＝快照表示变了；要改必须显式改这条用例并在报告里说明原因。
    expect(engine.createSnapshot().checksum, '无目标态 checksum 是快照表示的契约（当前＝null 表示 + W-149 facing 正式字段 + W-227 Set→排序数组）').toBe(354190309);
    expectStateCleanAndSnapshotEncodable(engine, '未锁定态');
  });

  it('7a+7c · 态二「已锁定」：追击中有有限距离，且干净可存', () => {
    const engine = new GameEngine({ level: makeLevel([PLAYER_SPAWN, enemySpawn(380)]), seed: 7 });
    const enemy = enemyOf(engine);
    step(engine, 90);

    expect(enemy.ai.state).toBe('chase');
    expect('targetId' in enemy.ai).toBe(true);
    expect(Number.isFinite(enemy.ai.custom.targetDistance)).toBe(true);
    expectStateCleanAndSnapshotEncodable(engine, '已锁定态');
  });

  it('7a+7c · 态三「丢目标」：回到显式 null（不写 Infinity），仍干净可存', () => {
    const engine = new GameEngine({ level: makeLevel([PLAYER_SPAWN, enemySpawn(380)]), seed: 7 });
    const enemy = enemyOf(engine);
    step(engine, 90);
    expect(enemy.ai.state).toBe('chase');

    // 玩家走到 loseRange 之外（合法状态，不是改 AI 内部）
    const player: any = engine.state.entities.get('player');
    player.physics.pos = { x: 1900, y: 100 };
    step(engine, 90);

    expect(enemy.ai.state).toBe('patrol');
    expect('targetId' in enemy.ai, '丢目标后 targetId 必须真消失（不是写 undefined）').toBe(false);
    expect(enemy.ai.custom.targetDistance, '丢目标后同样是显式 null（与未锁定态同一表示）').toBe(null);
    expectStateCleanAndSnapshotEncodable(engine, '丢目标态');
  });
});

/* ───────────────── 反证：证上面不是空转 ───────────────── */

describe('W-118 验收 7 反证 · 扫描器与 codec 都必须真报警', () => {
  it('往深拷贝里逐类注入坏值 → 扫描器逐类命中，codec 必抛', () => {
    const engine = new GameEngine({ level: makeLevel([PLAYER_SPAWN]), seed: 5 });
    step(engine, 2);

    const dirty: any = structuredClone(engine.state);
    dirty.probe = {
      undef: undefined,
      fn: () => 1,
      sym: Symbol('s'),
      big: 10n,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      date: new Date(0),
      re: /x/g,
    };
    dirty.probe.mapBadKey = new Map<unknown, number>([[1, 1]]);
    const cyclic: any = {};
    cyclic.self = cyclic;
    dirty.probe.cycle = cyclic;

    const violations = scanCodecViolations(dirty);
    const reasons = violations.map(v => v.reason).join(' | ');
    for (const expected of ['undefined', 'function', 'symbol', 'BigInt', '非有限数', 'Date', 'RegExp', 'Map 键', '循环引用']) {
      expect(reasons, `扫描器漏了「${expected}」类：命中＝${reasons}`).toContain(expected);
    }

    // 真 codec 也必须拒（证明扫描器不是自说自话）
    expect(() => encodeCampaignSnapshot(dirty, saveValueCodec)).toThrow();
  });

  it('单点反证：只留一个 undefined 也必须被抓到（防空转绿）', () => {
    const engine = new GameEngine({ level: makeLevel([PLAYER_SPAWN]), seed: 5 });
    step(engine, 1);

    // 用快照（带 version，能过 encodeCampaignSnapshot 的版本前置检查），只注入一处坏值
    const dirty: any = structuredClone(engine.createSnapshot());
    dirty.entities[0].ai = undefined;

    const violations = scanCodecViolations(dirty);
    expect(violations.map(v => v.reason)).toContain('undefined');
    expect(() => encodeCampaignSnapshot(dirty, saveValueCodec)).toThrow(/undefined/);
  });
});
