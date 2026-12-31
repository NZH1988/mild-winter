/**
 * 自写 Provider 模板 · 纯 ENSO 五方法骨架（W-288 · SB-04 custom）
 *
 * 用法：把本目录整套复制到 <你的游戏>/，改掉 src/provider.ts 里标了 TODO 的地方。
 * 复制后 import 路径不用动——`@mildwinter/enso` 由 pnpm workspace 解析。
 * 五方法定义见 docs/01-ENSO协议规范.md §4，类型见 packages/enso/src/types.ts。
 *
 * 本模板不绑定 December/November/January，只依赖 @mildwinter/enso，
 * 供自定义规则作者不必从别的引擎模板删接线。示例规则只做脚手架占位，
 * 不代表任何已完工玩法，请按需替换 state、动作与结算语义。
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
  type EnsoStatus,
  type EnsoTimeModel,
} from '@mildwinter/enso';

/** 动作全集（静态）。示例用极简计数规则，仅做脚手架占位，不冒称任何已完工玩法。 */
const KINDS = ['inc', 'reset-score'] as const;

export interface CustomProviderOptions {
  /** 初始种子；缺省取 0。有随机源时用 options.seed 复位受管随机源。 */
  readonly seed?: number;
}

/**
 * 自定义规则作者的纯逻辑 Provider 骨架。
 *
 * 示例规则：计数对决，inc 使分数 +1，reset-score 使分数归零；先到 10 分者胜。
 * ok 只表示「受理」，实际效果通过下一帧 snapshot() 的 diff 观察（ENSO 规范口径 1）。
 */
export class CustomProvider implements EnsoProvider {
  #score = 0;
  #frame = 0;
  #won = false;
  #seed: number | null = null;

  constructor(options: CustomProviderOptions = {}) {
    this.#seed = options.seed ?? null;
  }

  describe(): EnsoDescriptor {
    return {
      id: 'custom-provider',
      ensoVersion: ENSO_VERSION,
      timeModel: 'turn-based' as EnsoTimeModel,
      actionKinds: [...KINDS],
      deterministic: true,
      summary:
        '纯 ENSO 自写 Provider 骨架（示例：计数对决）。inc 使分数 +1，reset-score 使分数归零；先到 10 分者胜。这是 create-game --engine custom 的占位骨架，不代表任何已完工玩法，请按需替换 state、动作与结算语义。',
    };
  }

  snapshot(): EnsoSnapshot {
    return {
      frame: this.#frame as EnsoFrame,
      status: { phase: this.#won ? 'won' : 'playing' },
      state: {
        score: this.#score,
        target: 10,
        seed: this.#seed,
      },
    };
  }

  actions(): readonly EnsoAction[] {
    if (this.#won) return [];
    return KINDS.map((kind) => ({ kind, label: kind }));
  }

  act(action: EnsoAction): EnsoResult {
    if (this.#won) return { ok: false, rejected: 'not-playing' };
    if (
      typeof action.kind !== 'string' ||
      !(KINDS as readonly string[]).includes(action.kind)
    ) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    // 回合制：直接结算，效果在下一帧 snapshot() 可见。
    if (action.kind === 'inc') this.#score += 1;
    else if (action.kind === 'reset-score') this.#score = 0;
    this.#frame += 1;
    if (this.#score >= 10) this.#won = true;
    return { ok: true };
  }

  reset(options?: { readonly seed?: number }): void {
    this.#seed = options?.seed ?? this.#seed ?? 0;
    this.#score = 0;
    this.#frame = 0;
    this.#won = false;
  }
}

/** 唯一装配入口：五方法由 CustomProvider 实现，guardProvider 包一层快照出口守卫。 */
export function createCustomProvider(options?: CustomProviderOptions): EnsoProvider {
  return guardProvider(new CustomProvider(options), 'custom-provider-template');
}
