#!/usr/bin/env node
/**
 * 可选预设 · 2D 像素风 quickstart（December 等距 · 低分辨率 · 有限调色盘）
 *
 * 用法（仓库根目录执行；系统 node 绝对路径可选）：
 *   node samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d.png
 *   node samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d-before.png --no-light
 *   node samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d-custom.png \
 *     --light ambient=0.6,0.6,0.7 --light dir=1,-1 --light color=1,0.95,0.8 --light intensity=1
 *
 * 这是「抬下限」的可选预设：256×144 小画布 + 8×8 等距小房间 + 程序化色块（零外部素材），
 * 起手就是低成本、可复算、可加灯的形态。它不锁死上限：任何字段/尺寸/调色盘都可以按你的游戏改。
 * 只用 `@mildwinter/december` 公开导出面；不读引擎源码、不改 packages/*。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WIDTH = 256;
const HEIGHT = 144;

const WORKSPACE_ALIAS = {
  '@mildwinter/december/enso': join(ROOT, 'packages', 'december', 'src', 'enso', 'index.ts'),
  '@mildwinter/december': join(ROOT, 'packages', 'december', 'src', 'index.ts'),
  '@mildwinter/enso': join(ROOT, 'packages', 'enso', 'src', 'index.ts'),
  '@mildwinter/runtime': join(ROOT, 'packages', 'runtime', 'src', 'index.ts'),
  '@mildwinter/shared/canonicalize': join(ROOT, 'packages', 'shared', 'src', 'canonicalize', 'index.ts'),
  '@mildwinter/shared/minimal-dom': join(ROOT, 'packages', 'shared', 'src', 'minimal-dom', 'index.ts'),
};

function fail(message) {
  console.error(`✗ preset(pixel-2d): ${message}`);
  process.exit(1);
}

function parseLight(tokens) {
  if (tokens.length === 0) return null;
  const spec = {};
  for (const token of tokens) {
    const eq = token.indexOf('=');
    if (eq <= 0) fail(`--light 参数必须是 key=value，收到：${token}`);
    const key = token.slice(0, eq);
    const raw = token.slice(eq + 1);
    if (!['ambient', 'color', 'dir', 'intensity'].includes(key)) {
      fail(`--light 未知字段：${key}（只认 ambient / color / dir / intensity）`);
    }
    if (Object.prototype.hasOwnProperty.call(spec, key)) fail(`--light 字段重复：${key}`);
    if (key === 'intensity') {
      const value = raw.trim() === '' ? NaN : Number(raw);
      if (!Number.isFinite(value)) fail(`--light intensity 必须是有限数字，收到：${raw}`);
      spec.intensity = value;
      continue;
    }
    const parts = raw.split(',').map((part) => (part.trim() === '' ? NaN : Number(part)));
    const expectedLengths = key === 'dir' ? [2, 3] : [3];
    if (!expectedLengths.includes(parts.length) || parts.some((value) => !Number.isFinite(value))) {
      fail(`--light ${key} 必须是 ${expectedLengths.join(' 或 ')} 个逗号分隔的有限数字，收到：${raw}`);
    }
    if (key === 'dir') spec.dir = parts;
    else spec[key] = parts;
  }
  if ((spec.color !== undefined || spec.intensity !== undefined) && spec.dir === undefined) {
    fail('--light color / intensity 必须与 --light dir 同时给（方向光不能没有方向）');
  }
  return spec;
}

function parseArgs(argv) {
  const out = { png: undefined, noLight: false, lightTokens: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') out.png = argv[++i];
    else if (arg === '--no-light') out.noLight = true;
    else if (arg === '--light') out.lightTokens.push(argv[++i] ?? '');
    else fail(`未知参数：${arg}（支持 --out <png>、--no-light、--light key=value 可重复）`);
  }
  if (out.png === undefined) fail('必填：--out <png>');
  const light = parseLight(out.lightTokens);
  if (out.noLight && light !== null) fail('--no-light 与 --light 不能同时给');
  return { png: resolve(out.png), noLight: out.noLight, light };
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
  fail('找不到 esbuild（复用仓库已装依赖，不新增依赖）');
}

const options = parseArgs(process.argv.slice(2));
const esbuild = await loadEsbuild();
const canvasPath = join(ROOT, 'scripts', 'lib', 'software-canvas.mjs').replace(/\\/g, '/');

const entry = [
  `import { GameEngine, vec3, render, directionFrom, prepareLighting } from '@mildwinter/december';`,
  `import { createSoftwareCanvas, encodePng } from ${JSON.stringify(canvasPath)};`,
  `const WIDTH = ${WIDTH};`,
  `const HEIGHT = ${HEIGHT};`,
  `const TILE = 1;`,
  `const N = 8;`,
  '// 预设灯：从左上照来的冷月光（环境光压到 70% 左右，蓝通道留高）。',
  'const PRESET_LIGHT = { ambient: [0.7, 0.74, 0.85], directional: { direction: directionFrom(-1, -1), color: [0.8, 0.9, 1], intensity: 0.8 } };',
  'function createLevel() {',
  '  const tiles = [];',
  '  for (let ty = 0; ty < N; ty += 1) {',
  '    for (let tx = 0; tx < N; tx += 1) {',
  "      const pillar = (tx === 2 && ty === 2) || (tx === 5 && ty === 2) || (tx === 2 && ty === 5) || (tx === 5 && ty === 5);",
  "      tiles.push({ type: pillar ? 'wall' : 'floor', height: pillar ? 1 : 0 });",
  '    }',
  '  }',
  '  return {',
  "    id: 1, name: 'pixel-2d-preset', width: N, height: N, tileSize: TILE, tiles,",
  "    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(4.5, 4.5, 0) }, { id: 'e1', type: 'enemy', pos: vec3(3.5, 4.5, 0) }],",
  "    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],",
  '  };',
  '}',
  'function buildLighting(spec, noLight) {',
  '  if (noLight) return null;',
  '  if (spec === null) return PRESET_LIGHT;',
  '  const rig = {};',
  '  if (spec.ambient !== undefined) rig.ambient = spec.ambient;',
  '  if (spec.dir !== undefined) {',
  '    const direction = directionFrom(spec.dir[0], spec.dir[1], spec.dir[2] === undefined ? 0 : spec.dir[2]);',
  '    const directional = { direction };',
  '    if (spec.color !== undefined) directional.color = spec.color;',
  '    if (spec.intensity !== undefined) directional.intensity = spec.intensity;',
  '    rig.directional = directional;',
  '  }',
  '  return rig;',
  '}',
  `export function renderPreset(spec, noLight) {
  const engine = new GameEngine(createLevel(), 7);
  const { canvas, ctx, pixels } = createSoftwareCanvas(WIDTH, HEIGHT);
  const lighting = buildLighting(spec, noLight);
  const context = { canvas, ctx, sprites: new Map() };
  if (lighting !== null) {
    context.lighting = lighting;
    context.litSurface = () => ({ data: pixels, flush() {} });
  }
  render(context, engine.state);
  let opaque = 0;
  const colors = new Set();
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] > 0) {
      opaque += 1;
      colors.add(pixels[offset] + ',' + pixels[offset + 1] + ',' + pixels[offset + 2] + ',' + pixels[offset + 3]);
    }
  }
  const png = encodePng(pixels, WIDTH, HEIGHT);
  return { png, opaque, colors: colors.size, lighting, prepared: prepareLighting(lighting), phase: engine.state.status, time: engine.state.time };
}`,
].join('\n');

const tempDir = mkdtempSync(join(tmpdir(), 'pixel-2d-preset-'));
try {
  const result = await esbuild.build({
    stdin: { contents: entry, resolveDir: ROOT, sourcefile: 'pixel-2d-preset-entry.ts', loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', write: false, alias: WORKSPACE_ALIAS, logLevel: 'silent',
  });
  const bundlePath = join(tempDir, 'entry.mjs');
  writeFileSync(bundlePath, result.outputFiles[0].text, 'utf8');
  const mod = await import(pathToFileURL(bundlePath).href);
  const rendered = mod.renderPreset(options.light, options.noLight);
  mkdirSync(dirname(options.png), { recursive: true });
  writeFileSync(options.png, rendered.png);
  const sha256 = createHash('sha256').update(rendered.png).digest('hex');
  console.log(`✓ 已出图：${options.png}`);
  console.log(`  预设：samples/lighting-presets/pixel-2d（2D 像素风 · December 等距 8×8 小房间）`);
  console.log(`  画布：${WIDTH}×${HEIGHT}；不透明像素 ${rendered.opaque}/${WIDTH * HEIGHT}；不同颜色 ${rendered.colors}`);
  console.log(`  phase=${rendered.phase} time=${rendered.time.toFixed(3)}s`);
  console.log(`  光照：${options.noLight ? '无（--no-light → lighting=null，整段跳过）' : JSON.stringify(rendered.prepared)}`);
  console.log(`  png 字节数：${rendered.png.length}`);
  console.log(`  sha256：${sha256}`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
