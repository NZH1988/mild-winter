#!/usr/bin/env node
/**
 * Frost Dash · 样机自带的本地页面服务（R-1 入口）。
 * 用法（仓库根）：node games/frost-dash/scripts/serve.mjs [--port 4173]
 * 只服务 games/frost-dash/page/index.html 与其 esbuild 入口 bundle。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const PAGE = join(ROOT, 'games', 'frost-dash', 'page');

const WORKSPACE_ALIAS = {
  '@mildwinter/december/enso': join(ROOT, 'packages', 'december', 'src', 'enso', 'index.ts'),
  '@mildwinter/december': join(ROOT, 'packages', 'december', 'src', 'index.ts'),
  '@mildwinter/enso': join(ROOT, 'packages', 'enso', 'src', 'index.ts'),
  '@mildwinter/runtime': join(ROOT, 'packages', 'runtime', 'src', 'index.ts'),
};

async function loadEsbuild() {
  try { const m = await import('esbuild'); return m.default ?? m; } catch { /* fall through */ }
  const store = join(ROOT, 'node_modules', '.pnpm');
  for (const entry of readdirSync(store)) {
    if (!entry.startsWith('esbuild@')) continue;
    const mainPath = join(store, entry, 'node_modules', 'esbuild', 'lib', 'main.js');
    if (existsSync(mainPath)) {
      const m = await import(pathToFileURL(mainPath).href);
      return m.default ?? m;
    }
  }
  throw new Error('找不到 esbuild（复用 vitest 已装依赖，不新增依赖）');
}

/** 把游戏包内的 `../src/x.js` 说明符解析到同目录的 `.ts`（仓库 TS 约定）。 */
const gameTsResolve = {
  name: 'frost-dash-ts-resolve',
  setup(build) {
    build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, (args) => {
      const importer = args.importer.replace(/\\/g, '/');
      if (!importer.includes('/games/frost-dash/')) return undefined;
      return { path: resolve(dirname(args.importer), args.path.replace(/\.js$/, '.ts')) };
    });
  },
};

function fail(message) {
  console.error(`✗ serve: ${message}`);
  process.exit(1);
}

function parsePort(argv) {
  const idx = argv.indexOf('--port');
  if (idx < 0) return 4173;
  const port = Number.parseInt(argv[idx + 1] ?? '', 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port 需要 0–65535 的整数');
  return port;
}

const port = parsePort(process.argv.slice(2));
const htmlPath = join(PAGE, 'index.html');
const entryPath = join(PAGE, 'main.ts');
if (!existsSync(htmlPath) || !existsSync(entryPath)) fail('页面文件缺失');

const esbuild = await loadEsbuild();
const result = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
  alias: WORKSPACE_ALIAS,
  plugins: [gameTsResolve],
  logLevel: 'silent',
});
const bundle = result.outputFiles[0].text;

const server = createServer((request, response) => {
  const path = (request.url ?? '/').split('?')[0];
  if (path === '/' || path === '/index.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(readFileSync(htmlPath, 'utf8'));
  } else if (path === '/main.bundle.js') {
    response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
    response.end(bundle);
  } else {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`✓ Frost Dash 样机页面：http://127.0.0.1:${port}/`);
  console.log('  真实 December 渲染器 + 玩家自己写的玩法；区区 R-1 入口。Ctrl+C 结束。');
});
const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
