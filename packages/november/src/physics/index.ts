/** 物理层统一导出 */

export * from './aabb';
export * from './narrow';
export * from './integrate';
export * from './resolve';

// 物理常量
export const PHYSICS_DT = 1/60;           // 固定 60Hz
export const PHYSICS_ITERATIONS = 10;     // 位置/速度求解迭代次数
export const GRAVITY = 1500;              // px/s^2
export const TERMINAL_VELOCITY = 800;     // px/s
export const MAX_POSITION_CORRECTION = 100;