/**
 * W-298 · K-38 ENSO 动作参数形状校验工具（可选装纯函数层）。
 *
 * 定位：
 * - 供游戏作者 / 测试 / 调用方在调用 `provider.act()` **之前**自查动作形状的可选工具；
 *   工具结果不自动替协议拒绝、不改 Provider 行为、不介入 `guardProvider` 既有拒绝语义，
 *   不得静默放宽或替代 `act()` 的正式参数校验。
 * - 纯函数、零依赖、浏览器安全（不引 `node:crypto`/`process`/`Buffer` 等 Node-only 能力）；
 *   不使用 `eval`/`new Function`/动态 import；无时间、随机与全局缓存，同输入同输出。
 * - 输入对象不被修改（只读校验，成功时 value 为输入的原引用返回、不复制深度内容）。
 *
 * K-38 教训锚点：把 `pressed` 写到 params 外顶层却被静默接受——action 级入口
 * `validateEnsoActionShape` 只允许顶层 `kind`/`params`/`label`，错层键会被明确报出。
 *
 * schema 为纯 JSON 描述，禁止函数（编译期 `EnsoParamSchema` 类型不含函数字段；
 * 运行时遇到函数值 schema 视为非法 schema 拒绝）。
 */

/** 参数 schema：键白名单由 `properties` 的键集定义。 */
export interface EnsoParamSchema {
  /** 每个允许键的类型与约束；不在其中的键即未知键。 */
  readonly properties: Readonly<Record<string, EnsoParamField>>;
  /** 是否拒绝未知键；缺省 `true`（K-38 口径：未知键默认拦截）。 */
  readonly rejectUnknownKeys?: boolean;
}

/** 单键字段约束。 */
export interface EnsoParamField {
  /** 至少支持 string / number / boolean / object / array。 */
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  /** 必填；缺省 `false`。 */
  readonly required?: boolean;
  /** 枚举约束（可选）。 */
  readonly enum?: readonly (string | number | boolean | null)[];
  /** 数值 min/max（仅 `type: 'number'` 且值为有限数时检查）。 */
  readonly min?: number;
  readonly max?: number;
  /** 数值必须为整数（仅 `type: 'number'`；缺省不要求）。 */
  readonly integer?: boolean;
  /** 人性化描述，仅用于拼 hint。 */
  readonly description?: string;
}

/** action 级 schema：按 kind 映射 params schema；未配置 kind 不误拒。 */
export interface EnsoActionSchemaMap {
  /** kind → params schema。 */
  readonly kinds: Readonly<Record<string, EnsoParamSchema>>;
  /** 未配置 kind 的处理：`'pass'`（缺省）原样通过不误拒；`'reject'` 报 `unknown-kind-schema`。 */
  readonly unregisteredKinds?: 'pass' | 'reject';
}

/** 校验成功：`value` 为通过校验的原值（原引用返回、不复制深度内容）。 */
export type EnsoParamValid = { readonly ok: true; readonly value: Record<string, unknown> };
/** 校验失败：`code` 确定性、`hint` 指出出错键名与期望类型/取值；结构/层级类错误另给正确层级示例。 */
export type EnsoParamInvalid = { readonly ok: false; readonly code: EnsoParamErrorCode; readonly hint: string };
export type EnsoParamResult = EnsoParamValid | EnsoParamInvalid;

export type EnsoParamErrorCode =
  | 'schema-invalid'
  | 'not-an-object'
  | 'required-missing'
  | 'unknown-key'
  | 'type-mismatch'
  | 'not-finite-number'
  | 'not-integer'
  | 'enum-mismatch'
  | 'min-violated'
  | 'max-violated'
  | 'unknown-kind-schema';

export type EnsoActionErrorCode =
  | EnsoParamErrorCode
  | 'action-not-an-object'
  | 'action-unknown-top-level-key'
  | 'action-kind-not-string'
  | 'action-params-not-object';

const ALLOWED_TOP_LEVEL_KEYS = ['kind', 'params', 'label'] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 运行时 schema 自检：非对象、空、含函数值（禁代码执行面）即拒。 */
function checkSchema(schema: EnsoParamSchema): string | null {
  if (!isPlainObject(schema)) return 'schema 必须是纯 JSON 对象';
  if (!isPlainObject(schema.properties)) return 'schema.properties 必须是对象';
  for (const [key, field] of Object.entries(schema.properties)) {
    if (typeof field !== 'object' || field === null) return `schema.properties.${key} 必须是对象`;
    const f = field as EnsoParamField;
    if (typeof f.type !== 'string' || !['string', 'number', 'boolean', 'object', 'array'].includes(f.type)) {
      return `schema.properties.${key}.type 必须是 string/number/boolean/object/array 之一`;
    }
    if (f.enum !== undefined && !Array.isArray(f.enum)) return `schema.properties.${key}.enum 必须是数组`;
    if (f.min !== undefined && typeof f.min !== 'number') return `schema.properties.${key}.min 必须是数字`;
    if (f.max !== undefined && typeof f.max !== 'number') return `schema.properties.${key}.max 必须是数字`;
  }
  return null;
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

/**
 * 校验 params 形状（W-298 主入口）。
 *
 * 确定性、只读：不改输入、不共享校验中间态；返回 `{ ok: true, value }`（value 即输入 params
 * 的原引用，调用方可直接用于 `act`）或 `{ ok: false, code, hint }`（hint 含出错键名、
 * 期望类型/取值与正确层级示例，可直接回喂 AI 纠正）。
 */
export function validateEnsoActionParams(schema: EnsoParamSchema, params: unknown): EnsoParamResult {
  const schemaErr = checkSchema(schema);
  if (schemaErr) return { ok: false, code: 'schema-invalid', hint: `${schemaErr}（错误发生在 schema 定义本身，不是 params）` };
  if (!isPlainObject(params)) {
    return {
      ok: false, code: 'not-an-object',
      hint: `params 必须是键值对象，实际收到 ${typeName(params)}（${JSON.stringify(params)?.slice(0, 60) ?? 'unserializable'}）。正确层级示例：act({ kind: 'drive', params: { throttle: 0.8 } })——参数放在 action.params 内。`,
    };
  }
  const rejectUnknown = schema.rejectUnknownKeys !== false;
  const props = schema.properties;
  // 先查必填（确定性顺序：properties 定义序）
  for (const [key, field] of Object.entries(props)) {
    const f = field as EnsoParamField;
    if (f.required && !(key in params)) {
      return {
        ok: false, code: 'required-missing',
        hint: `缺少必填键 "${key}"（期望类型 ${f.type}${f.description ? `：${f.description}` : ''}）。正确层级示例：params: { ...${key}: <${f.type}> }。`,
      };
    }
  }
  // 再逐键检查（同样按 properties 序检查已知键，再按 params 键序查未知键）
  for (const [key, field] of Object.entries(props)) {
    const f = field as EnsoParamField;
    if (!(key in params)) continue;
    const v = params[key];
    if (typeName(v) !== f.type) {
      return {
        ok: false, code: 'type-mismatch',
        hint: `键 "${key}" 期望类型 ${f.type}，实际 ${typeName(v)}（${JSON.stringify(v)?.slice(0, 60) ?? 'unserializable'}）。正确写法示例：params: { ${key}: <${f.type}>${f.description ? `，${f.description}` : ''} }。`,
      };
    }
    if (f.type === 'number') {
      const n = v as number;
      if (!Number.isFinite(n)) {
        return { ok: false, code: 'not-finite-number', hint: `键 "${key}" 必须是有限数字，实际 ${String(n)}（NaN/Infinity 不可序列化，协议侧也会拒绝）。` };
      }
      if (f.integer && !Number.isInteger(n)) {
        return { ok: false, code: 'not-integer', hint: `键 "${key}" 必须是整数，实际 ${String(n)}。` };
      }
      if (f.min !== undefined && n < f.min) {
        return { ok: false, code: 'min-violated', hint: `键 "${key}" 不得小于 ${String(f.min)}，实际 ${String(n)}。` };
      }
      if (f.max !== undefined && n > f.max) {
        return { ok: false, code: 'max-violated', hint: `键 "${key}" 不得大于 ${String(f.max)}，实际 ${String(n)}。` };
      }
    }
    if (f.enum) {
      const okEnum = f.enum.some((e) => e === v);
      if (!okEnum) {
        return {
          ok: false, code: 'enum-mismatch',
          hint: `键 "${key}" 只允许枚举值 [${f.enum.map((e) => JSON.stringify(e)).join(', ')}]，实际 ${JSON.stringify(v) ?? String(v)}。`,
        };
      }
    }
  }
  if (rejectUnknown) {
    const known = new Set(Object.keys(props));
    for (const key of Object.keys(params)) {
      if (!known.has(key)) {
        const nearest = Object.keys(props).find((k) => k.toLowerCase() === key.toLowerCase());
        const nearHint = nearest ? `（是否想写 "${nearest}"？注意大小写）` : '';
        return {
          ok: false, code: 'unknown-key',
          hint: `未知键 "${key}"${nearHint}：当前 schema 只允许 [${Object.keys(props).join(', ')}]。若该参数确属 action 级字段，注意它应放在 action 顶层而非 params 内；schema 未声明即拒绝。`,
        };
      }
    }
  }
  return { ok: true, value: params };
}

/**
 * action 级薄入口（W-298 第二交付）：只允许顶层 `kind`/`params`/`label`。
 *
 * 覆盖 K-38 教训：把 `pressed`（等本应属于 params 的键）写到 action 顶层会被此处明确报
 * `action-unknown-top-level-key`，而不是被协议静默接受。`params` 按 schema 校验；
 * 未配置 kind 按 `unregisteredKinds` 处理（缺省 `'pass'` 不误拒，值原样返回）。
 *
 * 本入口只读、不改 Provider 行为、不介入协议拒绝，仅作为调用方可选自查工具。
 */
export function validateEnsoActionShape(
  schemaMap: EnsoActionSchemaMap,
  action: unknown,
): EnsoParamResult | { readonly ok: false; readonly code: EnsoActionErrorCode; readonly hint: string } {
  if (!isPlainObject(schemaMap) || !isPlainObject(schemaMap.kinds)) {
    return { ok: false, code: 'schema-invalid', hint: 'schemaMap.kinds 必须是对象（kind → params schema）' };
  }
  if (!isPlainObject(action)) {
    return {
      ok: false, code: 'action-not-an-object',
      hint: `action 必须是 { kind, params?, label? } 对象，实际收到 ${typeName(action)}。正确层级示例：{ kind: 'press', params: { pressed: true } }——参数放 params 内，不放顶层。`,
    };
  }
  for (const key of Object.keys(action)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.includes(key as (typeof ALLOWED_TOP_LEVEL_KEYS)[number])) {
      const misplaced = schemaMap.kinds[action.kind as string]?.properties[key] !== undefined;
      return {
        ok: false, code: 'action-unknown-top-level-key',
        hint: `action 顶层不允许键 "${key}"（只允许 kind/params/label）${misplaced ? `——schema 显示该键属于 params，正确层级示例：{ kind: '${String(action.kind)}', params: { ${key}: ... } }` : '。自定义顶层字段不被协议接受，参数一律放 params 内'}。`,
      };
    }
  }
  if (typeof action.kind !== 'string') {
    return { ok: false, code: 'action-kind-not-string', hint: `action.kind 必须是字符串，实际 ${typeName(action.kind)}。` };
  }
  const schema = schemaMap.kinds[action.kind];
  if (schema === undefined) {
    if ((schemaMap.unregisteredKinds ?? 'pass') === 'reject') {
      return { ok: false, code: 'unknown-kind-schema', hint: `kind "${action.kind}" 未配置 params schema 且 unregisteredKinds='reject'。` };
    }
    // 未配置 kind 不误拒：值原样通过（params 也原样，不做形状判断）
    return { ok: true, value: action as Record<string, unknown> };
  }
  if (action.params !== undefined && !isPlainObject(action.params)) {
    return {
      ok: false, code: 'action-params-not-object',
      hint: `action.params 必须是键值对象，实际收到 ${typeName(action.params)}。正确层级示例：{ kind: '${action.kind}', params: { ... } }。`,
    };
  }
  const result = validateEnsoActionParams(schema, action.params ?? {});
  if (result.ok) return { ok: true, value: action as Record<string, unknown> };
  // 失败 hint 重申正确层级（params 错误发生在 params 内）
  return { ok: false, code: result.code, hint: `kind "${action.kind}" 的 params 校验失败：${result.hint}` };
}
