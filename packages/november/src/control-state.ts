/**
 * November 控制状态簿记（W-150：自旧 aigame.ts 摘出，照 December W-126-B 路径）。
 *
 * 只承载回放与存档需要的输入状态——`held` / `released` / `analogMove` / reset baseline——
 * 及其校验。这是回放与存档要的输入状态，不是 AI 契约。
 * 旧透传面（snapshot/actions/act/reset 与 window 安装）已随 W-150 全删，不留 opt-in（D-025）。
 */

import type { AIGameControlSnapshot, ButtonName, DeterministicSnapshot, Vec2 } from './types.js';

const HELD_ACTIONS = new Set<string>(['up', 'down', 'left', 'right', 'guard']);

function finiteAxis(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

export function isAIGameControlSnapshot(value: unknown): value is AIGameControlSnapshot {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<AIGameControlSnapshot>;
  const validButtons = (buttons: unknown): buttons is ButtonName[] => Array.isArray(buttons)
    && Array.from(buttons).every(name => typeof name === 'string' && HELD_ACTIONS.has(name))
    && new Set(buttons).size === buttons.length;
  const held = state.held;
  const released = state.released;
  if (!validButtons(held) || !validButtons(released)) return false;
  const x = state.analogMove?.x;
  const y = state.analogMove?.y;
  return !held.some(name => released.includes(name))
    && typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1
    && typeof y === 'number' && Number.isFinite(y) && Math.abs(y) <= 1;
}

/**
 * 控制状态簿记：回放录制/重放与快照存取共用的 held/released/analogMove/reset baseline。
 * 行为与旧 aigame.ts 内嵌簿记逐字一致——`captureControl` 保持插入顺序（不排序）、
 * `restoreControl` 可收 null 并按 HELD_ACTIONS 白名单过滤、`captureResetBaseline`/
 * `restoreResetBaseline` 结构化克隆快照，指纹口径不变。
 */
export interface ControlStateBook {
  captureControl(): AIGameControlSnapshot;
  restoreControl(state: AIGameControlSnapshot | null): void;
  captureResetBaseline(): DeterministicSnapshot | null;
  restoreResetBaseline(snapshot: DeterministicSnapshot | null): void;
}

export function createControlStateBook(): ControlStateBook {
  let initial: DeterministicSnapshot | null = null;
  const held = new Set<ButtonName>();
  const released = new Set<ButtonName>();
  let analogMove: Vec2 = { x: 0, y: 0 };
  return {
    captureControl: () => ({
      held: [...held],
      analogMove: { ...analogMove },
      released: [...released],
    }),
    restoreControl: state => {
      held.clear();
      released.clear();
      analogMove = { x: 0, y: 0 };
      if (!state) return;
      for (const name of state.held) if (HELD_ACTIONS.has(name)) held.add(name);
      for (const name of state.released) if (HELD_ACTIONS.has(name)) released.add(name);
      analogMove = { x: finiteAxis(state.analogMove?.x), y: finiteAxis(state.analogMove?.y) };
    },
    captureResetBaseline: () => initial ? structuredClone(initial) : null,
    restoreResetBaseline: snapshot => {
      initial = snapshot ? structuredClone(snapshot) : null;
    },
  };
}
