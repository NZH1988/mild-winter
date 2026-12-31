/** 等距 2.5D 战斗引擎 - 统一导出 */

export * from './types.js';
export { createPRNG, hashSeed, shuffle } from './prng.js';
export * from './engine/index.js';
export * from './persistence.js';
export * from './physics/index.js';
export * from './animation/index.js';
export * from './combat/index.js';
export * from './input/index.js';
export * from './level/index.js';
export * from './renderer/index.js';
export * from './ai/index.js';
/**
 * AI 入口只此一个（W-116）。
 *
 * 旧 aigame.ts 透传面已随 W-126-B 全部摘除（D-025，不留 opt-in）。
 * 控制状态簿记（held/analogMove/reset baseline）抽至 `./control-state.js`：
 * 那是回放/存档需要的输入状态，不是 AI 契约。
 */
export * from './enso/index.js';
export * from './rpg.js';
export * from './loot.js';
export * from './particles.js';