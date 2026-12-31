/**
 * match3 内核配置解析与默认值（W-294）
 *
 * 默认值取自旧仓 `D:/Work/AIGames/games/match3/src/engine/engine.ts`（只读参考）：
 * `matchScore` 的 60/60/210 倍率、覆盖物命中 +40、`DEFAULT_MAX_SHUFFLES=2`、
 * `shuffleBoard` 的 60 次试洗上限、`filledBoard` 的每格 60 次重试、`createInitialState` 的 40 次重建。
 * 这些参数在此集中为默认 JSON，判定函数体不硬编码。
 */
import { createRandom } from '@mildwinter/shared/prng';
import type { Match3Config, Match3Difficulty, Match3Obstacle, Match3Scoring, Match3State } from './types.js';

export const DEFAULT_SCORING: Match3Scoring = Object.freeze({
  basePerGem: 60,
  fourBonus: 60,
  fivePlusBonus: 210,
  obstacleHitScore: 40,
  cascadeStepMultiplier: 0.5,
  obstacleDamage: 1,
});

export const DEFAULT_MAX_SHUFFLE_ATTEMPTS = 60;
export const DEFAULT_INITIAL_BOARD_ATTEMPTS = 40;
export const DEFAULT_CELL_REFILL_GUARDS = 60;

/** RNG 折叠所用 seed 合法域上限（`Number.MAX_SAFE_INTEGER`）。 */
export const MAX_SEED = Number.MAX_SAFE_INTEGER;
/** 宝石中空值编码：只在结算内部出现，稳态 board 不含 0。 */
export const EMPTY = 0;

const DIFFICULTIES: readonly Match3Difficulty[] = ['easy', 'medium', 'hard', 'expert'];
const OBSTACLE_TYPES = ['ice', 'stone', 'chain', 'jelly'] as const;

export interface ResolvedMatch3Config {
  readonly width: number;
  readonly height: number;
  readonly gemTypes: number;
  readonly targetScore: number;
  readonly maxMoves: number;
  readonly maxShuffles: number;
  readonly maxShuffleAttempts: number;
  readonly levelId: number;
  readonly difficulty: Match3Difficulty;
  readonly seed: number;
  readonly obstacles: Match3Obstacle[];
  readonly scoring: Match3Scoring;
  readonly initialBoardAttempts: number;
  readonly cellRefillGuards: number;
}

function requireInteger(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`match3 config: ${name} 必须是 [${min}, ${max}] 内的整数，收到 ${String(value)}`);
  }
  return value;
}

function requireFiniteNumber(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`match3 config: ${name} 必须是 [${min}, ${max}] 内的有限数，收到 ${String(value)}`);
  }
  return value;
}

/** 解析配置：非法输入抛 `RangeError`/`TypeError`（不静默折转；与旧仓默认参数不同处见 MIGRATION）。 */
export function resolveConfig(config: Match3Config): ResolvedMatch3Config {
  if (config === null || typeof config !== 'object') {
    throw new TypeError('match3 config: 配置必须是对象');
  }
  const width = requireInteger(config.width, 'width', 1, 32);
  const height = requireInteger(config.height, 'height', 1, 32);
  // 旧仓把 gemTypes 静默夹到 [3,8]；新内核改为显式校验（差异见 MIGRATION.md）。
  const gemTypes = requireInteger(config.gemTypes, 'gemTypes', 3, 8);
  const targetScore = requireFiniteNumber(config.targetScore, 'targetScore', 0, Number.MAX_SAFE_INTEGER);
  const maxMoves = requireInteger(config.maxMoves, 'maxMoves', 0, Number.MAX_SAFE_INTEGER);
  const maxShuffles = requireInteger(config.maxShuffles, 'maxShuffles', 0, Number.MAX_SAFE_INTEGER);
  const maxShuffleAttempts = requireInteger(
    config.maxShuffleAttempts ?? DEFAULT_MAX_SHUFFLE_ATTEMPTS,
    'maxShuffleAttempts',
    1,
    10_000,
  );
  const levelId = requireInteger(config.levelId, 'levelId', 0, Number.MAX_SAFE_INTEGER);
  if (!DIFFICULTIES.includes(config.difficulty)) {
    throw new RangeError(`match3 config: difficulty 必须是 ${DIFFICULTIES.join('|')} 之一，收到 ${String(config.difficulty)}`);
  }
  const seed = requireInteger(config.seed, 'seed', 0, MAX_SEED);
  const initialBoardAttempts = requireInteger(
    config.initialBoardAttempts ?? DEFAULT_INITIAL_BOARD_ATTEMPTS,
    'initialBoardAttempts',
    1,
    10_000,
  );
  const cellRefillGuards = requireInteger(
    config.cellRefillGuards ?? DEFAULT_CELL_REFILL_GUARDS,
    'cellRefillGuards',
    1,
    10_000,
  );

  const scoringInput = config.scoring ?? {};
  if (typeof scoringInput !== 'object' || scoringInput === null) {
    throw new TypeError('match3 config: scoring 必须是对象');
  }
  const scoring: Match3Scoring = {
    basePerGem: requireFiniteNumber(scoringInput.basePerGem ?? DEFAULT_SCORING.basePerGem, 'scoring.basePerGem', 0, 1_000_000),
    fourBonus: requireFiniteNumber(scoringInput.fourBonus ?? DEFAULT_SCORING.fourBonus, 'scoring.fourBonus', 0, 1_000_000),
    fivePlusBonus: requireFiniteNumber(scoringInput.fivePlusBonus ?? DEFAULT_SCORING.fivePlusBonus, 'scoring.fivePlusBonus', 0, 1_000_000),
    obstacleHitScore: requireFiniteNumber(
      scoringInput.obstacleHitScore ?? DEFAULT_SCORING.obstacleHitScore,
      'scoring.obstacleHitScore',
      0,
      1_000_000,
    ),
    cascadeStepMultiplier: requireFiniteNumber(
      scoringInput.cascadeStepMultiplier ?? DEFAULT_SCORING.cascadeStepMultiplier,
      'scoring.cascadeStepMultiplier',
      0,
      100,
    ),
    obstacleDamage: requireInteger(scoringInput.obstacleDamage ?? DEFAULT_SCORING.obstacleDamage, 'scoring.obstacleDamage', 1, 1000),
  };

  const obstacles = (config.obstacles ?? []).map((obstacle) => {
    if (obstacle === null || typeof obstacle !== 'object') {
      throw new TypeError('match3 config: obstacles 项必须是对象');
    }
    const x = requireInteger(obstacle.x, 'obstacles[].x', 0, width - 1);
    const y = requireInteger(obstacle.y, 'obstacles[].y', 0, height - 1);
    const hp = requireInteger(obstacle.hp, 'obstacles[].hp', 1, 1_000_000);
    if (!OBSTACLE_TYPES.includes(obstacle.type)) {
      throw new RangeError(`match3 config: obstacles[].type 必须是 ${OBSTACLE_TYPES.join('|')} 之一`);
    }
    return { x, y, type: obstacle.type, hp };
  });
  const seen = new Set<string>();
  for (const obstacle of obstacles) {
    const key = `${obstacle.x},${obstacle.y}`;
    if (seen.has(key)) {
      throw new RangeError(`match3 config: obstacles 存在重复坐标 (${obstacle.x},${obstacle.y})`);
    }
    seen.add(key);
  }
  // 固定行主序（旧仓按配置顺序；新内核统一归一为 (y,x) 升序，差异见 MIGRATION）。
  obstacles.sort((a, b) => (a.y - b.y) || (a.x - b.x));

  return {
    width,
    height,
    gemTypes,
    targetScore,
    maxMoves,
    maxShuffles,
    maxShuffleAttempts,
    levelId,
    difficulty: config.difficulty,
    seed,
    obstacles,
    scoring,
    initialBoardAttempts,
    cellRefillGuards,
  };
}

/** 只读构造 RNG：`seed >>> 0` 折叠为 uint32；原始 seed 只留在 state。 */
export function randomForState(state: Match3State): ReturnType<typeof createRandom> {
  const random = createRandom(0);
  random.setState({ state: state.rngState });
  return random;
}
