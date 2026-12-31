/**
 * December 控制状态簿记（W-126-B：自旧 aigame.ts 摘出）。
 *
 * 只承载回放与存档需要的输入状态——`held` / `analogMove` / reset baseline——
 * 及其校验。这是回放与存档要的输入状态，不是 AI 契约。
 * 旧透传面（snapshot/actions/act/reset 与 window 安装）已随 W-126-B 全删，不留 opt-in（D-025）。
 * 摘除后 `held` / `analogMove` 的唯一写点是 `restoreControl`（经 restoreSnapshot / replay 到达）。
 */

import type { AIGameControlState, DeterministicSnapshot, Vec2 } from './types.js';

const HELD_ACTIONS = new Set<string>(['up', 'down', 'left', 'right', 'guard']);

export function validateAIGameControlState(value: unknown): asserts value is AIGameControlState {
  const state = value as Partial<AIGameControlState> | null | undefined;
  if (!state || !Array.isArray(state.held)
    || Array.from(state.held).some(name => typeof name !== 'string' || !HELD_ACTIONS.has(name))
    || new Set(state.held).size !== state.held.length) throw new Error('Invalid December AI control state');
  const analog = state.analogMove;
  if (!analog || typeof analog !== 'object'
    || ![analog.x, analog.y].every(axis => typeof axis === 'number' && Number.isFinite(axis) && axis >= -1 && axis <= 1)) {
    throw new Error('Invalid December AI control state');
  }
}

/**
 * 控制状态簿记：回放录制/重放与快照存取共用的 held/analogMove/reset baseline。
 * 行为与旧 aigame.ts 内嵌簿记逐字一致——`captureControl` 排序 held、
 * `captureResetBaseline`/`restoreResetBaseline` 结构化克隆快照，指纹口径不变。
 */
export interface ControlStateBook {
  captureControl(): AIGameControlState;
  restoreControl(state: AIGameControlState): void;
  captureResetBaseline(): DeterministicSnapshot | null;
  restoreResetBaseline(snapshot: DeterministicSnapshot | null): void;
}

export function createControlStateBook(): ControlStateBook {
  const held = new Set<string>();
  let analogMove: Vec2 = { x: 0, y: 0 };
  let initial: DeterministicSnapshot | null = null;
  return {
    captureControl: () => ({
      held: [...held].sort(),
      analogMove: { ...analogMove },
    }),
    restoreControl: state => {
      validateAIGameControlState(state);
      held.clear();
      for (const name of state.held) held.add(name);
      analogMove = { ...state.analogMove };
    },
    captureResetBaseline: () => initial ? structuredClone(initial) : null,
    restoreResetBaseline: snapshot => {
      initial = snapshot ? structuredClone(snapshot) : null;
    },
  };
}
