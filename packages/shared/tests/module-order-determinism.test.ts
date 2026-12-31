/**
 * W-278 · K-17 模块/懒加载顺序不改变产物确定性测试（纯测试层）。
 *
 * 两臂对照：
 *   - Arm A（同进程干扰臂）：按 3 种预热历史（无预热 / A→B / B→A）在同进程先注册无关项，
 *     再调用白名单 target build；每次 afterEach/finally 清 fixture 注册表 + vi.resetModules()，
 *     不向同 worker 后续测试文件泄漏模块级缓存。
 *   - Arm B（干净环境 outB）：带 timeout/encoding 的独立子进程，全新加载白名单模块直接 build，
 *     与 outA 做 canonical 字节逐字节比对。
 *
 * 白名单先盘点写死：shared/canonicalize 纯函数（stableStringify/checksumOf）＋
 * shared/errors 只读常量集合（SHARED_ERROR_CODES/canonicalEngineErrorCode）。
 *
 * 【W-278 原单补正 B-1，2026-12-27】现存生产层模块级可变缓存盘点订正：
 *   `packages/shared/src/audio/create-audio.ts:34` 顶层
 *   `const warned = new WeakMap<AudioSystem, Set<string>>()`（143–144／163–164 读写）
 *   是生产层模块级可变缓存，按 AudioSystem 弱引用键、只影响 warning 去重，
 *   **不参与** canonicalize/checksum/快照/回放产物；本轮 scope-out（测量白名单不含 audio），
 *   故现行口径为「生产层仅此一处模块级可变缓存且已 scope-out」，不再称「无模块级缓存」。
 *   「缺 key Map cache」bug 仅写在测试 fixture 内演示抓 bug。
 *
 * 【S-1 覆盖写清】主臂 runInterferenceOutA 三预热只暖 fixtureRegistry，
 *   buildTarget 不读该注册表——主臂证明「同进程预热不改变纯函数 target build」；
 *   顺序依赖的**正向牙齿**来自独立 buildBuggyTarget 用例（fixture 内缺 key 缓存）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FIXED_INPUT, FIXED_SEED, WARMUP_ITEMS, WHITELIST,
  buildBuggyTarget, buildTarget, buggyCacheSize, fixtureRegistrySize,
  registerWarmup, resetBuggyCache, resetFixtureState,
} from './helpers/module-order-fixture.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const FIXTURE_PATH = join(HERE, 'helpers', 'module-order-fixture.ts');

/** 干净 outB 子进程启动参数：timeout 与 encoding 显式写死，便于审计与造红（≤5s 体量）。 */
const SPAWN_OPTS = { timeout: 8000, encoding: 'utf8' as const };

function loadEsbuild() {
  try {
    const mod = createRequire(import.meta.url)('esbuild');
    return mod;
  } catch {
    const store = join(ROOT, 'node_modules', '.pnpm');
    const { readdirSync } = createRequire(import.meta.url)('node:fs');
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith('esbuild@')) continue;
      const p = join(store, entry, 'node_modules', 'esbuild', 'lib', 'main.js');
      if (existsSync(p)) return createRequire(import.meta.url)(p);
    }
    throw new Error('找不到 esbuild（复用 vitest 已装依赖，零新依赖）');
  }
}

/** 干净子进程臂：esbuild 打包白名单 fixture 入口 → spawnSync 独立进程 → 返回 canonical 输出。 */
function runCleanOutB(): { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly error: string | undefined; readonly pid: number } {
  const esbuild = loadEsbuild();
  const entry = `import { buildTarget } from ${JSON.stringify(FIXTURE_PATH.replace(/\\/g, '/'))};\nprocess.stdout.write(buildTarget());\n`;
  const built = esbuild.buildSync({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'ts', sourcefile: 'w278-outb-entry.ts' },
    bundle: true, platform: 'node', format: 'esm', write: false,
    tsconfig: join(ROOT, 'tsconfig.json'),
  });
  const dir = mkdtempSync(join(tmpdir(), 'w278-outb-'));
  const bundle = join(dir, 'outb.mjs');
  try {
    writeFileSync(bundle, built.outputFiles[0].text, 'utf8');
    const proc = spawnSync(process.execPath, [bundle], SPAWN_OPTS);
    return {
      status: proc.status,
      stdout: proc.stdout,
      stderr: proc.stderr,
      error: proc.error?.message,
      pid: proc.pid,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 同进程干扰臂 outA：按给定预热顺序先注册无关项，再 target build。 */
function runInterferenceOutA(order: readonly ('alpha' | 'beta')[]): string {
  for (const id of order) {
    const item = WARMUP_ITEMS.find(w => w.id === id);
    if (!item) throw new Error(`未知预热项 ${id}`);
    registerWarmup(item);
  }
  return buildTarget(FIXED_INPUT);
}

afterEach(() => {
  // 同进程干扰后必须自清理：清 fixture 注册表 + 复位模块缓存，不泄漏给同 worker 后续测试文件。
  resetFixtureState();
  resetBuggyCache();
  vi.resetModules();
});

describe('W-278 · K-17 模块/懒加载顺序不改变产物确定性', () => {
  it('白名单盘点写死：现存生产层模块级可变缓存仅 audio warned WeakMap（scope-out），被测量对象仅白名单纯函数/只读集合', () => {
    expect(WHITELIST.canonicalize).toEqual(['stableStringify', 'checksumOf']);
    expect(WHITELIST.errors).toEqual(['SHARED_ERROR_CODES', 'canonicalEngineErrorCode']);
    expect(FIXED_INPUT.seed).toBe(FIXED_SEED);
    expect(SPAWN_OPTS.timeout).toBeLessThanOrEqual(8000);
    expect(SPAWN_OPTS.encoding).toBe('utf8');
  });

  for (const [label, order] of [
    ['无预热', []],
    ['先A再B', ['alpha', 'beta']],
    ['先B再A', ['beta', 'alpha']],
  ] as const) {
    it(`顺序/预热历史「${label}」：同进程 outA 与干净子进程 outB canonical 字节逐字节一致`, () => {
      const outA = runInterferenceOutA(order);
      const outB = runCleanOutB();
      expect(outB.error).toBeUndefined();
      expect(outB.status).toBe(0);
      expect(outB.pid).toBeGreaterThan(0);
      expect(outB.stderr).toBe('');
      expect(outA).toBe(outB.stdout);
      expect(outA.length).toBeGreaterThan(32);
    });
  }

  it('同进程干扰臂结束后依赖 afterEach 自动清理，不向同 worker 后继测试泄漏', () => {
    runInterferenceOutA(['alpha', 'beta']);
    buildBuggyTarget({ seed: FIXED_SEED, tag: 'alpha' }); // S-3：同时预填 buggyCache
    expect(fixtureRegistrySize()).toBe(2); // 清理前确实注册了无关项（前置证明）
    expect(buggyCacheSize()).toBe(1); // 清理前 buggyCache 确有残留（前置证明）
  });

  it('同 worker 后继状态干净：不自行清理、进来首断言两缓存为空，再 build 与无预热一致', () => {
    expect(fixtureRegistrySize()).toBe(0); // 若上例 afterEach 的 resetFixtureState 被移除，此处精准红
    expect(buggyCacheSize()).toBe(0); // S-3：若 resetBuggyCache 被移除，此处精准红
    const baseline = runInterferenceOutA([]);
    expect(buildTarget(FIXED_INPUT)).toBe(baseline);
    const buggy = buildBuggyTarget({ seed: FIXED_SEED, tag: 'beta' });
    expect(buggy).toContain('beta'); // 后继读一次 buggy target，确认不复用上例 alpha 缓存
    expect(buggy).not.toContain('alpha');
  });

  it('造红有牙自证：测试 fixture 内「缺参数 key 的模块级 Map 缓存」使顺序对照出 outA≠outB', () => {
    // 同进程先前以 tag=alpha 预热同一 seed，buggyCache 只按 seed 存、漏掉 tag 维度；
    // 干净子进程从未预热，直接以 tag=beta 生成 → 两者不同，证明本测试臂能抓顺序依赖 bug。
    const outA = buildBuggyTarget({ seed: FIXED_SEED, tag: 'alpha' });
    const outB = runCleanOutBBuggy({ seed: FIXED_SEED, tag: 'beta' });
    expect(outA).not.toBe(outB);
    expect(outA).toContain('alpha');
    expect(outB).toContain('beta');
  });
});

function runCleanOutBBuggy(input: { readonly seed: number; readonly tag: string }): string {
  const esbuild = loadEsbuild();
  const entry = `import { buildBuggyTarget } from ${JSON.stringify(FIXTURE_PATH.replace(/\\/g, '/'))};\nprocess.stdout.write(buildBuggyTarget(${JSON.stringify(input)}));\n`;
  const built = esbuild.buildSync({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'ts', sourcefile: 'w278-outb-buggy.ts' },
    bundle: true, platform: 'node', format: 'esm', write: false,
    tsconfig: join(ROOT, 'tsconfig.json'),
  });
  const dir = mkdtempSync(join(tmpdir(), 'w278-buggy-'));
  const bundle = join(dir, 'buggy.mjs');
  try {
    writeFileSync(bundle, built.outputFiles[0].text, 'utf8');
    const proc = spawnSync(process.execPath, [bundle], SPAWN_OPTS);
    expect(proc.error).toBeUndefined();
    expect(proc.status).toBe(0);
    return proc.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
