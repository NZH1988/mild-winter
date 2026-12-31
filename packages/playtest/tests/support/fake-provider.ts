/**
 * W-170 测试用假 Provider：只实现 ENSO 五方法，便于验证 runner 合同边界。
 * 不入公开 API；不在 src 内。
 */
import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoFrame,
  type EnsoPhase,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';

export interface FakeProviderOptions {
  readonly id?: string;
  /** 受理多少个动作后 won；null = 永不终局。 */
  readonly winAfterActs?: number | null;
  /** 受理多少个动作后 lost（reason=fake-lost）；null = 不因步数败。 */
  readonly loseAfterActs?: number | null;
  /** 初始即 paused（用于 fail-fast 测试）。 */
  readonly paused?: boolean;
  /** state.score（用于 score 记录测试）。 */
  readonly score?: number | null;
  /** 这些 kind 被 act 拒绝（unknown-kind）。 */
  readonly rejectKinds?: readonly string[];
  /** act 直接抛错（用于 provider-error 测试）。 */
  readonly throwOnAct?: boolean;
}

export class FakeProvider implements EnsoProvider {
  readonly id: string;
  readonly calls: string[] = [];
  readonly actionKinds = ['step', 'wait'] as const;
  private readonly opts: FakeProviderOptions;
  private frame = 0;
  private acts = 0;
  private phase: EnsoPhase = 'playing';

  constructor(opts: FakeProviderOptions = {}) {
    this.opts = opts;
    this.id = opts.id ?? 'fake';
    if (opts.paused === true) this.phase = 'paused';
  }

  describe(): EnsoDescriptor {
    this.calls.push('describe');
    return {
      id: this.id,
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based',
      actionKinds: [...this.actionKinds],
      deterministic: true,
      summary: 'FakeProvider（测试用；不是游戏）',
    };
  }

  snapshot(): EnsoSnapshot {
    this.calls.push('snapshot');
    const reason = this.phase === 'lost' ? 'fake-lost' : undefined;
    const score = this.opts.score ?? null;
    return {
      frame: this.frame as EnsoFrame,
      status: { phase: this.phase, ...(reason === undefined ? {} : { reason }) },
      state: {
        counter: this.frame,
        ...(score === null ? {} : { score }),
      },
    };
  }

  actions(): readonly EnsoAction[] {
    this.calls.push('actions');
    if (this.phase !== 'playing') return [];
    return this.actionKinds.map((kind) => ({ kind }));
  }

  act(action: EnsoAction): EnsoResult {
    this.calls.push('act');
    if (this.opts.throwOnAct === true) throw new Error('fake provider act exploded');
    if (this.phase !== 'playing') return { ok: false, rejected: 'not-playing' };
    if ((this.opts.rejectKinds ?? []).includes(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    if (!(this.actionKinds as readonly string[]).includes(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    this.frame += 1;
    this.acts += 1;
    if (this.opts.winAfterActs !== null && this.opts.winAfterActs !== undefined && this.acts >= this.opts.winAfterActs) {
      this.phase = 'won';
    } else if (this.opts.loseAfterActs !== null && this.opts.loseAfterActs !== undefined && this.acts >= this.opts.loseAfterActs) {
      this.phase = 'lost';
    }
    return { ok: true };
  }

  reset(_options?: { readonly seed?: number }): void {
    this.calls.push('reset');
    this.frame = 0;
    this.acts = 0;
    this.phase = this.opts.paused === true ? 'paused' : 'playing';
  }
}
