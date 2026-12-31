/** November 引擎（Nov.）- 主入口
 * 2D 横板战斗引擎：纯函数 Engine、固定 60Hz、帧数据驱动战斗、确定性模拟
 * 目录名保留 2d-battle-engine（git 历史连续性），包名已改为 november-engine */

export { GameEngine } from './src/engine/core';
export type { EngineConfig, EngineInputManager, RenderOptions } from './src/engine/core';
export * from './src/engine';
export * from './src/persistence';

// 类型重导出
export * from './src/types';
export * from './src/rpg';

// W-119：November 对外的 AI 入口（ENSO 适配器）。旧 aigame 透传面已随 W-150 摘除（D-025 全删），AI 侧一律走这里。
export * from './src/enso/index';
