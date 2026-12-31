#!/usr/bin/env node
/**
 * 可选预设 · 3D 低模（January WebGL3DRenderer · W-212 晶庭场景 · 程序化）
 *
 * 用法（仓库根目录执行）：
 *   node samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d.png
 *   node samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d-before.png --no-light
 *   node samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d-custom.png \
 *     --light ambient=0.35,0.38,0.48 --light dir=0.3,1,0.4 --light color=1,0.95,0.8 --light intensity=0.9
 *
 * 本入口直接创建 January GameEngine / WebGL3DRenderer，不调用 W-212 样例 CLI。
 * 默认 seed=556534289、frame=60；默认灯与 W-212 active 灯一致，便于复用已审证据。
 * 只走 G1 已批系统 Edge 159 + SwiftShader；临时 bundle/profile 在系统临时目录用后即删（重试清理）。
 */
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodePng } from '../../../scripts/lib/software-canvas.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const EDGE = process.env.LOWPOLY_EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EDGE_VERSION = '159.0.4402.78';
const WIDTH = 320;
const HEIGHT = 180;
const RGBA_BYTES = WIDTH * HEIGHT * 4;
const DEFAULT_SEED = 556534289;
const DEFAULT_FRAME = 60;
const FLAGS = [
  '--headless=new', '--disable-extensions', '--no-first-run', '--no-default-browser-check',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--virtual-time-budget=8000', '--dump-dom',
];

function fail(message) {
  console.error(`✗ preset(lowpoly-3d): ${message}`);
  process.exit(1);
}

function parseNumberList(text, name, lengths) {
  const parts = text.split(',').map((part) => part.trim());
  if (!lengths.includes(parts.length)) {
    fail(`--light ${name} 需要 ${lengths.join(' 或 ')} 个逗号分隔数字，收到「${text}」`);
  }
  return parts.map((part) => {
    if (part === '') fail(`--light ${name} 有空分量：「${text}」`);
    const value = Number(part);
    if (!Number.isFinite(value)) fail(`--light ${name} 分量不是有限数：「${part}」`);
    return value;
  });
}

function parseLight(specs) {
  if (specs.length === 0) return null;
  const raw = {};
  const seen = new Set();
  for (const spec of specs) {
    if (typeof spec !== 'string' || spec.length === 0) fail('--light 需要 key=value，例如 --light ambient=0.35,0.38,0.48');
    const eq = spec.indexOf('=');
    if (eq <= 0) fail(`--light 需要 key=value，收到「${spec}」`);
    const key = spec.slice(0, eq).trim();
    const value = spec.slice(eq + 1).trim();
    if (seen.has(key)) fail(`--light 字段「${key}」重复（每个字段只能给一次）`);
    seen.add(key);
    if (key === 'ambient') raw.ambient = parseNumberList(value, 'ambient', [3]);
    else if (key === 'color') raw.color = parseNumberList(value, 'color', [3]);
    else if (key === 'dir') raw.dir = parseNumberList(value, 'dir', [3]);
    else if (key === 'intensity') raw.intensity = parseNumberList(value, 'intensity', [1])[0];
    else fail(`--light 未知键「${key}」（只认 ambient / dir / color / intensity）`);
  }
  if (raw.dir === undefined && (raw.color !== undefined || raw.intensity !== undefined)) {
    fail('--light color / intensity 必须与 --light dir=x,y,z 同时给出');
  }
  return raw;
}

function parseArgs(argv) {
  const out = { seed: undefined, frame: undefined, png: undefined, noLight: false, lightSpecs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--seed') out.seed = argv[++i];
    else if (arg === '--frame') out.frame = argv[++i];
    else if (arg === '--out') out.png = argv[++i];
    else if (arg === '--no-light') out.noLight = true;
    else if (arg === '--light') out.lightSpecs.push(argv[++i]);
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node samples/lighting-presets/lowpoly-3d/render.mjs --out <png> [--seed <int>] [--frame <int>] [--no-light] [--light ambient=r,g,b] [--light dir=x,y,z] [--light color=r,g,b] [--light intensity=k]');
      process.exit(0);
    } else fail(`未知参数：${arg}`);
  }
  if (out.png === undefined || out.png === '') fail('必填：--out <png>');
  const seed = out.seed === undefined ? DEFAULT_SEED : Number(out.seed);
  const frame = out.frame === undefined ? DEFAULT_FRAME : Number(out.frame);
  if (!Number.isSafeInteger(seed)) fail('--seed 必须是 JS 安全整数');
  if (!Number.isSafeInteger(frame) || frame < 0) fail('--frame 必须是非负整数');
  const light = parseLight(out.lightSpecs);
  if (out.noLight && light !== null) fail('--no-light 与 --light 不能同时给');
  return { seed, frame, png: resolve(out.png), noLight: out.noLight, light };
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

function edgeVersion() {
  if (process.platform !== 'win32') return null;
  const escaped = EDGE.replace(/'/g, "''");
  const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`], { encoding: 'utf8' });
  return (res.stdout || '').trim() || null;
}

function browserEntry() {
  const runtimePath = join(ROOT, 'packages', 'january', 'tests', 'crystal-court-scene.ts').replace(/\\/g, '/');
  return [
    `import { WebGL3DRenderer, directionFrom, prepareLighting3D, type LightRig } from '@mildwinter/january';`,
    `import { createCrystalCourtRuntime } from ${JSON.stringify(runtimePath)};`,
    'const WIDTH = 320;',
    'const HEIGHT = 180;',
    `const PRESET_LIGHT: LightRig = { ambient: [0.35, 0.38, 0.48], directional: { direction: directionFrom(0.3, 1, 0.4), color: [1, 0.95, 0.8], intensity: 0.9 } };`,
    'function buildRig(raw: any): LightRig | null {',
    "  if (raw === null) return null;",
    "  if (raw === 'preset') return PRESET_LIGHT;",
    '  const rig: any = {};',
    '  if (raw.ambient !== undefined) rig.ambient = raw.ambient;',
    '  if (raw.dir !== undefined) {',
    '    const directional: any = { direction: directionFrom(raw.dir[0], raw.dir[1], raw.dir[2]) };',
    '    if (raw.color !== undefined) directional.color = raw.color;',
    '    if (raw.intensity !== undefined) directional.intensity = raw.intensity;',
    '    rig.directional = directional;',
    '  }',
    '  return rig;',
    '}',
    'function fnv1a64(bytes: Uint8Array): string {',
    '  let h = 0xcbf29ce484222325n;',
    '  for (let i = 0; i < bytes.length; i++) {',
    '    h ^= BigInt(bytes[i]!);',
    '    h = BigInt.asUintN(64, h * 0x100000001b3n);',
    '  }',
    "  return ('0000000000000000' + h.toString(16)).slice(-16);",
    '}',
    'function report(): void {',
    "  const out = document.getElementById('out');",
    '  try {',
    '    const args = window.__LOWPOLY_ARGS__;',
    "    const canvas = document.getElementById('c');",
    "    const gl = canvas.getContext('webgl');",
    "    if (!gl) throw new Error('WebGL1 上下文不可用（getContext(\"webgl\") 返回 null）');",
    '    const locationNames = new WeakMap<object, string>();',
    '    const stats = { drawCalls: 0, triangles: 0, colors: new Set<string>() };',
    '    const origGetUniformLocation = gl.getUniformLocation.bind(gl);',
    '    const origUniform4fv = gl.uniform4fv.bind(gl);',
    '    const origDrawElements = gl.drawElements.bind(gl);',
    '    gl.getUniformLocation = (program: any, name: string) => {',
    '      const loc = origGetUniformLocation(program, name);',
    '      if (loc) locationNames.set(loc, name);',
    '      return loc;',
    '    };',
    '    gl.uniform4fv = (loc: any, value: any) => {',
    "      if (loc && locationNames.get(loc) === 'uColor') stats.colors.add(`${value[0].toFixed(2)},${value[1].toFixed(2)},${value[2].toFixed(2)}`);",
    '      return origUniform4fv(loc, value);',
    '    };',
    '    gl.drawElements = (mode: number, count: number, type: number, offset: number) => {',
    '      stats.drawCalls++;',
    '      stats.triangles += count / 3;',
    '      return origDrawElements(mode, count, type, offset);',
    '    };',
    '    const renderer = new WebGL3DRenderer(canvas);',
    '    const runtime = createCrystalCourtRuntime(args.seed);',
    '    for (let step = 0; step < args.frame; step++) {',
    "      if (runtime.snapshot().status.phase !== 'playing') break;",
    "      runtime.tick({ kind: 'move', params: { x: 0, y: 1 } });",
    '    }',
    '    const snapshot = runtime.snapshot();',
    '    const frame = runtime.renderFrame();',
    '    const lighting = buildRig(args.rawLight);',
    '    if (lighting === null) renderer.render(frame);',
    '    else renderer.render(frame, { lighting });',
    '    if (gl.finish) gl.finish();',
    '    const pixels = new Uint8Array(WIDTH * HEIGHT * 4);',
    '    gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);',
    '    const unique = new Set<number>();',
    '    let opaque = 0;',
    '    for (let i = 0; i < pixels.length; i += 4) {',
    '      unique.add(((pixels[i]! << 24) | (pixels[i + 1]! << 16) | (pixels[i + 2]! << 8) | pixels[i + 3]!) >>> 0);',
    '      if (pixels[i + 3] === 255) opaque++;',
    '    }',
    "    let binary = '';",
    '    for (let i = 0; i < pixels.length; i += 0x8000) binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));',
    "    const dbg = gl.getExtension('WEBGL_debug_renderer_info');",
    '    const info = {',
    '      engineFrame: runtime.engine.state.frame,',
    '      snapshotFrame: snapshot.frame,',
    '      phase: snapshot.status,',
    '      time: runtime.engine.state.time,',
    '      draws: stats.drawCalls,',
    '      triangles: stats.triangles,',
    '      materialColors: stats.colors.size,',
    '      externalTextures: 0,',
    '      glError: gl.getError(),',
    '      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),',
    '      prepared: prepareLighting3D(lighting),',
    '      rgbaFnv1a64: fnv1a64(pixels),',
    '      uniqueColors: unique.size,',
    '      opaquePixels: opaque,',
    '      rgbaBase64: btoa(binary),',
    '    };',
    '    renderer.dispose();',
    '    runtime.dispose();',
    "    out.textContent = 'LOWPOLY_JSON ' + JSON.stringify(info);",
    '  } catch (error: any) {',
    "    out.textContent = 'LOWPOLY_ERROR ' + String((error && error.message) || error);",
    '  }',
    '}',
    'report();',
  ].join('\n');
}

const options = parseArgs(process.argv.slice(2));
if (!existsSync(EDGE)) fail(`找不到系统预装 Edge：${EDGE}（只用 G1 已批路径，不复制/不分发，不改用 D3D11）`);
const localEdgeVersion = edgeVersion();
if (localEdgeVersion !== EDGE_VERSION) {
  fail(`Edge 版本变为 ${localEdgeVersion ?? '未知'}；当前批准系统 Edge 基线为 ${EDGE_VERSION}，停报；未批版本按新工单更新基线，不改用其他版本/后端`);
}
const esbuild = await loadEsbuild();
const tempRoot = tmpdir();
const tempDir = mkdtempSync(join(tempRoot, 'lowpoly-preset-'));
const profile = join(tempDir, 'profile');
mkdirSync(profile, { recursive: true });
let exitCode = 0;
const started = process.hrtime.bigint();

try {
  const bundled = await esbuild.build({
    stdin: { contents: browserEntry(), resolveDir: ROOT, sourcefile: 'lowpoly-3d-preset-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    tsconfig: join(ROOT, 'tsconfig.json'),
    write: false,
    logLevel: 'silent',
  });
  writeFileSync(join(tempDir, 'app.js'), bundled.outputFiles[0].text, 'utf8');
  const html = [
    '<!doctype html><html><head><meta charset="utf-8"><title>lowpoly-3d preset</title></head><body>',
    '<pre id="out">PENDING</pre>',
    `<canvas id="c" width="${WIDTH}" height="${HEIGHT}"></canvas>`,
    `<script>window.__LOWPOLY_ARGS__=${JSON.stringify({ seed: options.seed, frame: options.frame, rawLight: options.noLight ? null : options.light ?? 'preset' })};</script>`,
    '<script src="./app.js"></script>',
    '</body></html>',
  ].join('\n');
  const htmlPath = join(tempDir, 'index.html');
  writeFileSync(htmlPath, html, 'utf8');
  const res = spawnSync(EDGE, [...FLAGS, '--user-data-dir=' + profile, pathToFileURL(htmlPath).href], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30000,
  });
  const stdout = res.stdout || '';
  const infoMatch = /LOWPOLY_JSON (\{[^\n<]+\})/.exec(stdout);
  const errorMatch = /LOWPOLY_ERROR ([^<]+)/.exec(stdout);
  if (res.status !== 0 || !infoMatch) {
    const detail = errorMatch ? `：${errorMatch[1]}` : ` ${(res.stderr || '').slice(0, 400)}`;
    throw new Error(`Edge 出图失败 status=${res.status}${detail}`);
  }
  const info = JSON.parse(infoMatch[1]);
  const rgba = Buffer.from(info.rgbaBase64, 'base64');
  if (rgba.length !== RGBA_BYTES) throw new Error(`RGBA 长度不符：${rgba.length} != ${RGBA_BYTES}`);
  const png = encodePng(new Uint8ClampedArray(rgba), WIDTH, HEIGHT);
  mkdirSync(dirname(options.png), { recursive: true });
  writeFileSync(options.png, png);
  const sha256 = createHash('sha256').update(png).digest('hex');
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  console.log(`✓ 已出图：${options.png}`);
  console.log('  预设：samples/lighting-presets/lowpoly-3d（January 3D 低模 · W-212 晶庭场景）');
  console.log(`  画布：${WIDTH}×${HEIGHT}；不透明像素 ${info.opaquePixels}/${WIDTH * HEIGHT}；不同颜色 ${info.uniqueColors}`);
  console.log(`  seed=${options.seed} frame=${options.frame}（实际 engineFrame=${info.engineFrame} snapshotFrame=${info.snapshotFrame}）phase=${JSON.stringify(info.phase)} time=${Number(info.time).toFixed(3)}s`);
  console.log(`  预算统计：draws=${info.draws} triangles=${info.triangles} materialColors=${info.materialColors} 外部贴图=${info.externalTextures} glError=${info.glError}`);
  console.log(`  光照：${JSON.stringify(info.prepared)}`);
  console.log(`  renderer：${info.renderer}`);
  console.log(`  edge：${EDGE}（${localEdgeVersion}）`);
  console.log(`  RGBA FNV-1a 64：${info.rgbaFnv1a64}`);
  console.log(`  png 字节数：${png.length}`);
  console.log(`  sha256：${sha256}`);
  console.log(`  命令墙钟：${elapsedMs.toFixed(0)} ms`);
} catch (error) {
  console.error(`✗ preset(lowpoly-3d): ${error instanceof Error ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 系统临时目录残留不影响结果 */ }
}
process.exit(exitCode);
