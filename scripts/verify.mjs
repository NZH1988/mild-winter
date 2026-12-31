#!/usr/bin/env node
/**
 * Mild Winter · 统一 verify 门禁编排器（纯 Node，无依赖）
 *
 * 用途：阶段收束全量验证（按章程 AGENTS.md §四.3，日常开发与工单自检/审计禁止运行本脚本，
 * 工单层级只跑 `tsc --noEmit` 与带明确路径的定向 `vitest run <路径>`）。
 *
 * 用法：
 *   node scripts/verify.mjs --full   # 阶段收束全量：门禁 1–6
 *   node scripts/verify.mjs          # 门禁 1–3（同样含全量测试，亦只在阶段收束场景使用）
 *
 * 门禁顺序（任一失败即停）：
 *   1 依赖一致性 —— 只读校验 lockfile ↔ manifest（不改文件、不加 --frozen-lockfile）
 *   2 类型 —— tsc --noEmit
 *   3 测试 —— vitest run（有限并行 + 每次调用独立临时目录）
 *   4 确定性 —— 同 seed 双跑（确定性套件连跑两遍）
 *   5 禁裸随机 —— 静态扫描 Math.random( / Date.now( / performance.now(
 *   6 扫描面自检 —— gate5Selftest
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FULL = process.argv.includes('--full');
const GATE_IDS = FULL ? [1, 2, 3, 4, 5] : [1, 2, 3];

function gate(id, title, fn) {
  console.log(`\n── 门禁 ${id} · ${title}`);
  const passed = fn();
  if (passed) {
    console.log(`✓ 门禁 ${id} 通过`);
  } else {
    console.error(`✗ 门禁 ${id} 失败 —— verify 在此中止，修复后重跑`);
    process.exit(1);
  }
}

/* ───────────────── 门禁 1 · 依赖一致性（只读） ───────────────── */

function parseLockfileImporters(text) {
  // pnpm-lock.yaml v9 的 importers 段：2 空格缩进的键；dependencies/devDependencies
  // 下 6 缩进的依赖名、8 缩进的 specifier。仅覆盖本仓库实际出现的形态。
  const importers = {};
  let current = null;
  let section = null;
  let depName = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) { current = null; section = null; depName = null; continue; } // 顶层键结束 importers
    const importerMatch = line.match(/^  ([^:\s][^:]*):(?:\s*\{\})?\s*$/);
    if (importerMatch) {
      current = importerMatch[1];
      importers[current] = {};
      section = null;
      depName = null;
      continue;
    }
    const sectionMatch = line.match(/^    (dependencies|devDependencies):\s*$/);
    if (sectionMatch) { section = sectionMatch[1]; continue; }
    const depMatch = line.match(/^      ('[^']+'|[^:\s]+):\s*$/);
    if (depMatch && current && section) {
      depName = depMatch[1].replace(/^'|'$/g, '');
      importers[current][section] ??= {};
      importers[current][section][depName] = null;
      continue;
    }
    const specMatch = line.match(/^        specifier: (.+)$/);
    if (specMatch && current && section && depName != null) {
      importers[current][section][depName] = specMatch[1].trim();
      depName = null;
    }
  }
  return importers;
}

function gate1() {
  const lockPath = join(ROOT, 'pnpm-lock.yaml');
  if (!existsSync(lockPath)) {
    console.error('✗ 缺 pnpm-lock.yaml');
    return false;
  }
  const importers = parseLockfileImporters(readFileSync(lockPath, 'utf8'));
  const manifests = [['.', join(ROOT, 'package.json')]];
  for (const dir of readdirSync(join(ROOT, 'packages'), { withFileTypes: true })) {
    if (dir.isDirectory()) manifests.push([`packages/${dir.name}`, join(ROOT, 'packages', dir.name, 'package.json')]);
  }
  // W-160：games/* 是 workspace 包（pnpm-workspace.yaml），有目录就必须有 package.json 且登记在 lockfile。
  const gamesDir = join(ROOT, 'games');
  if (existsSync(gamesDir)) {
    for (const dir of readdirSync(gamesDir, { withFileTypes: true })) {
      if (dir.isDirectory()) manifests.push([`games/${dir.name}`, join(gamesDir, dir.name, 'package.json')]);
    }
  }
  let bad = 0;
  for (const [key, manifestPath] of manifests) {
    const rel = relative(ROOT, manifestPath);
    if (!existsSync(manifestPath)) { console.error(`✗ 缺 ${rel}`); bad += 1; continue; }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const lockImp = importers[key];
    if (!lockImp) {
      console.error(`✗ lockfile 无 importer「${key}」，但 ${rel} 存在 → 跑 pnpm install 刷新 lockfile 后连同提交`);
      bad += 1;
      continue;
    }
    for (const section of ['dependencies', 'devDependencies']) {
      for (const [name, spec] of Object.entries(manifest[section] ?? {})) {
        const locked = lockImp[section]?.[name];
        if (locked == null) {
          console.error(`✗ ${rel} 的 ${section}.${name}@${spec} 未登记在 lockfile → 跑 pnpm install 后连同 lockfile 一起提交`);
          bad += 1;
        } else if (locked !== spec) {
          console.error(`✗ ${rel} 的 ${section}.${name} manifest=${spec} lockfile=${locked} → 跑 pnpm install 后连同 lockfile 一起提交`);
          bad += 1;
        }
      }
    }
  }
  if (bad > 0) return false;
  console.log(`✓ lockfile 与 ${manifests.length} 份 manifest 逐依赖一致（只读校验，未改任何文件）`);
  return true;
}

/* ───────────────── 门禁 2 / 3 / 4 · 类型 / 测试 / 确定性 ───────────────── */

// 工具入口：直接 node 拉包内 JS（避开 .bin shim 与 Windows 空格路径的引号问题）
const TOOL_ENTRIES = {
  tsc: ['typescript', 'bin', 'tsc'],
  vitest: ['vitest', 'vitest.mjs'],
};

// 有限并行度：兼顾速度与内存占用，避免无界并发抢满机器。
const VITEST_PARALLEL_ARGS = ['run', '--minWorkers=2', '--maxWorkers=4'];

// 每次工具子进程使用独立临时目录（TMP/TEMP/TMPDIR），隔离 vitest/vite 在系统 Temp 下创建的
// SSR 转换缓存与临时句柄，杜绝跨进程/跨任务并发清理同一 Temp 目录导致的 EPERM。
function runTool(binName, args, label) {
  const [pkg, ...rest] = TOOL_ENTRIES[binName];
  const entry = join(ROOT, 'node_modules', pkg, ...rest);
  if (!existsSync(entry)) { console.error(`✗ 找不到 ${binName}（先在仓库根 pnpm install）`); return false; }
  const childTmp = mkdtempSync(join(tmpdir(), 'mw-verify-child-'));
  try {
    const res = spawnSync(process.execPath, [entry, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, TMP: childTmp, TEMP: childTmp, TMPDIR: childTmp },
    });
    if (res.status !== 0) { console.error(`✗ ${label} 退出码 ${res.status}`); return false; }
    return true;
  } finally {
    try { rmSync(childTmp, { recursive: true, force: true }); } catch { /* 平台句柄延迟释放时不阻塞结果 */ }
  }
}

function findDeterminismTests() {
  // W-130：按 tests/determinism/ 目录收录（目录下任何 .test.ts 都入选），
  // 同时保留原文件名精确匹配（runtime / bouncing-ball 的 determinism.test.ts 不在该目录）。
  // W-156（D-031 裁一·①）：provider / 渲染 / AI 的非确定路径纳入同 seed 双跑——
  //   规则显式写在下面（可读可复核，不靠文件名碰巧含 determinism）。
  //   双跑语义不变：仍两遍、同 seed 集合（采用有限并行与独立临时目录）。
  // W-160：games/* 同样纳入（provider / renderer / AI / determinism 规则与 packages 同形）。
  // W-168：fixtures/ 为只读快照区，显式不在任何收录正则内（正则仅 packages|games 前缀）——
  // vitest include/exclude 与 gate5 断言同源固定该规则；收录范围扩展时不得把 fixtures 纳入。
  const isProviderTest = (rel) => /^(?:packages|games)\/[^/]+\/tests\/enso\/provider\.test\.ts$/.test(rel);
  const isRendererTest = (rel) => /^(?:packages|games)\/[^/]+\/tests\/renderer\/[^/]+\.test\.ts$/.test(rel);
  const isAiTest = (rel) =>
    /^(?:packages|games)\/[^/]+\/tests\/ai\/[^/]+\.test\.ts$/.test(rel)
    || rel === 'packages/november/tests/ai.test.ts';
  // 漏选确定性（D-031 口径 Nov=2）：有 4 条确定性用例但既不在 determinism/ 目录、文件名也不匹配——显式纳入。
  const isMissedDeterminism = (rel) => rel === 'packages/november/tests/determinism-input.test.ts';

  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.test.ts')) {
        const rel = relative(ROOT, p).replace(/\\/g, '/');
        const inDeterminismDir = basename(dirname(p)) === 'determinism';
        const isOriginal = entry.name === 'determinism.test.ts';
        if (
          isOriginal
          || inDeterminismDir
          || isProviderTest(rel)
          || isRendererTest(rel)
          || isAiTest(rel)
          || isMissedDeterminism(rel)
        ) found.push(rel);
      }
    }
  };
  walk(join(ROOT, 'packages'));
  // W-168：fixtures/ 为只读快照区（阶段四样本 frost-dash），显式不参与确定性套件收录——
  // 只 walk packages 与 games，不 walk fixtures；收录范围若扩展必须保持该排除。
  if (existsSync(join(ROOT, 'games'))) walk(join(ROOT, 'games'));
  return found.sort();
}

function gate4() {
  const files = findDeterminismTests();
  if (files.length === 0) {
    console.error('✗ 未找到 determinism.test.ts —— 确定性套件缺失，门禁 4 无法非空跑');
    return false;
  }
  console.log(`确定性套件（${files.length} 个文件，连跑两遍 = 同 seed 双跑）：`);
  for (const f of files) console.log(`  ${f}`);
  if (!runTool('vitest', [...VITEST_PARALLEL_ARGS, ...files], '确定性套件 第 1 遍')) return false;
  return runTool('vitest', [...VITEST_PARALLEL_ARGS, ...files], '确定性套件 第 2 遍（同 seed 双跑）');
}

/* ───────────────── 门禁 5 · 禁裸随机（静态扫描） ───────────────── */
//
// 定位口径（D-029 二 / D-031 裁一·②）：**正则静态扫描是快网、不是完备网**——别名经参数
// 传递、动态键名永远扫不尽。本门禁只管把"明显没绕"的裸随机/墙钟在提交前挡下。
// 门禁 4（同 seed 双跑）覆盖 `findDeterminismTests()` 动态选中的套件（determinism 目录/文件名、
// enso/provider、renderer 与 ai 测试），具体文件数以门禁 4 运行时打印清单为准；采用有限并行与
// 独立临时目录连跑两遍。静态扫描是快网不是完备网，覆盖边界以实际扫描清单如实说明为准。

const RANDOM_PATTERNS = [
  { re: /\bMath\.random\s*\(/, label: 'Math.random(' },
  { re: /\bDate\.now\s*\(/, label: 'Date.now(' },
  { re: /\bperformance\.now\s*\(/, label: 'performance.now(' },
  // W-146：别名裸引用（不带调用括号）——`const r = Math.random; r()` 绕过前三条，
  // 补“被当值取走”的形态（不引 ESLint，D-029 二）。
  { re: /\bMath\.random\b(?!\s*\()/, label: 'Math.random（裸引用/别名）' },
  { re: /\bDate\.now\b(?!\s*\()/, label: 'Date.now（裸引用/别名）' },
  { re: /\bperformance\.now\b(?!\s*\()/, label: 'performance.now（裸引用/别名）' },
];
// W-131：白名单从「整包前缀」收窄为显式文件清单；清完墙钟债后为空，
// 任何需要豁免的墙钟读取必须显式加入并留痕（不再默默扔进 runtime 就免扫）。
const WHITELIST_FILES = new Set();

function stripComments(source) {
  // 字符串感知的注释剥离：// 与 /* */ 内的内容清空，字符串内容替换为等长空格（保留换行与行号）。
  // W-146：模板串 `${}` 插值内是代码——进入插值后按 code 扫描，插值内的字符串/注释规则照常生效，
  // 用栈计数跟踪嵌套（插值里还能再套模板串）；模板文本字面内容（如 `Math.random()` 无 ${}）仍被剥除，不误伤。
  // 残留限制如实写：① 正则字面量里的 `//` 不做特殊处理（可能误判为注释，罕见）；
  // ② 别名绕过（`const r = Math.random; r()` 经参数传递/动态键名）不是本扫描能盖的——
  //    快网非完备网；「兜底」仅指门禁 4 双跑选中的套件（W-156 后 24 个文件，边界见门禁 5 段头注释）。
  let out = '';
  let i = 0;
  let state = 'code'; // code | line | block | sq | dq | tq
  const n = source.length;
  // 模板插值栈：每层记录“进入该 ${ 插值前已开的 { 数”，插值内遇到同层配对的 } 退回模板文本。
  const interpStack = [];
  let braceDepth = 0;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (c === "'") { state = 'sq'; out += c; i += 1; continue; }
      if (c === '"') { state = 'dq'; out += c; i += 1; continue; }
      if (c === '`') { state = 'tq'; out += c; i += 1; continue; }
      if (c === '{') { braceDepth += 1; out += c; i += 1; continue; }
      if (c === '}') {
        if (interpStack.length > 0 && braceDepth === interpStack[interpStack.length - 1]) {
          interpStack.pop();
          state = 'tq';
          out += c;
          i += 1;
          continue;
        }
        if (braceDepth > 0) braceDepth -= 1;
        out += c; i += 1; continue;
      }
      out += c; i += 1;
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; }
      i += 1;
    } else if (state === 'block') {
      if (c === '*' && next === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += '\n';
      i += 1;
    } else if (state === 'tq') {
      if (c === '\n') { out += '\n'; i += 1; continue; }
      if (c === '\\') { i += 2; continue; } // 转义连同下一字符一起跳过
      if (c === '`') { state = 'code'; out += ' '; i += 1; continue; }
      if (c === '$' && next === '{') {
        interpStack.push(braceDepth);
        state = 'code';
        out += '  ';
        i += 2; continue;
      }
      out += ' '; i += 1;
    } else {
      if (c === '\n') { out += '\n'; i += 1; continue; }
      if (c === '\\') { i += 2; continue; } // 转义连同下一字符一起跳过
      if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"')) state = 'code';
      out += ' '; i += 1;
    }
  }
  return out;
}

// W-174（W-168 O-1 加固）：门禁 5 扫描面声明常量——fixtures/ 只读快照区显式不在内；
// 扫描面真断言同时约束「根列表」与「实际扫描清单」两级。
const GATE5_SCAN_ROOTS = ['packages', 'games'];

function gate5Scan(baseRoot, rootDirs) {
  const hits = [];
  const scannedRels = [];
  const scan = (file) => {
    const rel = relative(baseRoot, file).replace(/\\/g, '/');
    // W-160：扫描 packages 与 games 下的 **/src/**/*.ts（游戏源码同样禁裸随机/墙钟）。
    if (!rel.includes('/src/')) return;
    if (rel.endsWith('.d.ts')) return; // 声明文件不含可执行代码（验收口径 14.8）
    if (WHITELIST_FILES.has(rel)) return; // W-131：显式文件白名单（当前为空＝零豁免）
    scannedRels.push(rel);
    const rawLines = readFileSync(file, 'utf8').split('\n');
    const codeLines = stripComments(rawLines.join('\n')).split('\n');
    codeLines.forEach((code, idx) => {
      for (const { re, label } of RANDOM_PATTERNS) {
        if (re.test(code)) hits.push({ rel, line: idx + 1, label, original: rawLines[idx].trim() });
      }
    });
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.ts')) scan(p);
    }
  };
  for (const d of rootDirs) {
    const abs = join(baseRoot, d);
    if (existsSync(abs)) walk(abs);
  }
  // W-174（W-168 O-1 加固）：扫描面真断言——面级清单独立于命中级 hits：
  // 即使 fixtures/ 下的样本恰好「干净」，只要进扫描面就红，不再只看命中。
  const faceViolations = scannedRels.filter((rel) => rel.startsWith('fixtures/'));
  const rootViolations = rootDirs.filter((d) => d === 'fixtures' || d.startsWith('fixtures/'));
  return { hits, scannedRels, faceViolations, rootViolations };
}

function gate5() {
  const rootDirs = GATE5_SCAN_ROOTS.filter((d) => existsSync(join(ROOT, d)));
  const { hits, scannedRels, faceViolations, rootViolations } = gate5Scan(ROOT, rootDirs);
  // ① 面级真断言（W-174）：根列表与扫描清单均不得含 fixtures/——只读快照区不进统计。
  if (rootViolations.length > 0 || faceViolations.length > 0) {
    console.error('✗ W-174（W-168 O-1）门禁 5 扫描面被破坏：fixtures/ 出现在扫描面中（只读快照区不得纳入统计）');
    for (const d of rootViolations) console.error(`  ✗ 扫描根含：${d}`);
    for (const rel of faceViolations.slice(0, 10)) console.error(`  ✗ 扫描清单含：${rel}`);
    return false;
  }
  // ② 命中断言（保持 W-168 原行为）。
  if (hits.some((h) => h.rel.startsWith('fixtures/'))) {
    console.error('✗ W-168 排除规则被破坏：fixtures/ 出现在门禁 5 扫描结果中（只读快照区不得纳入统计）');
    return false;
  }
  if (hits.length > 0) {
    for (const h of hits) console.error(`✗ ${h.rel}:${h.line}  ${h.label}  ← ${h.original}`);
    console.error(`✗ 门禁 5 命中 ${hits.length} 处裸随机/真实时间（白名单外）`);
    return false;
  }
  console.log(`✓ 门禁 5 通过：扫描 ${scannedRels.length} 个源文件，白名单外零命中`);
  return true;
}

// W-174（W-168 O-1 加固）：可复现自检——临时假仓证明「fixtures/ 进扫描面即红」。
// 用法：node scripts/verify.mjs --gate5-selftest；独立于正式门禁跑，不产生门禁计数。
function gate5Selftest() {
  const fake = mkdtempSync(join(tmpdir(), 'gate5-selftest-'));
  try {
    const write = (rel, body) => {
      const p = join(fake, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, body);
    };
    write('packages/sample/src/ok.ts', 'export const OK = 1;\n');
    write('games/sample/src/ok2.ts', 'export const OK2 = 2;\n');
    write('fixtures/sample/src/evil.ts', 'export const EVIL = Math.random();\n');
    // 正道扫描：三根不含 fixtures → 干净。
    const clean = gate5Scan(fake, ['packages', 'games']);
    const cleanOk = clean.faceViolations.length === 0 && clean.rootViolations.length === 0 && clean.hits.length === 0;
    // 复现「进面即红」：把 fixtures 误扩进根 → 面级断言必须红（即使不跑命中逻辑也已破坏）。
    const broken = gate5Scan(fake, ['packages', 'games', 'fixtures']);
    const redOnFace = broken.faceViolations.length > 0 || broken.rootViolations.length > 0;
    const redOnHits = broken.hits.some((h) => h.rel.startsWith('fixtures/'));
    console.log(`  gate5-selftest · 正道扫描干净：${cleanOk ? '✓' : '✗'}`);
    console.log(`  gate5-selftest · fixtures 进面即红（面级）：${redOnFace ? '✓' : '✗'}`);
    console.log(`  gate5-selftest · fixtures 命中可见（命中级）：${redOnHits ? '✓' : '✗'}`);
    const ok = cleanOk && redOnFace && redOnHits;
    console.log(`${ok ? '✓' : '✗'} 门禁 5 扫描面自检${ok ? '通过' : '失败'}`);
    return ok;
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

/* ───────────────── 编排 ───────────────── */

if (process.argv.includes('--gate5-selftest')) {
  // 自检旗标模式：只跑自检，不进正式门禁、不产生计数。
  const ok = gate5Selftest();
  process.exit(ok ? 0 : 1);
}

console.log(`Mild Winter verify（${FULL ? 'verify:full · 门禁 1–6（阶段收束）' : 'verify · 门禁 1–3'}）`);
if (FULL) {
  gate(1, '依赖一致性（只读）', gate1);
  gate(2, '类型 tsc --noEmit', () => runTool('tsc', ['--noEmit'], 'tsc --noEmit'));
  gate(3, '测试 vitest run', () => runTool('vitest', VITEST_PARALLEL_ARGS, 'vitest run'));
  gate(4, '确定性（同 seed 双跑）', gate4);
  gate(5, '禁裸随机（静态扫描）', gate5);
  // W-185 · 件2（W-174 O-A / W-181 O-5）：门禁 5 扫描面自检入全量门禁。
  // 自检用临时假仓证明「fixtures/ 进扫描面即红」三绿——扫描面口径的防退化断言，
  // 不通过即 verify 失败（不再依赖手动旗标 --gate5-selftest；该旗标保留为独立快速入口）。
  gate(6, '门禁 5 扫描面自检（gate5-selftest）', () => {
    const ok = gate5Selftest();
    if (!ok) throw new Error('gate5-selftest 三绿未全过（扫描面口径可能被弱化）');
    return ok;
  });
} else {
  gate(1, '依赖一致性（只读）', gate1);
  gate(2, '类型 tsc --noEmit', () => runTool('tsc', ['--noEmit'], 'tsc --noEmit'));
  gate(3, '测试 vitest run', () => runTool('vitest', VITEST_PARALLEL_ARGS, 'vitest run'));
}
console.log('\n✓ verify 全部通过');
