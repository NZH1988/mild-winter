import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  JANUARY_3D_RIG_CONTRACT_VERSION,
  JANUARY_3D_RIG_UNIFORMS,
  directionFrom,
  evaluateRigFactor,
  prepareLighting3D,
} from '../../src/renderer/lighting-contract.js';
import type { LightRig, PreparedLighting3D, RenderOptions } from '../../src/index.js';

interface GoldenPrepareVector {
  name: string;
  rig: unknown;
  expect: null | {
    ambient: readonly number[];
    directional: null | { direction: readonly number[]; color: readonly number[] };
  };
}
interface GoldenDirectionVector {
  name: string;
  input: readonly number[];
  expect: readonly number[];
}
interface GoldenFactorVector {
  name: string;
  rig: unknown;
  normal: readonly number[];
  unlit?: boolean;
  expect: readonly number[];
}
interface GoldenData {
  schema: string;
  contractVersion: string;
  tolerance: number;
  prepare: GoldenPrepareVector[];
  directionFrom: GoldenDirectionVector[];
  factors: GoldenFactorVector[];
}

const golden = JSON.parse(readFileSync(
  new URL('./lighting-3d-golden.json', import.meta.url),
  'utf8',
)) as GoldenData;

function triple(values: readonly number[]): readonly [number, number, number] {
  return [values[0]!, values[1]!, values[2]!];
}

function expectCloseTriple(actual: readonly number[], expected: readonly number[], tolerance = golden.tolerance): void {
  expect(actual).toHaveLength(3);
  expect(expected).toHaveLength(3);
  for (let index = 0; index < 3; index++) {
    expect(Math.abs(actual[index]! - expected[index]!)).toBeLessThanOrEqual(tolerance);
  }
}

function expectThrows(fn: () => unknown, name: 'TypeError' | 'RangeError', message: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(name === 'TypeError' ? TypeError : RangeError);
  expect((caught as Error).message).toBe(message);
}

describe('W-210 · January 3D 最小表现协议 · 黄金向量（W-209 冻结面）', () => {
  it('夹具元信息：schema/契约版本/tolerance 与 W-210 冻结一致', () => {
    expect(golden.schema).toBe('january-3d-lighting-vectors/1');
    expect(golden.contractVersion).toBe(JANUARY_3D_RIG_CONTRACT_VERSION);
    expect(golden.tolerance).toBe(1e-9);
    expect(golden.prepare).toHaveLength(7);
    expect(golden.directionFrom).toHaveLength(5);
    expect(golden.factors).toHaveLength(13);
    expect(JANUARY_3D_RIG_UNIFORMS).toEqual({
      enabled: 'uRigEnabled',
      ambient: 'uRigAmbient',
      direction: 'uRigDirection',
      color: 'uRigColor',
    });
  });

  it('prepare 黄金向量：默认值/单位/color×intensity/关灯逐条一致', () => {
    for (const vector of golden.prepare) {
      const actual = prepareLighting3D(vector.rig);
      if (vector.expect === null) {
        expect(actual, vector.name).toBeNull();
        continue;
      }
      expect(actual, vector.name).not.toBeNull();
      const prepared = actual as PreparedLighting3D;
      expectCloseTriple(prepared.ambient, vector.expect.ambient);
      if (vector.expect.directional === null) {
        expect(prepared.directional, vector.name).toBeNull();
      } else {
        expect(prepared.directional, vector.name).not.toBeNull();
        expectCloseTriple(prepared.directional!.direction, vector.expect.directional.direction);
        expectCloseTriple(prepared.directional!.color, vector.expect.directional.color);
      }
    }
  });

  it('directionFrom 黄金向量：三维归一化（x/y/z 全参与）', () => {
    for (const vector of golden.directionFrom) {
      const actual = directionFrom(vector.input[0]!, vector.input[1]!, vector.input[2]!);
      expectCloseTriple(actual, vector.expect, 1e-12);
    }
  });

  it('q 因子黄金向量：中性/关灯/dir-only 满白钳制/低 ambient 见光/背光/grazing/unlit', () => {
    for (const vector of golden.factors) {
      const prepared = prepareLighting3D(vector.rig);
      const actual = evaluateRigFactor(triple(vector.normal), prepared, vector.unlit === true);
      expectCloseTriple(actual, vector.expect);
    }
  });

  it('可观察门限：{} 与 null 都 q=1；满白 ambient + 方向光 q=1；directional.intensity=0 只剩 ambient', () => {
    const active: LightRig = {
      ambient: [0.5, 0.55, 0.65],
      directional: { direction: directionFrom(0, 0, 1), color: [1, 0.5, 0.25], intensity: 0.4 },
    };
    expect(prepareLighting3D(undefined)).toBeNull();
    expect(prepareLighting3D(null)).toBeNull();
    expect(prepareLighting3D({})).toEqual({ ambient: [1, 1, 1], directional: null });
    expect(evaluateRigFactor([0, 0, 1], prepareLighting3D({}))).toEqual([1, 1, 1]);
    expect(evaluateRigFactor([0, 0, 1], prepareLighting3D({ ambient: [1, 1, 1], directional: { direction: [0, 0, 1] } }))).toEqual([1, 1, 1]);
    expectCloseTriple(evaluateRigFactor([0, 0, 1], prepareLighting3D(active)), [0.9, 0.75, 0.75]);
    expect(evaluateRigFactor([0, 0, -1], prepareLighting3D(active))).toEqual([0.5, 0.55, 0.65]);
    expect(evaluateRigFactor([0, 0, 1], prepareLighting3D({
      ambient: [0.5, 0.55, 0.65],
      directional: { direction: [0, 0, 1], intensity: 0 },
    }))).toEqual([0.5, 0.55, 0.65]);
    // RenderOptions 类型烟雾：lighting 可省/可 null/可 rig（只做类型编译期检查）。
    const off: RenderOptions = {};
    const explicitOff: RenderOptions = { lighting: null };
    const on: RenderOptions = { lighting: active };
    expect(off.lighting).toBeUndefined();
    expect(explicitOff.lighting).toBeNull();
    expect(on.lighting).toBe(active);
  });

  it('返回对象冻结，防止下游静默改契约输出', () => {
    const prepared = prepareLighting3D({
      ambient: [0.5, 0.55, 0.65],
      directional: { direction: directionFrom(1, 1, 1), color: [1, 0.5, 0.25], intensity: 0.4 },
    })!;
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared.ambient)).toBe(true);
    expect(Object.isFrozen(prepared.directional)).toBe(true);
    expect(Object.isFrozen(prepared.directional!.direction)).toBe(true);
    expect(Object.isFrozen(prepared.directional!.color)).toBe(true);
  });
});

describe('W-210 · 造红样例（3D 非法输入必须失败关闭，错误类型与原文冻结）', () => {
  it('顶层/未知字段/ambient 类型错误 → TypeError 原文', () => {
    expectThrows(() => prepareLighting3D([]), 'TypeError', 'LightRig：必须是 LightRig 对象或 null，收到 数组');
    expectThrows(
      () => prepareLighting3D({ ambient: [1, 1, 1], foo: 1 }),
      'TypeError',
      // W-250（B7）：合法键新增可选 hemisphere，错误原文的合法键列表随契约面如实变更（已在报告列句报小月）
      'LightRig：foo 不是契约字段（只认 ambient / directional / hemisphere；拼错的字段不会被静默忽略）',
    );
    expectThrows(() => prepareLighting3D({ ambient: null }), 'TypeError', 'LightRig：ambient 必须是长度 3 的数组，收到 null');
    expectThrows(() => prepareLighting3D({ ambient: [1, 1] }), 'TypeError', 'LightRig：ambient 必须是长度 3 的数组，收到 数组');
    expectThrows(
      () => prepareLighting3D({ ambient: [1, 'x', 1] }),
      'TypeError',
      'LightRig：ambient[1] 必须是数字，收到 x',
    );
  });

  it('ambient 数值错误 → RangeError 原文（NaN/Inf/越界）', () => {
    expectThrows(
      () => prepareLighting3D({ ambient: [Number.NaN, 1, 1] }),
      'RangeError',
      'LightRig：ambient[0] 必须是有限数，收到 NaN',
    );
    expectThrows(
      () => prepareLighting3D({ ambient: [1, Number.POSITIVE_INFINITY, 1] }),
      'RangeError',
      'LightRig：ambient[1] 必须是有限数，收到 Infinity',
    );
    expectThrows(
      () => prepareLighting3D({ ambient: [1, 1.5, 1] }),
      'RangeError',
      'LightRig：ambient[1] 必须在 0..1，收到 1.5',
    );
  });

  it('directional 类型/未知字段/缺 direction → TypeError 原文', () => {
    expectThrows(
      () => prepareLighting3D({ directional: [] }),
      'TypeError',
      'LightRig：directional 必须是 DirectionalLight 对象或 null，收到 数组',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1, 0, 0], angle: 1 } }),
      'TypeError',
      'LightRig：directional.angle 不是契约字段（只认 direction / color / intensity；拼错的字段不会被静默忽略）',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { color: [1, 1, 1] } }),
      'TypeError',
      'LightRig：directional.direction 必填——一个方向光不能没有方向',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1, 0] } }),
      'TypeError',
      'LightRig：directional.direction 必须是长度 3 的数组，收到 数组',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1, '0', 0] } }),
      'TypeError',
      'LightRig：directional.direction[1] 必须是数字，收到 0',
    );
  });

  it('directional.direction 数值错误 → RangeError 原文（非有限/越界/零向量/非单位）', () => {
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1, 0, Number.NaN] } }),
      'RangeError',
      'LightRig：directional.direction[2] 必须是有限数，收到 NaN',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1.002, 0, 0] } }),
      'RangeError',
      'LightRig：directional.direction[0] 必须在 -1.001..1.001，收到 1.002',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 0] } }),
      'RangeError',
      'LightRig：directional.direction 是零向量（x/y/z 不能全为 0）；任意方向请先用 directionFrom(x, y, z) 归一化，收到 0, 0, 0',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [1, 0, 0.5] } }),
      'RangeError',
      'LightRig：directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y, z) 归一化，收到 1, 0, 0.5',
    );
  });

  it('color / intensity 错误 → TypeError / RangeError 原文', () => {
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 1], color: null } }),
      'TypeError',
      'LightRig：directional.color 必须是长度 3 的数组，收到 null',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 1], color: [1, 1.2, 0] } }),
      'RangeError',
      'LightRig：directional.color[1] 必须在 0..1，收到 1.2',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 1], intensity: 'bright' } }),
      'TypeError',
      'LightRig：directional.intensity 必须是数字，收到 bright',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 1], intensity: Number.NaN } }),
      'RangeError',
      'LightRig：directional.intensity 必须是有限数，收到 NaN',
    );
    expectThrows(
      () => prepareLighting3D({ directional: { direction: [0, 0, 1], intensity: 2.5 } }),
      'RangeError',
      'LightRig：directional.intensity 必须在 0..2，收到 2.5',
    );
  });

  it('directionFrom 与 evaluateRigFactor 的错误原文', () => {
    expectThrows(
      () => directionFrom('x' as unknown as number, 0, 0),
      'TypeError',
      'directionFrom：x/y/z 必须是数字，收到 x',
    );
    expectThrows(
      () => directionFrom(1, Number.POSITIVE_INFINITY, 0),
      'RangeError',
      'directionFrom：x/y/z 必须是有限数，收到 Infinity',
    );
    expectThrows(
      () => directionFrom(0, 0, 0),
      'RangeError',
      'directionFrom：零向量没有方向，至少给一个非零分量，收到 0, 0, 0',
    );
    expectThrows(
      () => evaluateRigFactor([0, 0, 0], prepareLighting3D({})),
      'RangeError',
      'evaluateRigFactor：normal 不能是零向量',
    );
    expectThrows(
      () => evaluateRigFactor([Number.NaN, 0, 1], prepareLighting3D({})),
      'TypeError',
      'evaluateRigFactor：normal 必须是长度 3 的有限数数组',
    );
  });
});

describe('W-210 · 边界：不进 shared / 不依赖 2D 契约实现 / 消费冻结契约', () => {
  it('契约源文件不 import shared 或别的引擎实现，也不含 2D 屏幕专用接口', () => {
    const source = readFileSync(new URL('../../src/renderer/lighting-contract.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+['"]@mildwinter\/(shared|december|november)/);
    expect(source).not.toMatch(/\binterface\s+LitSurface\b/);
    expect(source).not.toMatch(/\bexport\s+function\s+prepareLighting\b/);
  });

  it('W-211 渲染器接入 options 与 W-210 冻结 uniform 名（契约不原地改，仅消费）', () => {
    const rendererSource = readFileSync(new URL('../../src/renderer/index.ts', import.meta.url), 'utf8');
    expect(rendererSource).toContain('prepareLighting3D(options?.lighting)');
    expect(rendererSource).toContain('JANUARY_3D_RIG_UNIFORMS');
    expect(rendererSource).toContain('render(frame: RenderFrame, options?: RenderOptions)');
    expect(rendererSource).toContain('renderFrameToCanvas(frame: RenderFrame, canvas: MinimalCanvas, options?: RenderOptions)');
    expect(rendererSource).not.toContain('litSurface');
  });
});
