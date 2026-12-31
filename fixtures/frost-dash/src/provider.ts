/**
 * Frost Dash · ENSO 五方法接线。
 *
 * 时间模型 turn-based：每个决策点就是一个固定步；act() 受理后由宿主推进 engine.step，
 * 但为了给 AI 一个"下一帧边界即可 diff"的清晰契约，这里采用 quickstart §3 回合制
 * 口径——决策点即帧边界，act() 结算一步并立即发布新快照。
 */
import {
  ENSO_VERSION,
  guardProvider,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import {
  ACTION_KINDS,
  FrostGame,
  STEP_LIMIT,
  STEP_SECONDS,
  type ActionKind,
} from './game.js';

const LABELS: Readonly<Record<ActionKind, string>> = {
  right: '向右移动一固定步',
  left: '向左移动一固定步',
  up: '向上（世界 -Y）移动一固定步',
  down: '向下（世界 +Y）移动一固定步',
  wait: '原地等待一固定步',
};

export class FrostProvider implements EnsoProvider {
  readonly game: FrostGame;

  constructor(seedOrGame: number | FrostGame = 1) {
    this.game = typeof seedOrGame === 'number' ? new FrostGame(seedOrGame) : seedOrGame;
  }

  describe(): EnsoDescriptor {
    return {
      id: 'frost-dash',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based',
      actionKinds: [...ACTION_KINDS],
      deterministic: true,
      summary: [
        'Frost Dash：12×12 等距冰原，玩家从 (3,3) 格出生。',
        '集齐 3 枚霜火信标即胜；400 个固定步内未集齐即负。',
        '动作 right/left/up/down/wait 各推进一固定步（1/60 秒）；非 wait 沿世界轴移动。',
        '玩家中心距未拾取信标 ≤40 世界单位即自动收集（集合出口按 id 排序）。',
        '采样节奏：每个决策点一步；重复动作逐步排队，逐步结算；不做去重。',
        '失焦不补步；同 seed 的 reset() 必得同一开局。',
      ].join(' '),
    };
  }

  snapshot(): EnsoSnapshot {
    const view = this.game.view();
    return {
      frame: this.game.frame as EnsoFrame,
      status: {
        phase: this.game.phase,
        ...(this.game.reason !== undefined ? { reason: this.game.reason } : {}),
      },
      state: view,
    };
  }

  actions(): readonly EnsoAction[] {
    if (this.game.phase !== 'playing') return [];
    return ACTION_KINDS.map((kind) => ({ kind, label: LABELS[kind] }));
  }

  act(action: EnsoAction): EnsoResult {
    if (this.game.phase !== 'playing') return { ok: false, rejected: 'not-playing' };
    if (!(ACTION_KINDS as readonly string[]).includes(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    this.game.step(action.kind as ActionKind);
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    this.game.reset(options?.seed ?? this.game.seed);
  }

  /** 非协议面：供渲染层读取真实渲染所需的 GameState（只读使用）。 */
  get engineState() {
    return this.game.engine.state;
  }
}

/** 唯一装配入口：快照出口守卫在挂载点包一层（协议面之外的方法仍可转发调用）。 */
export function createFrostProvider(seedOrGame?: number | FrostGame): FrostProvider {
  return guardProvider(new FrostProvider(seedOrGame), 'frost-dash');
}

export { STEP_LIMIT, STEP_SECONDS };
