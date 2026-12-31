/**
 * W-273 · HB-12 · 可选宿主控制面类型（**type-only**）
 *
 * 声明「宿主 ↔ 引擎」之间**可选**的结构化控制面契约，对应三引擎在 ENSO 五方法之外
 * 提供的 `captureControl()` / `restoreControl()`：
 *
 * - **本文件只声明类型，不产生任何运行时行为**：不新增导出值、不改 `EnsoProvider`
 *   五方法签名、不改 `guardLifecycle`/`dispose` 行为、不重写 `EnsoHostPump` 接口。
 * - `EnsoProvider` 的五个方法（describe / snapshot / actions / act / reset）**不含**
 *   `captureControl`/`restoreControl`。这两方法是各引擎的**可选扩展面**，宿主需要时按
 *   `EnsoHostControlCapable` 做能力探测，**不要求所有引擎都提供**。
 * - 三引擎现行实现（本单不改，仅声明其形状）：
 *   - November：`captureControl(): NovemberControlState` ＝ `{ input }`
 *   - January：`captureControl(): JanuaryControlState` ＝ `{ input }`
 *   - December：`captureControl(): DecemberControlState` ＝ `{ input, pendingRpgIntents? }`
 *
 * 字段口径（**按现行源码逐字核实**，未凭猜测书写）：
 *
 * - `input` 固定部分 ＝ W-238 `state.input` 新形，三家同名同形：
 *   `held: readonly string[]`（按住的持续类动作名，排序去重）、`move: {x,y}`（规范化摇杆，
 *   ∈ [-1,1]）、`look: {x,y}`（待消费朝向轴；November 无朝向轴恒为 `{x:0,y:0}`）。
 * - **引擎扩展字段**（如 December 的 `pendingRpgIntents`）为**可选**：仅当该引擎提供时需要，
 *   无则**缺席**（键不存在，而不是空数组）。November/January 不提供此字段，
 *   **不得为它们伪造**。
 * - December 额外的 `getAIGameInput()` / `restoreAIGameLook()` 属**引擎能力**
 *   （不在控制面类型内，也**不要求** November/January 伪造）。
 * - **旧形兼容路径不删除**（迁移期）：三引擎的 `restoreControl` 仍接受旧形
 *   `{ held, analogMove }`；本类型只描述**新形**，旧形请按各引擎
 *   `restoreControl(state: unknown)` 传入（该形不在类型契约内）。
 */

/**
 * 公共输入态投影（W-238 `state.input` 新形）。
 *
 * 三家引擎的 `EnsoInputProjection` 与本接口**同名同形**（逐字同构），
 * 因此三家的 `captureControl()` 返回值可**结构赋给**本类型，无需任何转换。
 */
export interface EnsoHostControlInput {
  /** 当前按住的持续类动作名；排序且去重；无按住为 `[]`。 */
  readonly held: readonly string[];
  /** 规范化后的持续模拟摇杆值（∈ [-1,1]）——只是摇杆；方向键的贡献在 `held` 里。 */
  readonly move: { readonly x: number; readonly y: number };
  /** 当前待消费的连续朝向轴值（∈ [-1,1]）；已消费归零或该引擎无朝向轴为 `{x:0,y:0}`。 */
  readonly look: { readonly x: number; readonly y: number };
}

/**
 * 引擎专属离散意图的**公共最小视图**：只保证 `kind` 存在。
 *
 * - 具体 `kind` 取值域与载荷字段**由各引擎自行定义**（如 December 的
 *   `equip` / `use` / `allocate` / `allocate-skill`），运行时层**不复制、不枚举**，
 *   以免形成第二份真值。
 * - 需要精确载荷时用泛型参数：例如 `EnsoHostControl<DecIntent>`（由使用方定义）。
 */
export interface EnsoHostControlIntent {
  /** 意图类别（引擎自定义）。 */
  readonly kind: string;
}

/**
 * 宿主控制面（可选扩展面）——`captureControl()` 的结构化形状。
 *
 * - `input` 为**公共固定部分**，三家引擎都有；
 * - 引擎扩展字段为**可选**：仅当该引擎提供时需要，无则**缺席**（键不存在）。
 *
 * @typeParam TIntent 引擎专属离散意图的元素类型；默认取公共最小视图
 *                   `EnsoHostControlIntent`（只保证 `kind` 存在）。
 */
export interface EnsoHostControl<TIntent = EnsoHostControlIntent> {
  /** 公共输入态投影（与 `snapshot().state.input` 同形同源，W-238）。 */
  readonly input: EnsoHostControlInput;
  /**
   * 引擎扩展：**未结算的离散意图队列**（仅 December 提供）。
   *
   * - 仅该引擎提供时需要；November/January **缺席此键**（不是空数组）。
   * - 本类型**不承诺**该字段一定存在，也**不要求**其他引擎伪造。
   */
  readonly pendingRpgIntents?: readonly TIntent[];
}

/**
 * 可选控制面能力面——宿主侧的能力探测接口。
 *
 * - 这两个方法**不在** `EnsoProvider` 五方法之内，是五方法之外的**可选扩展**；
 *   宿主须按能力探测使用（`capable.captureControl?.()`），不得假定所有引擎都提供。
 * - `restoreControl` 的入参刻意取 `unknown`：各引擎对旧形/新形/非法形状的
 *   校验与拒绝策略由引擎自己负责（宿主不预判）。
 */
export interface EnsoHostControlCapable<TIntent = EnsoHostControlIntent> {
  /** 捕获当前控制面状态（存档/回滚用）。缺席即该引擎不提供控制面。 */
  readonly captureControl?: () => EnsoHostControl<TIntent>;
  /** 由捕获到的控制面状态恢复（入参形状由引擎自行校验）。 */
  readonly restoreControl?: (state: unknown) => void;
}
