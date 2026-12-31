#!/usr/bin/env node
/**
 * Mild Winter · 最小渲染样架出图 / 页面入口（W-160；W-188 对齐多引擎）
 *
 * 用法（仓库根执行）：
 *   node scripts/render-sample.mjs [--out <png>] [--game <name>]   # 真实引擎渲染器出占位帧 PNG
 *   node scripts/render-sample.mjs --serve [--port 4173] [--game <name>]  # 浏览器打开占位场景页面
 *
 * 边界：这是「占位场景」的接线证明——**不算样机、不充当 R-1/R-2、不把占位图当样机证据**。
 * 画面由真实引擎渲染器画到软件画布 / 浏览器 canvas；不 mock 渲染器、不手绘替图。
 * 不带 `--game` 时默认 December 模板；`--game <name>` 使用该游戏包自己的
 * `createPlaceholderEngine` / `createRenderContext` / `drawFrame` 接线（December 或 November 均可）。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSoftwareCanvas, encodePng } from './lib/software-canvas.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WIDTH = 768;
const HEIGHT = 480;
const DEFAULT_OUT = join(ROOT, 'scratch', 'render-sample-placeholder.png');
const DEFAULT_PORT = 4173;
const GAME_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** 与根 tsconfig `paths` / vitest.config.ts `resolve.alias` 同表（不依赖各包 node_modules 链接）。 */
const WORKSPACE_ALIAS = {
  '@mildwinter/december/enso': join(ROOT, 'packages', 'december', 'src', 'enso', 'index.ts'),
  '@mildwinter/december': join(ROOT, 'packages', 'december', 'src', 'index.ts'),
  '@mildwinter/enso': join(ROOT, 'packages', 'enso', 'src', 'index.ts'),
  '@mildwinter/runtime': join(ROOT, 'packages', 'runtime', 'src', 'index.ts'),
  '@mildwinter/shared/canonicalize': join(ROOT, 'packages', 'shared', 'src', 'canonicalize', 'index.ts'),
  '@mildwinter/shared/prng': join(ROOT, 'packages', 'shared', 'src', 'prng', 'index.ts'),
  '@mildwinter/shared/i18n': join(ROOT, 'packages', 'shared', 'src', 'i18n', 'index.ts'),
  '@mildwinter/shared/persistence': join(ROOT, 'packages', 'shared', 'src', 'persistence', 'index.ts'),
  '@mildwinter/shared/audio': join(ROOT, 'packages', 'shared', 'src', 'audio', 'index.ts'),
  '@mildwinter/shared/rpg': join(ROOT, 'packages', 'shared', 'src', 'rpg', 'index.ts'),
  '@mildwinter/shared/pointer-input': join(ROOT, 'packages', 'shared', 'src', 'pointer-input', 'index.ts'),
  '@mildwinter/shared/time': join(ROOT, 'packages', 'shared', 'src', 'time', 'index.ts'),
  // W-179：页面 bundle 解析 W-177 最小共享面（同 vitest.config 同表；机械接线，如越界请审计裁定）
  '@mildwinter/shared/minimal-dom': join(ROOT, 'packages', 'shared', 'src', 'minimal-dom', 'index.ts'),
};

function fail(message) {
  console.error(`✗ render-sample: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { serve: false, port: DEFAULT_PORT, out: DEFAULT_OUT, game: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--serve') options.serve = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--port') { options.port = Number.parseInt(argv[++i] ?? '', 10); }
    else if (arg === '--out') { options.out = resolve(argv[++i] ?? DEFAULT_OUT); }
    else if (arg === '--game') { options.game = argv[++i] ?? ''; }
    else fail(`未知参数：${arg}（--help 看用法）`);
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) fail('--port 需要 0–65535 的整数');
  if (options.game !== null) {
    if (!GAME_NAME_PATTERN.test(options.game)) fail(`--game 名称非法：${options.game}`);
    if (!existsSync(join(ROOT, 'games', options.game))) fail(`games/${options.game} 不存在（先跑 node scripts/create-game.mjs ${options.game}）`);
  }
  return options;
}

async function loadEsbuild() {
  try {
    const mod = await import('esbuild');
    return mod.default ?? mod;
  } catch { /* 根 node_modules 无直接 esbuild 入口时，到 pnpm store 找（vitest 依赖已装，不新增依赖） */ }
  const store = join(ROOT, 'node_modules', '.pnpm');
  if (existsSync(store)) {
    const { readdirSync } = await import('node:fs');
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith('esbuild@')) continue;
      const mainPath = join(store, entry, 'node_modules', 'esbuild', 'lib', 'main.js');
      if (!existsSync(mainPath)) continue;
      const mod = await import(pathToFileURL(mainPath).href);
      return mod.default ?? mod;
    }
  }
  fail('找不到 esbuild（仓库根先 pnpm install；本脚本只复用 vitest 已装依赖，不新增依赖）');
}

function sourceRoot(options) {
  return options.game
    ? resolve(join(ROOT, 'games', options.game))
    : resolve(join(ROOT, 'templates', 'engine', 'december-provider'));
}

async function renderPng(options) {
  const esbuild = await loadEsbuild();
  const base = sourceRoot(options);
  const tempDir = mkdtempSync(join(tmpdir(), 'mildwinter-render-sample-'));
  const bundlePath = join(tempDir, 'entry.mjs');
  try {
    const entry = [
      `export { createPlaceholderEngine } from ${JSON.stringify(join(base, 'src', 'placeholder-scene.ts').replace(/\\/g, '/'))};`,
      `export { createRenderContext, drawFrame } from ${JSON.stringify(join(base, 'src', 'render-mount.ts').replace(/\\/g, '/'))};`,
    ].join('\n');
    const result = await esbuild.build({
      stdin: { contents: entry, resolveDir: ROOT, sourcefile: 'render-sample-entry.ts', loader: 'ts' },
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
      alias: WORKSPACE_ALIAS,
      logLevel: 'silent',
    });
    writeFileSync(bundlePath, result.outputFiles[0].text, 'utf8');
    const mod = await import(pathToFileURL(bundlePath).href);

    const { canvas, ctx, pixels } = createSoftwareCanvas(WIDTH, HEIGHT);
    const engine = mod.createPlaceholderEngine(1);
    const context = mod.createRenderContext({ canvas, ctx });
    mod.drawFrame(context, engine);

    let opaque = 0;
    const colors = new Set();
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] > 0) {
        opaque += 1;
        colors.add(`${pixels[offset]},${pixels[offset + 1]},${pixels[offset + 2]},${pixels[offset + 3]}`);
      }
    }
    if (opaque === 0) throw new Error('渲染结果为空（0 个不透明像素）——真实渲染器未产出画面');

    const png = encodePng(pixels, WIDTH, HEIGHT);
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, png);
    const sha256 = createHash('sha256').update(png).digest('hex');
    const source = options.game ? `games/${options.game}` : 'templates/engine/december-provider';
    console.log(`✓ 已出图：${options.out}`);
    console.log(`  场景源：${source}（真实引擎渲染器 → 软件画布 → PNG）`);
    console.log(`  画布：${WIDTH}×${HEIGHT}；不透明像素 ${opaque}/${WIDTH * HEIGHT}；不同颜色 ${colors.size}；PNG ${png.length} bytes`);
    console.log(`  sha256：${sha256}`);
    console.log('  说明：占位帧仅证明渲染接线可跑，不算样机、不充当 R-1/R-2。');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function servePage(options) {
  const esbuild = await loadEsbuild();
  const base = sourceRoot(options);
  const entryPath = join(base, 'page', 'main.ts');
  const htmlPath = join(base, 'page', 'index.html');
  if (!existsSync(entryPath) || !existsSync(htmlPath)) fail(`页面文件缺失：${base}/page/`);
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    alias: WORKSPACE_ALIAS,
    // November 公开 barrel 里 `bakeAllLevels` 是 Node-only（动态 import fs/path）；
    // 页面不调用它，留给浏览器运行时按需解析，避免 browser 构建期误报。
    external: ['fs', 'path'],
    logLevel: 'silent',
  });
  const bundle = result.outputFiles[0].text;
  const html = readFileSync(htmlPath, 'utf8');

  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    if (path === '/' || path === '/index.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    } else if (path === '/main.bundle.js') {
      response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      response.end(bundle);
    } else {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    }
  });
  server.listen(options.port, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : options.port;
    console.log(`✓ 最小渲染样架已启动：http://127.0.0.1:${port}/`);
    console.log(options.game
      ? `  真实引擎渲染器 + games/${options.game} 页面；占位页不充当 R-1/R-2。Ctrl+C 结束。`
      : '  真实引擎渲染器 + 占位场景；非样机、不充当 R-1/R-2。Ctrl+C 结束。');
  });
  const shutdown = () => { server.close(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  console.log('用法：node scripts/render-sample.mjs [--out <png>] [--game <name>]');
  console.log('      node scripts/render-sample.mjs --serve [--port 4173] [--game <name>]');
  process.exit(0);
}
if (options.serve) await servePage(options);
else await renderPng(options);
