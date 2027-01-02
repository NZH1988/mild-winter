#!/usr/bin/env node
/**
 * export-public.mjs · Mild Winter 公开仓快照导出器
 *
 * 用途：从内部工作仓导出一份不含内部 docs/、内部人事章程与邮箱映射的干净快照，
 *       供上传公开 GitHub 使用。公开快照与内部 master 完全分离：
 *       - 内部 master 继续保留 docs/ 与全部内部契约测试，多人协作与内部测试不受影响；
 *       - 公开快照通过白名单顶层条目复制（不复制 docs/、根 AGENTS.md、.mailmap、.workbuddy/）；
 *       - 公开版根 README.md 去掉 docs/ 与根 AGENTS.md 引用，文档导航指向 packages/README.md 与各包 README；
 *       - 精确剔除运行时依赖 docs/ 文件的内部文档治理测试（源码与包测试保留）；
 *       - 导出后自动执行四项硬校验（失败即抛错退出，绝不输出带病快照）：
 *         1) 根目录无 docs/、无 AGENTS.md、无 .mailmap；
 *         2) 所有保留的 *.test.ts / *.test.mjs 可执行代码行中不得引用 docs 路径；
 *         3) 全快照所有 .md 文件的所有相对 Markdown 链接指向真实存在的文件/目录（0 死链）；
 *         4) 公开版根 README.md 不含 docs/ 或 AGENTS.md 字样，且所有组件 README 与 packages/README.md 在位。
 *
 * 用法：
 *   node scripts/export-public.mjs --out D:\path\to\mildwinter-public --force --git
 *     --out <目录>  输出目录（必须位于仓库根之外；缺省为 os.tmpdir()/mildwinter-public）
 *     --force       若目标目录已存在且非空，先清空再导出（有严格防呆路径保护）
 *     --git         导出后在目标目录 git init -b main 并生成唯一一个干净 initial commit（不带任何旧历史）
 *
 * 说明：--git 的初始提交使用中性署名 `Mild Winter contributors <noreply@users.noreply.github.com>`，
 *       避免把本机 git 配置的个人姓名/邮箱写进公开历史。推送 GitHub 前请先 `pnpm install` 并按需本地复验。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SRC_ROOT = path.resolve(HERE, '..');

/** 白名单复制的顶层目录与文件（显式不含 docs/、AGENTS.md、.mailmap、.workbuddy/） */
export const PUBLIC_COPY_DIRS = Object.freeze([
  'packages',
  'templates',
  'scripts',
  'samples',
  'fixtures',
  'games',
]);

export const PUBLIC_COPY_FILES = Object.freeze([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'vitest.config.ts',
  '.gitignore',
  '.gitattributes',
  'LICENSE',
]);

/**
 * 不复制进公开快照的仓内相对文件（POSIX 分隔符）。
 * 1. 含内部成员/本地路径引用的附属说明；
 * 2. 在可执行代码里读取 docs/ 下文件（文档正文或证据目录）的内部文档治理测试。
 *    注意：packages/january/tests/renderer/lighting-contract.test.ts 已改读包内同目录
 *    lighting-3d-golden.json（该 JSON 随 packages/ 正常复制），故无需排除。
 */
export const PUBLIC_EXCLUDED_FILES = new Set([
  'fixtures/frost-dash/AGENTS.md',
  'fixtures/frost-dash/REPORT.md',
  'packages/sleet-match3/MIGRATION.md',
  'fixtures/frost-dash/evidence/r2-a.png',
  'fixtures/frost-dash/evidence/r2-b.png',
  'scripts/tests/version-registry.test.mjs',
  'scripts/tests/w208-docs.test.mjs',
  'scripts/tests/w208-presets.test.mjs',
  'scripts/tests/w213-docs.test.mjs',
  'scripts/tests/w221-docs.test.mjs',
  'scripts/tests/w221-evidence.test.mjs',
  'scripts/tests/w277-contract-map.test.mjs',
  'scripts/tests/w299-k41-06-contract.test.mjs',
  'packages/december/examples/lighting/tests/declare-a-light.test.ts',
  'packages/november/examples/lighting/tests/declare-a-light.test.ts',
  'packages/january/examples/lighting-3d/tests/declare-a-light-3d.test.ts',
]);

const PUBLIC_PACKAGE_READMES = Object.freeze([
  ['packages/README.md', '顶层架构不变量、三类引擎关系、现行版本与兼容闸总表、版本升级规则'],
  ['packages/enso/README.md', 'ENSO 协议层：五方法、校验与守卫、回放信封'],
  ['packages/runtime/README.md', '固定步运行时与宿主工具（RunLoop、宿主泵、HTTP 桥、条件推进、观测守卫、桥业务幂等）'],
  ['packages/shared/README.md', '共享工具层 13 个受控子路径与导出清单'],
  ['packages/december/README.md', 'December 等距 2.5D 引擎与 ENSO 适配器'],
  ['packages/november/README.md', 'November 侧视 2D 平台引擎与 ENSO 适配器'],
  ['packages/january/README.md', 'January 3D WebGL 引擎、纯代码建模与 ENSO 适配器'],
  ['packages/sleet-match3/README.md', 'Sleet 三消规则内核、turn-based Provider 与 65 关内容包'],
  ['packages/playtest/README.md', 'ENSO 策略评测夹具与回合制归因评估'],
  ['packages/_eval/README.md', '非产品实验脚手架 _eval 说明'],
]);

const SKIP_DIR_NAMES = new Set(['node_modules', '.git', 'dist', '.cache', '.vite', 'TEST', '.turbo']);

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * 路径防呆：拒绝导出到源仓库内部、盘符根目录或文件系统根目录。
 */
export function assertSafeOutDir(outDir, srcRoot = DEFAULT_SRC_ROOT) {
  const outAbs = path.resolve(outDir);
  const srcAbs = path.resolve(srcRoot);
  if (outAbs === srcAbs || outAbs.startsWith(srcAbs + path.sep)) {
    throw new Error(`拒绝把公开快照导出到源仓库内部：${outAbs}（请在仓库外另选目录，避免污染根目录白名单与测试）`);
  }
  if (outAbs === path.parse(outAbs).root) {
    throw new Error(`拒绝把公开快照导出到磁盘根目录：${outAbs}`);
  }
  return outAbs;
}

/**
 * 把给定 md 文本中的失效相对链接替换为纯文本标签（保留标签原有反引号格式），
 * 返回替换后的文本与实际替换的链接数。
 */
export function sanitizeDeadLinks(mdText, mdAbsPath) {
  let count = 0;
  const out = mdText.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (full, label, target) => {
    if (/^(https?:|mailto:|#|\/)/i.test(target)) return full;
    const relPart = target.split('#')[0];
    if (!relPart) return full;
    let decoded = relPart;
    try {
      decoded = decodeURIComponent(relPart);
    } catch {
      decoded = relPart;
    }
    const resolved = path.resolve(path.dirname(mdAbsPath), decoded);
    if (fs.existsSync(resolved)) return full;
    count += 1;
    return label;
  });
  return { text: out, replaced: count };
}

/**
 * 由内部 master 根 README 生成公开版根 README。
 */
export function buildPublicReadme(masterReadmeText, outRoot, repoUrl) {
  const marker = '\n## 六、文档导航';
  const idx = masterReadmeText.indexOf(marker);
  if (idx < 0) throw new Error('源 README.md 缺少「## 六、文档导航」分节，无法生成公开导航');
  let head = masterReadmeText.slice(0, idx);

  // 精确替换指向内部文档的版本查询条目（幂等：源 README 已是公开版文案时直接复用）
  const oldVer1 = '- 栈发布版本（`0.2.0`）与所有协议/兼容/格式版本的总表见 [`03-共享层规格.md`](docs/03-共享层规格.md) 第八节「现行版本总表」，并由 `scripts/tests/version-registry.test.mjs` 与源码常量自动对账；';
  const newVer1 = '- 栈发布版本（`0.2.0`）与所有协议/兼容/格式版本的总表见 [`packages/README.md`](packages/README.md) 第四节「现行版本与兼容闸总表」，由各组件包 `package.json` 与源码常量保持一致；';
  if (head.includes(oldVer1)) head = head.replace(oldVer1, newVer1);
  else if (!head.includes(newVer1)) throw new Error('源 README.md「版本号怎么查」首条文案未识别，请同步更新 export-public.mjs 的转换规则');

  const oldVer2 = '- 运行时兼容闸版本（快照/回放 `version` 比对字段）现行：`NOV_ENGINE_VERSION` `0.9.0`、`DEC_ENGINE_VERSION` `0.9.0`、`JAN_ENGINE_VERSION` `0.5.4`、`RPG_VERSION` `1.0.0`、`TURN_BATTLE_VERSION` `0.6.0`、`FIGHTING_VERSION` `0.6.0`；公开仓已对外发布，影响确定性轨迹、固定步时序、计时/触发/输入或 AI 行为的变更必须升对应引擎兼容闸版本，旧原生记录明确拒收、不自动迁移、不猜解（规则见 [`06-回放与存档格式.md`](docs/06-回放与存档格式.md) §2.1）。';
  const newVer2 = '- 运行时兼容闸版本（快照/回放 `version` 比对字段）现行：`NOV_ENGINE_VERSION` `0.9.0`、`DEC_ENGINE_VERSION` `0.9.0`、`JAN_ENGINE_VERSION` `0.5.4`、`RPG_VERSION` `1.0.0`、`TURN_BATTLE_VERSION` `0.6.0`、`FIGHTING_VERSION` `0.6.0`；公开仓已对外发布，影响确定性轨迹、固定步时序、计时/触发/输入或 AI 行为的变更必须升对应引擎兼容闸版本，旧原生记录明确拒收、不自动迁移、不猜解（升级规则见 [`packages/README.md`](packages/README.md) 第五节）。';
  if (head.includes(oldVer2)) head = head.replace(oldVer2, newVer2);
  else if (!head.includes(newVer2)) throw new Error('源 README.md「版本号怎么查」次条文案未识别，请同步更新 export-public.mjs 的转换规则');

  head = head.replace('本仓现行验证纪律（`AGENTS.md` §四.3）：', '本仓现行验证纪律：');
  // 目录树代码块中去掉内部 docs/ 行，并把 games/ 行改为收尾拐角
  head = head
    .split('\n')
    .filter((line) => !/^[├└]── docs\//.test(line))
    .map((line) => (line.startsWith('├── games/') ? line.replace(/^├── games\//, '└── games/') : line))
    .join('\n');

  if (repoUrl) {
    head = head.replace(/(# Mild Winter · 暖冬栈\r?\n)/, `$1\n> **GitHub 仓库**：<${repoUrl}>\n`);
  }

  const navLines = [
    '',
    '---',
    '',
    '## 六、文档导航（随包组件说明）',
    '',
    '> 顶层设计与升级规则、以及每个组件的详细接口与代码示例，都写在 `packages/` 内对应 README 中，不依赖外部文档目录。',
    '',
  ];
  for (const [rel, desc] of PUBLIC_PACKAGE_READMES) {
    const label = rel === 'packages/README.md' ? '`packages/README.md`' : `\`${rel.split('/')[1]}\``;
    navLines.push(`- [${label}](${rel}) — ${desc}`);
  }
  navLines.push('- [`LICENSE`](LICENSE) — MIT 开源许可证全文', '');

  let publicText = head + navLines.join('\n');
  // 兜底清理正文中残留的 docs/ 或根 AGENTS.md Markdown 链接
  publicText = sanitizeDeadLinks(publicText, path.join(outRoot, 'README.md')).text;
  publicText = publicText.replace(/`AGENTS\.md`/g, '仓库章程文件');

  if (publicText.includes('docs/') || publicText.includes('AGENTS.md')) {
    const badLine = publicText.split('\n').find((l) => l.includes('docs/') || l.includes('AGENTS.md'));
    throw new Error(`公开版 README 仍含内部路径字样，请补充转换规则：${badLine}`);
  }
  return publicText;
}

/** findTestDocsReferences 的自测单测文件（内部故意包含反例 docs 字符串以验证拦截规则，显式豁免） */
const GUARD_SELF_TEST_REL = 'scripts/tests/export-public.test.mjs';

/**
 * 扫描公开目录中所有测试文件，确保没有测试在可执行代码里引用 docs 路径。
 */
export function findTestDocsReferences(outRoot) {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(test|spec)\.(ts|mjs)$/.test(entry.name)) {
        const rel = toPosix(path.relative(outRoot, p));
        if (rel === GUARD_SELF_TEST_REL) continue;
        const lines = fs.readFileSync(p, 'utf8').split('\n');
        lines.forEach((line, i) => {
          const s = line.trim();
          if (s.startsWith('*') || s.startsWith('//') || s.startsWith('/*')) return;
          const stringStartsDocsPath = /['"`](?:\.\.\/)*docs\//.test(s);
          const joinWithDocsSeg = /['"`]docs['"`]\s*[,)\]]/.test(s)
            && /(?:join|resolve|readdirSync|readFileSync|existsSync)\s*\(/.test(s);
          if (stringStartsDocsPath || joinWithDocsSeg) {
            offenders.push(`${rel}:${i + 1}: ${s.slice(0, 120)}`);
          }
        });
      }
    }
  };
  walk(outRoot);
  return offenders;
}

function walkMarkdownFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdownFiles(p, out);
    else if (entry.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function runGit(outDir, args) {
  const r = spawnSync('git', args, { cwd: outDir, encoding: 'utf-8' });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败：${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

/**
 * 执行公开快照导出。
 */
export function exportPublic(options = {}) {
  const srcRoot = path.resolve(options.srcRoot ?? DEFAULT_SRC_ROOT);
  const outDir = assertSafeOutDir(options.outDir ?? path.join(os.tmpdir(), 'mildwinter-public'), srcRoot);
  const force = Boolean(options.force);

  if (fs.existsSync(outDir)) {
    const entries = fs.readdirSync(outDir);
    if (entries.length > 0 && !force) {
      throw new Error(`目标目录非空（${outDir}），如需覆盖请加 --force`);
    }
    if (force) fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  fs.mkdirSync(outDir, { recursive: true });

  for (const file of PUBLIC_COPY_FILES) {
    const src = path.join(srcRoot, file);
    if (!fs.existsSync(src)) throw new Error(`源文件缺失：${file}`);
    fs.copyFileSync(src, path.join(outDir, file));
  }

  for (const dir of PUBLIC_COPY_DIRS) {
    const srcDir = path.join(srcRoot, dir);
    fs.cpSync(srcDir, path.join(outDir, dir), {
      recursive: true,
      filter: (srcPath) => {
        const rel = toPosix(path.relative(srcRoot, srcPath));
        if (rel.split('/').some((seg) => SKIP_DIR_NAMES.has(seg))) return false;
        if (PUBLIC_EXCLUDED_FILES.has(rel)) return false;
        return true;
      },
    });
  }

  // 公开版根 README
  const masterReadme = fs.readFileSync(path.join(srcRoot, 'README.md'), 'utf8');
  const publicReadme = buildPublicReadme(masterReadme, outDir, options.repoUrl);
  fs.writeFileSync(path.join(outDir, 'README.md'), publicReadme, 'utf8');

  // 清理公开仓脚手架控制台提示中对内部 docs 路径的引用（仅导出副本，不动内部 master）
  const scaffoldPath = path.join(outDir, 'scripts', 'create-game.mjs');
  if (fs.existsSync(scaffoldPath)) {
    let s = fs.readFileSync(scaffoldPath, 'utf8');
    s = s.replace('，November 公开面见 docs/阶段七-写出侧补遗-多引擎与November.md', '');
    s = s.replace('与 docs/quickstart-game.md', '');
    fs.writeFileSync(scaffoldPath, s, 'utf8');
  }

  // 清理其余保留 Markdown 文件中指向不存在内部文件的链接，保证 0 死链
  const allMds = walkMarkdownFiles(outDir);
  let sanitizedLinks = 0;
  for (const mdFile of allMds) {
    if (path.resolve(mdFile) === path.resolve(outDir, 'README.md')) continue;
    const orig = fs.readFileSync(mdFile, 'utf8');
    const { text, replaced } = sanitizeDeadLinks(orig, mdFile);
    if (replaced > 0) {
      fs.writeFileSync(mdFile, text, 'utf8');
      sanitizedLinks += replaced;
    }
  }

  // ── 硬校验 ──
  // 纯文本硬断言：公开快照不得含二进制文件（含 NUL 字节即判二进制），确保文本上传通道无损
  const binaryFiles = [];
  const scanTextOnly = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) scanTextOnly(p);
      else {
        const buf = fs.readFileSync(p);
        if (buf.includes(0)) binaryFiles.push(toPosix(path.relative(outDir, p)));
      }
    }
  };
  scanTextOnly(outDir);
  if (binaryFiles.length > 0) {
    throw new Error(`公开快照校验失败：发现二进制文件（须改为文本夹具或加入 PUBLIC_EXCLUDED_FILES）：\n${binaryFiles.join('\n')}`);
  }
  for (const forbidden of ['docs', 'AGENTS.md', '.mailmap']) {
    if (fs.existsSync(path.join(outDir, forbidden))) {
      throw new Error(`公开快照校验失败：禁止出现的路径存在：${forbidden}`);
    }
  }
  for (const [rel] of PUBLIC_PACKAGE_READMES) {
    if (!fs.existsSync(path.join(outDir, rel))) {
      throw new Error(`公开快照校验失败：组件 README 缺失：${rel}`);
    }
  }
  const testDocsRefs = findTestDocsReferences(outDir);
  if (testDocsRefs.length > 0) {
    throw new Error(`公开快照校验失败：以下保留测试仍在代码里引用 docs 路径（请评估后加入 PUBLIC_EXCLUDED_FILES 或迁移其夹具到包内）：\n${testDocsRefs.join('\n')}`);
  }
  const deadLinks = [];
  for (const mdFile of allMds) {
    const txt = fs.readFileSync(mdFile, 'utf8');
    for (const m of txt.matchAll(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[2];
      if (/^(https?:|mailto:|#|\/)/i.test(target)) continue;
      const relPart = target.split('#')[0];
      if (!relPart) continue;
      const resolved = path.resolve(path.dirname(mdFile), relPart);
      if (!fs.existsSync(resolved)) {
        deadLinks.push(`${toPosix(path.relative(outDir, mdFile))} -> ${target}`);
      }
    }
  }
  if (deadLinks.length > 0) {
    throw new Error(`公开快照校验失败：存在死链：\n${deadLinks.join('\n')}`);
  }

  let commitSha = null;
  if (options.git) {
    runGit(outDir, ['init', '-b', 'main']);
    runGit(outDir, ['add', '-A']);
    runGit(outDir, [
      '-c', 'user.name=Mild Winter contributors',
      '-c', 'user.email=noreply@users.noreply.github.com',
      '-c', 'core.quotePath=false',
      'commit', '-m', 'chore: initial public release of Mild Winter 0.2.0 (MIT)',
    ]);
    commitSha = runGit(outDir, ['rev-parse', 'HEAD']);
  }

  return {
    outDir,
    markdownFiles: allMds.length,
    sanitizedLinks,
    commitSha,
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out') {
      opts.outDir = argv[i + 1];
      i += 1;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--git') {
      opts.git = true;
    } else if (a === '--repo-url') {
      opts.repoUrl = argv[i + 1];
      i += 1;
    } else if (a === '--help' || a === '-h') {
      opts.help = true;
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  return opts;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log('用法：node scripts/export-public.mjs --out <仓库外目录> [--force] [--git]');
    } else {
      const res = exportPublic(opts);
      console.log(`✓ 公开快照导出完成：${res.outDir}`);
      console.log(`  Markdown 文件 ${res.markdownFiles} 个（清理失效内部链接 ${res.sanitizedLinks} 处），死链 0，无 docs/、无内部 AGENTS.md/.mailmap`);
      if (res.commitSha) {
        console.log(`  干净 git 初始提交：${res.commitSha}（单提交、无历史 docs 残留）`);
      }
      console.log(`  下一步：cd "${res.outDir}" && pnpm install && pnpm typecheck，然后在 GitHub 新建空仓并添加 remote 推送 main。`);
    }
  } catch (err) {
    console.error(`✗ 公开快照导出失败：${err.message}`);
    process.exitCode = 1;
  }
}
