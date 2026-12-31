import { describe, expect, it } from 'vitest';
import {
  GameEngine, PHYSICS_DT, createLootState, lootHoverOffset,
  type GameEventHooks, type FrameEvent, type LootEntity, type RpgConfigOptions,
} from '../../src/index.js';
import { input, testLevel } from '../fixtures.js';
import { vec3 } from '../../src/types.js';
import { payloadOf, withPayload } from '../envelope-helpers.js';

function lootOptions(): RpgConfigOptions {
  return {
    startingCurrency: 10,
    items: {
      potion: { id: 'potion', name: '药剂', slot: 'consumable', price: 5, maxStack: 5, consumable: { hp: 20 } },
      sword: { id: 'sword', name: '遗物剑', slot: 'weapon', price: 20, maxStack: 1, attack: 2 },
    },
  };
}

function setup(hooks: GameEventHooks = {}, options: RpgConfigOptions = lootOptions()): GameEngine {
  return new GameEngine(testLevel(), 42, {}, hooks, options);
}

describe('December C2 loot', () => {
  it('spawns deterministic serializable first-class loot and preserves it in snapshots', () => {
    const a = setup();
    const b = setup();
    const left = a.spawnLoot({ pos: vec3(96, 64, 32), kind: 'equipment', rarity: 'legendary', itemId: 'sword' });
    const right = b.spawnLoot({ pos: vec3(96, 64, 32), kind: 'equipment', rarity: 'legendary', itemId: 'sword' });
    expect(left.type).toBe('loot');
    expect(left.physics).toBeUndefined();
    expect(left.loot).toEqual(right.loot);
    expect(left.loot).toMatchObject({ kind: 'equipment', rarity: 'legendary', itemId: 'sword', quantity: 1, flag: null });
    expect(() => JSON.stringify(left.loot)).not.toThrow();

    const snapshot = a.createSnapshot();
    const before = structuredClone(snapshot);
    expect(lootHoverOffset(1, left.loot.phase)).toBe(lootHoverOffset(1, left.loot.phase));
    expect(a.createSnapshot()).toEqual(before);
    const restored = setup();
    restored.restoreSnapshot(snapshot);
    expect((restored.state.entities.find(entity => entity.id === left.id) as LootEntity).loot).toEqual(left.loot);
    expect(() => createLootState({ kind: 'key', flag: null })).toThrow(/flag/);
  });

  it('picks up every kind by radius on one interact edge and never duplicates grants', () => {
    const pickups: number[] = [];
    const events: FrameEvent[] = [];
    const engine = setup({
      onLootPickup: loot => { pickups.push(loot.id); },
      onFrameEvent: (_entity, event) => { events.push(event); },
    });
    const gold = engine.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 7 });
    const potion = engine.spawnLoot({ pos: vec3(74, 64, 32), kind: 'potion', itemId: 'potion', quantity: 2 });
    const sword = engine.spawnLoot({ pos: vec3(54, 64, 32), kind: 'equipment', rarity: 'rare', itemId: 'sword' });
    const key = engine.spawnLoot({ pos: vec3(64, 74, 32), kind: 'key', flag: 'boss-door' });
    const distant = engine.spawnLoot({ pos: vec3(264, 64, 32), kind: 'gold', quantity: 99 });

    engine.step(input());
    expect(engine.progression.state.currency).toBe(10);
    expect(pickups).toEqual([]);
    engine.step(input({ interact: true }));

    expect(engine.progression.state.currency).toBe(17);
    expect(engine.progression.state.inventory).toEqual(expect.arrayContaining([
      { itemId: 'potion', quantity: 2 }, { itemId: 'sword', quantity: 1 },
    ]));
    expect(engine.state.flags['boss-door']).toBe(true);
    expect(engine.state.stats.itemsCollected).toBe(4);
    expect(pickups).toEqual([gold.id, potion.id, sword.id, key.id]);
    expect(engine.state.entities.some(entity => entity.id === distant.id && entity.active)).toBe(true);
    expect(events.filter(event => event.type === 'particle' && event.data.kind === 'gold')).toHaveLength(1);

    engine.step(input({ interact: true }));
    expect(engine.progression.state.currency).toBe(17);
    expect(engine.state.stats.itemsCollected).toBe(4);
    expect(pickups).toHaveLength(4);
  });

  it('uses a forgiving one-tile pickup radius for keyboard and touch interaction', () => {
    const engine = setup();
    const gold = engine.spawnLoot({ pos: vec3(124, 64, 32), kind: 'gold', quantity: 4 });
    expect(gold.loot?.pickupRadius).toBe(64);
    engine.injectInput(input({ interact: true }));
    engine.update(PHYSICS_DT);
    expect(engine.progression.state.currency).toBe(14);
    expect(engine.state.stats.itemsCollected).toBe(1);
  });

  it('records pickup as an input edge and replays currency, flags and checksums exactly', () => {
    const engine = setup();
    engine.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 9 });
    engine.spawnLoot({ pos: vec3(64, 64, 32), kind: 'key', flag: 'gate-open' });
    engine.startReplayRecording();
    engine.injectInput(input({ interact: true }));
    engine.update(PHYSICS_DT * 3);
    engine.update(PHYSICS_DT);
    const replay = engine.stopRecording();
    const data = payloadOf(replay);

    expect(data.inputs).toHaveLength(4);
    expect(data.inputs.map(frame => frame.interact)).toEqual([true, false, false, false]);
    expect(data.operations?.every(operation => operation.type === 'input')).toBe(true);
    expect(data.checksums[1]).not.toBe(data.checksums[0]);
    expect(engine.progression.state.currency).toBe(19);
    expect(engine.state.stats.itemsCollected).toBe(2);

    const restored = setup();
    restored.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 9 });
    restored.spawnLoot({ pos: vec3(64, 64, 32), kind: 'key', flag: 'gate-open' });
    restored.replay(replay);
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
    expect(restored.computeChecksum()).toBe(data.finalChecksum);

    const tampered = structuredClone(data);
    tampered.inputs[0]!.interact = false;
    const operation = tampered.operations?.[0];
    if (operation?.type === 'input') operation.input.interact = false;
    expect(() => restored.replay(withPayload(replay, tampered))).toThrow(/回放校验失败/);
  });

  it('keeps rejected loot active when the inventory is full or currency would overflow', () => {
    const options = { ...lootOptions(), inventoryLimit: 1, startingItems: { potion: 1 } };
    const full = setup({}, options);
    const sword = full.spawnLoot({ pos: vec3(64, 64, 32), kind: 'equipment', itemId: 'sword' });
    full.step(input({ interact: true }));
    expect(full.state.entities.find(entity => entity.id === sword.id)?.active).toBe(true);
    expect(full.state.stats.itemsCollected).toBe(0);
    expect(full.progression.state.inventory).toEqual([{ itemId: 'potion', quantity: 1 }]);

    const overflow = setup();
    overflow.state.rpg.currency = Number.MAX_SAFE_INTEGER - 2;
    const gold = overflow.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 7 });
    overflow.step(input({ interact: true }));
    expect(overflow.state.entities.find(entity => entity.id === gold.id)?.active).toBe(true);
    expect(overflow.progression.state.currency).toBe(Number.MAX_SAFE_INTEGER - 2);
  });

  it('records public currency grants as ordered RPG operations', () => {
    const engine = setup();
    engine.startReplayRecording();
    expect(engine.addCurrency(12)).toEqual({ accepted: true });
    const replay = engine.stopRecording();
    expect(payloadOf(replay).operations).toEqual([{ type: 'rpg', operation: { type: 'currency', amount: 12 } }]);
    const restored = setup();
    restored.replay(replay);
    expect(restored.progression.state.currency).toBe(22);
    expect(restored.createSnapshot()).toEqual(engine.createSnapshot());
  });

  it('AI interact input picks up loot; loot observations read the engine state (W-126-B: transparency face removed)', () => {
    const engine = setup();
    const gold = engine.spawnLoot({ pos: vec3(64, 64, 32), kind: 'gold', quantity: 3 });
    // 这条在验什么：原透传 snapshot() 的 lootCount/entities 观察换引擎面等价读取（loot 实体计数+内容，强度不减）。
    const lootEntities = engine.state.entities.filter(entity => entity.type === 'loot');
    expect(lootEntities).toHaveLength(1);
    expect(lootEntities[0]!.id).toBe(gold.id);
    expect(lootEntities[0]!.loot).toMatchObject({ quantity: 3 });
    engine.setAIGameInput(input({ interact: true }));
    engine.step();
    expect(engine.progression.state.currency).toBe(13);
    expect(engine.state.stats.itemsCollected).toBe(1);
  });
});
