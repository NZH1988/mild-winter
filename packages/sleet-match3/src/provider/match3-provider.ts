/**
 * ENSO `turn-based` Provider 协议层（W-295）——把 W-294 已审计内核接到五方法上。
 *
 * 硬边界：
 *  - **不改内核**（`src/kernel/**` 冻结于 W-294 `2805b6f`）；本层只调用其公开函数
 *    （`classifySwap`/`applyAction`/`enumerateSwaps`/`createInitialState`/`enumerateSwaps`）；
 *  - 协议动作面只有 `swap`（`actionKinds:['swap']`）；`hint`/`shuffle` 不进 `actions()`/`act`；
 *    `shuffle` 是内核死局内部行为；不新增第六协议方法；
 *  - `frame`＝已结算决策点序号（内核 `state.moves`：每个受理 swap +1、reset 归 0、拒绝不推进）；
 *  - 内核 canonical 枚举（from 在 to 上方或同行左侧）与「反向同一交换亦接受」口径原样沿用。
 *
 * 契约依据：`01` §4.4 T1–T6 / §七 全序、`06` §2.1 纯协议 turn-based、K-37 `d929729`、W-295 工单。
 */
import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { MAX_SEED, resolveConfig } from '../kernel/config.js';
import { applyAction, createInitialState, enumerateSwaps } from '../kernel/state.js';
import type { Match3Config, Match3State } from '../kernel/types.js';

/** `describe().id` 稳定标识（审计/回放 `providerId` 对齐用）。 */
export const MATCH3_PROVIDER_ID = 'sleet-match3';

/**
 * **仅供测试的故障注入缝**（非协议面、非第六方法）：
 * `onBeforeCommit(prev, next)` 在状态提交前调用；抛错则本次 `act` 抛错且状态/RNG 不变（T3 异常原子性）。
 * 生产构造不传此参数。
 */
export interface Match3ProviderTestHooks {
  readonly onBeforeCommit?: (previous: Match3State, next: Match3State) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidSeedError(seed: unknown): Error & { code: 'invalid-seed' } {
  const error = new Error(
    `sleet-match3 reset: 非法种子 ${String(seed)}（须为 [0, ${MAX_SEED}] 内的安全整数）`,
  ) as Error & { code: 'invalid-seed' };
  error.code = 'invalid-seed';
  return error;
}

function isValidSeed(seed: unknown): seed is number {
  return typeof seed === 'number' && Number.isSafeInteger(seed) && seed >= 0 && seed <= MAX_SEED;
}

const SUMMARY =
  `${MATCH3_PROVIDER_ID}（Sleet 首成员 · 三消）· turn-based 原子决策回合。` +
  '① 动作面：唯一动作 swap，参数 { fromX, fromY, toX, toY } 为 0-based 整数坐标（board[y][x] 行主序），' +
  '须相邻（曼哈顿距 1）、非同一格、双方非空，且交换后形成 ≥3 连；无连续键/轴；wait/undo/giveup/hint/shuffle 均不在动作面' +
  '（hint 为规则层只读函数，shuffle 是死局内部行为）。' +
  '② 重复投递：每次合法 swap 都是新的决策回合，独立结算，不去重、不合并。' +
  '③ frame 语义：= 已结算决策点序号，reset 后 0；ok:true 恰 +1；级联消除/下落/补新与死局自动洗牌均在 act 内部原子完成到稳态，不暴露中间态。' +
  '④ 拒绝全序：unknown-kind → invalid-params → not-playing → not-available（本 Provider 不发射 precondition / rate-limited）；' +
  '参数结构合法但相邻不成三连（或不在当前 actions() 枚举的合法形状）返回 not-available——收到 not-available 应重读 actions()，原地空等不会改变合法性；' +
  '不支持 pressed 修饰键，params.pressed === false 一律 invalid-params。' +
  '受管 RNG：唯一消耗点为补新（refill，含初始盘面生成）与死局自动洗牌；seed 合法域 [0, Number.MAX_SAFE_INTEGER]（含 0），' +
  '内部按 seed >>> 0 折叠后交 shared mulberry32+Lemire；快照保留原始 seed 与 rngState（getState().state）。' +
  '终局：status.phase 仅 playing/won/lost；won 不带 reason；lost 的 reason 仅 moves-exhausted（步尽）与 deadlock（无合法交换且洗牌额度/试洗上限用尽）；' +
  '终局 actions()=[]、act 拒 not-playing。洗牌：maxShuffles 有限（可为 0），每次最多试 maxShuffleAttempts（默认 60）次，' +
  '试洗上限耗尽写死 lost/deadlock；终局后不再洗牌、不再耗 RNG、不加 shufflesUsed。' +
  'undo 首版不做；动作枚举顺序固定（board 行主序、先右后下；from 恒在 to 上方或同行左侧，反向同一交换亦接受）。';

/** Provider 构造选项（`seed` 覆盖 config.seed；其余同 `Match3Config`）。 */
export interface Match3ProviderOptions {
  readonly seed?: number;
}

/**
 * 构造 match3 ENSO Provider。
 *
 * @param config 内核配置（纯 JSON；见 `Match3Config`）
 * @param seed 可选覆盖种子；省略用 `config.seed`
 * @param testHooks **仅测试用**故障注入缝（生产不传）
 */
export function createMatch3Provider(
  config: Match3Config,
  seed?: number,
  testHooks?: Match3ProviderTestHooks,
): EnsoProvider {
  // 先定种子并校验（非法种子统一 `invalid-seed`，与本层 reset 口径一致），再解析其余配置。
  const initialSeed = seed === undefined ? config.seed : seed;
  if (!isValidSeed(initialSeed)) throw invalidSeedError(initialSeed);
  resolveConfig(config);

  let currentSeed: number = initialSeed;
  let state: Match3State = createInitialState({ ...config, seed: initialSeed });

  const descriptor: EnsoDescriptor = {
    id: MATCH3_PROVIDER_ID,
    ensoVersion: ENSO_VERSION,
    timeModel: 'turn-based',
    actionKinds: ['swap'],
    deterministic: true,
    summary: SUMMARY,
  };

  /** 协议快照：state 为纯 JSON 内核状态；`won` 不带 reason（终局 reason 仅两个 lost 值）。 */
  const snapshot = (): EnsoSnapshot => {
    const phase = state.phase;
    const status =
      phase === 'lost'
        ? { phase: 'lost' as const, reason: state.reason ?? 'deadlock' }
        : ({ phase } as const);
    const stateView: Match3State = (() => {
      if (phase === 'lost') return { ...state };
      const { reason: _reason, ...rest } = state;
      void _reason;
      return { ...rest, phase };
    })();
    return {
      frame: state.moves as EnsoFrame,
      status,
      state: stateView as unknown as Readonly<Record<string, unknown>>,
    };
  };

  const actions = (): readonly EnsoAction[] => {
    if (state.phase !== 'playing') return [];
    return enumerateSwaps(state).map((action) => ({
      kind: 'swap',
      params: {
        fromX: action.params.fromX,
        fromY: action.params.fromY,
        toX: action.params.toX,
        toY: action.params.toY,
      },
    }));
  };

  const act = (action: EnsoAction): EnsoResult => {
    // 全序第一段：kind 先于一切参数/相位判定（终局下未知 kind 仍是 unknown-kind）。
    const kind = isRecord(action) ? action['kind'] : undefined;
    if (kind !== 'swap') return { ok: false, rejected: 'unknown-kind' };
    // T5：不支持 pressed 修饰键 → 参数层拒绝（先于 not-playing）。
    const params = isRecord(action) ? action['params'] : undefined;
    if (isRecord(params) && params['pressed'] === false) {
      return { ok: false, rejected: 'invalid-params' };
    }
    const result = applyAction(state, action);
    if (!result.ok) return { ok: false, rejected: result.rejected };
    // 到这里本调用已通过全部校验、结算为新状态；提交前允许测试缝注入故障（抛错则本调用无痕）。
    testHooks?.onBeforeCommit?.(state, result.state);
    state = result.state;
    return { ok: true };
  };

  const reset = (options?: { readonly seed?: number }): void => {
    const target = options?.seed === undefined ? currentSeed : options.seed;
    if (!isValidSeed(target)) throw invalidSeedError(target);
    // 非法种子已在改任何状态前抛出；合法路径整体重建（与以 target 全新构造逐字段一致）。
    const next = createInitialState({ ...config, seed: target });
    currentSeed = target;
    state = next;
  };

  return {
    describe: () => descriptor,
    snapshot,
    actions,
    act,
    reset,
  };
}
