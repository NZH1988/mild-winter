#!/usr/bin/env node
/**
 * R-2 游戏侧唯一出图命令（仓库根执行）：
 *   node games/frost-dash/scripts/render-frame.mjs --seed <int> --frame <int> --out <png>
 *
 * 固定步长：STEP_SECONDS = 1/60 秒 / 固定步（game.ts 明示）。
 * frame=N 语义：reset(seed) 后经 ENSO act({kind:'wait'}) 推进 N 个固定步；终止后步为空操作。
 * 画面：样机自己的运行时 + 真实 December 渲染器 render(ctx, state) → 软件画布 → PNG。
 * 本脚本只出图，不做"两次一致"自证——比对由独立步骤完成。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const WIDTH = 768;
const HEIGHT = 480;

const WORKSPACE_ALIAS = {
  '@mildwinter/december/enso': join(ROOT, 'packages', 'december', 'src', 'enso', 'index.ts'),
  '@mildwinter/december': join(ROOT, 'packages', 'december', 'src', 'index.ts'),
  '@mildwinter/enso': join(ROOT, 'packages', 'enso', 'src', 'index.ts'),
  '@mildwinter/runtime': join(ROOT, 'packages', 'runtime', 'src', 'index.ts'),
};

function fail(message) {
  console.error(`✗ render-frame: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { seed: undefined, frame: undefined, png: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--seed') out.seed = argv[++i];
    else if (arg === '--frame') out.frame = argv[++i];
    else if (arg === '--out') out.png = argv[++i];
    else fail(`未知参数：${arg}`);
  }
  if (out.seed === undefined || out.frame === undefined || out.png === undefined) {
    fail('三参必填：--seed <int> --frame <int> --out <png>');
  }
  const seed = Number(out.seed);
  const frame = Number(out.frame);
  if (!Number.isSafeInteger(seed)) fail('--seed 必须是 JS 安全整数');
  if (!Number.isSafeInteger(frame) || frame < 0) fail('--frame 必须是非负整数');
  return { seed, frame, png: resolve(out.png) };
}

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
  fail('找不到 esbuild（复用 vitest 已装依赖，不新增依赖）');
}

const options = parseArgs(process.argv.slice(2));
const esbuild = await loadEsbuild();

const srcPath = (name) => join(ROOT, 'games', 'frost-dash', 'src', name).replace(/\\/g, '/');
const canvasPath = join(ROOT, 'scripts', 'lib', 'software-canvas.mjs').replace(/\\/g, '/');

const entry = [
  `import { createGameRuntime } from ${JSON.stringify(srcPath('runtime.ts'))};`,
  `import { createRenderContext, drawFrame } from ${JSON.stringify(srcPath('render.ts'))};`,
  `import { createSoftwareCanvas, encodePng } from ${JSON.stringify(canvasPath)};`,
  'export function frameToPng(seed, frame) {',
  '  const runtime = createGameRuntime({ seed });',
  '  runtime.provider.reset({ seed });',
  "  for (let i = 0; i < frame; i += 1) runtime.provider.act({ kind: 'wait' });",
  `  const { canvas, ctx, pixels } = createSoftwareCanvas(${WIDTH}, ${HEIGHT});`,
  '  const context = createRenderContext({ canvas, ctx });',
  '  drawFrame(context, runtime.provider.engineState, runtime.provider.game.view(), runtime.provider.game.phase);',
  '  let opaque = 0;',
  '  const colors = new Set();',
  '  for (let offset = 0; offset < pixels.length; offset += 4) {',
  '    if (pixels[offset + 3] > 0) {',
  '      opaque += 1;',
  '      colors.add(`${pixels[offset]},${pixels[offset + 1]},${pixels[offset + 2]},${pixels[offset + 3]}`);',
  '    }',
  '  }',
  "  if (opaque === 0) throw new Error('渲染结果为空（0 个不透明像素）');",
  `  return { png: encodePng(pixels, ${WIDTH}, ${HEIGHT}), opaque, colors: colors.size, frame: runtime.provider.game.frame, phase: runtime.provider.game.phase };`,
  '}',
].join('\n');

const tempDir = mkdtempSync(join(tmpdir(), 'frost-dash-frame-'));
try {
  const result = await esbuild.build({
    stdin: { contents: entry, resolveDir: ROOT, sourcefile: 'frost-dash-frame-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    alias: WORKSPACE_ALIAS,
    logLevel: 'silent',
  });
  const bundlePath = join(tempDir, 'entry.mjs');
  writeFileSync(bundlePath, result.outputFiles[0].text, 'utf8');
  const mod = await import(pathToFileURL(bundlePath).href);
  const { png, opaque, colors, frame, phase } = mod.frameToPng(options.seed, options.frame);
  mkdirSync(dirname(options.png), { recursive: true });
  writeFileSync(options.png, png);
  const sha256 = createHash('sha256').update(png).digest('hex');
  console.log(`✓ 已出图：${options.png}`);
  console.log(`  样机：games/frost-dash；真实 December render(ctx, state) → 软件画布 → PNG`);
  console.log(`  画布：${WIDTH}×${HEIGHT}；不透明像素 ${opaque}/${WIDTH * HEIGHT}；不同颜色 ${colors}`);
  console.log(`  seed=${options.seed} frame=${options.frame} 实际逻辑帧=${frame} phase=${phase}`);
  console.log(`  固定步长：1/60 秒/步；frame=N = reset(seed) 后推进 N 个固定步（wait）。`);
  console.log(`  sha256：${sha256}`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
