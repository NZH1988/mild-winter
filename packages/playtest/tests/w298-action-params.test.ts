/**
 * W-298 · K-38 动作参数形状校验工具测试。
 * 覆盖：合法自定义参数、未知键、键名笔误、缺必填、类型不符、enum/min/max、
 * params.pressed 正确层级、顶层 pressed 错层（K-38 锚点）、未配置 kind 不误拒、
 * 输入不可变、重复调用同结果、schema 禁函数（编译期 + 运行时）。
 */
import { describe, expect, it } from 'vitest';
import {
  validateEnsoActionParams,
  validateEnsoActionShape,
  type EnsoParamField,
  type EnsoParamSchema,
} from '../src/action-params.js';

const driveSchema: EnsoParamSchema = {
  properties: {
    throttle: { type: 'number', required: true, min: -1, max: 1, description: '油门 -1..1' },
    steer: { type: 'number', min: -1, max: 1 },
    brake: { type: 'number', min: 0, max: 1 },
    mode: { type: 'string', enum: ['cruise', 'sport', 'eco'] },
    boost: { type: 'boolean' },
    waypoints: { type: 'array' },
    meta: { type: 'object' },
  },
};

describe('W-298 validateEnsoActionParams', () => {
  it('合法自定义参数 100% 通过且值原样', () => {
    const params = { throttle: 0.8, steer: -0.2, mode: 'sport', boost: true, waypoints: [1, 2], meta: { tag: 'x' } };
    const r = validateEnsoActionParams(driveSchema, params);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(params); // 原引用返回
  });

  it('未知键被拦截且 hint 报键名与白名单', () => {
    const r = validateEnsoActionParams(driveSchema, { throttle: 0.5, nitro: 9 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('unknown-key');
      expect(r.hint).toContain('nitro');
      expect(r.hint).toContain('throttle');
    }
  });

  it('键名笔误给大小写近似提示', () => {
    const r = validateEnsoActionParams(driveSchema, { throttle: 0.5, Throttle: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('unknown-key');
      expect(r.hint).toContain('throttle');
    }
  });

  it('缺必填报 required-missing 并指明键名与期望类型', () => {
    const r = validateEnsoActionParams(driveSchema, { steer: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('required-missing');
      // hint 必须显式点名缺失键（「缺少必填键 "<key>"」格式），不能只靠示例含键名蒙混
      expect(r.hint).toMatch(/缺少必填键 "throttle"/);
      expect(r.hint).toContain('number');
    }
  });

  it('类型不符报 type-mismatch（string 位置给 number 等）', () => {
    const r = validateEnsoActionParams(driveSchema, { throttle: 'fast' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('type-mismatch');
      expect(r.hint).toContain('throttle');
      expect(r.hint).toContain('number');
    }
  });

  it('枚举不符报 enum-mismatch 且列出允许值', () => {
    const r = validateEnsoActionParams(driveSchema, { throttle: 0.5, mode: 'turbo' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('enum-mismatch');
      expect(r.hint).toContain('cruise');
    }
  });

  it('min/max 违反分别报 min-violated / max-violated', () => {
    const low = validateEnsoActionParams(driveSchema, { throttle: -2 });
    const high = validateEnsoActionParams(driveSchema, { throttle: 1.5 });
    expect(low.ok).toBe(false);
    expect(high.ok).toBe(false);
    if (!low.ok) expect(low.code).toBe('min-violated');
    if (!high.ok) expect(high.code).toBe('max-violated');
  });

  it('非有限数与整数约束', () => {
    const nan = validateEnsoActionParams(driveSchema, { throttle: Number.NaN });
    expect(nan.ok).toBe(false);
    if (!nan.ok) expect(nan.code).toBe('not-finite-number');
    const intSchema: EnsoParamSchema = { properties: { count: { type: 'number', integer: true } } };
    const half = validateEnsoActionParams(intSchema, { count: 1.5 });
    expect(half.ok).toBe(false);
    if (!half.ok) expect(half.code).toBe('not-integer');
  });

  it('params 非（纯）对象报 not-an-object 并给正确层级示例', () => {
    for (const bad of ['fast', [1, 2], null, 42]) {
      const r = validateEnsoActionParams(driveSchema, bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('not-an-object');
    }
  });

  it('rejectUnknownKeys=false 时未知键放行（可配选项）', () => {
    const openSchema: EnsoParamSchema = { properties: { a: { type: 'number' } }, rejectUnknownKeys: false };
    const r = validateEnsoActionParams(openSchema, { a: 1, extra: 'ok' });
    expect(r.ok).toBe(true);
  });

  it('输入不可变：校验后原对象逐字节不变', () => {
    const params = { throttle: 0.5, junk: 1 };
    const before = JSON.stringify(params);
    validateEnsoActionParams(driveSchema, params);
    expect(JSON.stringify(params)).toBe(before);
  });

  it('重复调用同输入同输出（确定性）', () => {
    const p = { throttle: 0.5, mode: 'eco' };
    const r1 = validateEnsoActionParams(driveSchema, p);
    const r2 = validateEnsoActionParams(driveSchema, p);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });

  it('properties 非对象拒：properties 为 null → schema-invalid', () => {
    const evilSchema = { properties: null } as unknown as EnsoParamSchema;
    const r = validateEnsoActionParams(evilSchema, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('schema-invalid');
  });

  it('运行时函数 schema 拒：properties 键值本身为函数 → schema-invalid（S-2 锁定路径）', () => {
    // 模拟绕过类型层的运行时注入：schema.properties 的键值是函数（非 EnsoParamField）
    const fnSchema = {
      properties: {
        cb: (() => true) as unknown as EnsoParamField,
      },
    } as unknown as EnsoParamSchema;
    const r = validateEnsoActionParams(fnSchema, {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('schema-invalid');
      expect(r.hint).toContain('cb');
    }
    // 再测同型：properties 整体为函数
    const fnPropsSchema = { properties: (() => ({})) as unknown as EnsoParamSchema['properties'] } as unknown as EnsoParamSchema;
    const r2 = validateEnsoActionParams(fnPropsSchema, {});
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe('schema-invalid');
  });

  it('编译期断言：schema 不接受函数字段（@ts-expect-error）', () => {
    // @ts-expect-error —— EnsoParamField.type 只允许 'string'|'number'|'boolean'|'object'|'array'，函数被类型层拒绝
    const badField: EnsoParamField = { type: () => true };
    const schema = { properties: { bad: badField } };
    // 运行时同样拒（type 非法字符串）
    const r = validateEnsoActionParams(schema as unknown as EnsoParamSchema, { bad: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('schema-invalid');
  });
});

describe('W-298 validateEnsoActionShape（action 级薄入口）', () => {
  const schemaMap = {
    kinds: {
      press: { properties: { pressed: { type: 'boolean' as const, required: true } } },
      drive: driveSchema,
    },
  };

  it('params.pressed 正确层级通过（K-38 正例）', () => {
    const r = validateEnsoActionShape(schemaMap, { kind: 'press', params: { pressed: true } });
    expect(r.ok).toBe(true);
  });

  it('顶层 pressed 错层被明确拦截（K-38 锚点）', () => {
    const r = validateEnsoActionShape(schemaMap, { kind: 'press', pressed: false });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('action-unknown-top-level-key');
      expect(r.hint).toContain('pressed');
      expect(r.hint).toContain('params');
    }
  });

  it('只允许顶层 kind/params/label：label 合法、其它拒', () => {
    const ok = validateEnsoActionShape(schemaMap, { kind: 'press', params: { pressed: true }, label: '按下去' });
    expect(ok.ok).toBe(true);
    const bad = validateEnsoActionShape(schemaMap, { kind: 'press', params: { pressed: true }, secret: 1 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('action-unknown-top-level-key');
  });

  it('未配置 kind 不误拒（默认 pass，值原样）', () => {
    const custom = { kind: 'wild-custom-move', params: { whatever: [1, { deep: true }] } };
    const r = validateEnsoActionShape(schemaMap, custom);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(custom as unknown as Record<string, unknown>);
  });

  it('unregisteredKinds=reject 时未配置 kind 显式报 unknown-kind-schema', () => {
    const r = validateEnsoActionShape({ kinds: {}, unregisteredKinds: 'reject' }, { kind: 'mystery' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('unknown-kind-schema');
  });

  it('kind 非字符串与 params 非对象分别报错', () => {
    const k = validateEnsoActionShape(schemaMap, { kind: 42 });
    expect(k.ok).toBe(false);
    if (!k.ok) expect(k.code).toBe('action-kind-not-string');
    const p = validateEnsoActionShape(schemaMap, { kind: 'drive', params: 'go' });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.code).toBe('action-params-not-object');
  });

  it('输入不可变 + 重复调用确定性（action 级）', () => {
    const action = { kind: 'press', pressed: false };
    const before = JSON.stringify(action);
    const r1 = validateEnsoActionShape(schemaMap, action);
    const r2 = validateEnsoActionShape(schemaMap, action);
    expect(JSON.stringify(action)).toBe(before);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });
});
