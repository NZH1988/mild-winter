#!/usr/bin/env node
/**
 * Mild Winter · 游戏脚手架（W-160；W-188 增加引擎选择；W-287 增加 January 3D 模板）
 *
 * 用法（仓库根执行）：
 *   node scripts/create-game.mjs <name> [--engine december|november|january]
 *
 * 行为：
 *   - 校验 <name>（小写字母开头，可含小写字母/数字/单连字符，≤32 字符；拒绝已存在目录）；
 *   - 生成 games/<name>/：package.json、tsconfig.json、AGENTS.md（templates/game/AGENTS.md
 *     原样字节复制）、src/（对应引擎的 Provider 模板接线）、tests/、page/（最小渲染样架页面）；
 *     `--engine` 缺省为 december（保持 W-160 行为不变）；november 复制通用 November Provider 模板；
 *     january 复制最小 January 3D Provider 模板（W-287）；
 *   - 把 games/<name> 登记进 pnpm-lock.yaml 的 importers（与 pnpm-workspace.yaml 的 `games/*` 对齐，
 *     门禁 1 依赖一致性会读它）；
 *   - 任何一步失败都清理半成品目录，不留脏残留。
 *
 * 不生成玩法、关卡、敌人、规则、剧情；不覆盖仓库根 AGENTS.md；不碰既有 games/*。
 */

import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GAMES_DIR = join(ROOT, 'games');
const LOCK_PATH = join(ROOT, 'pnpm-lock.yaml');
const AGENTS_TEMPLATE = join(ROOT, 'templates', 'game', 'AGENTS.md');

const NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 32;

/**
 * 引擎脚手架配置：模板目录 + 游戏包依赖。
 * 缺省 december（W-160 原行为）；november 是 W-188 的通用 Provider 模板（无玩法）。
 */
export const ENGINE_CONFIG = {
  december: {
    label: 'December',
    template: 'december-provider',
    dependencies: {
      '@mildwinter/december': { specifier: 'workspace:*', link: 'link:../../packages/december' },
      '@mildwinter/enso': { specifier: 'workspace:*', link: 'link:../../packages/enso' },
      '@mildwinter/runtime': { specifier: 'workspace:*', link: 'link:../../packages/runtime' },
    },
  },
  november: {
    label: 'November',
    template: 'november-provider',
    dependencies: {
      '@mildwinter/november': { specifier: 'workspace:*', link: 'link:../../packages/november' },
      '@mildwinter/enso': { specifier: 'workspace:*', link: 'link:../../packages/enso' },
      '@mildwinter/runtime': { specifier: 'workspace:*', link: 'link:../../packages/runtime' },
    },
  },
  // W-287 · SB-04：最小 January（3D）Provider 模板——公开 API 接线（createJanuaryEnsoProvider + guardProvider）。
  january: {
    label: 'January',
    template: 'january-provider',
    dependencies: {
      '@mildwinter/january': { specifier: 'workspace:*', link: 'link:../../packages/january' },
      '@mildwinter/enso': { specifier: 'workspace:*', link: 'link:../../packages/enso' },
      '@mildwinter/runtime': { specifier: 'workspace:*', link: 'link:../../packages/runtime' },
    },
  },
  // W-288 · SB-04 余项：纯 ENSO 自写 Provider 最小骨架，不绑定 December/November/January，
  // 只依赖 @mildwinter/enso，供自定义规则作者不必从别的引擎模板删接线。
  custom: {
    label: 'Custom',
    template: 'custom-provider',
    dependencies: {
      '@mildwinter/enso': { specifier: 'workspace:*', link: 'link:../../packages/enso' },
    },
  },
};

function fail(message) {
  console.error(`✗ create-game: ${message}`);
  process.exit(1);
}

function validateName(name) {
  if (!name) fail('缺少 <name>。用法：node scripts/create-game.mjs <name>');
  if (name.length > MAX_NAME_LENGTH) fail(`名称过长（最多 ${MAX_NAME_LENGTH} 字符）：${name}`);
  if (!NAME_PATTERN.test(name)) {
    fail(`非法名称「${name}」：只允许小写字母开头，由小写字母/数字/单连字符组成（例：my-game）`);
  }
}

/**
 * W-286 · SB-02：模板文件里「指向仓库 packages/ 的相对 import」在拷贝到 games/<name>/ 后
 * 深度差一层（原位 5 层：templates/engine/<tpl>/tests/runtime → 根；生成后 4 层：games/<name>/tests/runtime → 根），
 * 不重写则该 import 多退一层、解析不到模块（生成游戏 tsc 报 TS2307）。
 *
 * 本函数只按深度差重写这类相对 import 的 `../` 层数，**其它内容字节不动**；
 * 模板原位文件本身不被修改（只改拷贝产物）。
 */
const PACKAGE_IMPORT_RE = /\bfrom\s*(['"])((?:\.\.\/)+)(packages\/)/g;

/**
 * 按深度差重写「指向 packages/ 的相对 import」。
 * @param {Buffer} content 模板文件原始字节
 * @param {number} depthDelta 目标深度 − 源深度（生成到 games/ 下为 −1）
 * @returns {Buffer} 重写后的字节（无命中时原样返回）
 */
export function rewriteRelativePackageImports(content, depthDelta) {
  if (!depthDelta) return content;
  const text = content.toString('utf8');
  if (!text.includes('packages/')) return content;
  const rewritten = text.replace(PACKAGE_IMPORT_RE, (all, quote, ups, pkg) => {
    const levels = (ups.match(/\.\.\//g) || []).length;
    const target = levels + depthDelta;
    if (target < 1) return all;
    return `from ${quote}${'../'.repeat(target)}${pkg}`;
  });
  return rewritten === text ? content : Buffer.from(rewritten, 'utf8');
}

/** 读出文本里「指向 packages/ 的相对 import」的 `../` 层数（供测试与自检用） */
export function relativePackageImportLevels(text) {
  const levels = [];
  const re = new RegExp(PACKAGE_IMPORT_RE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    levels.push((m[2].match(/\.\.\//g) || []).length);
  }
  return levels;
}

export function collectTemplateFiles(templateDir, depthDelta = 0) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else files.push({ rel, content: rewriteRelativePackageImports(readFileSync(full), depthDelta) });
    }
  };
  for (const section of ['src', 'tests', 'page']) {
    const dir = join(templateDir, section);
    if (!existsSync(dir)) fail(`模板缺失：${relative(ROOT, dir).replace(/\\/g, '/')}/`);
    walk(dir, section);
  }
  return files;
}

function packageManifest(name, dependencies) {
  return {
    name: `@mildwinter/game-${name}`,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: `Mild Winter 游戏包 ${name}（由 scripts/create-game.mjs 生成；空包骨架，玩法由作者写）`,
    dependencies: Object.fromEntries(
      Object.entries(dependencies).map(([dep, meta]) => [dep, meta.specifier]),
    ),
  };
}

function gameTsconfig() {
  return {
    extends: '../../tsconfig.json',
    include: ['src/**/*.ts', 'tests/**/*.ts', 'page/**/*.ts'],
  };
}

function addLockfileImporter(text, name, dependencies) {
  const key = `games/${name}`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  if (lines.some(line => line === `  ${key}:`)) return text;
  const importersIdx = lines.findIndex(line => line === 'importers:');
  const packagesIdx = lines.findIndex((line, index) => index > importersIdx && line === 'packages:');
  if (importersIdx < 0 || packagesIdx < 0) {
    throw new Error('pnpm-lock.yaml 结构无法识别（缺 importers: / packages: 段）');
  }
  const block = [
    `  ${key}:`,
    '    dependencies:',
    ...Object.entries(dependencies).flatMap(([dep, meta]) => [
      `      '${dep}':`,
      `        specifier: ${meta.specifier}`,
      `        version: ${meta.link}`,
    ]),
  ];
  let insertAt = -1;
  for (let i = importersIdx + 1; i < packagesIdx; i += 1) {
    const match = lines[i].match(/^  ([^\s:#][^:]*):$/);
    if (match && match[1] > key) { insertAt = i; break; }
  }
  if (insertAt >= 0) {
    lines.splice(insertAt, 0, ...block, '');
  } else {
    let end = packagesIdx;
    while (end > 0 && lines[end - 1] === '') end -= 1;
    lines.splice(end, 0, '', ...block);
  }
  return lines.join(eol);
}

function parseArgs(args) {
  let name = null;
  let engineKey = 'december';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--engine') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) fail(`--engine 缺少值（${Object.keys(ENGINE_CONFIG).join('|')}）`);
      engineKey = value;
      i += 1;
    } else if (arg.startsWith('--engine=')) {
      engineKey = arg.slice('--engine='.length);
    } else if (name === null) {
      name = arg;
    } else {
      fail(`多余参数：${arg}（用法：node scripts/create-game.mjs <name> [--engine ${Object.keys(ENGINE_CONFIG).join('|')}]）`);
    }
  }
  if (!name) fail(`用法：node scripts/create-game.mjs <name> [--engine ${Object.keys(ENGINE_CONFIG).join('|')}]`);
  const engine = ENGINE_CONFIG[engineKey];
  if (!engine) fail(`不支持的引擎「${engineKey}」（可选：${Object.keys(ENGINE_CONFIG).join(' | ')}）`);
  return { name, engineKey, engine };
}

function main() {
  const { name, engineKey, engine } = parseArgs(process.argv.slice(2));
  validateName(name);

  const targetDir = join(GAMES_DIR, name);
  if (existsSync(targetDir)) fail(`games/${name} 已存在，拒绝覆盖`);

  if (!existsSync(AGENTS_TEMPLATE)) fail('模板缺失：templates/game/AGENTS.md');
  if (!existsSync(LOCK_PATH)) fail('缺失 pnpm-lock.yaml');

  const agentsBytes = readFileSync(AGENTS_TEMPLATE);
  const templateDir = join(ROOT, 'templates', 'engine', engine.template);
  // W-286 · SB-02：模板目录与目标目录相对仓库根的深度不同（templates/engine/<tpl> = 3 层，
  // games/<name> = 2 层），拷贝时按深度差重写指向 packages/ 的相对 import。
  const templateDepth = relative(ROOT, templateDir).split(/[\\/]/).filter(Boolean).length;
  const targetDepth = relative(ROOT, targetDir).split(/[\\/]/).filter(Boolean).length;
  const depthDelta = targetDepth - templateDepth;
  const templateFiles = collectTemplateFiles(templateDir, depthDelta);
  const files = [
    ...templateFiles,
    { rel: 'AGENTS.md', content: agentsBytes },
    { rel: 'package.json', content: Buffer.from(`${JSON.stringify(packageManifest(name, engine.dependencies), null, 2)}\n`, 'utf8') },
    { rel: 'tsconfig.json', content: Buffer.from(`${JSON.stringify(gameTsconfig(), null, 2)}\n`, 'utf8') },
  ];

  const lockText = readFileSync(LOCK_PATH, 'utf8');
  const nextLock = addLockfileImporter(lockText, name, engine.dependencies);

  let created = false;
  try {
    mkdirSync(targetDir, { recursive: true });
    created = true;
    for (const file of files) {
      const outPath = join(targetDir, file.rel.split('/').join(process.platform === 'win32' ? '\\' : '/'));
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, file.content);
    }
    if (nextLock !== lockText) writeFileSync(LOCK_PATH, nextLock);
  } catch (error) {
    if (created) rmSync(targetDir, { recursive: true, force: true });
    fail(`创建失败，已清理半成品：${error instanceof Error ? error.message : String(error)}`);
  }

  console.log(`✓ 已生成 games/${name}/（${files.length} 个文件；引擎 ${engine.label}）`);
  for (const file of files.map(item => `  games/${name}/${item.rel}`).sort()) console.log(file);
  console.log(`✓ AGENTS.md 字节复制自 templates/game/AGENTS.md（${agentsBytes.length} bytes；仓库根 AGENTS.md 未动）`);
  console.log(`✓ 已复制 ${engine.label} Provider 模板 templates/engine/${engine.template}/`);
  if (depthDelta !== 0) {
    console.log(`✓ 已按目标深度重写指向 packages/ 的相对 import（深度差 ${depthDelta} 层：templates/engine/${engine.template} → games/${name}）`);
  }
  console.log(`✓ 已登记 pnpm-lock.yaml importer「games/${name}」`);
  console.log('\n下一步：');
  console.log('  node node_modules/typescript/bin/tsc --noEmit');
  console.log(`  node node_modules/vitest/vitest.mjs run games/${name}/tests`);
  const engineHint = engineKey === 'november'
    ? ''
    : engineKey === 'january'
      ? '，January 公开面见 templates/engine/january-provider/README.md（3D 页面用 node scripts/render-sample.mjs --serve --game <name> 看）'
      : '';
  console.log(`  读 games/${name}/AGENTS.md ${engineHint} 之后开始写玩法。`);
}

/**
 * 仅在「本文件被直接执行」时跑 main()。
 * 导出纯函数（rewriteRelativePackageImports / collectTemplateFiles）供回归测试 import 使用，
 * import 本模块不会生成任何游戏——CLI 行为与 W-160 起保持不变。
 */
function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
}

if (isDirectRun()) main();
