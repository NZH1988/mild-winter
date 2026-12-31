/**
 * audio 类型（W-105 / 03 §4.2）。
 *
 * 边界：不含总线/混音/ducking、3D 空间音效、资源管理；
 * 音频不进模拟快照，不得反向影响游戏真值。
 */

/** 播放句柄：后端自有 token + 便于诊断的 clipId（不透明，audio 层不解释 token）。 */
export interface AudioHandle {
  readonly clipId: string;
  readonly token: unknown;
}

/** 播放参数。`volume` 0..1；`loop` 是否循环。 */
export interface AudioPlayOptions {
  readonly volume?: number;
  readonly loop?: boolean;
}

/** 后端抽象：Web Audio / 空实现 / 测试桩均由构造注入（03 §3.2 D-009）。 */
export interface AudioBackend {
  play(clipId: string, options: AudioPlayOptions): AudioHandle;
  stop(handle: AudioHandle): void;
  setMasterVolume(value: number): void;
}

/**
 * 音频系统：只记录请求，帧末 flush 时去重并提交。
 *
 * `dispose()` 不在 03 §4.2 的两方法接口内，但工单 §七 失败语义要求
 * 「实例已销毁 → 抛错」，因此显式提供；销毁后 request/flush 均抛错。
 */
export interface AudioSystem {
  /** 只记录请求，不立即调用后端（断言 4）。 */
  request(clipId: string, options?: AudioPlayOptions): void;
  /** 在帧末相位去重并提交后端；本帧请求提交后清空，不吞下一帧。 */
  flush(): void;
  /** 终止实例；此后 request/flush 抛错。 */
  dispose(): void;
}

export interface AudioSystemOptions {
  /** 构造注入，无全局后端。 */
  readonly backend: AudioBackend;
  /** 唯一的跨模块依赖（只读时钟读数）。 */
  readonly clock: { readonly frame: number; readonly dt: number; readonly elapsed: number };
  /**
   * 开发期警告出口。默认 console.warn。
   * 可注入以便测试断言、或接入应用自己的日志系统（W-107 ④-a，D-009：
   * console 是隐藏的全局依赖，测试无法断言、应用无法接自己的日志）。
   * 传入后实现不得再调用 console.warn（验收断言 4）。
   */
  readonly warn?: (message: string) => void;
}
