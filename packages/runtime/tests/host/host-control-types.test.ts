/**
 * W-273 · HB-12 · 可选宿主控制面类型 · 编译期类型契约测试
 *
 * 断言主体在**编译期**：`tsc --noEmit` 红即本单红（门禁 2）。本文件里的 `expect` 只把
 * 类型层结论固化成运行期可见的布尔量（类型被擦除，运行期恒真——**故意如此**：
 * 真正的判据是编译通过与否）。
 *
 * 三引擎的控制面返回类型**不另建镜像**，而是经 `ReturnType<Provider['captureControl']>`
 * 从各引擎**已导出的 Provider 类**取真实类型（`import type`，编译期擦除，无运行时耦合、
 * 无新增 manifest 依赖）。
 */
import { describe, expect, it } from 'vitest';
import type { EnsoProvider } from '@mildwinter/enso';
import type { DecemberEnsoProvider } from '@mildwinter/december/enso';
import type { JanuaryEnsoProvider } from '@mildwinter/january/enso';
import type { NovemberEnsoProvider } from '@mildwinter/november/enso';
import type {
  EnsoHostControl,
  EnsoHostControlCapable,
  EnsoHostControlInput,
  EnsoHostControlIntent,
} from '../../src/index.js';

/** 键**存在**则类型为 `true`，否则 `never`（用于「必须存在」的断言）。 */
type AssertPresent<T, K extends string> = K extends keyof T ? true : never;
/** 键**缺席**则类型为 `true`，否则 `never`（用于「不得存在」的断言）。 */
type AssertAbsent<T, K extends string> = K extends keyof T ? never : true;
/** 可赋值则 `true`，否则 `false`（`false` 赋值给 `true` 常量 → 编译红）。 */
type Assignable<A, B> = A extends B ? true : false;

// ── 三引擎控制面返回类型（真实类型，非镜像） ─────────────────────────────
type NovControl = ReturnType<NovemberEnsoProvider['captureControl']>;
type JanControl = ReturnType<JanuaryEnsoProvider['captureControl']>;
type DecControl = ReturnType<DecemberEnsoProvider['captureControl']>;

// ── ① 公共 EnsoProvider 五方法不含控制面两方法 ───────────────────────────
const ensoNoCaptureControl: AssertAbsent<EnsoProvider, 'captureControl'> = true;
const ensoNoRestoreControl: AssertAbsent<EnsoProvider, 'restoreControl'> = true;

// ── ② 控制面类型本身不带五方法（它是扩展面，不是协议面） ─────────────────
const controlNoDescribe: AssertAbsent<EnsoHostControl, 'describe'> = true;
const controlNoSnapshot: AssertAbsent<EnsoHostControl, 'snapshot'> = true;
const controlNoActions: AssertAbsent<EnsoHostControl, 'actions'> = true;
const controlNoAct: AssertAbsent<EnsoHostControl, 'act'> = true;
const controlNoReset: AssertAbsent<EnsoHostControl, 'reset'> = true;

// ── ③ 三引擎控制面返回值可结构赋给公共可选接口 ───────────────────────────
const novAssignable: Assignable<NovControl, EnsoHostControl> = true;
const janAssignable: Assignable<JanControl, EnsoHostControl> = true;
const decAssignable: Assignable<DecControl, EnsoHostControl> = true;

/**
 * 反向断言的边界说明：`EnsoHostControl` 在**结构**上可赋给 `NovControl`（多余的可选字段
 * 不阻断赋值），真正被拒绝的是「新鲜字面量里塞引擎专属字段」——那一条见 §⑧ 的
 * `@ts-expect-error`。此处只把该事实固化为类型判断，避免误以为公共接口更宽。
 */
const publicIsStructurallyNarrower: Assignable<NovControl, EnsoHostControl> = true;

// ── ④ 引擎扩展字段：Dec 有、Nov/Jan 缺席（不伪造） ──────────────────────
const decHasPendingRpgIntents: AssertPresent<DecControl, 'pendingRpgIntents'> = true;
const novHasNoPendingRpgIntents: AssertAbsent<NovControl, 'pendingRpgIntents'> = true;
const janHasNoPendingRpgIntents: AssertAbsent<JanControl, 'pendingRpgIntents'> = true;

// ── ⑤ 公共固定部分：input 必填、三引擎同名同形 ──────────────────────────
const novInputAssignable: Assignable<NovControl['input'], EnsoHostControlInput> = true;
const janInputAssignable: Assignable<JanControl['input'], EnsoHostControlInput> = true;
const decInputAssignable: Assignable<DecControl['input'], EnsoHostControlInput> = true;

/** 缺可选字段不需补齐：只有 `input` 的最小控制面仍可赋给公共接口。 */
type MinimalControl = { readonly input: EnsoHostControlInput };
const minimalAssignable: Assignable<MinimalControl, EnsoHostControl> = true;

// ── ⑥ 能力面：两方法是**可选**扩展面，且三引擎 provider 可结构赋给 ─────────
const capableHasCaptureControl: AssertPresent<EnsoHostControlCapable, 'captureControl'> = true;
const capableHasRestoreControl: AssertPresent<EnsoHostControlCapable, 'restoreControl'> = true;
type CaptureIsOptional = {} extends Pick<EnsoHostControlCapable, 'captureControl'> ? true : false;
const captureControlIsOptional: CaptureIsOptional extends true ? true : never = true;

type NovProviderShape = Pick<NovemberEnsoProvider, 'captureControl' | 'restoreControl'>;
type JanProviderShape = Pick<JanuaryEnsoProvider, 'captureControl' | 'restoreControl'>;
type DecProviderShape = Pick<DecemberEnsoProvider, 'captureControl' | 'restoreControl'>;
const novProviderCapable: Assignable<NovProviderShape, EnsoHostControlCapable> = true;
const janProviderCapable: Assignable<JanProviderShape, EnsoHostControlCapable> = true;
const decProviderCapable: Assignable<DecProviderShape, EnsoHostControlCapable> = true;

// ── ⑦ 引擎额外能力不进控制面（Dec 的 getAIGameInput/restoreAIGameLook） ─────
const controlNoAIGameInput: AssertAbsent<EnsoHostControl, 'getAIGameInput'> = true;
const controlNoRestoreAIGameLook: AssertAbsent<EnsoHostControl, 'restoreAIGameLook'> = true;

// ── ⑧ 错误形状必须被编译期拒绝 ───────────────────────────────────────────
// @ts-expect-error held 必须是字符串数组，不能是裸字符串
const badHeld: EnsoHostControl = { input: { held: 'right', move: { x: 0, y: 0 }, look: { x: 0, y: 0 } } };
// @ts-expect-error held 的元素必须是字符串
const badHeldItem: EnsoHostControl = { input: { held: [1], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } } };
// @ts-expect-error move 必须同时有 x 与 y 两轴
const badMove: EnsoHostControl = { input: { held: [], move: { x: 0 }, look: { x: 0, y: 0 } } };
// @ts-expect-error look 必须同时有 x 与 y 两轴
const badLook: EnsoHostControl = { input: { held: [], move: { x: 0, y: 0 }, look: { x: 0 } } };
// @ts-expect-error input 是必填字段，缺席即错
const badNoInput: EnsoHostControl = {};
const badEngineExtra: EnsoHostControl = {
  input: { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } },
  // @ts-expect-error 公共接口不接受引擎专属的 getAIGameInput
  getAIGameInput: () => null,
};

// ── ⑨ 扩展字段的精确载荷走泛型参数（公共层不复制引擎枚举） ───────────────
interface DecEquipIntent {
  readonly kind: 'equip';
  readonly itemId: string;
}
const decPreciseLiteral: EnsoHostControl<DecEquipIntent> = {
  input: { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } },
  pendingRpgIntents: [{ kind: 'equip', itemId: 'sword' }],
};
const decMinimalLiteral: EnsoHostControl = {
  input: { held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } },
  pendingRpgIntents: [{ kind: 'equip' }],
};
const intentKindAssignable: Assignable<DecEquipIntent, EnsoHostControlIntent> = true;

describe('W-273 HB-12 · 可选宿主控制面类型（编译期契约）', () => {
  it('公共 EnsoProvider 五方法不含 captureControl/restoreControl', () => {
    expect(ensoNoCaptureControl).toBe(true);
    expect(ensoNoRestoreControl).toBe(true);
  });

  it('控制面类型不带五方法（是扩展面，不是协议面）', () => {
    expect([controlNoDescribe, controlNoSnapshot, controlNoActions, controlNoAct, controlNoReset]).toEqual([
      true, true, true, true, true,
    ]);
  });

  it('三引擎 captureControl() 返回值可结构赋给公共可选接口', () => {
    expect([novAssignable, janAssignable, decAssignable]).toEqual([true, true, true]);
    expect(publicIsStructurallyNarrower).toBe(true);
  });

  it('引擎扩展字段：Dec 有 pendingRpgIntents，Nov/Jan 缺席（不伪造）', () => {
    expect(decHasPendingRpgIntents).toBe(true);
    expect(novHasNoPendingRpgIntents).toBe(true);
    expect(janHasNoPendingRpgIntents).toBe(true);
  });

  it('公共固定部分 input 三家同名同形，缺可选字段不需补齐', () => {
    expect([novInputAssignable, janInputAssignable, decInputAssignable]).toEqual([true, true, true]);
    expect(minimalAssignable).toBe(true);
  });

  it('能力面：两方法是可选扩展面，三引擎 provider 可结构赋给', () => {
    expect(capableHasCaptureControl).toBe(true);
    expect(capableHasRestoreControl).toBe(true);
    expect(captureControlIsOptional).toBe(true);
    expect([novProviderCapable, janProviderCapable, decProviderCapable]).toEqual([true, true, true]);
  });

  it('引擎额外能力不进控制面（Dec 的 getAIGameInput/restoreAIGameLook）', () => {
    expect(controlNoAIGameInput).toBe(true);
    expect(controlNoRestoreAIGameLook).toBe(true);
  });

  it('扩展字段精确载荷走泛型参数；公共层不复制引擎枚举', () => {
    expect(decPreciseLiteral.pendingRpgIntents?.[0]?.itemId).toBe('sword');
    expect(decMinimalLiteral.pendingRpgIntents?.[0]?.kind).toBe('equip');
    expect(intentKindAssignable).toBe(true);
  });

  it('类型文件不产生任何运行时导出值（type-only）', async () => {
    const mod = await import('../../src/host/host-control.js');
    expect(Object.keys(mod)).toEqual([]);
  });
});
