/**
 * Frost Dash · 运行时装配：引擎 + ENSO Provider + 固定步长语义。
 * 本游戏是回合制（决策点即固定步），不引入真实时间泵；步数语义全部由 game.ts 明示。
 */
import { FrostGame } from './game.js';
import { FrostProvider, createFrostProvider } from './provider.js';

export interface GameRuntimeOptions {
  readonly seed?: number;
}

export interface GameRuntime {
  readonly game: FrostGame;
  readonly provider: FrostProvider;
  readonly seed: number;
  readonly stepSeconds: number;
}

export function createGameRuntime(options?: GameRuntimeOptions): GameRuntime {
  const seed = options?.seed ?? 1;
  const game = new FrostGame(seed);
  const provider = createFrostProvider(game);
  return {
    game,
    provider,
    seed,
    stepSeconds: game.view().stepSeconds,
  };
}
