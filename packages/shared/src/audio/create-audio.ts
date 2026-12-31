/**
 * create-audio —— AudioSystem 实现（W-105）。
 *
 * 【关键 1 · flush 固定相位】
 * 本类不自己驱动相位：`flush()` 由调用方（RunLoop 的 `flushFrameEnd` 钩子）
 * 在 `step(dt)` 完成之后、下一 tick 开始之前调用。`advance()` 与 `stepOnce()`
 * 共用同一个 `executeOneTick`，因此两者相位天然一致（见 tests/audio/phase.test.ts）。
 * 回合制：在动作结算后、发布新决策点快照前调用同一个 `flush()`。
 *
 * 【关键 2 · 帧内去重、跨帧不去重】
 * - 去重键 = `帧序号 | clipId | volume | loop`：同帧同参数只提交一次；
 * - 参数不同（音量/循环不同）→ 不同键 → 各提交一次；
 * - `flush()` 提交后清空待提交队列，并把帧序号 +1 —— 下一帧同参数会再次提交。
 *
 * 【帧序号从哪来】
 * 内部计数，初始取 `clock.frame`，每次 `flush()` 后 +1。
 * 与 RunLoop 每 tick 一次 flush 对齐；clock 只作只读读数与本实例起点，
 * 不读真实时间。
 *
 * 【失败语义（工单 §七）】
 * - 后端 play 抛错（资源缺失/后端异常）→ 记一次开发期 warning，flush 不抛错、不阻塞；
 * - 构造参数非法 / 缺 clock / 已销毁 → 抛 RangeError；
 * - 不在任何情况下静默改用全局后端。
 */

import type {
  AudioBackend,
  AudioHandle,
  AudioPlayOptions,
  AudioSystem,
  AudioSystemOptions,
} from './types';

const warned = new WeakMap<AudioSystem, Set<string>>();

function assertBackend(backend: AudioBackend): void {
  if (
    backend === null ||
    typeof backend !== 'object' ||
    typeof backend.play !== 'function' ||
    typeof backend.stop !== 'function' ||
    typeof backend.setMasterVolume !== 'function'
  ) {
    throw new RangeError(
      'createAudio: backend 必须实现 AudioBackend（play/stop/setMasterVolume）',
    );
  }
}

function assertClock(clock: AudioSystemOptions['clock']): void {
  if (clock === null || typeof clock !== 'object') {
    throw new RangeError('createAudio: 缺少 clock（共享层 GameClock 只读读数），拒绝构造');
  }
  if (
    typeof clock.frame !== 'number' ||
    !Number.isInteger(clock.frame) ||
    clock.frame < 0 ||
    typeof clock.dt !== 'number' ||
    !Number.isFinite(clock.dt) ||
    clock.dt <= 0 ||
    typeof clock.elapsed !== 'number'
  ) {
    throw new RangeError(
      'createAudio: clock 形状非法（需要 frame:非负整数 / dt:有限正数 / elapsed:number）',
    );
  }
}

function assertClipId(clipId: string): void {
  if (typeof clipId !== 'string' || clipId.length === 0) {
    throw new RangeError(`createAudio: clipId 必须是非空字符串，收到 ${String(clipId)}`);
  }
}

function assertVolume(volume: number | undefined): void {
  if (volume === undefined) return;
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new RangeError(`createAudio: volume 必须是 [0,1] 的有限数，收到 ${String(volume)}`);
  }
}

interface PendingRequest {
  readonly frame: number;
  readonly clipId: string;
  readonly volume: number | undefined;
  readonly loop: boolean | undefined;
}

export function createAudio(options: AudioSystemOptions): AudioSystem {
  assertBackend(options.backend);
  assertClock(options.clock);

  const backend = options.backend;
  let pending: PendingRequest[] = [];
  // 【W-107 ② 照抄工单原话】frameCounter 是 audio 内部的去重序号，不是 clock.frame 的镜像。
  // 两者差值 = 累计 flush 次数 − 累计 tick 数，正常运行时恒为 0，
  // 但不应被外部依赖。
  //（为什么：若一次 tick 内调两次 flush()，frameCounter 会比 clock.frame 走得快；
  // 行为仍正确（去重键用的是相对序号），但外部若拿它和 clock 对账会出错。）
  let frameCounter = options.clock.frame;
  let disposed = false;

  // 【W-107 ④-a · warn 可注入（D-009）】默认回退 console.warn（验收断言 5）；
  // 注入后本实例一切警告完全经 options.warn 发出，不经 console（验收断言 4）。
  // 包装为箭头函数：避免裸引用 console.warn 丢失 this 绑定的环境差异。
  const warn = options.warn ?? ((message: string) => console.warn(message));

  const system: AudioSystem = {
    request(clipId: string, playOptions?: AudioPlayOptions): void {
      if (disposed) throw new RangeError('AudioSystem 已 dispose，不能再 request');
      assertClipId(clipId);
      assertVolume(playOptions?.volume);
      // 只入队，不调后端（断言 4：flush 前 play 数 = 0）
      pending.push({
        frame: frameCounter,
        clipId,
        volume: playOptions?.volume,
        loop: playOptions?.loop,
      });
    },

    flush(): void {
      if (disposed) throw new RangeError('AudioSystem 已 dispose，不能再 flush');

      // 帧内去重：键含 frame，跨帧同参数不会合并（断言 2）
      const seen = new Set<string>();
      const toPlay: PendingRequest[] = [];
      for (const request of pending) {
        // 【W-107 ③ 照抄工单原话】loop: false 与省略 loop 语义等价（都不循环），
        // 去重键合并为 '0'。这是刻意的，不是副作用。
        //（为什么：若后人改成 String(options.loop)，会变成 'undefined' vs 'false'，
        // 静默改变去重行为——两者不再合并。）
        const key = `${request.frame}|${request.clipId}|${request.volume ?? '-'}|${request.loop === true ? '1' : '0'}`;
        if (seen.has(key)) continue;
        seen.add(key);
        toPlay.push(request);
      }

      // 本帧请求只提交一次后清空，不吞下一帧（断言 2）
      pending = [];
      frameCounter += 1;

      const warnedClips = warned.get(system) ?? new Set<string>();
      warned.set(system, warnedClips);

      for (const request of toPlay) {
        try {
          // exactOptionalPropertyTypes：只在有值时构造可选字段
          const playOptions: AudioPlayOptions =
            request.volume === undefined && request.loop === undefined
              ? {}
              : request.loop === undefined
                ? { volume: request.volume as number }
                : request.volume === undefined
                  ? { loop: request.loop }
                  : { volume: request.volume, loop: request.loop };
          const handle: AudioHandle = backend.play(request.clipId, playOptions);
          void handle;
        } catch (error) {
          // 资源缺失 / 后端异常：记一次开发期 warning，不抛错不阻塞（断言 8）。
          // 【W-107 ④-a】警告出口已可注入：未传 warn 时此处等效 console.warn，
          // 传入后完全经 options.warn（不再直接引用 console）。
          if (!warnedClips.has(request.clipId)) {
            warnedClips.add(request.clipId);
            const reason = error instanceof Error ? error.message : String(error);
            warn(`[audio] 播放请求失败（clip=${request.clipId}）：${reason}`);
          }
        }
      }
    },

    dispose(): void {
      disposed = true;
      pending = [];
    },
  };

  return system;
}
