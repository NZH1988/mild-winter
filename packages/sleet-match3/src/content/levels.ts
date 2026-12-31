/**
 * W-296 · K-23 Sleet 首成员 match3：65 关内容包（纯 JSON 可注入、确定性、RNG 隔离）。
 *
 * 迁移来源：`D:/Work/AIGames/games/match3/src/engine/generator.ts`（只读参考，未改旧仓）。
 * 保留机制：65 关 = 20/20/15/10 四档，目标分 = 贪心基准 × 0.8（按 50 取整，下限 1000）。
 * 说明：目标分由 `simulateGreedy` 基准派生，而 `isSolvable` 也走同一贪心；因此 65/65 全量
 * 实跑属于「目标分与可解性机制同源」的一致性/可解性验证，不等同于独立算法的可解性证明
 * （W-296 独立审计已用另写贪心路径复算目标分与达标 65/65）。
 * 行为差异（如实记录，详见报告）：
 *  - 旧仓 `hashSeed(string)` + 手写 mulberry32 → 新栈 `@mildwinter/shared/prng`
 *    `createRandom(uint32)`，关卡种子由数值 baseSeed/id 确定性派生，故同 baseSeed 同关卡
 *    逐字节可复现，但与旧仓逐关布局/金值不同（与 W-294 MIGRATION 一致）；
 *  - 旧仓 `obstacles` 用 `{pos:{x,y}}` → 新内核为扁平 `{x,y,type,hp}`；
 *  - 旧仓 `timeLimit` / `parMoves` / `parScore` 等 UI/计时字段不进本内核配置
 *    （首版只做 swap，时限制不实现）。
 *
 * RNG 隔离铁律：生成器预演与 `simulateGreedy`/`isSolvable` 只用**临时新建**的
 * `createRandom`（由关卡种子确定性派生）与**不可变内核纯函数** `createInitialState` /
 * `computeHint` / `applyAction`；不接收、不修改任何对局 Provider/内核实例的 `rngState`，
 * 不留影响后续 `act` 的闭包游标。
 */
import { createRandom } from '@mildwinter/shared/prng';
import { applyAction, computeHint, createInitialState } from '../kernel/state.js';
import type { Match3Config, Match3Difficulty, Match3Obstacle, Match3ObstacleType } from '../kernel/types.js';

export const DIFFICULTY_ORDER: readonly Match3Difficulty[] = ['easy', 'medium', 'hard', 'expert'];
export const LEVEL_COUNTS: Readonly<Record<Match3Difficulty, number>> = Object.freeze({
  easy: 20, medium: 20, hard: 15, expert: 10,
});
export const LEVEL_TOTAL = 65;
export const DEFAULT_BASE_SEED = 20261231;
/** 目标分 = 贪心基准 × 0.8（旧仓 DIFFICULTY_SPEC.targetRatio 保留）。 */
export const TARGET_SCORE_RATIO = 0.8;

export interface Match3DifficultySpec {
  readonly width: number;
  readonly height: number;
  readonly gemTypes: number;
  readonly baseMoves: number;
  readonly obstacleChance: number;
  readonly maxObstacleHp: number;
  readonly targetRatio: number;
}

/** 数值化迁移自旧仓 DIFFICULTY_SPEC；timeLimit 仅作历史记录不进本内核。 */
export const DIFFICULTY_SPEC: Readonly<Record<Match3Difficulty, Match3DifficultySpec>> = Object.freeze({
  easy:   { width: 7, height: 7, gemTypes: 5, baseMoves: 30, obstacleChance: 0,    maxObstacleHp: 1, targetRatio: 0.8 },
  medium: { width: 8, height: 8, gemTypes: 6, baseMoves: 25, obstacleChance: 0.08, maxObstacleHp: 2, targetRatio: 0.8 },
  hard:   { width: 8, height: 8, gemTypes: 7, baseMoves: 20, obstacleChance: 0.12, maxObstacleHp: 2, targetRatio: 0.8 },
  expert: { width: 9, height: 9, gemTypes: 8, baseMoves: 18, obstacleChance: 0.15, maxObstacleHp: 3, targetRatio: 0.8 },
});

const OBSTACLE_TYPES: readonly Match3ObstacleType[] = ['ice', 'chain', 'jelly', 'stone'] as const;

/** 纯 JSON 关卡配置，直接可注入内核/Provider（无任何函数/类/闭包字段）。 */
export type Match3LevelConfig = Match3Config;

export interface Match3GreedyResult {
  readonly score: number;
  readonly moves: number;
  readonly terminal: boolean;
}

/** 一次性确定性派生 uint32 种子（无共享游标，构造即用即弃）。 */
function deriveSeed(baseSeed: number, salt: number): number {
  const r = createRandom((baseSeed >>> 0) ^ (salt >>> 0));
  return r.getState().state;
}

/**
 * 贪心基准模拟：用**临时独立** `createRandom` 与内核纯函数从非限分副本跑最优交换，
 * 不触碰任何对局 Provider/RNG 实例；返回基准分与实际用步。
 */
export function simulateGreedy(level: Match3LevelConfig): Match3GreedyResult {
  const probe: Match3Config = { ...level, targetScore: Number.MAX_SAFE_INTEGER };
  let state = createInitialState(probe);
  const budget = level.maxMoves > 0 ? level.maxMoves : 40;
  let guard = 0;
  while (state.phase === 'playing' && state.moves < budget && guard < budget * 4) {
    guard += 1;
    const best = computeHint(state);
    if (best === null) break;
    const result = applyAction(state, best);
    if (!result.ok || result.state.moves === state.moves) break;
    state = result.state;
  }
  return { score: state.score, moves: state.moves, terminal: state.phase !== 'playing' };
}

/** 可解性实跑：贪心基准分 > 0 且 ≥ 目标分，语义与旧仓 `isSolvable` 一致，不恒真。 */
export function isSolvable(level: Match3LevelConfig): boolean {
  const { score } = simulateGreedy(level);
  return score > 0 && score >= level.targetScore;
}

/** 按确定性派生种子生成覆盖物（避四角，纯 JSON 扁平形状）。 */
function makeObstacles(
  width: number, height: number, spec: Match3DifficultySpec, seed: number,
): Match3Obstacle[] {
  const rand = createRandom(seed >>> 0);
  const cells = width * height;
  const wanted = Math.floor(cells * spec.obstacleChance);
  const obstacles: Match3Obstacle[] = [];
  const used = new Set<string>();
  let guard = 0;
  while (obstacles.length < wanted && guard < cells * 4) {
    guard += 1;
    const x = rand.nextInt(0, width - 1);
    const y = rand.nextInt(0, height - 1);
    const isCorner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
    if (isCorner) continue;
    const key = `${x},${y}`;
    if (used.has(key)) continue;
    used.add(key);
    obstacles.push({
      x, y,
      type: OBSTACLE_TYPES[rand.nextInt(0, OBSTACLE_TYPES.length - 1)]!,
      hp: 1 + rand.nextInt(0, spec.maxObstacleHp - 1),
    });
  }
  return obstacles;
}

/** 单关生成（同 id + 同 difficulty + 同 baseSeed → 逐字节同一配置）。 */
export function generateLevel(
  id: number, difficulty: Match3Difficulty, baseSeed: number = DEFAULT_BASE_SEED,
): Match3LevelConfig {
  if (!Number.isSafeInteger(id) || id < 1 || id > LEVEL_TOTAL) {
    throw new RangeError(`generateLevel：id 应为 1..${LEVEL_TOTAL} 整数，收到 ${String(id)}`);
  }
  if (!DIFFICULTY_ORDER.includes(difficulty)) {
    throw new RangeError(`generateLevel：未知难度 ${String(difficulty)}`);
  }
  if (!Number.isSafeInteger(baseSeed)) {
    throw new RangeError(`generateLevel：baseSeed 应为安全整数，收到 ${String(baseSeed)}`);
  }
  const spec = DIFFICULTY_SPEC[difficulty];
  const boardSeed = deriveSeed(baseSeed, id * 2 + 1);
  const obstacleSeed = deriveSeed(baseSeed, id * 2 + 2);
  const draft: Match3Config = {
    width: spec.width,
    height: spec.height,
    gemTypes: spec.gemTypes,
    targetScore: Number.MAX_SAFE_INTEGER,
    maxMoves: spec.baseMoves,
    maxShuffles: 2,
    levelId: id,
    difficulty,
    seed: boardSeed,
    obstacles: makeObstacles(spec.width, spec.height, spec, obstacleSeed),
  };
  const { score: baseline } = simulateGreedy(draft);
  const targetScore = Math.max(1000, Math.round((baseline * TARGET_SCORE_RATIO) / 50) * 50);
  return { ...draft, targetScore };
}

/** 65 关固定清单（id 1..65 唯一，顺序 easy20→medium20→hard15→expert10）。 */
export function generateAllLevels(baseSeed: number = DEFAULT_BASE_SEED): readonly Match3LevelConfig[] {
  const levels: Match3LevelConfig[] = [];
  let id = 1;
  for (const difficulty of DIFFICULTY_ORDER) {
    for (let i = 0; i < LEVEL_COUNTS[difficulty]; i += 1) {
      levels.push(generateLevel(id++, difficulty, baseSeed));
    }
  }
  return levels;
}

/** 按关卡 id 确定性取关（只读、可重复，无缓存/无游标）。 */
export function getLevel(id: number, baseSeed: number = DEFAULT_BASE_SEED): Match3LevelConfig {
  const difficulty = DIFFICULTY_ORDER.find((d) => id <= cumulativeCount(d)) ?? 'expert';
  return generateLevel(id, difficulty, baseSeed);
}

function cumulativeCount(target: Match3Difficulty): number {
  let sum = 0;
  for (const d of DIFFICULTY_ORDER) {
    sum += LEVEL_COUNTS[d];
    if (d === target) return sum;
  }
  return sum;
}
