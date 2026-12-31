/**
 * W-170 · 参考策略：frost-dash（只读公开 snapshot.state，朝最近未收集信标轴对齐移动）。
 *
 * 这是游戏专用策略插件（compatibleGames 精确声明），不是通用 runner 分支；
 * 策略不接收 seed、不持有 provider、不读引擎/UI/存档。
 */
import type { EnsoAction } from '@mildwinter/enso';
import type { PlayerObservation, PlayerStrategy, PlayerStrategyPlugin } from '../player-contract.js';

const ID = 'reference-frost-dash';
const GAME = 'frost-dash';

interface FrostDashView {
  readonly playerX: number;
  readonly playerY: number;
  readonly beacons: readonly { readonly id: number; readonly x: number; readonly y: number }[];
}

function pick(observation: PlayerObservation, kind: string): EnsoAction | null {
  return observation.actions.find((action) => action.kind === kind) ?? null;
}

export const referenceFrostDash: PlayerStrategyPlugin = {
  id: ID,
  compatibleGames: [GAME],
  description: '参考策略：朝最近未收集信标轴对齐移动（可复现通关路径）',
  create(): PlayerStrategy {
    return {
      id: ID,
      compatibleGames: [GAME],
      decide(observation: PlayerObservation): EnsoAction | null {
        const view = observation.snapshot.state as unknown as FrostDashView;
        if (!Array.isArray(view.beacons) || view.beacons.length === 0) return null;
        let target = view.beacons[0]!;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const beacon of view.beacons) {
          const distance = (beacon.x - view.playerX) ** 2 + (beacon.y - view.playerY) ** 2;
          if (distance < bestDistance) {
            bestDistance = distance;
            target = beacon;
          }
        }
        const dx = target.x - view.playerX;
        const dy = target.y - view.playerY;
        const kind = Math.abs(dx) >= Math.abs(dy)
          ? (dx > 0 ? 'right' : 'left')
          : (dy > 0 ? 'down' : 'up');
        return pick(observation, kind);
      },
    };
  },
};
