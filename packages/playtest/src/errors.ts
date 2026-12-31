/**
 * W-170 夹具实现段 · 错误类型。
 *
 * 两类错误刻意分开（Tokeny O-2 的「合同违规 ≠ 协议拒绝」在错误层也成立）：
 * - `PlayerContractError`：玩家合同违规（策略注册/实例/返回值/策略自身抛错）。
 * - `PlaytestError`：夹具运行环境/游戏/Provider 层错误（配置、未知游戏、paused、provider 抛错）。
 *
 * 两者都是 playtest 包级错误，不进入 ENSO 协议拒绝原因集（不改协议）。
 */

/** 玩家合同错误码（草案 §3.5 五码 + 实现段显式化实例一致性检查的 `policy-instance-mismatch`）。 */
export type PlayerContractErrorCode =
  | 'unknown-policy'
  | 'policy-game-mismatch'
  | 'duplicate-policy-id'
  | 'invalid-strategy-decision'
  | 'strategy-error'
  | 'policy-instance-mismatch'
  | 'invalid-policy-plugin';

export class PlayerContractError extends Error {
  readonly code: PlayerContractErrorCode;

  constructor(message: string, code: PlayerContractErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PlayerContractError';
    this.code = code;
  }
}

/** 夹具运行错误码（不属于 ENSO 协议；用于显式失败，不映射为 lost/静默吞掉）。 */
export type PlaytestErrorCode =
  | 'invalid-run-config'
  | 'unknown-game'
  | 'duplicate-game-id'
  | 'invalid-game-plugin'
  | 'game-descriptor-mismatch'
  | 'paused-phase'
  | 'provider-error'
  | 'realtime-pump-missing';

export class PlaytestError extends Error {
  readonly code: PlaytestErrorCode;

  constructor(message: string, code: PlaytestErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PlaytestError';
    this.code = code;
  }
}
