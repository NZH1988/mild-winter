/**
 * 自适应渲染节流 —— W-249 B5 辅助（宿主工具，非协议原语）
 *
 * 背景：无头 SwiftShader 一帧 3D 渲染可能 60~150ms。若每帧都画满，主线程会饿死
 * HTTP 轮询/回执推送；若固定降频又浪费真 GPU。这里给一个**纯函数式**的小型自适应器：
 *   - 渲染耗时超过 `targetFrameMs` → 间隔向 `maxIntervalMs` 增长（少画几帧）；
 *   - 渲染很快 → 间隔向 `minIntervalMs` 衰减（尽量跟手）；
 *   - 仿真节奏不受它影响——它只回答「这一帧要不要画」。
 *
 * 用法：
 * ```ts
 * const throttle = createRenderThrottle({ minIntervalMs: 16, maxIntervalMs: 120, targetFrameMs: 12 });
 * // 每帧：
 * if (throttle.shouldRender(nowMs)) {
 *   const t0 = nowMs; render(); throttle.markRendered(nowMs, nowMs - t0);
 * }
 * ```
 */
export interface RenderThrottleOptions {
  /** 最小间隔（毫秒），默认 16（≈60fps）。 */
  readonly minIntervalMs?: number;
  /** 最大间隔（毫秒），默认 120。 */
  readonly maxIntervalMs?: number;
  /** 单帧渲染耗时目标（毫秒），超过则降频；默认 12。 */
  readonly targetFrameMs?: number;
}

export interface RenderThrottle {
  /** 当前两次渲染之间的目标间隔（毫秒）。 */
  intervalMs(): number;
  /** 距离上次渲染是否已到间隔。 */
  shouldRender(nowMs: number): boolean;
  /** 渲染完成后上报耗时；据此自适应调整下一次间隔。 */
  markRendered(nowMs: number, renderDurationMs: number): void;
  /** 回到初始间隔（如切回真 GPU 或页面重新可见）。 */
  reset(): void;
}

export function createRenderThrottle(options: RenderThrottleOptions = {}): RenderThrottle {
  const minInterval = Math.max(1, options.minIntervalMs ?? 16);
  const maxInterval = Math.max(minInterval, options.maxIntervalMs ?? 120);
  const target = Math.max(0.1, options.targetFrameMs ?? 12);
  let interval = minInterval;
  let lastRenderMs = -Infinity;

  return {
    intervalMs: () => interval,
    shouldRender(nowMs: number): boolean {
      if (!Number.isFinite(nowMs)) return false;
      return nowMs - lastRenderMs >= interval;
    },
    markRendered(nowMs: number, renderDurationMs: number): void {
      lastRenderMs = Number.isFinite(nowMs) ? nowMs : lastRenderMs;
      const duration = Number.isFinite(renderDurationMs) ? Math.max(0, renderDurationMs) : 0;
      if (duration > target) {
        // 超目标：间隔按 1.6 倍增长（上限 maxInterval）。
        interval = Math.min(maxInterval, Math.max(interval * 1.6, duration * 1.5));
      } else {
        // 富余：间隔衰减 25%（下限 minInterval）。
        interval = Math.max(minInterval, interval * 0.75);
      }
    },
    reset(): void {
      interval = minInterval;
      lastRenderMs = -Infinity;
    },
  };
}
