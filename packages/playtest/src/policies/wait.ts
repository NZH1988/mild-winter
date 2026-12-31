/**
 * W-170 · 弱基线：wait（只在 actions 里有合法 wait 时弃手等待）。
 *
 * 通用弱策略：兼容两款游戏（显式列 id，不用通配）；不读 snapshot，不接收 seed。
 * 典型用途：验证 budget-exhausted 收敛（maxSteps 兜底，不会死循环）。
 */
import type { EnsoAction } from '@mildwinter/enso';
import type { PlayerObservation, PlayerStrategy, PlayerStrategyPlugin } from '../player-contract.js';

const ID = 'wait';
const GAMES = ['frost-dash', 'frost-lane'] as const;

export const waitPolicy: PlayerStrategyPlugin = {
  id: ID,
  compatibleGames: [...GAMES],
  description: '弱基线：有合法 wait 就等待（用于预算耗尽/不死循环对照）',
  create(): PlayerStrategy {
    return {
      id: ID,
      compatibleGames: [...GAMES],
      decide(observation: PlayerObservation): EnsoAction | null {
        return observation.actions.find((action) => action.kind === 'wait') ?? null;
      },
    };
  },
};
