/**
 * W-170 · 玩家合同（按 TRAE 草案 §三/§四 实现）。
 *
 * 策略只看 ENSO 公开面五字段；策略不持有 provider、不调用任何 provider 方法；
 * 所有协议交互由 runner 执行。类型全部建在 `@mildwinter/enso` 公开类型上，不造新协议类型。
 */
import type {
  EnsoAction,
  EnsoDescriptor,
  EnsoResult,
  EnsoSnapshot,
} from '@mildwinter/enso';

/** 策略一次决策能看到的全部信息；除此之外不得读取任何状态（草案 §3.1）。 */
export interface PlayerObservation {
  /** 游戏元信息（本次 run 内不变；由 provider.describe() 取得）。 */
  readonly descriptor: EnsoDescriptor;
  /** 当前协议快照（由 provider.snapshot() 取得；策略只读，不得修改）。 */
  readonly snapshot: EnsoSnapshot;
  /** 当前决策点合法选项（由 provider.actions() 取得；策略只读，不得修改）。 */
  readonly actions: readonly EnsoAction[];
  /** 本次 run 内第几次决策（从 0 起；含策略返回 null 的弃权轮次）。 */
  readonly step: number;
  /**
   * 上一次决策调用 provider.act() 的受理结果。
   * - 首次决策（step === 0）：null；
   * - 上一轮策略返回 null（未调用 act）：null；
   * - 上一轮 act 被接受/拒绝：原样 EnsoResult（含 rejected 原因码 / events 预告）。
   */
  readonly lastResult: EnsoResult | null;
}

/**
 * 策略的一次决策结果。
 * - EnsoAction：请求 runner 调一次 provider.act(action)；
 * - null：本策略本轮弃权/停止出手，runner 不调用 act（不是新 EnsoAction、不是跳过回合）。
 */
export type PlayerDecision = EnsoAction | null;

export interface PlayerStrategyResetContext {
  /** 本次 run 的游戏描述符（来自 provider.describe()）。 */
  readonly descriptor: EnsoDescriptor;
}

/** 玩家策略（可插拔；草案 §3.3）。 */
export interface PlayerStrategy {
  /** 策略稳定标识（与插件 id 一致；用于记录/审计）。 */
  readonly id: string;
  /** 适用游戏的 descriptor.id 列表（非空；精确匹配）。 */
  readonly compatibleGames: readonly string[];
  /** 每次 run 开始时调用一次；清空策略内部状态。可选。 */
  reset?(context: PlayerStrategyResetContext): void;
  /** 每个决策点调用一次；确定性、无副作用地返回动作或 null（内部状态更新除外）。 */
  decide(observation: PlayerObservation): PlayerDecision;
}

/** 策略插件（草案 §四）：公开描述 + 工厂；注册表以 id 为键，不做隐式扫描。 */
export interface PlayerStrategyPlugin {
  readonly id: string;
  readonly compatibleGames: readonly string[];
  readonly description?: string;
  create(): PlayerStrategy;
}

/** 策略注册表（公开、显式注册；重复 id 抛 duplicate-policy-id）。 */
export interface PlayerStrategyRegistry {
  register(plugin: PlayerStrategyPlugin): void;
  list(): readonly PlayerStrategyPlugin[];
  create(policyId: string, descriptor: EnsoDescriptor): PlayerStrategy;
}
