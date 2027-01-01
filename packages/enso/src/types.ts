/**
 * ENSO（恩索）· 协议层类型定义
 *
 * 本文件只声明协议，不依赖任何引擎、渲染、浏览器 API。
 * 依据：`docs/01-ENSO协议规范.md` v1.0
 *
 * 因果方向（不可倒置）：
 *   不是「有一个成熟栈，在它上面加 AI 接入层」
 *   而是「为了实现 ENSO，才建立了整个技术栈」
 */

/** 协议版本。与 Provider 不匹配时必须拒绝挂载。 */
export const ENSO_VERSION = '1.0' as const;

/**
 * 时间模型。
 *
 * - `turn-based`：状态只在决策点变化
 * - `realtime` ：状态连续变化，AI 作为输入源被周期性采样
 *
 * 协议只声明它，不试图统一它。
 */
export type EnsoTimeModel = 'turn-based' | 'realtime';

/** 游戏阶段。 */
export type EnsoPhase = 'playing' | 'won' | 'lost' | 'paused';

export interface EnsoStatus {
  readonly phase: EnsoPhase;
  /** 结束或暂停的原因，人类可读。 */
  readonly reason?: string;
}

/**
 * 观测：AI 决策的唯一输入。
 *
 * 三条不变量（见规范 §4.2）：
 *   1. 可 JSON 序列化（无函数、无类实例、无循环引用）
 *   2. 不含表现数据（颜色、纹理坐标、动画进度、粒子位置都不许出现）
 *   3. 是完整事实（只凭它就能推出 AI 该做什么）
 */
/**
 * 协议层帧号品牌类型（D-029 三 / W-147）。
 *
 * `EnsoSnapshot.frame` 是**协议面**的逻辑帧号（AI 看到的事实），与引擎运行时
 * `RunLoop.frame`（内部推进的帧计数）语义不同；品牌类型让二者不再只靠注释区分：
 * 普通 `number` 不能直接赋给 `EnsoSnapshot.frame`，仅 provider 在 `snapshot()` 出口
 * 做一次断言（`frame as EnsoFrame`）。
 *
 * 纯 TS 类型（`number & { brand }`），零运行时成本（无包装对象、无函数调用）。
 * **为什么不在引擎内部也品牌**：`frame` 参与大量乘加运算，全仓品牌会把编译器摩擦
 * 撒满每一层（D-029 三原话）；品牌只加在协议面，引擎内部继续用普通 number。
 */
declare const EnsoFrameBrand: unique symbol;

/** 协议层帧号（区别于引擎运行时帧计数 `RunLoop.frame`）。 */
export type EnsoFrame = number & { readonly [EnsoFrameBrand]: 'EnsoFrame' };

export interface EnsoSnapshot {
  /**
   * Provider 自己定义语义的逻辑时钟。
   *
   * ⚠️ 与 `RuntimeSnapshot.frame` 不是一回事（规范口径 3）：
   * 回合制下它是回合数，实时制下它通常等于逻辑帧号，但协议不保证相等。
   * **存档与回放不得混用两者。**
   */
  readonly frame: EnsoFrame;
  readonly status: EnsoStatus;
  readonly state: Readonly<Record<string, unknown>>;
}

/**
 * 行动：AI 可选的合法动作。
 *
 * `actions()` 返回的是「现在可以选的具体选项」，不是动作空间描述。
 */
export interface EnsoAction {
  /** 动作类型。必须出现在 `describe().actionKinds` 里。 */
  readonly kind: string;
  /** 参数。形状由 `kind` 决定。 */
  readonly params?: Readonly<Record<string, unknown>>;
  /** 人类可读描述，供 AI 理解与自我解释。 */
  readonly label?: string;
}

/**
 * 拒绝原因码（标准集）。
 *
 * 为什么标准化：AI 要能从拒绝中学习。
 * `not-available` 意味着「等」，`precondition` 意味着「去找条件」——
 * 笼统的 false 让 AI 学不到任何东西。
 *
 * 自定义原因必须以 `x-` 前缀。
 */
export type EnsoRejectReason =
  | 'not-playing'
  | 'unknown-kind'
  | 'not-available'
  | 'invalid-params'
  | 'precondition'
  | 'rate-limited'
  | `x-${string}`;

/**
 * 行动结果。
 *
 * ⚠️ 关键语义（规范口径 1）：`act()` **只返回受理结果**。
 * 意图在下一帧边界按确定顺序消费，实际效果通过下一帧 `snapshot()` diff 观察。
 * 因此 `ok: true` 不等于「效果已经发生」。
 */
export interface EnsoResult {
  readonly ok: boolean;
  /** 被拒绝时必有。 */
  readonly rejected?: EnsoRejectReason;
}

/** 元信息：AI 面对陌生游戏的第一份说明书。 */
export interface EnsoDescriptor {
  /** 稳定标识，用于跨版本比较。 */
  readonly id: string;
  /** 协议版本。不匹配必须拒绝挂载。 */
  readonly ensoVersion: string;
  readonly timeModel: EnsoTimeModel;
  /** 动作全集（静态）。运行时可用子集见 `actions()`。 */
  readonly actionKinds: readonly string[];
  /** 是否承诺确定性。做不到必须显式写 false，不允许沉默地不确定。 */
  readonly deterministic: boolean;
  /** 人类可读的规则摘要。 */
  readonly summary: string;
}

/** AI 采样节奏。属策略，必须能被记录。 */
export interface EnsoSamplingPolicy {
  /** 每 N 个逻辑帧采样一次。默认 1。 */
  readonly sampleEveryNthTick: number;
}

/**
 * ENSO 协议本体。
 *
 * 五个方法，一个不多一个不少：
 *   describe 我是谁 / snapshot 现在什么状态 / actions 我能做什么 /
 *   act 我要做这个 / reset 重开
 */
export interface EnsoProvider {
  describe(): EnsoDescriptor;
  snapshot(): EnsoSnapshot;
  actions(): readonly EnsoAction[];
  act(action: EnsoAction): EnsoResult;
  reset(options?: { readonly seed?: number }): void;
}
