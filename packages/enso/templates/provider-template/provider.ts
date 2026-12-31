/**
 * Provider 模板 · 最小可跑骨架
 *
 * 用法：把本文件复制到 <你的游戏>/src/provider.ts，改掉标了 TODO 的地方。
 * 复制后 import 路径不用动——`@mildwinter/enso` 由 pnpm workspace 解析。
 * 五方法定义见 docs/01-ENSO协议规范.md §4，类型见 packages/enso/src/types.ts。
 */

import {
  ENSO_VERSION,
  type EnsoAction,
  type EnsoDescriptor,
  type EnsoProvider,
  type EnsoResult,
  type EnsoSnapshot,
} from '@mildwinter/enso';

// TODO：换成你的动作全集。KINDS 是静态全集，describe().actionKinds 与 actions() 都从这里出。
const KINDS = ['inc', 'double'] as const;

export class CounterProvider implements EnsoProvider {
  #score = 0;
  #frame = 0;
  #won = false;

  describe(): EnsoDescriptor {
    return {
      id: 'my-counter',                 // TODO：稳定唯一 id，跨版本不变
      ensoVersion: ENSO_VERSION,        // 照抄这一行，不要写死 '1.0'
      timeModel: 'turn-based',          // TODO：实时游戏填 'realtime'
      actionKinds: [...KINDS],          // 必须与 KINDS 完全一致
      deterministic: true,              // 做不到就如实写 false，不许沉默地不确定
      summary: '计数对决：每回合 inc 加 1 分、double 分数翻倍；先到 10 分者胜。', // TODO：写明规则、采样节奏、重复动作策略
    };
  }

  snapshot(): EnsoSnapshot {
    // 逐字段显式构造：不写 ...spread，不放颜色/纹理/坐标/动画等表现数据。
    return {
      frame: this.#frame,               // 逻辑时钟：回合制 = 回合数
      status: { phase: this.#won ? 'won' : 'playing' },
      state: {
        score: this.#score,             // TODO：换成你的完整事实
        target: 10,
      },
    };
  }

  actions(): readonly EnsoAction[] {
    if (this.#won) return [];           // 空数组 = 当前无事可做，不是错误
    return KINDS.map((kind) => ({ kind, label: kind })); // TODO：按当前状态枚举可执行动作
  }

  act(action: EnsoAction): EnsoResult {
    if (this.#won) return { ok: false, rejected: 'not-playing' };
    if (!(KINDS as readonly string[]).includes(action.kind)) {
      return { ok: false, rejected: 'unknown-kind' };
    }
    // 回合制：这里直接结算；实时制改为投递意图、下一帧边界消费（见 bouncing-ball 样例）。
    if (action.kind === 'inc') this.#score += 1;
    else if (action.kind === 'double') this.#score *= 2;
    this.#frame += 1;
    if (this.#score >= 10) this.#won = true;
    return { ok: true };                // ok 只表示受理，效果由下一帧 snapshot() 观察
  }

  reset(options?: { readonly seed?: number }): void {
    void options;                       // TODO：有随机源时用 options.seed 复位受管随机源
    this.#score = 0;
    this.#frame = 0;
    this.#won = false;
  }
}
