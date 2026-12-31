/**
 * W-170 · 弱基线：确定性伪随机（显式常量种子的 LCG，不读 run seed、不读 snapshot）。
 *
 * 通用弱策略：兼容两款游戏（显式列 id）；只从 public actions() 里选。
 * 常量种子保证同 run 配置可复算；不按 run seed 硬编码答案。
 */
import type { EnsoAction } from '@mildwinter/enso';
import type { PlayerObservation, PlayerStrategy, PlayerStrategyPlugin } from '../player-contract.js';

const ID = 'random';
const GAMES = ['frost-dash', 'frost-lane'] as const;
const RNG_SEED = 0x9e3779b9;

export const randomPolicy: PlayerStrategyPlugin = {
  id: ID,
  compatibleGames: [...GAMES],
  description: '弱基线：常量种子 LCG 从 actions() 中伪随机选择（确定性、可复算）',
  create(): PlayerStrategy {
    let rng = RNG_SEED;
    return {
      id: ID,
      compatibleGames: [...GAMES],
      reset(): void {
        rng = RNG_SEED;
      },
      decide(observation: PlayerObservation): EnsoAction | null {
        if (observation.actions.length === 0) return null;
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        return observation.actions[rng % observation.actions.length] ?? null;
      },
    };
  },
};
