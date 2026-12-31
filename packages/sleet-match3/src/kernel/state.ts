/**
 * match3 内核状态机（W-294）：初始盘面、swap 分类/执行、终局顺序、死局洗牌、提示。
 *
 * 迁移来源：旧仓 `engine.ts` 的 `createInitialState`/`attemptSwap`/`settle`/`bestSwap`（只读参考）。
 *
 * 硬口径（工单 §二 + K-37 裁定 `d929729`）：
 *  - 一次受理的 swap 原子结算到稳态（级联/下落/补全在内部完成，无中间态外泄）；
 *  - 终局顺序：**先 won（score >= targetScore）→ 再 moves-exhausted → 仅仍 playing 才死局洗牌**；
 *    最后一步压线赢有效（同一步达标且步尽 → won）；
 *  - 死局洗牌有界：`maxShuffles` 有限；每次最多试 `maxShuffleAttempts`（默认 60）次；
 *    额度用尽或试洗用尽 → 写死 `lost/deadlock`，不二义、不无限循环；
 *  - RNG 只在新宝石填充（refill，含初始生成）与死局洗牌消耗；判定/枚举/提示零消耗；
 *  - 纯函数：只读入参，返回新 state；拒绝分支原状态原样返回（逐字节不变）。
 */
import { createRandom, type ManagedRandom } from '@mildwinter/shared/prng';
import {
  EMPTY,
  MAX_SEED,
  randomForState,
  resolveConfig,
  type ResolvedMatch3Config,
} from './config.js';
import {
  cloneBoard,
  findMatches,
  findValidSwaps,
  hasAnyMatch,
  isAdjacent,
  swapBoard,
  swapGain,
} from './board.js';
import { collapse, resolveBoard } from './resolve.js';
import { shuffleBoardBounded } from './shuffle.js';
import type {
  Match3ApplyResult,
  Match3Config,
  Match3KernelRejectReason,
  Match3Obstacle,
  Match3State,
  Match3SwapAction,
  Match3SwapClassification,
  Match3SwapPair,
} from './types.js';

interface FilledBoard {
  readonly board: number[][];
}

/** 初始填充：逐格取类型，拒绝立即形成横向/纵向三连（旧仓 `filledBoard` 同形）。 */
function fillBoard(config: ResolvedMatch3Config, random: ManagedRandom): FilledBoard {
  const board: number[][] = [];
  for (let y = 0; y < config.height; y += 1) {
    const row: number[] = [];
    for (let x = 0; x < config.width; x += 1) {
      let type = 1;
      for (let guard = 0; guard < config.cellRefillGuards; guard += 1) {
        type = random.nextInt(1, config.gemTypes);
        const horizontalRun = x >= 2 && row[x - 1] === type && row[x - 2] === type;
        const verticalRun =
          y >= 2 && board[y - 1]![x] === type && board[y - 2]![x] === type;
        if (!horizontalRun && !verticalRun) break;
      }
      row.push(type);
    }
    board.push(row);
  }
  return { board };
}

/** 仅在初始重建用尽的兜底：静默清掉既有匹配（不计分、不动覆盖物），保证稳态。 */
function stabilizeSilently(
  board: readonly (readonly number[])[],
  gemTypes: number,
  random: ManagedRandom,
): number[][] {
  let current = cloneBoard(board);
  for (;;) {
    const matches = findMatches(current);
    if (matches.length === 0) return current;
    const cells = new Map<string, { x: number; y: number }>();
    for (const match of matches) for (const cell of match.cells) cells.set(`${cell.x},${cell.y}`, cell);
    for (const cell of cells.values()) current[cell.y]![cell.x] = EMPTY;
    current = collapse(current, gemTypes, random);
  }
}

function copyObstacles(obstacles: readonly Match3Obstacle[]): Match3Obstacle[] {
  return obstacles.map((obstacle) => ({ ...obstacle }));
}

function makeState(
  config: ResolvedMatch3Config,
  board: number[][],
  obstacles: readonly Match3Obstacle[],
  random: ManagedRandom,
  progress: { readonly score: number; readonly moves: number; readonly shufflesUsed: number },
  phase: Match3State['phase'],
  reason?: Match3State['reason'],
): Match3State {
  const base: Match3State = {
    board,
    obstacles: copyObstacles(obstacles),
    score: progress.score,
    moves: progress.moves,
    maxMoves: config.maxMoves,
    targetScore: config.targetScore,
    levelId: config.levelId,
    difficulty: config.difficulty,
    width: config.width,
    height: config.height,
    gemTypes: config.gemTypes,
    shufflesUsed: progress.shufflesUsed,
    maxShuffles: config.maxShuffles,
    maxShuffleAttempts: config.maxShuffleAttempts,
    cellRefillGuards: config.cellRefillGuards,
    scoring: { ...config.scoring },
    seed: config.seed,
    rngState: random.getState().state,
    phase,
  };
  return reason === undefined ? base : { ...base, reason };
}

/**
 * 死局处理：有洗牌额度则洗（有界），否则/洗不出 → 写死 `lost/deadlock`。
 * 只在 `playing` 且无合法交换时调用；调用方负责保证这一点。
 */
function settleDeadlock(
  state: Match3State,
  config: ResolvedMatch3Config,
  random: ManagedRandom,
): Match3State {
  if (state.shufflesUsed >= state.maxShuffles) {
    return makeState(config, state.board, state.obstacles, random, state, 'lost', 'deadlock');
  }
  const shufflesUsed = state.shufflesUsed + 1;
  const shuffled = shuffleBoardBounded(state.board, state.maxShuffleAttempts, random);
  const progress = { score: state.score, moves: state.moves, shufflesUsed };
  if (shuffled.ok) {
    return makeState(config, shuffled.board, state.obstacles, shuffled.rng, progress, 'playing');
  }
  return makeState(config, shuffled.board, state.obstacles, shuffled.rng, progress, 'lost', 'deadlock');
}

function settle(state: Match3State, config: ResolvedMatch3Config, random: ManagedRandom): Match3State {
  if (state.score >= state.targetScore) {
    return makeState(config, state.board, state.obstacles, random, state, 'won', 'target-score');
  }
  if (state.maxMoves > 0 && state.moves >= state.maxMoves) {
    return makeState(config, state.board, state.obstacles, random, state, 'lost', 'moves-exhausted');
  }
  if (findValidSwaps(state.board).length === 0) {
    return settleDeadlock(state, config, random);
  }
  return state;
}

/**
 * 构造初始状态（纯确定性：同 seed 同结果）。
 *
 * 生成策略（旧仓 `createInitialState` 同形）：最多 `initialBoardAttempts` 次重建，接受条件
 * 「无匹配且至少一个合法交换」；重建用尽仍不满足时，先静默清匹配保证稳态，再按死局规则处理。
 */
export function createInitialState(input: Match3Config): Match3State {
  const config = resolveConfig(input);
  const random = createRandom(config.seed >>> 0);
  let board: number[][] = [];
  let accepted = false;
  let last: number[][] = [];
  for (let attempt = 0; attempt < config.initialBoardAttempts; attempt += 1) {
    const filled = fillBoard(config, random);
    last = filled.board;
    if (!hasAnyMatch(filled.board) && findValidSwaps(filled.board).length > 0) {
      board = filled.board;
      accepted = true;
      break;
    }
  }
  if (!accepted) {
    board = stabilizeSilently(last.length === 0 ? fillBoard(config, random).board : last, config.gemTypes, random);
  }
  const initial = makeState(config, board, config.obstacles, random, { score: 0, moves: 0, shufflesUsed: 0 }, 'playing');
  if (findValidSwaps(initial.board).length === 0) {
    return settleDeadlock(initial, config, random);
  }
  return initial;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readCoordinate(params: Record<string, unknown>, key: string): number | null {
  const value = params[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * swap 分类（`actions()` 枚举与 `applyAction` 共用同一判定源）。
 *
 * 全序（`01` §七）：`unknown-kind` → `invalid-params` → `not-playing` → `not-available`。
 * 反向同一交换（`to → from`）与 canonical 方向等价，均接受；无效交换（相邻但不成连）→ `not-available`。
 */
export function classifySwap(state: Match3State, action: unknown): Match3SwapClassification {
  if (!isPlainRecord(action) || action['kind'] !== 'swap') {
    return { accepted: false, rejected: 'unknown-kind' };
  }
  const params = action['params'];
  if (!isPlainRecord(params)) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  const fromX = readCoordinate(params, 'fromX');
  const fromY = readCoordinate(params, 'fromY');
  const toX = readCoordinate(params, 'toX');
  const toY = readCoordinate(params, 'toY');
  if (fromX === null || fromY === null || toX === null || toY === null) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (fromX < 0 || fromX >= state.width || fromY < 0 || fromY >= state.height) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (toX < 0 || toX >= state.width || toY < 0 || toY >= state.height) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (fromX === toX && fromY === toY) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (!isAdjacent(fromX, fromY, toX, toY)) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (state.phase !== 'playing') {
    return { accepted: false, rejected: 'not-playing' };
  }
  const fromGem = state.board[fromY]?.[fromX];
  const toGem = state.board[toY]?.[toX];
  if (fromGem === undefined || toGem === undefined || fromGem === EMPTY || toGem === EMPTY) {
    return { accepted: false, rejected: 'invalid-params' };
  }
  if (!hasAnyMatch(swapBoard(state.board, { x: fromX, y: fromY }, { x: toX, y: toY }))) {
    return { accepted: false, rejected: 'not-available' };
  }
  return { accepted: true };
}

/** canonical 方向枚举（行主序、先右后下）；顺序固定，`stableStringify` 稳定。 */
export function enumerateSwaps(state: Match3State): Match3SwapAction[] {
  if (state.phase !== 'playing') return [];
  return findValidSwaps(state.board).map((pair) => toSwapAction(pair));
}

/** 坐标对 → 协议动作（canonical 方向）。 */
export function toSwapAction(pair: Match3SwapPair): Match3SwapAction {
  return {
    kind: 'swap',
    params: {
      fromX: pair.from.x,
      fromY: pair.from.y,
      toX: pair.to.x,
      toY: pair.to.y,
    },
  };
}

/**
 * 执行一次 swap：分类通过后原子结算到稳态并按终局顺序落定。
 * 拒绝时返回原 `state` 引用（调用方按逐字节不变断言）。
 */
export function applyAction(state: Match3State, action: unknown): Match3ApplyResult {
  const classification = classifySwap(state, action);
  if (!classification.accepted) {
    return { ok: false, rejected: classification.rejected, state };
  }
  const params = (action as Match3SwapAction).params;
  const config = configFromState(state);
  const random = randomForState(state);
  const swapped = swapBoard(
    state.board,
    { x: params.fromX, y: params.fromY },
    { x: params.toX, y: params.toY },
  );
  const resolved = resolveBoard(swapped, state.obstacles, state.gemTypes, state.scoring, random);
  const progress = {
    score: state.score + resolved.gained,
    moves: state.moves + 1,
    shufflesUsed: state.shufflesUsed,
  };
  const next = makeState(config, resolved.board, resolved.obstacles, resolved.rng, progress, 'playing');
  return { ok: true, state: settle(next, config, resolved.rng) };
}

/**
 * 对当前局面做终局/死局落定（不执行 swap）：
 * `playing` 且仍有合法交换时原样返回；无合法交换时按 `maxShuffles`/`maxShuffleAttempts` 有界洗牌或
 * 写死 `lost/deadlock`。供初始兜底与 W-295 `reset` 后检查复用。
 */
export function settleState(state: Match3State): Match3State {
  if (state.phase !== 'playing') return state;
  if (findValidSwaps(state.board).length > 0) return state;
  return settleDeadlock(state, configFromState(state), randomForState(state));
}

/** 由 state 还原等价配置（state 自带全部已解析参数，保证仅凭 state 可续跑）。 */
export function configFromState(state: Match3State): ResolvedMatch3Config {
  return {
    width: state.width,
    height: state.height,
    gemTypes: state.gemTypes,
    targetScore: state.targetScore,
    maxMoves: state.maxMoves,
    maxShuffles: state.maxShuffles,
    maxShuffleAttempts: state.maxShuffleAttempts,
    levelId: state.levelId,
    difficulty: state.difficulty,
    seed: state.seed,
    obstacles: copyObstacles(state.obstacles),
    scoring: { ...state.scoring },
    initialBoardAttempts: 1,
    cellRefillGuards: state.cellRefillGuards,
  };
}

/**
 * 提示：贪心「眼前收益最大」，固定 tie-break（枚举序＝行主序，先右后下；严格大于才替换）。
 * 纯只读：不耗 RNG、不改 state；终局或无合法交换返回 null。
 */
export function computeHint(state: Match3State): Match3SwapAction | null {
  if (state.phase !== 'playing') return null;
  const swaps = findValidSwaps(state.board);
  let best: { pair: Match3SwapPair; gain: number } | null = null;
  for (const pair of swaps) {
    const gain = swapGain(state.board, pair.from, pair.to, state.scoring);
    if (best === null || gain > best.gain) best = { pair, gain };
  }
  return best === null ? null : toSwapAction(best.pair);
}

/** 当前合法交换数量（审计/诊断用；纯只读）。 */
export function legalSwapCount(state: Match3State): number {
  return state.phase === 'playing' ? findValidSwaps(state.board).length : 0;
}

/** 状态是否稳态（无匹配、无 0、无半级联）——conformance 断言用。 */
export function isSteadyState(state: Match3State): boolean {
  if (findMatches(state.board).length > 0) return false;
  for (const row of state.board) for (const gem of row) if (gem === EMPTY) return false;
  return true;
}

/** 对外暴露的拒绝码→协议码映射（Provider 层直接透传；无 precondition 来源）。 */
export const KERNEL_REJECT_REASONS: readonly Match3KernelRejectReason[] = Object.freeze([
  'unknown-kind',
  'invalid-params',
  'not-playing',
  'not-available',
]);

/** state 的 JSON 往返自检辅助（conformance 用）。 */
export function assertStateJsonRoundtrip(state: Match3State, stableStringify: (value: unknown) => string): boolean {
  const roundtrip = JSON.parse(JSON.stringify(state)) as Match3State;
  return stableStringify(roundtrip) === stableStringify(state);
}

export { MAX_SEED };
