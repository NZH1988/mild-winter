/**
 * January Provider 模板 · 最小运行时装配（W-287 · SB-04）
 *
 * 三件事：
 *   - `createGameRuntime`：引擎（`createPlaceholderEngine`）+ 受守卫的 Provider（`createGameProvider`）
 *     + 固定步 `RunLoop`（`@mildwinter/runtime`）+ 生命周期句柄（`guardLifecycle`，`@mildwinter/enso`）；
 *   - 推进：`loop.stepOnce()`（单步）或 `loop.advance(dt)`（宿主按真实时间推进）→ 回调里 `engine.advance(dt)`；
 *   - 释放：`dispose()` 成对收口 `loop.dispose()` 与生命周期 `dispose()`（顺序同 W-237 口径）。
 *
 * January 的引擎固定步为 `PHYSICS_DT`（1/60 秒），与 `DEFAULT_STEP_SECONDS` 一致。
 * 需要官方宿主泵（六相位、采样策略、动作记录）时直接用 `@mildwinter/runtime` 的 `createEnsoHostPump`
 * （`docs/02-运行时规范.md §4.7`），把本文件的 `provider` 与 `step: (dt) => engine.advance(dt)` 交进去即可；
 * 模板不再自带私有的泵/记录实现。
 *
 * 本文件只教接线，不教玩法。
 */

import { guardLifecycle } from '@mildwinter/enso';
import type { GameEngine } from '@mildwinter/january';
import { RunLoop } from '@mildwinter/runtime';
import { createPlaceholderEngine } from './placeholder-scene.js';
import { createGameProvider } from './provider.js';

/** 默认逻辑步长（秒）；与 January 引擎固定步 1/60 一致。 */
export const DEFAULT_STEP_SECONDS = 1 / 60;

export interface GameRuntimeOptions {
  readonly seed?: number;
  readonly stepSeconds?: number;
}

export interface GameRuntime {
  readonly engine: GameEngine;
  readonly provider: ReturnType<typeof createGameProvider>;
  readonly loop: RunLoop;
  readonly seed: number;
  readonly stepSeconds: number;
  /** 释放宿主：成对调用 `loop.dispose()` 与生命周期句柄 `dispose()`。 */
  dispose(): void;
}

/** 创建一套最小可运行的游戏运行时（占位场景；无玩法）。 */
export function createGameRuntime(options: GameRuntimeOptions = {}): GameRuntime {
  const seed = options.seed ?? 1;
  const stepSeconds = options.stepSeconds ?? DEFAULT_STEP_SECONDS;
  if (!Number.isFinite(stepSeconds) || stepSeconds <= 0) {
    throw new RangeError(`stepSeconds 必须是有限正数，收到 ${String(stepSeconds)}`);
  }
  const engine = createPlaceholderEngine(seed);
  const life = guardLifecycle(createGameProvider(engine, { seed }), 'january-provider-template');
  const provider = life.provider;
  const loop = new RunLoop({
    step: (dt: number) => {
      engine.advance(dt);
    },
  }, { tickRate: 1 / stepSeconds });
  return {
    engine,
    provider,
    loop,
    seed,
    stepSeconds,
    dispose(): void {
      loop.dispose();
      life.dispose();
    },
  };
}
