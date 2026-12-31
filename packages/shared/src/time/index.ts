/**
 * 共享层 · `time` 模块导出面。
 *
 * 依赖叶子：不依赖任何其他共享模块（03 §3.1 DAG 顶端），
 * 只引用本模块时构建产物不得带入 `audio`。
 */

export type { GameClock } from './clock';
export { createGameClock } from './fixed-clock';
