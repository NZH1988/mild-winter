/**
 * `@mildwinter/sleet-match3` 包入口（W-294/W-295/W-296）。
 *
 * 规则内核（`src/kernel/`）：纯函数、纯 JSON 状态、受管 RNG；
 * ENSO `turn-based` Provider（`src/provider/`）；
 * `06` 纯协议回放辅助（`src/replay/`）与 65 关内容包（`src/content/`）。
 */
export {
  DEFAULT_CELL_REFILL_GUARDS,
  DEFAULT_INITIAL_BOARD_ATTEMPTS,
  DEFAULT_MAX_SHUFFLE_ATTEMPTS,
  DEFAULT_SCORING,
  EMPTY,
  MAX_SEED,
  randomForState,
  resolveConfig,
  type ResolvedMatch3Config,
} from './kernel/config.js';
export {
  boardHasNoMatchAndSwap,
  cloneBoard,
  findMatches,
  findValidSwaps,
  hasAnyMatch,
  isAdjacent,
  matchScore,
  swapBoard,
  swapCreatesMatch,
  swapGain,
  type Match3Match,
  type Match3Run,
} from './kernel/board.js';
export { collapse, resolveBoard, type ResolveOutcome } from './kernel/resolve.js';
export { shuffleBoardBounded, type ShuffleOutcome } from './kernel/shuffle.js';
export {
  applyAction,
  assertStateJsonRoundtrip,
  classifySwap,
  computeHint,
  configFromState,
  createInitialState,
  enumerateSwaps,
  isSteadyState,
  KERNEL_REJECT_REASONS,
  legalSwapCount,
  settleState,
  toSwapAction,
} from './kernel/state.js';
export type {
  Match3ApplyResult,
  Match3Config,
  Match3Difficulty,
  Match3EndReason,
  Match3KernelRejectReason,
  Match3Obstacle,
  Match3ObstacleType,
  Match3Scoring,
  Match3State,
  Match3SwapAction,
  Match3SwapClassification,
  Match3SwapPair,
} from './kernel/types.js';
export {
  MATCH3_PROVIDER_ID,
  createMatch3Provider,
  type Match3ProviderOptions,
  type Match3ProviderTestHooks,
} from './provider/match3-provider.js';
export {
  MATCH3_PRNG_ALGORITHM_VERSION,
  assertMatch3ReplayFile,
  createMatch3ReplayClock,
  createMatch3ReplayMeta,
  recordMatch3Replay,
  replayMatch3,
  stableStringifyReplayFile,
  unwrapMatch3Replay,
  validateMatch3Replay,
  wrapMatch3Replay,
  type Match3ChecksumFn,
  type Match3RecordOptions,
  type Match3RecordResult,
  type Match3ReplayActionRecord,
  type Match3ReplayChecks,
  type Match3ReplayFile,
  type Match3ReplayVerification,
} from './replay/match3-replay.js';
export {
  DEFAULT_BASE_SEED,
  DIFFICULTY_ORDER,
  DIFFICULTY_SPEC,
  LEVEL_COUNTS,
  LEVEL_TOTAL,
  TARGET_SCORE_RATIO,
  generateAllLevels,
  generateLevel,
  getLevel,
  isSolvable,
  simulateGreedy,
  type Match3DifficultySpec,
  type Match3GreedyResult,
  type Match3LevelConfig,
} from './content/levels.js';
