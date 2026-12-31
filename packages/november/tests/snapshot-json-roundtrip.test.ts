/**
 * W-227 · 三引擎快照纯 JSON 往返矩阵（November 修复；December／January 回归保持通过）
 *
 * 【背景】November `createSnapshot()` 曾把 `entities[i].anim.eventsFired` 与 `hitTargets`
 * （以及同根因的 `entities[i].projectile.hitTargets`）两个/三个原生 `Set` 原样放进快照：
 * 裸 `JSON.stringify()` 会把 Set 塌成 `{}`，解回来 `validateSnapshot` 报
 * `snapshot-checksum-mismatch`。W-227 把这三个 Set 在快照出口写成**排序去重字符串数组**，
 * 恢复时重建 Set；其它字段/语义不动。
 *
 * 【本文件两条线】
 *   ① 参数化矩阵：三引擎 × 两态（初始 0 步／已推进态）：
 *      snapshot → JSON.parse(JSON.stringify()) → validateSnapshot → restoreSnapshot 全过。
 *   ② November 专项：排序去重、内容不丢、不共享内部引用（快照数组与恢复后的 Set 互不影响）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine as NovemberEngine } from '../src/engine/core.js';
import type { LevelConfig } from '../src/types.js';
import { GameEngine as DecemberEngine, vec3 as decemberVec3 } from '@mildwinter/december';
import type { IsoLevelConfig } from '@mildwinter/december';
import { GameEngine as JanuaryEngine, createArenaLevel } from '@mildwinter/january';
import { DEFAULT_CLIPS } from '../../january/src/animation/index.js';
import { chase, attack, idle } from '../../january/src/ai/index.js';
import { emptyInput as januaryEmptyInput } from '../../january/src/types.js';
import { emptyInput as decemberEmptyInput } from '@mildwinter/december';

const DT = 1 / 60;

/* ───────────────── November 夹具（与 snapshot-codec.test.ts 同形） ───────────────── */

function novemberLevel(withEnemy = true): LevelConfig {
  const spawnPoints: LevelConfig['spawnPoints'] = [
    { id: 'player', pos: { x: 300, y: 100 }, type: 'player' },
  ];
  if (withEnemy) spawnPoints.push({ id: 'enemy', pos: { x: 380, y: 100 }, type: 'enemy', enemyId: 'grunt' });
  return {
    id: 'json-rt',
    name: 'json-rt',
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

function novemberEngine(): NovemberEngine {
  return new NovemberEngine({ level: novemberLevel(), seed: 7 });
}

function advanceNovember(engine: NovemberEngine, frames: number): void {
  for (let i = 0; i < frames; i++) engine.update(DT);
}

/* ───────────────── 三引擎适配器（统一成 snapshot/validate/restore/advance） ───────────────── */

interface EngineAdapter {
  name: string;
  build: () => {
    snapshot: () => unknown;
    validate: (snapshot: unknown) => void;
    restore: (snapshot: unknown) => void;
    advance: (frames: number) => void;
  };
}

const adapters: EngineAdapter[] = [
  {
    name: 'November',
    build: () => {
      const engine = novemberEngine();
      return {
        snapshot: () => engine.createSnapshot(),
        validate: snapshot => engine.validateSnapshot(snapshot as ReturnType<NovemberEngine['createSnapshot']>),
        restore: snapshot => engine.restoreSnapshot(snapshot as ReturnType<NovemberEngine['createSnapshot']>),
        advance: frames => advanceNovember(engine, frames),
      };
    },
  },
  {
    name: 'December',
    build: () => {
      const level: IsoLevelConfig = {
        id: 1, name: 'json-rt', width: 8, height: 8, tileSize: 64,
        tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
        spawnPoints: [{ id: 'player', type: 'player' as const, pos: decemberVec3(64, 64, 32) }],
        depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
      };
      const engine = new DecemberEngine(level, 7);
      return {
        snapshot: () => engine.createSnapshot(),
        validate: snapshot => engine.validateSnapshot(snapshot as ReturnType<DecemberEngine['createSnapshot']>),
        restore: snapshot => engine.restoreSnapshot(snapshot as ReturnType<DecemberEngine['createSnapshot']>),
        advance: frames => { for (let i = 0; i < frames; i++) engine.step(decemberEmptyInput()); },
      };
    },
  },
  {
    name: 'January',
    build: () => {
      const level = createArenaLevel();
      const engine = new JanuaryEngine(level, {
        seed: level.seed,
        clips: { ...DEFAULT_CLIPS },
        aiBehaviors: [chase, attack, idle],
        winWhenEnemiesDefeated: false,
      });
      return {
        snapshot: () => engine.getSnapshot(),
        validate: snapshot => engine.validateSnapshot(snapshot as ReturnType<JanuaryEngine['getSnapshot']>),
        restore: snapshot => engine.restoreSnapshot(snapshot as ReturnType<JanuaryEngine['getSnapshot']>),
        advance: frames => { for (let i = 0; i < frames; i++) engine.step(januaryEmptyInput()); },
      };
    },
  },
];

/** 纯 JSON 往返：与真实存档/传输同一条路径（JSON.stringify → JSON.parse）。 */
function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('W-227 · 三引擎快照纯 JSON 往返矩阵', () => {
  for (const adapter of adapters) {
    describe(adapter.name, () => {
      it('初始 0 步：snapshot → JSON 往返 → validate → restore 全过', () => {
        const source = adapter.build();
        const original = source.snapshot();
        const parsed = jsonRoundTrip(original);

        const target = adapter.build();
        expect(() => target.validate(parsed), 'JSON 往返后的快照必须通过 validateSnapshot').not.toThrow();
        expect(() => target.restore(parsed), 'JSON 往返后的快照必须能 restoreSnapshot').not.toThrow();

        // 恢复后再取的快照与 JSON 往返结果深相等（含 checksum）。
        expect(target.snapshot()).toEqual(parsed);
      });

      it('已推进态：snapshot → JSON 往返 → validate → restore 全过且恢复后可继续推进', () => {
        const source = adapter.build();
        source.advance(30);
        const original = source.snapshot();
        const parsed = jsonRoundTrip(original);

        const target = adapter.build();
        expect(() => target.validate(parsed), '推进态 JSON 往返后必须通过 validateSnapshot').not.toThrow();
        expect(() => target.restore(parsed), '推进态 JSON 往返后必须能 restoreSnapshot').not.toThrow();
        expect(target.snapshot()).toEqual(parsed);

        // 恢复后的引擎可继续推进（不炸、不因 Set 丢失而崩）。
        expect(() => target.advance(1)).not.toThrow();
        expect(() => source.advance(1)).not.toThrow();
        // 恢复后走一步应与原引擎走一步保持同快照（重放一致的最低保证）。
        expect(target.snapshot()).toEqual(source.snapshot());
      });
    });
  }
});

/* ───────────────── November 专项：Set 内容、固定排序、不共享引用 ───────────────── */

describe('W-227 · November 快照 Set 数组化专项', () => {
  it('eventsFired / anim.hitTargets / projectile.hitTargets 都写成排序去重数组', () => {
    const engine = novemberEngine();
    const player = engine.state.entities.get('player')!;
    // 乱序插入 + 重复 add，验证输出固定排序且去重。
    player.anim.eventsFired.add('evt-b');
    player.anim.eventsFired.add('evt-a');
    player.anim.eventsFired.add('evt-a');
    player.anim.hitTargets.add('enemy-2');
    player.anim.hitTargets.add('enemy-1');
    player.projectile = {
      ownerId: 'player',
      hitbox: { id: 'p', shape: 'circle', offset: { x: 0, y: 0 }, size: { x: 8, y: 8 }, damage: 1, knockback: { x: 0, y: 0 }, hitstun: 0, hitpause: 0, properties: [] },
      velocity: { x: 0, y: 0 },
      gravity: { x: 0, y: 0 },
      lifetime: 10,
      hitTargets: new Set(['z', 'a', 'z']),
      despawnOnHit: true,
    };

    const snapshot = engine.createSnapshot();
    const json = jsonRoundTrip(snapshot);

    expect(json.entities.find(e => e.id === 'player')!.anim.eventsFired).toEqual(['evt-a', 'evt-b']);
    expect(json.entities.find(e => e.id === 'player')!.anim.hitTargets).toEqual(['enemy-1', 'enemy-2']);
    expect(json.entities.find(e => e.id === 'player')!.projectile!.hitTargets).toEqual(['a', 'z']);

    const restored = novemberEngine();
    restored.restoreSnapshot(json);
    const restoredPlayer = restored.state.entities.get('player')!;
    expect([...restoredPlayer.anim.eventsFired]).toEqual(['evt-a', 'evt-b']);
    expect([...restoredPlayer.anim.hitTargets]).toEqual(['enemy-1', 'enemy-2']);
    expect([...restoredPlayer.projectile!.hitTargets]).toEqual(['a', 'z']);
  });

  it('快照数组不外漏内部可变引用：改快照不影响引擎 state，改 state 不影响快照', () => {
    const engine = novemberEngine();
    const player = engine.state.entities.get('player')!;
    player.anim.eventsFired.add('evt-a');

    const snapshot = engine.createSnapshot();
    const json = jsonRoundTrip(snapshot);
    json.entities.find(e => e.id === 'player')!.anim.eventsFired.push('tampered');
    expect(player.anim.eventsFired.has('tampered')).toBe(false);

    player.anim.eventsFired.add('evt-b');
    expect(snapshot.entities.find(e => e.id === 'player')!.anim.eventsFired).toEqual(['evt-a']);
  });

  it('回归守卫：旧形（Set 被 JSON 塌成 {}）必然被 validateSnapshot 拒绝', () => {
    // W-227 修复前的现场：JSON.stringify(new Set(['a'])) === '{}'。
    // 这里把修复后的快照改回「旧形」再走同一个 JSON 路径，证明矩阵不是空转绿：
    // 校验的是 checksum（覆盖 entities），旧形一进 validate 即报 snapshot-checksum-mismatch。
    const engine = novemberEngine();
    const snapshot = engine.createSnapshot();
    const json = jsonRoundTrip(snapshot);
    const playerEntity = json.entities.find(e => e.id === 'player')!;
    (playerEntity.anim as unknown as { eventsFired: unknown }).eventsFired = {};

    let caught: unknown;
    try { engine.validateSnapshot(json); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { code?: string }).code).toBe('snapshot-checksum-mismatch');
  });
});
