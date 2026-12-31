/**
 * Frost Dash — 游戏事实层（L3 应用规则 + December GameEngine 能力）
 *
 * 题材：等距冰原竞技场里收集 3 枚霜火信标，步数耗尽前集齐即胜，否则负。
 * 真值由 FrostGame 持有（引擎 GameEngine 负责世界与渲染所需状态）；
 * 表现层（render.ts / HUD）只读 view() 与 engine.state，绝不回写真值。
 */
import {
  GameEngine,
  emptyInput,
  roundGameUnit,
  type IsoLevelConfig,
  type IsoTile,
} from '@mildwinter/december';

/** 一个 ENSO 决策点 = 一个引擎固定步；该固定步的秒数由游戏层明示，不从引擎常量 import。 */
export const STEP_SECONDS = 1 / 60;
/** 步数上限（ENSO 逻辑帧上限）：耗尽仍未集齐即负。 */
export const STEP_LIMIT = 400;
export const TILE_SIZE = 64;
export const ARENA_TILES = 12;
/** 玩家与信标中心距离 ≤ 该半径（世界单位）即视为拾取。 */
export const PICKUP_RADIUS = 40;
/** 信标固定格位（本局内不变 → 公开规则；同时投影进快照供 AI 决策）。 */
export const BEACON_TILES: readonly (readonly [number, number])[] = [
  [5, 3],
  [3, 5],
  [5, 5],
];

export const ACTION_KINDS = ['right', 'left', 'up', 'down', 'wait'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

const DIRECTIONS: Readonly<Record<ActionKind, { readonly x: number; readonly y: number }>> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  wait: { x: 0, y: 0 },
};

export type Phase = 'playing' | 'won' | 'lost';

export type BeaconView = {
  readonly id: number;
  readonly x: number;
  readonly y: number;
};

/** 投影后的完整可序列化游戏事实（快照 state 的形状）。字段名带单位/语义，无表现数据。 */
export type FrostView = {
  readonly playerX: number;
  readonly playerY: number;
  readonly beacons: readonly BeaconView[];
  readonly collectedCount: number;
  readonly totalBeacons: number;
  readonly stepsLeft: number;
  readonly stepSeconds: number;
  readonly arenaTiles: number;
};

function buildLevel(seed: number): IsoLevelConfig {
  const tiles: IsoTile[] = [];
  for (let y = 0; y < ARENA_TILES; y += 1) {
    for (let x = 0; x < ARENA_TILES; x += 1) {
      const border = x === 0 || y === 0 || x === ARENA_TILES - 1 || y === ARENA_TILES - 1;
      tiles.push({ type: border ? 'wall' : 'floor', height: border ? 1 : 0 });
    }
  }
  return {
    id: 71,
    name: 'frost-arena',
    seed,
    width: ARENA_TILES,
    height: ARENA_TILES,
    tileSize: TILE_SIZE,
    tiles,
    spawnPoints: [
      {
        id: 'frost-player',
        pos: { x: 3 * TILE_SIZE, y: 3 * TILE_SIZE, z: 0 },
        type: 'player',
      },
    ],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

function playerEntity(engine: GameEngine) {
  const found = engine.state.entities.find((e) => e.id === engine.state.playerId);
  if (!found) throw new Error('frost-dash: 玩家实体缺失');
  return found;
}

/** 一局的全部真值与规则。可通过 reset(seed) 完全复现。 */
export class FrostGame {
  engine!: GameEngine;
  seed: number;
  frame = 0;
  phase: Phase = 'playing';
  reason: string | undefined;
  readonly collected = new Set<number>();
  beaconIds: number[] = [];

  constructor(seed: number) {
    this.seed = seed;
    this.reset(seed);
  }

  reset(seed: number): void {
    this.seed = seed;
    // gravity:0 = 本游戏"平地竞技场"规则：不启用垂直积分，避免玩家穿过地板。
    this.engine = new GameEngine(buildLevel(seed), seed, {
      fixedDt: STEP_SECONDS,
      gravity: 0,
    });
    this.frame = 0;
    this.phase = 'playing';
    this.reason = undefined;
    this.collected.clear();
    this.beaconIds = [];
    for (const [tx, ty] of BEACON_TILES) {
      const beacon = this.engine.spawnLoot({
        pos: { x: tx * TILE_SIZE, y: ty * TILE_SIZE, z: 0 },
        kind: 'gold',
        rarity: 'common',
        quantity: 1,
        itemId: null,
        flag: null,
        pickupRadius: PICKUP_RADIUS,
        phase: 0,
      });
      this.beaconIds.push(beacon.id);
    }
  }

  get stepsLeft(): number {
    return Math.max(0, STEP_LIMIT - this.frame);
  }

  /** 推进一个固定步（回合制决策点）；act() 受理后由宿主调用。 */
  step(kind: ActionKind): void {
    if (this.phase !== 'playing') return;
    const input = emptyInput(this.frame * STEP_SECONDS);
    input.move = { ...DIRECTIONS[kind] };
    this.engine.step(input);
    this.frame += 1;

    const player = playerEntity(this.engine);
    for (const id of this.beaconIds) {
      if (this.collected.has(id)) continue;
      const beacon = this.engine.state.entities.find((e) => e.id === id);
      if (!beacon) {
        // 引擎侧已自行结算拾取：同样计入收集。
        this.collected.add(id);
        continue;
      }
      const dx = beacon.pos.x - player.pos.x;
      const dy = beacon.pos.y - player.pos.y;
      if (dx * dx + dy * dy <= PICKUP_RADIUS * PICKUP_RADIUS) {
        this.collected.add(id);
        this.engine.despawnEntity(id);
      }
    }

    if (this.collected.size >= this.beaconIds.length) {
      this.phase = 'won';
      this.reason = undefined;
    } else if (this.frame >= STEP_LIMIT) {
      this.phase = 'lost';
      this.reason = 'steps-exhausted';
    }
  }

  /** 完整、可 JSON 序列化、零表现数据的观测面。集合出口按 id 排序。 */
  view(): FrostView {
    const player = playerEntity(this.engine);
    const beacons: BeaconView[] = [];
    for (const id of this.beaconIds) {
      if (this.collected.has(id)) continue;
      const beacon = this.engine.state.entities.find((e) => e.id === id);
      if (!beacon) continue;
      beacons.push({ id, x: roundGameUnit(beacon.pos.x), y: roundGameUnit(beacon.pos.y) });
    }
    beacons.sort((a, b) => a.id - b.id);
    return {
      playerX: roundGameUnit(player.pos.x),
      playerY: roundGameUnit(player.pos.y),
      beacons,
      collectedCount: this.collected.size,
      totalBeacons: this.beaconIds.length,
      stepsLeft: this.stepsLeft,
      stepSeconds: STEP_SECONDS,
      arenaTiles: ARENA_TILES,
    };
  }
}
