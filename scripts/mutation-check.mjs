#!/usr/bin/env node
/**
 * Mild Winter · W-276（阶段十八 Wave B · K-15）：关键纯函数自动微变异 + 等价理由制（dev-only 工具）。
 *
 * 【定位】纯 dev-only 脚本：**默认不挂 `scripts/verify.mjs`、不改任何现有门禁**；
 * 不 import 生产模块、不新增 shared 子路径、不动 checksum/版本/回放格式、零新 npm 依赖。
 * 回滚 = 不调用本脚本（对主流程零影响）。
 *
 * 【白名单】只对 `TARGETS` 里写死的纯函数/纯映射做微变异（`packages/shared/src/canonicalize/index.ts`、
 * `packages/shared/src/errors/index.ts` 纯 helper、`packages/shared/src/projection-guards/index.ts` 守卫），
 * 不做全仓变异。变体只限：`<↔<=`、`>↔>=`、`&&↔||`、删条件分支。每条变异体都写了 `from/to/note`。
 *
 * 【主树零写】所有变异只落在**仓外临时副本**（`--temp-root`，默认 `<tmp>/mw-mutation-<runId>`，
 * 例：`D:\\Work\\TEST\\mw-mutation-<runId>`）：`packages/`（不含 node_modules）＋ `vitest.config.ts` ＋
 * `package.json` 由 `fs.cpSync` 复制，`node_modules` 以**目录联接（junction）**指回主树。
 * 清理铁律：**先拆联接本身、确认无联接残留，再递归删目录**（`removeTempWorkspace`）；工具内不存在
 * 「带联接递归强删」的调用路径（`forceRemoveTree` 遇联接直接抛 `REFUSE_RECURSIVE_REMOVE_WITH_LINK`）。
 * 任何写入都过 `assertInside(workspace, …)`，越过临时副本即抛 `WRITE_OUTSIDE_TEMP`。
 * `try/finally` 正常/异常都清临时副本；单变异超时（≤30s）用 `taskkill /PID /T /F` 杀**进程树**。
 *
 * 【统一口径】`非等价存活变异体 = 0` 是过闸口径；**非等价存活 ≠ 0 时**把存活清单如实输出交审计判测试缺口
 * （工单 §一 原文），施工方**不私改**既有测试或生产源码去把它杀掉、也不拿「等价」盖住它：
 *   - ① 等价（必须带工具侧清单 `scripts/mutation-equivalences.json` 的 `{file, mutantId, kind, reason, witness}`，
 *     且**通过差分探针**：pristine 与 mutant 在一组探针上输出逐字节一致；探针分歧/缺失/理由不足 40 字 →
 *     声明被拒，变异体仍归「非等价存活」）；
 *   - ② 真实测试缺口（白名单里 non-equivalent 的存活变异体，`tier: 'kill'` 但没被测试咬住）＝
 *     **计入「非等价存活清单」**（退出码 1），随报告交小甜/小美/审计另立补测；
 *   - ③ fixture 演示（`tier: 'expected-survivor'`，合成 `guard(x){return x < limit ? …}` + 只测正常路径的
 *     测试，故意让 `<→<=` 存活，证明工具「抓得住」而不是「必杀一切」）。
 *   - 等价理由**只**写在本工具侧清单里，**不写进生产 `.ts` 注释**；等价变异体不强杀。
 *
 * 【用法】
 *   node scripts/mutation-check.mjs                       # 跑白名单目标 + fixture 演示（默认）
 *   node scripts/mutation-check.mjs --list                # 列出目标与变异体
 *   node scripts/mutation-check.mjs --targets canonicalize,errors,projection-guards
 *   node scripts/mutation-check.mjs --targets fixture-guard   # 只跑 fixture 演示（应 exit 0）
 *   node scripts/mutation-check.mjs --temp-root D:\Work\TEST\mw-mutation-r1 --json-out <path>
 *   node scripts/mutation-check.mjs --budget-seconds 300 --timeout-ms 30000 --concurrency 1
 *
 * 退出码：0 = 白名单非等价存活 0、等价声明全被接受、fixture 预期存活被复现、临时物零残留；
 *         1 = 有非等价存活（= 真实测试缺口，清单在 summary.nonEquivalentSurvivors，交审计判）/
 *             等价声明被拒 / 变异体异常 / 预期存活未复现；
 *         2 = 预算耗尽仍有未跑变异体 或 清理失败。
 *
 * 参数硬上限：并发 ≤ `LIMITS.maxConcurrency`(2)（实际调度为**串行**，并发 1）；单变异超时 ≤ 30s；
 * 总预算默认 300s（`--budget-seconds`）。
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 仓库根（= scripts/ 的上一级）。 */
export const REPO_ROOT = resolve(HERE, '..');

/** 等价变异体清单（工具侧显式 `{file, mutantId, reason}`；不写进生产 .ts）。 */
export const EQUIVALENCE_CATALOGUE = resolve(HERE, 'mutation-equivalences.json');

/** 硬上限（参数超过即拒，不静默放宽）。 */
export const LIMITS = Object.freeze({
  maxConcurrency: 2,
  perMutantTimeoutMs: 30000,
  defaultTotalBudgetSeconds: 300,
  minReasonLength: 40,
});

/** 等价声明的 `kind` 闭集（防止拿一句「等价」糊过去：必须归类到可复核的论证类型）。 */
export const EQUIVALENCE_KINDS = Object.freeze([
  'comparator-tie-order', // 比较器在「键相等」时返回 -1 而非 1：排序稳定 + 同文本元素互换不可观测
  'dominated-branch', // 该分支被前置守卫支配，永远到不了
  'algebraic-identity', // 两侧代数同值
  'impossible-shape-guard', // 该形状在当前调用面不可能出现
  'redundant-early-return', // 删掉的早退守卫之后的路径对同一输入给同一结果（如查表对 undefined 键同样返回 undefined）
]);

/** 安全/运行期错误（带机器可读 code，供测试与审计断言）。 */
export class MutationSafetyError extends Error {
  constructor(code, message) {
    super(`[${code}] ${message}`);
    this.name = 'MutationSafetyError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 一、安全原语：临时副本边界、联接拆除、清理
// ---------------------------------------------------------------------------

/** `target` 是否落在 `root` 内（同路径或子路径）。 */
export function isInside(root, target) {
  const r = resolve(root);
  const t = resolve(target);
  return t === r || t.startsWith(r + sep);
}

/** 写入/删除前的硬校验：越出仓外临时副本即抛（`WRITE_OUTSIDE_TEMP`）。 */
export function assertInside(root, target, code = 'WRITE_OUTSIDE_TEMP') {
  if (!isInside(root, target)) {
    throw new MutationSafetyError(code, `拒绝越出仓外临时副本操作：${target}`);
  }
  return resolve(target);
}

/** 临时副本目录名形状（防「指向主树或无关目录」被当临时物删掉）。 */
export function assertTempRootShape(dir) {
  const abs = resolve(dir);
  const base = abs.slice(abs.lastIndexOf(sep) + 1);
  if (isInside(REPO_ROOT, abs)) {
    throw new MutationSafetyError('TEMP_INSIDE_REPO', `临时副本必须落在仓外，拒绝操作仓内目录：${abs}`);
  }
  if (!base.startsWith('mw-mutation')) {
    throw new MutationSafetyError('TEMP_ROOT_SHAPE', `临时副本目录名必须以 mw-mutation 开头（拒绝删除同名不相关的目录）：${abs}`);
  }
  return abs;
}

/** 递归扫描符号链接/目录联接（**不进入链接内部**）。 */
export function scanLinks(dir) {
  const found = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      let isLink = entry.isSymbolicLink();
      if (!isLink) {
        try {
          isLink = lstatSync(full).isSymbolicLink();
        } catch {
          /* 悬空/瞬时条目：按非链接处理，后续 rm 如实失败 */
        }
      }
      if (isLink) {
        found.push(full);
        continue;
      }
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return found;
}

/** 拆掉**链接本身**（junction/symlink），绝不进入目标、绝不动目标里的文件。 */
export function unlinkLink(linkPath) {
  const abs = resolve(linkPath);
  try {
    rmdirSync(abs); // Windows junction / 目录符号链接
  } catch {
    try {
      unlinkSync(abs); // POSIX 符号链接 / Windows 文件符号链接
    } catch {
      /* 交给下方断言报错 */
    }
  }
  if (existsSync(abs)) {
    throw new MutationSafetyError('LINK_NOT_REMOVED', `链接未能拆除：${abs}`);
  }
  return abs;
}

/**
 * 安全清理仓外临时副本（本工具唯一的清理路径）：
 * 1) 扫出全部符号链接/联接 → 2) **逐个先拆联接本身** → 3) 复查零链接 → 4) 再递归删目录 → 5) 复查目录已消失。
 */
export function removeTempWorkspace(dir, { log = () => {} } = {}) {
  const abs = assertTempRootShape(dir);
  if (!existsSync(abs)) return { removed: false, linksUnlinked: 0, note: 'temp root already absent' };

  const links = scanLinks(abs);
  for (const link of links) {
    unlinkLink(link);
    log(`unlinked ${relative(abs, link) || link}`);
  }
  const remaining = scanLinks(abs);
  if (remaining.length > 0) {
    throw new MutationSafetyError('LINK_REMAINS', `仍有 ${remaining.length} 个联接未拆除，拒绝递归删除：${remaining[0]}`);
  }
  rmSync(abs, { recursive: true, force: true });
  if (existsSync(abs)) {
    throw new MutationSafetyError('TEMP_REMAINS', `临时副本未清干净：${abs}`);
  }
  return { removed: true, linksUnlinked: links.length };
}

/**
 * 「未做链接检查」的递归删除——**工具内不允许走这条路**；仅导出给安全测试断言守卫会拒绝。
 * 目录含任何符号链接/联接时先抛 `REFUSE_RECURSIVE_REMOVE_WITH_LINK`。
 */
export function forceRemoveTree(dir) {
  const abs = assertTempRootShape(dir);
  const links = scanLinks(abs);
  if (links.length > 0) {
    throw new MutationSafetyError(
      'REFUSE_RECURSIVE_REMOVE_WITH_LINK',
      `目录含 ${links.length} 个符号链接/联接，必须先拆链接本身再递归删：${links[0]}`,
    );
  }
  rmSync(abs, { recursive: true, force: true });
  return { removed: true };
}

/** 写文件到仓外临时副本（越界即拒；返回绝对路径）。 */
export function writeIntoWorkspace(workspace, relPath, content) {
  const target = assertInside(workspace, resolve(workspace, relPath));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
  return target;
}

/** 在仓外临时副本里建一份最小可跑 vitest 的副本（packages + 两份配置 + node_modules 联接）。 */
export function createTempWorkspace({ repoRoot = REPO_ROOT, tempRoot, target }) {
  const dir = resolve(tempRoot);
  if (isInside(repoRoot, dir)) {
    throw new MutationSafetyError('TEMP_INSIDE_REPO', `临时副本必须落在仓外：${dir}`);
  }
  assertTempRootShape(dir);
  if (existsSync(dir)) {
    throw new MutationSafetyError('TEMP_EXISTS', `临时副本已存在，拒绝复用/覆盖：${dir}`);
  }
  const sourceNodeModules = join(repoRoot, 'node_modules');
  if (!existsSync(sourceNodeModules)) {
    throw new MutationSafetyError('NODE_MODULES_MISSING', `主树缺 node_modules，无法建 vitest 联接：${sourceNodeModules}`);
  }
  mkdirSync(dir, { recursive: true });
  const skip = (src) => !/[\\/](node_modules|\.git|docs|games|fixtures|templates|_eval)([\\/]|$)/.test(src);
  cpSync(join(repoRoot, 'packages'), join(dir, 'packages'), { recursive: true, filter: skip });
  for (const file of ['vitest.config.ts', 'package.json']) {
    cpSync(join(repoRoot, file), join(dir, file));
  }
  symlinkSync(sourceNodeModules, join(dir, 'node_modules'), 'junction');
  return dir;
}

// ---------------------------------------------------------------------------
// 二、变异应用（锚点必须唯一命中；只改临时副本里的那一处字符串）
// ---------------------------------------------------------------------------

/** 精确替换：`from` 必须恰好命中 1 次，否则抛 `MUTATION_ANCHOR_NOT_UNIQUE`。 */
export function applyMutant(source, mutant) {
  const parts = source.split(mutant.from);
  const hits = parts.length - 1;
  if (hits !== 1) {
    throw new MutationSafetyError(
      'MUTATION_ANCHOR_NOT_UNIQUE',
      `变异 ${mutant.id} 锚点命中 ${hits} 次（必须恰好 1 次）：${mutant.from.slice(0, 90).replace(/\n/g, '\\n')}`,
    );
  }
  return parts[0] + mutant.to + parts[1];
}

// ---------------------------------------------------------------------------
// 三、vitest 子进程：JSON 报告判定 + 超时杀进程树
// ---------------------------------------------------------------------------

/** 杀进程树（Windows：`taskkill /PID <pid> /T /F`；POSIX：负 pid 组杀，回落单 pid）。 */
export function killProcessTree(pid) {
  if (!pid) return false;
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return r.status === 0;
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  }
}

function runVitestOnce({ workspace, testFiles, timeoutMs, reportPath }) {
  const vitest = join(workspace, 'node_modules', 'vitest', 'vitest.mjs');
  const args = [
    vitest,
    'run',
    '--no-file-parallelism',
    '--reporter=json',
    `--outputFile=${reportPath}`,
    ...testFiles,
  ];
  const command = `node node_modules/vitest/vitest.mjs run --no-file-parallelism --reporter=json --outputFile=<tmp>/evidence.json ${testFiles.join(' ')}`;
  return new Promise((done) => {
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: workspace,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: childEnv(),
      });
    } catch (error) {
      done({ spawnFailed: String(error), command });
      return;
    }
    let out = '';
    let err = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { out = (out + chunk).slice(-20000); });
    child.stderr.on('data', (chunk) => { err = (err + chunk).slice(-20000); });
    const sentinel = `${reportPath}.timeout-kill.txt`;
    const timer = setTimeout(() => {
      timedOut = true;
      const killed = killProcessTree(child.pid);
      try { writeFileSync(sentinel, `timeout after ${timeoutMs}ms; treeKill=${killed}; pid=${child.pid}\n`, 'utf8'); } catch { /* 哨兵仅留证 */ }
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      done({ spawnFailed: String(error), command, timedOut });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, timedOut, out, err, command, sentinel });
    });
  });
}

/** 子进程环境：剥掉外层 vitest 的运行期环境变量，避免嵌套跑相互串扰。 */
function childEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('VITEST')) delete env[key];
  }
  return env;
}

/** 依据 vitest JSON 报告判定：killed（测试咬住）/ survived（存活）/ timeout / error。 */
export function classifyVitestRun({ workspace, reportPath, timedOut, code, spawnFailed, err }) {
  if (spawnFailed) return { status: 'error', detail: `spawn failed: ${spawnFailed}` };
  if (timedOut) return { status: 'timeout', detail: 'per-mutant timeout, process tree killed' };
  if (!existsSync(reportPath)) {
    return { status: 'error', detail: `no vitest json report (exit ${code}) ${String(err || '').slice(-400)}` };
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    return { status: 'error', detail: `vitest json report unparsable: ${String(error)}` };
  }
  const total = Number(report.numTotalTests ?? 0);
  const failed = Number(report.numFailedTests ?? 0);
  const passed = Number(report.numPassedTests ?? 0);
  if (total === 0) {
    return { status: 'error', detail: `no test executed (exit ${code}) ${String(err || '').slice(-400)}` };
  }
  if (failed > 0) return { status: 'killed', tests: { total, failed, passed } };
  if (code === 0 && report.success !== false) return { status: 'survived', tests: { total, failed, passed } };
  return { status: 'error', detail: `vitest exit ${code} without failed test counts`, tests: { total, failed, passed } };
}

// ---------------------------------------------------------------------------
// 四、等价声明校验 + 差分探针（pristine vs mutant 逐探针比对）
// ---------------------------------------------------------------------------

/** 读等价清单（缺文件视为空清单）。 */
export function loadEquivalences(path = EQUIVALENCE_CATALOGUE) {
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const entries = Array.isArray(raw) ? raw : raw?.entries;
  if (!Array.isArray(entries)) {
    throw new MutationSafetyError('EQUIVALENCE_CATALOGUE_SHAPE', `等价清单必须是数组或 {entries: []}：${path}`);
  }
  return entries;
}

/** 声明形状校验（不跑探针前的规则关）：返回问题列表。 */
export function validateEquivalenceShape(claim) {
  const problems = [];
  if (typeof claim?.file !== 'string' || claim.file.length === 0) problems.push('file 缺失');
  if (typeof claim?.mutantId !== 'string' || claim.mutantId.length === 0) problems.push('mutantId 缺失');
  if (!EQUIVALENCE_KINDS.includes(claim?.kind)) problems.push(`kind 不在闭集（${EQUIVALENCE_KINDS.join('|')}）：${String(claim?.kind)}`);
  if (typeof claim?.reason !== 'string' || claim.reason.trim().length < LIMITS.minReasonLength) {
    problems.push(`reason 不足 ${LIMITS.minReasonLength} 字（必须写清「为何不改变可观测输出」）`);
  }
  const witness = claim?.witness;
  if (!witness || typeof witness.export !== 'string' || witness.export.length === 0) problems.push('witness.export 缺失');
  if (witness?.style !== 'single' && witness?.style !== 'args') problems.push('witness.style 必须为 single|args');
  if (!Array.isArray(witness?.probes) || witness.probes.length === 0) {
    problems.push('witness.probes 为空（等价声明必须附可执行差分探针；空口说「等价」即拒）');
  } else if (witness.probes.some((p) => typeof p !== 'string' || p.trim().length === 0)) {
    problems.push('witness.probes 每项必须是非空源码串');
  }
  return problems;
}

/** 生成差分探针测试源码（只在临时副本里，不入库）。 */
export function buildWitnessTestSource({ claim, mutantRelFromWitness, pristineRelFromWitness }) {
  const name = JSON.stringify(claim.witness.export);
  const makeCall = (mod) => (claim.witness.style === 'args'
    ? `(${mod} as Record<string, (...a: unknown[]) => unknown>)[${name}](...(p as unknown[]))`
    : `(${mod} as Record<string, (a: unknown) => unknown>)[${name}](p)`);
  return [
    '/* 自动生成（W-276 等价理由差分探针）· 只在仓外临时副本内存在，跑完随副本删除，不入库 */',
    "import { describe, expect, it } from 'vitest';",
    `import * as pristine from ${JSON.stringify(pristineRelFromWitness)};`,
    `import * as mutant from ${JSON.stringify(mutantRelFromWitness)};`,
    '',
    'const probes: unknown[] = [',
    ...claim.witness.probes.map((p) => `  ${p},`),
    '];',
    '',
    "describe('W-276 等价声明差分探针', () => {",
    "  it('pristine 与 mutant 在每条探针上输出逐字节一致', () => {",
    '    for (let i = 0; i < probes.length; i++) {',
    '      const p = probes[i];',
    `      const before = JSON.stringify(${makeCall('pristine')});`,
    `      const after = JSON.stringify(${makeCall('mutant')});`,
    '      expect(after, `probe#${i} 分歧`).toBe(before);',
    '    }',
    '  });',
    '});',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 五、白名单目标与变异体（写死在工具里；审计逐条可复核 from/to）
// ---------------------------------------------------------------------------

/** 合成 fixture（只在临时副本内生成；演示 `<→<=` 存活被抓，不改仓内任何文件）。 */
export const FIXTURE_FILES = Object.freeze({
  'packages/shared/tests/__w276_fixture__/guard.ts': [
    '/* W-276 合成 fixture（临时副本内生成，不入库）：故意只留正常路径测试的守卫 */',
    'export function guard(x: number, limit: number): string {',
    "  return x < limit ? 'in-bounds' : 'out-of-bounds';",
    '}',
    '',
  ].join('\n'),
  'packages/shared/tests/__w276_fixture__/guard.test.ts': [
    '/* W-276 合成 fixture 测试（临时副本内生成，不入库）：只测正常路径，故意缺 x===limit 边界断言 */',
    "import { describe, expect, it } from 'vitest';",
    "import { guard } from './guard.js';",
    '',
    "describe('W-276 fixture · 只测正常路径', () => {",
    "  it('界内', () => { expect(guard(1, 3)).toBe('in-bounds'); });",
    "  it('越界', () => { expect(guard(5, 3)).toBe('out-of-bounds'); });",
    '});',
    '',
  ].join('\n'),
});

/**
 * 目标表：`tier` 语义（只有三种，不再有「允许存活的探索层」——存活即如实计入非等价存活清单）
 * - `kill`             白名单必杀（存活 ＝ 非等价存活 ＝ 真实测试缺口 → 如实列清单、退出码 1，交审计）
 * - `equivalent`       工具侧等价清单项（必须存活且声明通过差分探针；被杀=声明冗余告警）
 * - `expected-survivor` fixture 演示（必须存活；被杀说明 fixture 演示失效；合成 fixture 不计入非等价存活）
 */
export const TARGETS = [
  {
    id: 'fixture-guard',
    title: '合成 fixture `guard(x){return x < limit ? …}`（只测正常路径）',
    fixture: true,
    file: 'packages/shared/tests/__w276_fixture__/guard.ts',
    tests: ['packages/shared/tests/__w276_fixture__/guard.test.ts'],
    mutants: [
      {
        id: 'fixture-guard-lt-to-le',
        tier: 'expected-survivor',
        kind: 'lt->le',
        note: '边界等号：fixture 测试没有 x===limit 断言 → 必须存活（工具必须抓出它）',
        from: "return x < limit ? 'in-bounds' : 'out-of-bounds';",
        to: "return x <= limit ? 'in-bounds' : 'out-of-bounds';",
      },
      {
        id: 'fixture-guard-drop-branch',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删条件分支（恒返 in-bounds）：fixture 的越界用例必须咬住 → 必须被杀',
        from: "return x < limit ? 'in-bounds' : 'out-of-bounds';",
        to: "return 'in-bounds';",
      },
    ],
  },
  {
    id: 'canonicalize',
    title: 'shared/canonicalize（确定性归一化 + 指纹纯函数）',
    file: 'packages/shared/src/canonicalize/index.ts',
    tests: ['packages/shared/tests/canonicalize/canonicalize.test.ts'],
    mutants: [
      {
        id: 'canon-nonfinite-guard-flip',
        tier: 'kill',
        kind: 'negate-guard',
        note: '非有限数显式标记守卫取反：有限数会落进坏值分支',
        from: "if (typeof value === 'number' && !Number.isFinite(value)) return ['number', String(value)];",
        to: "if (typeof value === 'number' && Number.isFinite(value)) return ['number', String(value)];",
      },
      {
        id: 'canon-undefined-branch-drop',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删 undefined 分支：undefined 落到 return value，stableStringify 变 undefined',
        from: "  if (value === undefined) return ['undefined'];\n",
        to: '',
      },
      {
        id: 'canon-set-branch-drop',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删 Set 分支：Set 塌成普通对象 {}',
        from: [
          '  if (value instanceof Set) {',
          '    // 比较器沿用 November 原实现（只返回 -1 / 1，不返回 0）；Array.prototype.sort 本身稳定。',
          "    return ['set', Array.from(value, canonicalize).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)];",
          '  }',
          '',
        ].join('\n'),
        to: '',
      },
      {
        id: 'canon-map-branch-drop',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删 Map 分支：Map 塌成普通对象 {}',
        from: [
          '  if (value instanceof Map) {',
          '    const entries = Array.from(value, ([key, item]) => [canonicalize(key), canonicalize(item)]);',
          '    entries.sort((a, b) => JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1);',
          "    return ['map', entries];",
          '  }',
          '',
        ].join('\n'),
        to: '',
      },
      {
        id: 'canon-checksum-loop-lt-to-le',
        tier: 'kill',
        kind: 'lt->le',
        note: 'FNV 循环上界 < → <=：多跑一轮（charCodeAt(len)=NaN→ToInt32=0 不改异或，但再乘一次 0x01000193）→ 指纹整体移位；canonicalize.test 只做相对比较、无已知向量锚 → 存活=真实测试缺口',
        from: 'for (let i = 0; i < serialized.length; i++) {',
        to: 'for (let i = 0; i <= serialized.length; i++) {',
      },
      {
        id: 'canon-object-guard-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: '对象分支守卫 && → ||：字符串等真值会被当对象展开',
        from: "if (value && typeof value === 'object') {",
        to: "if (value || typeof value === 'object') {",
      },
      {
        id: 'canon-set-comparator-lt-to-le',
        tier: 'equivalent',
        kind: 'lt->le',
        note: 'Set 排序比较器 < → <=：只在「JSON 文本相等」时把 -1 变成 1（同文本元素互换，输出不变）',
        from: 'JSON.stringify(a) < JSON.stringify(b) ? -1 : 1',
        to: 'JSON.stringify(a) <= JSON.stringify(b) ? -1 : 1',
      },
      {
        id: 'canon-map-comparator-lt-to-le',
        tier: 'kill',
        kind: 'lt->le',
        note: 'Map 键排序比较器 < → <=：键文本相等、值不同的条目会被换位（差分探针实测 DIFF）→ 非等价；canonicalize.test 未锚 Map 并列键次序 → 存活=真实测试缺口',
        from: 'JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1',
        to: 'JSON.stringify(a[0]) <= JSON.stringify(b[0]) ? -1 : 1',
      },
    ],
  },
  {
    id: 'errors',
    title: 'shared/errors（公共码表 + 归类/标注纯 helper）',
    file: 'packages/shared/src/errors/index.ts',
    tests: ['packages/shared/tests/errors/index.test.ts'],
    mutants: [
      {
        id: 'err-readcode-obj-guard-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: 'readCode 对象守卫 && → ||：任何对象都读不到 code',
        from: "if (value === null || typeof value !== 'object' && typeof value !== 'function') return undefined;",
        to: "if (value === null || typeof value !== 'object' || typeof value !== 'function') return undefined;",
      },
      {
        id: 'err-readcode-string-guard-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: 'readCode 字符串非空守卫 && → ||：空串 code 被当成有码',
        from: 'return typeof code === \'string\' && code.length > 0 ? code : undefined;',
        to: 'return typeof code === \'string\' || code.length > 0 ? code : undefined;',
      },
      {
        id: 'err-create-code-empty-guard-to-ge',
        tier: 'kill',
        kind: 'eq->ge',
        note: 'createCodedError 空码守卫 === 0 → >= 0：恒抛 TypeError',
        from: "if (typeof code !== 'string' || code.length === 0) throw new TypeError('createCodedError: code 必须是非空字符串');",
        to: "if (typeof code !== 'string' || code.length >= 0) throw new TypeError('createCodedError: code 必须是非空字符串');",
      },
      {
        id: 'err-create-message-guard-drop',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删 message 非字符串守卫：非字符串 message 不再抛 TypeError',
        from: "  if (typeof message !== 'string') throw new TypeError('createCodedError: message 必须是字符串');\n",
        to: '',
      },
      {
        id: 'err-annotate-existing-nonstring-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: '已有非字符串 code 守卫 && → ||：裸 Error（code 缺失）被误拒',
        from: "if (existing !== undefined && typeof existing !== 'string') {",
        to: "if (existing !== undefined || typeof existing !== 'string') {",
      },
      {
        id: 'err-annotate-conflict-drop-notequal',
        tier: 'kill',
        kind: 'drop-conjunct',
        note: '删冲突守卫的 existing !== code 一项：同码重标（幂等）被误拒',
        from: "if (typeof existing === 'string' && code !== undefined && existing !== code) {",
        to: "if (typeof existing === 'string' && code !== undefined) {",
      },
      {
        id: 'err-annotate-canonical-conflict-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: 'canonicalCode 冲突守卫 && → ||：同码重标（幂等）被误拒',
        from: 'if (currentCanonical !== undefined && canonical !== undefined && currentCanonical !== canonical) {',
        to: 'if (currentCanonical !== undefined || canonical !== undefined && currentCanonical !== canonical) {',
      },
      {
        id: 'err-sharedcoded-canonical-branch-drop',
        tier: 'kill',
        kind: 'delete-branch',
        note: '删 isSharedCodedError 的 canonicalCode 直判分支：只带 canonicalCode 的异 realm 形状判 false',
        from: '  if (isSharedErrorCode(canonical)) return true;\n',
        to: '',
      },
      {
        id: 'err-canonical-engine-undef-early-return-drop',
        tier: 'equivalent',
        kind: 'delete-branch',
        note: '删 canonicalEngineErrorCode 的 `code === undefined` 早退：随后 isSharedErrorCode(undefined)=false、查表 LEGACY[undefined]=undefined，结果相同',
        from: '  if (code === undefined) return undefined;\n',
        to: '',
      },
    ],
  },
  {
    id: 'projection-guards',
    title: 'shared/projection-guards（三引擎 ENSO 投影共享守卫）',
    file: 'packages/shared/src/projection-guards/index.ts',
    tests: ['packages/shared/tests/projection-guards/w271-projection-guards.test.ts'],
    mutants: [
      {
        id: 'guard-remainingfinite-flip',
        tier: 'kill',
        kind: 'negate-guard',
        note: 'remainingFrames 非有限数守卫取反：非有限数落进 Math.floor 分支',
        from: 'if (!Number.isFinite(value)) return 0;',
        to: 'if (Number.isFinite(value)) return 0;',
      },
      {
        id: 'guard-readnumber-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: 'readNumber 有限数守卫 || → &&：NaN 不再抛（先判类型短路）',
        from: [
          "  if (typeof value !== 'number' || !Number.isFinite(value)) {",
          '    throw errorFactory(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);',
        ].join('\n'),
        to: [
          "  if (typeof value !== 'number' && !Number.isFinite(value)) {",
          '    throw errorFactory(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);',
        ].join('\n'),
      },
      {
        id: 'guard-asrecord-drop-array-term',
        tier: 'kill',
        kind: 'drop-conjunct',
        note: 'asRecord 形状守卫删 Array.isArray 一项：数组被当 record 放行',
        from: "if (source === null || typeof source !== 'object' || Array.isArray(source)) {",
        to: "if (source === null || typeof source !== 'object') {",
      },
      {
        id: 'guard-readnumber-drop-nonfinite-term',
        tier: 'kill',
        kind: 'drop-conjunct',
        note: 'readNumber 形状守卫删 !Number.isFinite 一项：Infinity 放行（w271 只锚了 NaN）',
        from: [
          "  if (typeof value !== 'number' || !Number.isFinite(value)) {",
          '    throw errorFactory(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);',
        ].join('\n'),
        to: [
          "  if (typeof value !== 'number') {",
          '    throw errorFactory(`${path}.${key}`, `应为有限数，收到 ${String(value)}`);',
        ].join('\n'),
      },
      {
        id: 'guard-readstring-and-to-or',
        tier: 'kill',
        kind: 'and->or',
        note: 'readString 非空守卫 || → &&：空串被放行（无测试锚）',
        from: [
          "  if (typeof value !== 'string' || value.length === 0) {",
          '    throw errorFactory(`${path}.${key}`, `应为非空字符串，收到 ${String(value)}`);',
        ].join('\n'),
        to: [
          "  if (typeof value !== 'string' && value.length === 0) {",
          '    throw errorFactory(`${path}.${key}`, `应为非空字符串，收到 ${String(value)}`);',
        ].join('\n'),
      },
      {
        id: 'guard-asarray-invert',
        tier: 'kill',
        kind: 'negate-guard',
        note: 'asArray 守卫取反：非数组放行、数组被拒（无测试锚）',
        from: 'if (!Array.isArray(source)) {',
        to: 'if (Array.isArray(source)) {',
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// 六、执行器
// ---------------------------------------------------------------------------

function stamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

function newRunId() {
  return `${stamp()}-${Math.random().toString(16).slice(2, 6)}`;
}

function validateLimits({ concurrency, timeoutMs, budgetSeconds }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > LIMITS.maxConcurrency) {
    throw new MutationSafetyError('CONCURRENCY_LIMIT', `并发必须为 1..${LIMITS.maxConcurrency}（硬上限），收到：${concurrency}`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > LIMITS.perMutantTimeoutMs) {
    throw new MutationSafetyError('TIMEOUT_LIMIT', `单变异超时必须 ≤ ${LIMITS.perMutantTimeoutMs}ms，收到：${timeoutMs}`);
  }
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) {
    throw new MutationSafetyError('BUDGET_LIMIT', `总预算必须为正数（秒），收到：${budgetSeconds}`);
  }
}

/**
 * 跑一轮变异检查。
 *
 * @returns {Promise<object>} 机器可读报告（JSON 友好；写 `--json-out` 用的就是它）。
 */
export async function runMutationCheck(options = {}) {
  const repoRoot = options.repoRoot ? resolve(options.repoRoot) : REPO_ROOT;
  const runId = options.runId ?? newRunId();
  const tempRoot = resolve(options.tempRoot ?? join(tmpdir(), `mw-mutation-${runId}`));
  const concurrency = options.concurrency ?? 1;
  const timeoutMs = options.timeoutMs ?? LIMITS.perMutantTimeoutMs;
  const budgetSeconds = options.budgetSeconds ?? LIMITS.defaultTotalBudgetSeconds;
  validateLimits({ concurrency, timeoutMs, budgetSeconds });

  const targetIds = options.targetIds ?? null;
  const targets = (options.targets ?? TARGETS)
    .filter((t) => !targetIds || targetIds.includes(t.id))
    .filter((t) => t.mutants.length > 0);
  const claims = options.equivalences ?? loadEquivalences(options.equivalencesPath ?? EQUIVALENCE_CATALOGUE);

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const deadline = t0 + budgetSeconds * 1000;
  const logs = [];
  const log = (line) => { logs.push(line); if (options.onLog) options.onLog(line); };

  const results = [];
  const cleanup = { tempRoot, attempted: false, removed: false, linksUnlinked: 0, error: null };
  let budgetExhausted = false;
  let workspace = null;
  let safetyFailure = null;

  try {
    workspace = createTempWorkspace({ repoRoot, tempRoot, target: 'w276' });
    log(`临时副本已建（仓外）：${workspace}`);

    // fixture 文件只写进临时副本（仓内零写）
    for (const t of targets) {
      if (!t.fixture) continue;
      for (const [rel, content] of Object.entries(t.fixtureFiles ?? FIXTURE_FILES)) writeIntoWorkspace(workspace, rel, content);
      log(`fixture 已写入临时副本：${t.file}`);
    }

    const evidenceDir = join(workspace, '__evidence__');
    mkdirSync(evidenceDir, { recursive: true });

    // ── 串行调度（并发 1 ≤ 硬上限 2；同一文件多变异体互不踩踏）──
    for (const target of targets) {
      const absFile = join(workspace, target.file);
      if (!existsSync(absFile)) {
        throw new MutationSafetyError('TARGET_FILE_MISSING', `临时副本缺目标文件：${target.file}`);
      }
      // 统一成 LF 再当变异基线（仓内个别文件是 CRLF；只影响临时副本，绝不动主树文件）
      const pristine = readFileSync(absFile, 'utf8').replace(/\r\n/g, '\n');
      for (const mutant of target.mutants) {
        if (Date.now() > deadline) {
          budgetExhausted = true;
          results.push({
            target: target.id, file: target.file, mutantId: mutant.id, tier: mutant.tier, kind: mutant.kind,
            note: mutant.note, status: 'budget-skipped', durationMs: 0, command: null,
          });
          continue;
        }
        const reportPath = join(evidenceDir, `${target.id}--${mutant.id}.json`);
        let mutated;
        try {
          mutated = applyMutant(pristine, mutant);
        } catch (error) {
          results.push({
            target: target.id, file: target.file, mutantId: mutant.id, tier: mutant.tier, kind: mutant.kind,
            note: mutant.note, status: 'error', detail: String(error && error.message ? error.message : error),
            durationMs: 0, command: null,
          });
          continue;
        }
        writeIntoWorkspace(workspace, target.file, mutated);
        const m0 = Date.now();
        let run;
        try {
          run = await runVitestOnce({ workspace, testFiles: target.tests, timeoutMs, reportPath });
        } finally {
          // 逐条还原（异常也还原，供后续变异体/探针用干净基线）
          writeIntoWorkspace(workspace, target.file, pristine);
        }
        const verdict = classifyVitestRun({
          workspace, reportPath, timedOut: run.timedOut, code: run.code, spawnFailed: run.spawnFailed, err: run.err,
        });
        results.push({
          target: target.id,
          file: target.file,
          mutantId: mutant.id,
          tier: mutant.tier,
          kind: mutant.kind,
          note: mutant.note,
          from: mutant.from,
          to: mutant.to,
          status: verdict.status,
          detail: verdict.detail ?? null,
          timeoutKill: run.timedOut && run.sentinel && existsSync(run.sentinel)
            ? readFileSync(run.sentinel, 'utf8').trim()
            : null,
          tests: verdict.tests ?? null,
          durationMs: Date.now() - m0,
          command: run.command,
        });
        log(`  [${target.id}] ${mutant.id} → ${verdict.status} (${Date.now() - m0}ms)`);
      }
    }

    // ── 等价声明核验：只对「存活」的等价层级变异体跑差分探针 ──
    // 全量跑（未按目标/清单过滤）时，清单里对不上任何变异体的条目 = 清单陈旧/笔误 → 拒；子集跑则跳过不追究。
    const strictClaims = !targetIds && !options.targets;
    const equivalences = [];
    for (const claim of claims) {
      const shapeProblems = validateEquivalenceShape(claim);
      const matched = results.find((r) => r.file === claim?.file && r.mutantId === claim?.mutantId);
      const entry = {
        file: claim?.file ?? null,
        mutantId: claim?.mutantId ?? null,
        kind: claim?.kind ?? null,
        reason: claim?.reason ?? null,
        accepted: false,
        rejected: [],
        witnessPassed: false,
        witnessCommand: null,
      };
      if (shapeProblems.length > 0) entry.rejected.push(...shapeProblems.map((p) => `SHAPE: ${p}`));
      if (!matched) {
        if (strictClaims) {
          entry.rejected.push('CLAIM_UNKNOWN_MUTANT: 清单声明的 (file, mutantId) 不在本轮白名单结果里');
        } else {
          entry.skipped = 'claim-mutant-not-in-this-run';
        }
      } else if (matched.status !== 'survived') {
        entry.rejected.push(`CLAIM_NOT_SURVIVING: 变异体实际状态为 ${matched.status}（声明冗余，请清清单）`);
      }

      if (entry.rejected.length === 0 && matched) {
        const target = targets.find((t) => t.id === matched.target);
        const absFile = join(workspace, matched.file);
        const pristine = readFileSync(absFile, 'utf8'); // 此刻已是 pristine（逐条还原过）
        const pristinePath = absFile.replace(/\.ts$/, '.__w276_pristine__.ts');
        writeIntoWorkspace(workspace, relative(workspace, pristinePath), pristine);
        writeIntoWorkspace(workspace, matched.file, applyMutant(pristine, matched));

        const witnessTestRel = `packages/shared/tests/__w276_witness__/${target.id}--${matched.mutantId}.test.ts`;
        const witnessTestAbs = join(workspace, witnessTestRel);
        const relFromWitness = (to) => {
          const r = relative(dirname(witnessTestAbs), to).split(sep).join('/');
          return r.startsWith('.') ? r.replace(/\.ts$/, '.js') : `./${r.replace(/\.ts$/, '.js')}`;
        };
        const source = buildWitnessTestSource({
          claim,
          mutantRelFromWitness: relFromWitness(absFile),
          pristineRelFromWitness: relFromWitness(pristinePath),
        });
        writeIntoWorkspace(workspace, witnessTestRel, source);

        const witnessReportPath = join(evidenceDir, `witness--${matched.mutantId}.json`);
        const w0 = Date.now();
        const wrun = await runVitestOnce({ workspace, testFiles: [witnessTestRel], timeoutMs, reportPath: witnessReportPath });
        const wverdict = classifyVitestRun({
          workspace, reportPath: witnessReportPath, timedOut: wrun.timedOut, code: wrun.code, spawnFailed: wrun.spawnFailed, err: wrun.err,
        });
        entry.witnessCommand = wrun.command;
        entry.witnessStatus = wverdict.status;
        entry.witnessDurationMs = Date.now() - w0;
        entry.witnessPassed = wverdict.status === 'survived' || wverdict.status === 'killed';
        // 探针测试「通过」= vitest survived；「分歧」= vitest killed（be 断言失败）
        if (wverdict.status === 'survived') {
          entry.accepted = true;
        } else if (wverdict.status === 'killed') {
          entry.rejected.push('WITNESS_DIVERGED: 差分探针发现 pristine 与 mutant 输出不同 → 等价声明不成立，变异体留在非等价存活清单');
        } else {
          entry.rejected.push(`WITNESS_ERROR: 探针运行异常（${wverdict.status}）${wverdict.detail ?? ''}`);
        }
        // 还原 + 删临时 pristine 拷贝（探针物只在本次运行内存在）
        writeIntoWorkspace(workspace, matched.file, pristine);
        rmSync(pristinePath, { force: true });
        rmSync(witnessTestAbs, { force: true });
        log(`  [等价核验] ${matched.mutantId} → ${entry.accepted ? 'accepted' : `rejected(${entry.rejected.join('; ')})`}`);
      }
      equivalences.push(entry);
    }

    // ── 汇总 ──
    const killed = results.filter((r) => r.status === 'killed');
    const survived = results.filter((r) => r.status === 'survived');
    const timeouts = results.filter((r) => r.status === 'timeout');
    const errors = results.filter((r) => r.status === 'error');
    const budgetSkipped = results.filter((r) => r.status === 'budget-skipped');
    const acceptedEquivalent = equivalences.filter((e) => e.accepted);
    const rejectedClaims = equivalences.filter((e) => !e.accepted && e.rejected.length > 0);
    const acceptedIds = new Set(acceptedEquivalent.map((e) => e.mutantId));

    // 非等价存活 = 所有「没被杀、也不是已接受等价、也不是 fixture 预期存活」的变异体
    // （**含**真实测试缺口；工单 §一：非等价存活 ≠ 0 时如实输出存活清单交审计判测试缺口）
    const nonEquivalentSurvivors = survived
      .filter((r) => {
        if (r.tier === 'expected-survivor') return false;
        if (r.tier === 'equivalent') return !acceptedIds.has(r.mutantId);
        return true;
      })
      .map((r) => ({ file: r.file, mutantId: r.mutantId, tier: r.tier, kind: r.kind, note: r.note, command: r.command, durationMs: r.durationMs }));

    const expectedSurvivorMissing = results
      .filter((r) => r.tier === 'expected-survivor' && r.status !== 'survived')
      .map((r) => ({ mutantId: r.mutantId, status: r.status, note: r.note }));

    const equivalentClaimedButKilled = results
      .filter((r) => r.tier === 'equivalent' && r.status === 'killed')
      .map((r) => r.mutantId);

    let exitCode = 0;
    if (nonEquivalentSurvivors.length > 0 || rejectedClaims.length > 0 || errors.length > 0 || timeouts.length > 0 || expectedSurvivorMissing.length > 0 || equivalentClaimedButKilled.length > 0) {
      exitCode = 1;
    }
    if (budgetExhausted || budgetSkipped.length > 0) exitCode = 2;

    const report = {
      tool: 'W-276 mutation-check',
      runId,
      repoRoot,
      tempRoot,
      baseline: options.baseline ?? null,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      schedule: { mode: 'serial', concurrency, maxConcurrency: LIMITS.maxConcurrency },
      limits: { perMutantTimeoutMs: timeoutMs, totalBudgetSeconds: budgetSeconds, minReasonLength: LIMITS.minReasonLength },
      targets: targets.map((t) => ({ id: t.id, title: t.title, file: t.file, tests: t.tests, mutants: t.mutants.length })),
      mutants: results,
      equivalences,
      summary: {
        totalMutants: results.length,
        killed: killed.length,
        survived: survived.length,
        timeouts: timeouts.length,
        errors: errors.length,
        budgetSkipped: budgetSkipped.length,
        expectedSurvivors: survived.filter((r) => r.tier === 'expected-survivor').map((r) => r.mutantId),
        expectedSurvivorMissing,
        nonEquivalentSurvivors,
        equivalentsAccepted: acceptedEquivalent.map((e) => e.mutantId),
        equivalenceClaimsRejected: rejectedClaims.map((e) => ({ mutantId: e.mutantId, rejected: e.rejected })),
        equivalentClaimedButKilled,
        // 显式再列一份「真实测试缺口」：与上面的 nonEquivalentSurvivors 同源（同 4 条），
        // 保留原字段名 `gaps` 以免被误读成「缺口被移走/改名掩盖」（小甜 20261227-222731-802526 补正令）。
        gaps: nonEquivalentSurvivors,
        exitCode,
      },
      cleanup,
      logs,
    };
    return report;
  } catch (error) {
    safetyFailure = error;
    throw error;
  } finally {
    cleanup.attempted = true;
    try {
      const r = removeTempWorkspace(tempRoot, { log });
      cleanup.removed = r.removed;
      cleanup.linksUnlinked = r.linksUnlinked;
    } catch (cleanupError) {
      cleanup.error = String(cleanupError && cleanupError.message ? cleanupError.message : cleanupError);
      if (!safetyFailure) throw cleanupError;
    }
  }
}

// ---------------------------------------------------------------------------
// 七、CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { targetIds: null, concurrency: 1, timeoutMs: LIMITS.perMutantTimeoutMs, budgetSeconds: LIMITS.defaultTotalBudgetSeconds };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new MutationSafetyError('CLI_ARGS', `参数 ${a} 缺值`);
      return argv[i];
    };
    if (a === '--list') opts.list = true;
    else if (a === '--temp-root') opts.tempRoot = next();
    else if (a === '--targets') opts.targetIds = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--concurrency') opts.concurrency = Number(next());
    else if (a === '--timeout-ms') opts.timeoutMs = Number(next());
    else if (a === '--budget-seconds') opts.budgetSeconds = Number(next());
    else if (a === '--json-out') opts.jsonOut = next();
    else if (a === '--equivalences') opts.equivalencesPath = next();
    else if (a === '--baseline') opts.baseline = next();
    else throw new MutationSafetyError('CLI_ARGS', `未知参数：${a}`);
  }
  return opts;
}

function printSummary(report) {
  const s = report.summary;
  const lines = [];
  lines.push('');
  lines.push('=== W-276 关键纯函数自动微变异 · 汇总 ===');
  lines.push(`runId ${report.runId} · 基线 ${report.baseline ?? '(未声明)'} · 耗时 ${(report.durationMs / 1000).toFixed(1)}s`);
  lines.push(`调度：${report.schedule.mode}（并发 ${report.schedule.concurrency}/${report.schedule.maxConcurrency}）· 单变异超时 ${report.limits.perMutantTimeoutMs}ms · 总预算 ${report.limits.totalBudgetSeconds}s`);
  lines.push(`变异体总数 ${s.totalMutants}：杀 ${s.killed} · 存活 ${s.survived} · 超时 ${s.timeouts} · 异常 ${s.errors} · 预算跳过 ${s.budgetSkipped}`);
  lines.push(`fixture 预期存活：${s.expectedSurvivors.join(', ') || '(无)'}${s.expectedSurvivorMissing.length ? ` · 未复现：${s.expectedSurvivorMissing.map((x) => x.mutantId).join(', ')}` : ''}`);
  lines.push(`等价声明被接受：${s.equivalentsAccepted.join(', ') || '(无)'}`);
  lines.push(`等价声明被拒：${s.equivalenceClaimsRejected.map((x) => `${x.mutantId}(${x.rejected.join('|')})`).join(', ') || '(无)'}`);
  lines.push(`【非等价存活清单】(=0 才过闸；否则如实交审计判测试缺口)：${s.nonEquivalentSurvivors.map((x) => `${x.mutantId}[${x.tier}]`).join(', ') || '(空)'}`);
  lines.push(`　└ 真实测试缺口（summary.gaps，与非等价存活清单同源同 4 条）：${s.gaps.map((x) => x.mutantId).join(', ') || '(无)'}`);
  lines.push(`　└ 说明：${s.nonEquivalentSurvivors.length > 0 ? '上面这些存活变异体＝真实测试缺口（工具不私改主测试/生产去杀它们；交付面把清单交给小甜/小美/审计另立补测）' : '无'}`);
  lines.push(`清理：tempRoot=${report.cleanup.tempRoot} removed=${report.cleanup.removed} linksUnlinked=${report.cleanup.linksUnlinked}${report.cleanup.error ? ` error=${report.cleanup.error}` : ''}`);
  lines.push(`退出码 ${s.exitCode}`);
  lines.push('');
  console.log(lines.join('\n'));
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error && error.message ? error.message : error));
    process.exitCode = 1;
    return;
  }
  if (opts.list) {
    for (const t of TARGETS) {
      console.log(`\n# ${t.id} · ${t.title}\n  文件 ${t.file}\n  测试 ${t.tests.join(', ')}`);
      for (const m of t.mutants) console.log(`  - [${m.tier}] ${m.id} (${m.kind}) ${m.note}`);
    }
    return;
  }
  let report;
  try {
    report = await runMutationCheck({
      ...opts,
      onLog: (line) => console.log(line),
    });
  } catch (error) {
    console.error(`\n✗ 变异检查异常：${String(error && error.stack ? error.stack : error)}`);
    process.exitCode = 2;
    return;
  }
  printSummary(report);
  if (opts.jsonOut) {
    writeFileSync(resolve(opts.jsonOut), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`JSON 报告已写：${resolve(opts.jsonOut)}`);
  }
  process.exitCode = report.summary.exitCode;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  await main();
}
