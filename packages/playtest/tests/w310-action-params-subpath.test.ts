/**
 * W-310 · K-52 `@mildwinter/playtest/action-params` 无 `node:*` 子路径出口回归。
 *
 * 覆盖：
 * 1. `packages/playtest/package.json` `exports` 仅新增 `./action-params`，根 `"."`、版本、依赖零变；
 * 2. 子路径目标即零 import 的 `src/action-params.ts`，静态模块图仅自身、零 `node:*`、
 *    不拖入 `record.js`／`protocol-replay.js`（浏览器可直接用）；
 * 3. 从子路径 import 实跑 `validateEnsoActionParams`／`validateEnsoActionShape`（合法项、
 *    非法项结构化错误码与 `hint`、输入不可变、确定性）；
 * 4. 根入口运行时导出面逐符号零变（既有 17 个导出一个不少、不多）；
 * 5. 公开导出器 `scripts/export-public.mjs` 能带出该子路径文件与 `exports` 声明（不改脚本）。
 */
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as root from '../src/index.js';
import * as sub from '@mildwinter/playtest/action-params';
import type { EnsoParamSchema } from '@mildwinter/playtest/action-params';
// @ts-expect-error scripts/export-public.mjs 为无声明文件的 .mjs（只读调用导出器核对子路径带出，本单不改脚本、不新增依赖）
import { PUBLIC_COPY_DIRS, exportPublic } from '../../../scripts/export-public.mjs';

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(PKG_DIR, 'src');
const TMP_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-w310-subpath-'));
const EXPORT_DIR = path.join(TMP_BASE, 'snapshot');

afterAll(() => {
  fs.rmSync(TMP_BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')) as {
  version: string;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
};

/** 去注释（块注释 + 行注释），只用于源码静态扫描断言。 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** 静态模块图：从入口文件出发收集相对 import 的传递闭包与裸 import 说明符。 */
function collectModuleGraph(entryFile: string): { files: string[]; bare: string[] } {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const queue = [path.resolve(entryFile)];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    const specs: string[] = [];
    for (const m of text.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) specs.push(m[1] as string);
    for (const m of text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(m[1] as string);
    for (const m of text.matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(m[1] as string);
    for (const spec of specs) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const base = path.resolve(path.dirname(file), spec);
        const candidates = [base, base.replace(/\.js$/, '.ts'), `${base}.ts`];
        const hit = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
        if (hit) queue.push(hit);
        else bare.add(`UNRESOLVED:${spec}`);
      } else {
        bare.add(spec);
      }
    }
  }
  return { files: [...seen].map((f) => path.relative(PKG_DIR, f).replace(/\\/g, '/')).sort(), bare: [...bare].sort() };
}

describe('W-310 · package.json exports（K-52）', () => {
  it('仅新增 ./action-params，根 "." 与依赖零变，版本不动', () => {
    expect(Object.keys(pkg.exports).sort()).toEqual(['.', './action-params']);
    expect(pkg.exports['.']).toBe('./src/index.ts');
    expect(pkg.exports['./action-params']).toBe('./src/action-params.ts');
    expect(pkg.version).toBe('0.2.0');
    expect(pkg.dependencies).toEqual({ '@mildwinter/enso': 'workspace:*', '@mildwinter/shared': 'workspace:*' });
  });

  it('exports 目标即包内存在的 src 文件（解析落源包而非 node_modules 副本）', () => {
    const target = pkg.exports['./action-params'] as string;
    expect(target.startsWith('./src/')).toBe(true);
    expect(fs.existsSync(path.join(PKG_DIR, target))).toBe(true);
    expect(fs.existsSync(path.join(SRC_DIR, 'action-params.ts'))).toBe(true);
  });
});

describe('W-310 · 子路径静态模块图：零 node:*／零 record／零 protocol-replay', () => {
  it('子路径子图仅 src/action-params.ts 自身，零裸 import、零 node:*', () => {
    const graph = collectModuleGraph(path.join(SRC_DIR, 'action-params.ts'));
    expect(graph.files).toEqual(['src/action-params.ts']);
    expect(graph.bare).toEqual([]);
    for (const spec of graph.bare) expect(spec.startsWith('node:')).toBe(false);
  });

  it('子路径源文件（去注释后）不含 node:crypto／Buffer／process／require／动态 import', () => {
    const raw = fs.readFileSync(path.join(SRC_DIR, 'action-params.ts'), 'utf8');
    const text = stripComments(raw);
    expect(text).not.toMatch(/\bnode:/);
    expect(text).not.toMatch(/\bBuffer\b/);
    expect(text).not.toMatch(/\bprocess\./);
    expect(text).not.toMatch(/\bcreateHash\b/);
    expect(text).not.toMatch(/\bimport\s*\(/);
    expect(text).not.toMatch(/\brequire\s*\(/);
    // 文件头注释允许提到 node:crypto（"不引 node:crypto" 的说明），故仅对去注释正文断言
    expect(raw).toContain('node:crypto');
  });

  it('根入口（"."）仍会拖入 node:crypto（对照：证明本单没有靠删依赖过关）', () => {
    const graph = collectModuleGraph(path.join(SRC_DIR, 'index.ts'));
    expect(graph.files).toContain('src/record.ts');
    expect(graph.files).toContain('src/protocol-replay.ts');
    expect(graph.bare).toContain('node:crypto');
  });
});

describe('W-310 · 从子路径实跑校验（浏览器可用面）', () => {
  const driveSchema: EnsoParamSchema = {
    properties: {
      throttle: { type: 'number', required: true, min: -1, max: 1 },
      mode: { type: 'string', enum: ['cruise', 'sport'] },
      boost: { type: 'boolean' },
    },
  };

  it('子路径运行时导出恰为两个校验函数', () => {
    expect(Object.keys(sub).sort()).toEqual(['validateEnsoActionParams', 'validateEnsoActionShape']);
    expect(typeof sub.validateEnsoActionParams).toBe('function');
    expect(typeof sub.validateEnsoActionShape).toBe('function');
  });

  it('合法参数通过且原引用返回', () => {
    const params = { throttle: 0.5, mode: 'sport', boost: true };
    const r = sub.validateEnsoActionParams(driveSchema, params);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBe(params);
  });

  it('未知键 → unknown-key，hint 报键名与白名单', () => {
    const r = sub.validateEnsoActionParams(driveSchema, { throttle: 0.5, nitro: 9 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('unknown-key');
      expect(r.hint).toContain('nitro');
      expect(r.hint).toContain('throttle');
    }
  });

  it('缺必填 → required-missing，hint 点名缺失键与期望类型', () => {
    const r = sub.validateEnsoActionParams(driveSchema, { mode: 'cruise' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('required-missing');
      expect(r.hint).toMatch(/缺少必填键 "throttle"/);
      expect(r.hint).toContain('number');
    }
  });

  it('类型不符 → type-mismatch', () => {
    const r = sub.validateEnsoActionParams(driveSchema, { throttle: 'fast' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('type-mismatch');
      expect(r.hint).toContain('throttle');
    }
  });

  it('action 级：params.pressed 通过；顶层 pressed 错层被拦（K-38 锚点）', () => {
    const schemaMap = { kinds: { press: { properties: { pressed: { type: 'boolean' as const, required: true } } } } };
    const ok = sub.validateEnsoActionShape(schemaMap, { kind: 'press', params: { pressed: true } });
    expect(ok.ok).toBe(true);
    const bad = sub.validateEnsoActionShape(schemaMap, { kind: 'press', pressed: false });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe('action-unknown-top-level-key');
      expect(bad.hint).toContain('pressed');
      expect(bad.hint).toContain('params');
    }
  });

  it('子路径与根入口是同一实现：同输入同结果、输入不可变', () => {
    const params = { throttle: 0.25, junk: 1 };
    const before = JSON.stringify(params);
    const viaSub = sub.validateEnsoActionParams(driveSchema, params);
    const viaRoot = root.validateEnsoActionParams(driveSchema, params);
    expect(JSON.stringify(viaSub)).toBe(JSON.stringify(viaRoot));
    expect(JSON.stringify(params)).toBe(before);
  });
});

describe('W-310 · 根入口导出面零变', () => {
  it('根入口 17 个运行时导出逐符号在位（子路径未改根入口）', () => {
    expect(Object.keys(root).sort()).toEqual([
      'DEFAULT_TURN_BASED_THRESHOLDS',
      'GameRegistry',
      'PlayerContractError',
      'PlaytestError',
      'StrategyRegistry',
      'diagnoseTurnBasedTermination',
      'evaluateTurnBasedTrials',
      'hashRunRecord',
      'randomPolicy',
      'referenceFrostDash',
      'referenceFrostLane',
      'replayEnsoProtocolReplay',
      'runEvaluation',
      'serializeRunRecord',
      'validateEnsoActionParams',
      'validateEnsoActionShape',
      'waitPolicy',
    ]);
  });
});

describe('W-310 · 公开导出器带出子路径（只读核对，不改脚本）', () => {
  it('PUBLIC_COPY_DIRS 含 packages，导出快照带出子路径文件与 exports 声明', () => {
    expect(PUBLIC_COPY_DIRS).toContain('packages');
    exportPublic({ srcRoot: path.resolve(PKG_DIR, '..', '..'), outDir: EXPORT_DIR, force: true });
    const outPkgPath = path.join(EXPORT_DIR, 'packages', 'playtest', 'package.json');
    expect(fs.existsSync(outPkgPath)).toBe(true);
    const outPkg = JSON.parse(fs.readFileSync(outPkgPath, 'utf8')) as { exports: Record<string, string> };
    expect(outPkg.exports['./action-params']).toBe('./src/action-params.ts');
    expect(fs.existsSync(path.join(EXPORT_DIR, 'packages', 'playtest', 'src', 'action-params.ts'))).toBe(true);
    expect(fs.existsSync(path.join(EXPORT_DIR, 'packages', 'playtest', 'tests', 'w310-action-params-subpath.test.ts'))).toBe(true);
  });
});
