/**
 * W-224 · December RPG 离散意图的固定步边界结算（A-2）＋ move/look 非法值（A-6）
 *
 * 证明四件事：
 *   ① act 只入队：act 返回 ok 后、固定步边界前，snapshot 与引擎真值都不变；
 *   ② 边界后按入队顺序结算，且每条恰好一次（重复 update 不再生效）；
 *   ③ 未到边界（accumulator 不足一步）不结算；reset 丢弃未结算意图；
 *   ④ move/look 的 NaN/±Infinity/非 number → invalid-params；省略 → 0；有限超界 → 夹取。
 */
import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import { DecemberEnsoProvider } from '../../src/enso/index.js';
import { PHYSICS_DT, vec3 } from '../../src/types.js';
import { testLevel } from '../fixtures.js';
import type { RpgConfigOptions } from '../../src/rpg.js';

const STEP = PHYSICS_DT;

function rpgOptions(): RpgConfigOptions {
  return {
    maxLevel: 5,
    xpBase: 100,
    xpGrowth: 1,
    inventoryLimit: 8,
    startingCurrency: 50,
    items: {
      charm: { id: 'charm', name: '护符', slot: 'armor', price: 1, maxStack: 1, defense: 1 },
      cloak: { id: 'cloak', name: '斗篷', slot: 'armor', price: 1, maxStack: 1, defense: 2 },
      tonic: { id: 'tonic', name: '补剂', slot: 'consumable', price: 1, maxStack: 5, consumable: { hp: 30 } },
    },
    rewards: {},
  } as RpgConfigOptions;
}

function setup() {
  const level = testLevel({ spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }] });
  const engine = new GameEngine(level, 7, {}, {}, rpgOptions());
  const provider = new DecemberEnsoProvider(engine, { stepSeconds: STEP });
  return { engine, provider };
}

type Rpg = {
  inventory: ReadonlyArray<{ itemId: string; quantity: number }>;
  equipment: { weapon: string | null; armor: string | null; accessory: string | null };
  attributePoints: number;
  attributes: Record<string, number>;
};

const rpgOf = (engine: GameEngine): Rpg => engine.state.rpg as unknown as Rpg;
const quantity = (engine: GameEngine, itemId: string): number =>
  rpgOf(engine).inventory.filter((entry) => entry.itemId === itemId).reduce((sum, entry) => sum + entry.quantity, 0);
const player = (engine: GameEngine) => engine.state.entities.find((entity) => entity.id === engine.state.playerId)!;

describe('W-224 A-2 · act 只入队，固定步边界按顺序结算', () => {
  it('equip：act 返回 ok 后 snapshot/真值不变；一次 update 后装备落位且只落一次', () => {
    const { engine, provider } = setup();
    engine.grantItem('charm');
    const snapshotBefore = JSON.parse(JSON.stringify(provider.snapshot().state)) as Record<string, unknown>;
    const rpgBefore = JSON.stringify(engine.state.rpg);
    const rngBefore = engine.state.rngState;

    expect(provider.act({ kind: 'equip', params: { itemId: 'charm' } })).toEqual({ ok: true });
    // 边界前：RPG 真值与 RNG 都不动；快照只多出待结算意图投影（W-224 O1），其余逐字段相同
    const mid = provider.snapshot().state as Record<string, unknown>;
    const { pendingRpgIntents, ...midWithoutPending } = mid;
    expect(midWithoutPending).toEqual(snapshotBefore);
    expect(pendingRpgIntents).toEqual([{ kind: 'equip', itemId: 'charm' }]);
    expect(JSON.stringify(engine.state.rpg)).toBe(rpgBefore);
    expect(engine.state.rngState).toBe(rngBefore);

    engine.update(STEP);
    expect(rpgOf(engine).equipment.armor).toBe('charm');
    const settled = JSON.stringify(engine.state.rpg);

    engine.update(STEP);
    expect(JSON.stringify(engine.state.rpg)).toBe(settled); // 恰好一次，不重复
  });

  it('同一槽位两个 equip 在同一界按 FIFO 结算：后入队者胜；反序结果相反', () => {
    const a = setup();
    a.engine.grantItem('charm');
    a.engine.grantItem('cloak');
    a.provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    a.provider.act({ kind: 'equip', params: { itemId: 'cloak' } });
    expect(rpgOf(a.engine).equipment.armor).toBeNull();
    a.engine.update(STEP);
    expect(rpgOf(a.engine).equipment.armor).toBe('cloak');

    const b = setup();
    b.engine.grantItem('charm');
    b.engine.grantItem('cloak');
    b.provider.act({ kind: 'equip', params: { itemId: 'cloak' } });
    b.provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    b.engine.update(STEP);
    expect(rpgOf(b.engine).equipment.armor).toBe('charm');
  });

  it('同一界两个 use：都按序生效（HP 10→70、补剂 2→0）', () => {
    const { engine, provider } = setup();
    engine.grantItem('tonic', 2);
    player(engine).combat!.hp = 10;
    provider.act({ kind: 'use', params: { itemId: 'tonic' } });
    provider.act({ kind: 'use', params: { itemId: 'tonic' } });
    expect(player(engine).combat!.hp).toBe(10);
    expect(quantity(engine, 'tonic')).toBe(2);
    engine.update(STEP);
    expect(player(engine).combat!.hp).toBe(70);
    expect(quantity(engine, 'tonic')).toBe(0);
  });

  it('边界未到（accumulator 不足一步）不结算；engine.step() 在固定步边界也结算', () => {
    const { engine, provider } = setup();
    engine.grantItem('charm');
    provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    engine.update(STEP / 2);
    expect(rpgOf(engine).equipment.armor).toBeNull(); // 没跑步 → 不结算
    provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    // W-226 N-2：accumulator 非 0 时 step() 会响亮报错（禁止相位错位），先走完当前边界再验单步入口。
    engine.update(STEP / 2);
    expect(rpgOf(engine).equipment.armor).toBe('charm');

    const second = setup();
    second.engine.grantItem('charm');
    second.provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    second.engine.step();
    expect(rpgOf(second.engine).equipment.armor).toBe('charm');
  });

  it('precondition 延后评估：背包里没有的道具 act 也 ok（受理），边界后无状态变化、不抛错', () => {
    const { engine, provider } = setup();
    const before = JSON.stringify(engine.state.rpg);
    expect(provider.act({ kind: 'equip', params: { itemId: 'not-in-bag' } })).toEqual({ ok: true });
    engine.update(STEP);
    expect(JSON.stringify(engine.state.rpg)).toBe(before);
  });

  it('参数校验仍在 act：缺 itemId / 非法 attribute / 缺 skillId → invalid-params（不入队）', () => {
    const { engine, provider } = setup();
    expect(provider.act({ kind: 'equip' })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'allocate', params: { attribute: 'luck' } })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'allocate-skill', params: { skillId: '' } })).toEqual({ ok: false, rejected: 'invalid-params' });
    engine.update(STEP);
    expect(engine.state.rpg.level).toBe(1); // 未入队 → 无任何 RPG 变化
  });

  it('reset 丢弃未结算意图；重开后边界不生效', () => {
    const { engine, provider } = setup();
    const initial = JSON.stringify(provider.snapshot()); // 构造基线（grantItem 前）
    engine.grantItem('charm');
    provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    provider.reset();
    expect(JSON.stringify(provider.snapshot())).toBe(initial);
    engine.update(STEP);
    expect(rpgOf(engine).equipment.armor).toBeNull();
  });

  it('pressed:false 不入队；pressed 只认字面 false（0/true/缺省均视为按下）', () => {
    const { engine, provider } = setup();
    engine.grantItem('charm');
    provider.act({ kind: 'equip', params: { itemId: 'charm', pressed: false } });
    engine.update(STEP);
    expect(rpgOf(engine).equipment.armor).toBeNull();
    provider.act({ kind: 'equip', params: { itemId: 'charm', pressed: 0 } });
    engine.update(STEP);
    expect(rpgOf(engine).equipment.armor).toBe('charm');
  });
});

describe('W-224 O1 · 待结算意图的纯 JSON 投影与存读往返', () => {
  const stateOf = (provider: ReturnType<typeof setup>['provider']) => provider.snapshot().state as Record<string, unknown>;

  it('act 后未 step：snapshot.state.pendingRpgIntents 可见且纯 JSON；边界后消失；空队列无此键', () => {
    const { engine, provider } = setup();
    engine.grantItem('charm');
    const empty = stateOf(provider);
    expect(Object.hasOwn(empty, 'pendingRpgIntents')).toBe(false); // 空队列快照与旧形相同
    provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    const mid = stateOf(provider);
    expect(mid.pendingRpgIntents).toEqual([{ kind: 'equip', itemId: 'charm' }]);
    expect(JSON.parse(JSON.stringify(mid))).toEqual(mid); // 纯 JSON
    engine.update(STEP);
    const settled = stateOf(provider);
    expect(Object.hasOwn(settled, 'pendingRpgIntents')).toBe(false);
    expect(rpgOf(engine).equipment.armor).toBe('charm');
  });

  it('存读往返：未到边界时 captureControl/restoreControl 恢复 pending，边界只结算一次、与不中断全等', () => {
    const a = setup();
    a.engine.grantItem('charm');
    a.provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    const control = a.provider.captureControl();
    expect(control.pendingRpgIntents).toEqual([{ kind: 'equip', itemId: 'charm' }]);

    const saved = a.engine.createSnapshot();
    const b = setup();
    b.engine.restoreSnapshot(saved);
    b.provider.restoreControl(control);
    expect(stateOf(b.provider).pendingRpgIntents).toEqual([{ kind: 'equip', itemId: 'charm' }]);

    b.engine.update(STEP);
    expect(rpgOf(b.engine).equipment.armor).toBe('charm');
    b.engine.update(STEP);
    a.engine.update(STEP);
    a.engine.update(STEP);
    expect(JSON.stringify(rpgOf(b.engine))).toBe(JSON.stringify(rpgOf(a.engine))); // 不丢不重
    expect(Object.hasOwn(stateOf(b.provider), 'pendingRpgIntents')).toBe(false);
  });

  it('空 control 不带 pendingRpgIntents；坏投影被拒（纯 JSON 校验）', () => {
    const { provider } = setup();
    expect(Object.hasOwn(provider.captureControl(), 'pendingRpgIntents')).toBe(false);
    expect(() => provider.restoreControl({ held: [], analogMove: { x: 0, y: 0 }, pendingRpgIntents: [{ kind: 'equip' }] })).toThrow();
    expect(() => provider.restoreControl({ held: [], analogMove: { x: 0, y: 0 }, pendingRpgIntents: [{ kind: 'equip', itemId: 'x', extra: 1 }] })).toThrow();
    expect(() => provider.restoreControl({ held: [], analogMove: { x: 0, y: 0 }, pendingRpgIntents: [{ kind: 'allocate', attribute: 'luck' }] })).toThrow();
  });
});

describe('W-224 A-6 · move/look 参数口径（三家对齐）', () => {
  const inputOf = (engine: GameEngine) => engine.createSnapshot().aigameInput;

  it('move：显式 NaN/±Infinity/非 number → invalid-params；真值不变', () => {
    const { engine, provider } = setup();
    provider.act({ kind: 'move', params: { x: 0.5, y: 0 } }); // 先建立一个合法摇杆状态
    for (const bad of [Number.NaN, Infinity, -Infinity, '1', {}, null]) {
      expect(provider.act({ kind: 'move', params: { x: bad, y: 0 } }), String(bad)).toEqual({ ok: false, rejected: 'invalid-params' });
      expect(provider.act({ kind: 'move', params: { x: 0, y: bad } }), String(bad)).toEqual({ ok: false, rejected: 'invalid-params' });
    }
    expect(inputOf(engine)?.move).toEqual({ x: 0.5, y: 0 }); // 非法值不改已有输入
  });

  it('move：省略 x/y → 0；有限超界 → 夹到 [-1,1]（单轴避免归一化干扰）', () => {
    const { engine, provider } = setup();
    expect(provider.act({ kind: 'move' })).toEqual({ ok: true });
    expect(inputOf(engine)?.move).toEqual({ x: 0, y: 0 });
    provider.act({ kind: 'move', params: { x: 2, y: 0 } });
    expect(inputOf(engine)?.move).toEqual({ x: 1, y: 0 });
    provider.act({ kind: 'move', params: { x: 0, y: -3 } });
    expect(inputOf(engine)?.move).toEqual({ x: 0, y: -1 });
    provider.act({ kind: 'move', params: { x: 0.5, y: -0.25 } });
    expect(inputOf(engine)?.move).toEqual({ x: 0.5, y: -0.25 });
    provider.act({ kind: 'move', params: { pressed: false } });
    expect(inputOf(engine)?.move).toEqual({ x: 0, y: 0 });
  });

  it('look：显式非法值 → invalid-params；省略 → (0,0)（与 January 一致）；超界夹取', () => {
    const { engine, provider } = setup();
    for (const bad of [Number.NaN, Infinity, -Infinity, '1', {}, null]) {
      expect(provider.act({ kind: 'look', params: { x: bad } }), String(bad)).toEqual({ ok: false, rejected: 'invalid-params' });
      expect(provider.act({ kind: 'look', params: { y: bad } }), String(bad)).toEqual({ ok: false, rejected: 'invalid-params' });
    }
    provider.act({ kind: 'look' });
    expect(inputOf(engine)?.look).toEqual({ x: 0, y: 0 });
    provider.act({ kind: 'look', params: { x: 5, y: -5 } });
    expect(inputOf(engine)?.look).toEqual({ x: 1, y: -1 });
    provider.act({ kind: 'look', params: { x: 0.25, y: -0.75 } });
    expect(inputOf(engine)?.look).toEqual({ x: 0.25, y: -0.75 });
    // 01 通用约定：pressed:false 时 look 连续轴归零
    provider.act({ kind: 'look', params: { pressed: false } });
    expect(inputOf(engine)?.look).toEqual({ x: 0, y: 0 });
  });
});
