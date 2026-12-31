/**
 * W-170 · 参考策略：霜道族（只读公开 snapshot.state.frostLane，按信标切道推进/避霜灵）。
 *
 * 游戏专用策略插件（compatibleGames 精确声明）；不接收 seed、不持有 Provider 实例。
 * W-225 迁移：策略 id 仍为 `reference-frost-lane`（不产生双策略 id）；因 W-194 对照样例改挂独立
 * descriptor.id `november-control`，二者 state.frostLane 与动作面相同，故 compatibleGames 扩为两个游戏 id。
 */
import type { EnsoAction } from '@mildwinter/enso';
import type { PlayerObservation, PlayerStrategy, PlayerStrategyPlugin } from '../player-contract.js';

const ID = 'reference-frost-lane';
const GAMES = ['frost-lane', 'november-control'];

interface FrostLaneView {
  readonly beacons: readonly { readonly lane: number; readonly lit: boolean; readonly x: number }[];
  readonly frosts: readonly { readonly lane: number; readonly x: number; readonly stunFrames: number }[];
  readonly lane: number;
  readonly x: number;
}

function pick(observation: PlayerObservation, kind: string): EnsoAction | null {
  return observation.actions.find((action) => action.kind === kind) ?? null;
}

export const referenceFrostLane: PlayerStrategyPlugin = {
  id: ID,
  compatibleGames: [...GAMES],
  description: '参考策略：按未亮信标切道、推进；近身霜灵同车道时换道（可复现通关路径）',
  create(): PlayerStrategy {
    return {
      id: ID,
      compatibleGames: [...GAMES],
      decide(observation: PlayerObservation): EnsoAction | null {
        const state = observation.snapshot.state as Record<string, unknown>;
        const view = state['frostLane'] as FrostLaneView | undefined;
        if (!view || !Array.isArray(view.beacons) || !Array.isArray(view.frosts)) return null;
        const next = view.beacons.find((beacon) => !beacon.lit);
        if (!next) return pick(observation, 'wait');
        if (view.lane !== next.lane) {
          return pick(observation, next.lane < view.lane ? 'lane-up' : 'lane-down');
        }
        const threat = view.frosts.some(
          (frost) => frost.lane === view.lane && frost.stunFrames === 0 && frost.x - view.x < 30,
        );
        if (threat) return pick(observation, view.lane === 2 ? 'lane-up' : 'lane-down');
        return pick(observation, 'forward');
      },
    };
  },
};
