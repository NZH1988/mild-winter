/**
 * Frost Dash · 最小 AI：只通过 ENSO 协议面（describe/snapshot/actions/act/reset）玩到终局。
 * 参数类型是 EnsoProvider——无从读取隐藏状态，也不走任何 UI 私有通道。
 */
import type { EnsoProvider } from '@mildwinter/enso';
import { STEP_LIMIT, type ActionKind, type FrostView } from './game.js';

export type AiTarget = {
  readonly x: number;
  readonly y: number;
};

export type AiStepLog = {
  readonly frame: number;
  readonly action: ActionKind;
  readonly phase: string;
  readonly collected: number;
  readonly player: { readonly x: number; readonly y: number };
  readonly target: AiTarget | null;
  readonly accepted: boolean;
  readonly rejected?: string;
};

/** 纯函数：从快照事实选一个朝向最近信标的具体动作（同一状态必得同一结果）。 */
export function chooseAction(view: FrostView): { readonly kind: ActionKind; readonly target: AiTarget | null } {
  let target: AiTarget | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const beacon of view.beacons) {
    const distance = (beacon.x - view.playerX) ** 2 + (beacon.y - view.playerY) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      target = { x: beacon.x, y: beacon.y };
    }
  }
  if (target === null) return { kind: 'wait', target: null };
  const dx = target.x - view.playerX;
  const dy = target.y - view.playerY;
  const kind: ActionKind =
    Math.abs(dx) >= Math.abs(dy)
      ? dx > 0 ? 'right' : 'left'
      : dy > 0 ? 'down' : 'up';
  return { kind, target };
}

/** 驱动到终局；每一步都先 snapshot 再 actions 再 act，动作效果由下一快照 diff 观察。 */
export function driveToEnd(provider: EnsoProvider, seed: number, maxActions = STEP_LIMIT + 10): AiStepLog[] {
  provider.reset({ seed });
  const log: AiStepLog[] = [];
  for (let i = 0; i < maxActions; i += 1) {
    const before = provider.snapshot();
    if (before.status.phase !== 'playing') break;
    const available = provider.actions();
    if (available.length === 0) break;
    const view = before.state as unknown as FrostView;
    const { kind, target } = chooseAction(view);
    const result = provider.act({ kind, label: `AI ${kind}` });
    const after = provider.snapshot();
    const afterView = after.state as unknown as FrostView;
    log.push({
      frame: after.frame,
      action: kind,
      phase: after.status.phase,
      collected: afterView.collectedCount,
      player: { x: view.playerX, y: view.playerY },
      target,
      accepted: result.ok,
      ...(result.rejected !== undefined ? { rejected: result.rejected } : {}),
    });
    if (!result.ok) throw new Error(`frost-dash: AI 动作被拒绝 ${String(result.rejected)}`);
  }
  return log;
}
