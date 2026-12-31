/**
 * Sleet 首成员 match3 · 规则内核类型（W-294）
 *
 * 迁移来源：`D:/Work/AIGames/games/match3/src/engine/types.ts`（旧仓，只读参考）。
 * 行为差异（详见包根 `MIGRATION.md`）：
 *  - 状态扁平化为纯 JSON：`board` 为 `number[][]`（行主序，0=结算中的空值，稳态不含 0），
 *    宝石类型从 1 起；不再携带 UI 瞬态（selectedGem/lastHint/failedSwap）与撤销历史；
 *  - RNG 状态为 shared `createRandom` 的 `getState().state`（单个 uint32），原始 seed 另存；
 *  - 终局用 `phase` + `reason` 表达（旧仓 `lost:moves`/`lost:deadlock` 字符串不再作为 phase）；
 *  - 时限制（timeLimit/tick）与放弃（giveup）、撤销/重做不在本内核（K-23 首版只做 swap）。
 */

/** 难度档（沿用旧仓四档；本内核只透传，不参与判定）。 */
export type Match3Difficulty = 'easy' | 'medium' | 'hard' | 'expert';

/** 覆盖物类型（沿用旧仓四类）。 */
export type Match3ObstacleType = 'ice' | 'stone' | 'chain' | 'jelly';

/** 覆盖物：被消除的格子会扣它一层血，层尽移除并给分。 */
export interface Match3Obstacle {
  readonly x: number;
  readonly y: number;
  readonly type: Match3ObstacleType;
  readonly hp: number;
}

/** 计分与结算的可注入参数（默认值＝旧仓行为；不得硬编码在判定函数体内）。 */
export interface Match3Scoring {
  /** 每个被消除宝石的基础分。 */
  readonly basePerGem: number;
  /** 4 连额外分。 */
  readonly fourBonus: number;
  /** 5 连及以上额外分。 */
  readonly fivePlusBonus: number;
  /** 每次覆盖物被击中（扣血）的额外分。 */
  readonly obstacleHitScore: number;
  /** 级联倍率步长：第 n 级倍率 = 1 + step × (n-1)。 */
  readonly cascadeStepMultiplier: number;
  /** 覆盖物每次被击中扣的血量。 */
  readonly obstacleDamage: number;
}

/** 构造配置（纯 JSON 可注入；`scoring` 可部分覆盖默认值）。 */
export interface Match3Config {
  readonly width: number;
  readonly height: number;
  /** 宝石种类数（3..8）：宝石类型取值 `1..gemTypes`。 */
  readonly gemTypes: number;
  readonly targetScore: number;
  /** 决策步上限；0 表示不限步（沿用旧仓 `maxMoves > 0` 语义）。 */
  readonly maxMoves: number;
  /** 死局自动洗牌额度（有限非负整数；0 即不允许洗牌）。 */
  readonly maxShuffles: number;
  /** 单次洗牌最多试洗次数（默认 60；达上限仍无合法交换 → 写死 `lost/deadlock`）。 */
  readonly maxShuffleAttempts?: number;
  readonly levelId: number;
  readonly difficulty: Match3Difficulty;
  /** 原始 seed，合法域 `[0, Number.MAX_SAFE_INTEGER]`；初始化时按 `seed >>> 0` 折叠。 */
  readonly seed: number;
  readonly obstacles?: readonly Match3Obstacle[];
  readonly scoring?: Partial<Match3Scoring>;
  /** 初始盘面生成的最大重建次数（默认 40；旧仓同值）。 */
  readonly initialBoardAttempts?: number;
  /** 单格补新时拒绝立即三连的最大重试次数（默认 60；旧仓同值）。 */
  readonly cellRefillGuards?: number;
}

/** 终局原因码（`phase==='lost'` 时必有；`won` 带 `target-score` 便于审计）。 */
export type Match3EndReason = 'target-score' | 'moves-exhausted' | 'deadlock';

/**
 * 规则状态（纯 JSON，可 `stableStringify`；稳态 `board` 不含 0）。
 *
 * 状态自带 `scoring`/`maxShuffleAttempts`/`cellRefillGuards` 等已解析配置，
 * 保证「仅凭 state 即可确定性续跑」（W-295 Provider 的 reset/存档基础）。
 */
export interface Match3State {
  /** 行主序宝石矩阵 `board[y][x]`；0 只出现在结算内部，稳态不含 0。 */
  readonly board: number[][];
  /** 存活覆盖物，按 `(y, x)` 行主序排序（无覆盖物则为空数组）。 */
  readonly obstacles: Match3Obstacle[];
  readonly score: number;
  readonly moves: number;
  readonly maxMoves: number;
  readonly targetScore: number;
  readonly levelId: number;
  readonly difficulty: Match3Difficulty;
  readonly width: number;
  readonly height: number;
  readonly gemTypes: number;
  readonly shufflesUsed: number;
  readonly maxShuffles: number;
  readonly maxShuffleAttempts: number;
  readonly cellRefillGuards: number;
  readonly scoring: Match3Scoring;
  /** 原始 seed（**未折叠**，保留给审计/存读；RNG 折叠口径见 `MIGRATION.md`）。 */
  readonly seed: number;
  /** 受管 RNG 边界状态（shared `createRandom().getState().state`）。 */
  readonly rngState: number;
  readonly phase: 'playing' | 'won' | 'lost';
  readonly reason?: Match3EndReason;
}

/** 协议动作（首版只有 swap；参数为四个整数坐标）。 */
export interface Match3SwapAction {
  readonly kind: 'swap';
  readonly params: {
    readonly fromX: number;
    readonly fromY: number;
    readonly toX: number;
    readonly toY: number;
  };
}

/** 内核拒绝码（映射到 Provider 的 `EnsoRejectReason` 时原样透传；无 precondition 来源）。 */
export type Match3KernelRejectReason =
  | 'unknown-kind'
  | 'invalid-params'
  | 'not-playing'
  | 'not-available';

/** swap 分类结果（`actions()` 枚举与 `applyAction` 共用同一判定源）。 */
export type Match3SwapClassification =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly rejected: Match3KernelRejectReason };

/** 动作执行结果：拒绝时原状态原样返回（逐字节不变）。 */
export type Match3ApplyResult =
  | { readonly ok: true; readonly state: Match3State }
  | { readonly ok: false; readonly rejected: Match3KernelRejectReason; readonly state: Match3State };

/** 坐标对（提示/枚举内部使用）。 */
export interface Match3SwapPair {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
}
