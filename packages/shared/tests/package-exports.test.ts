/**
 * W-110 · 移除 shared 无效根导出后的防回归测试
 *        大王 2026-12-11 00:26 令（小甜进场令 20261211-002751-422e0c）；
 *        00:28 改令施工模型 Hy4-Flash（更正令 20261211-002937-3b98b4）。
 *
 * 边界：只新增本测试文件；不补 src/index.ts、不改子路径导出、不改消费方源码。
 *
 * 【为什么 specifier 要运行时拼接 + @vite-ignore】
 * Vite 在转换阶段会静态解析字面量 import('@mildwinter/shared')：
 * 改造前因 main/types 指向不存在的 src/index.ts，整个测试文件直接 collect 失败（0 test），
 * 根本跑不到断言；用字面量还会让 Vite 把根导入的"具体错误"吞成自己的 resolve 错误。
 * 这里用运行时拼接的字符串 + @vite-ignore 让解析发生在运行期，才能真正断言错误码。
 *
 * 【断言 2 的口径】
 * 不能只写 rejects.toThrow()——任何错误（包括打错 specifier）都能过。
 * 本文件两路咬合：
 *   ① vitest 运行期：必须抛 Error，且消息含 Vite 的具体判词 Missing "." specifier；
 *   ② 原生 Node 子进程：必须输出标准错误码 ERR_PACKAGE_PATH_NOT_EXPORTED
 *      （工单 §五 3 允许 ERR_MODULE_NOT_FOUND，但本单实测是前者；钉死前者更严，
 *       "加回 . 但没补文件"由包形状断言 0 单独拦住）。
 * 前置：vi.fn 调用记录 / 子进程 ATTEMPT 标记，先证明确实发起了根导入，
 *       排除"因别的错误提前返回"造成的假通过。
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
// 运行时拼接，避免 Vite 静态解析；ESTree 上仍是同一个包自引 specifier。
const PKG = ['@mildwinter', 'shared'].join('/');
// 人工维护的期望清单：代表「我们以为有哪些子路径」。
// 刻意与实际 package.json 分开写，这样「有人加/删导出却没同步」才会红。
const SUBPATHS = [
  'time',
  'prng',
  'i18n',
  'persistence',
  'audio',
  'rpg',
  'pointer-input',
  // W-136（D-026 三）：确定性归一化收成一份，四套实现改指这里。
  'canonicalize',
  // W-177（D-037 裁准收窄版）：最小 DOM 契约——事件形状+图片加载显式工厂（第 9 模块）。
  'minimal-dom',
  // W-263（阶段十七 HB-09）：公共错误码表与归类 helper。
  'errors',
  // W-269（阶段十七 HB-07）：2D 光照契约唯一实现（Dec/Nov 重导出壳）。
  'renderer',
  // W-271（阶段十七 HB-10）：三引擎投影通用守卫纯函数（Error 工厂注入）。
  'projection-guards',
  // W-308（阶段二十三 K-50）：浏览器/Node 同构纯 TS SHA-256（零 node:*，回放信封摘要用）。
  'sha256',
] as const;
const EXPECTED_EXPORTS: Record<(typeof SUBPATHS)[number], string> = {
  time: 'createGameClock',
  prng: 'createRandom',
  i18n: 'createI18n',
  persistence: 'createPersistence',
  audio: 'createAudio',
  // rpg / pointer-input 的命名导出由 W-114 搬入；这里只要求「能导入且有导出」，
  // 具体符号名在各自的实现测试里断言，不在本文件重复。
  rpg: 'RPG_VERSION',
  'pointer-input': 'PointerInputController',
  canonicalize: 'canonicalize',
  'minimal-dom': 'loadImageElement',
  errors: 'SHARED_ERROR_CODES',
  renderer: 'prepareLighting',
  'projection-guards': 'remainingFrames',
  sha256: 'sha256Hex',
};

// 原生 Node 探针：不走 Vite，拿真实解析错误码。cwd=测试目录，触发包自引解析。
const NATIVE_PROBE = [
  'const s = ["@mildwinter", "shared"].join("/");',
  'console.log("ATTEMPT " + s);',
  'try { await import(s); console.log("ROOT_OK"); }',
  'catch (e) { console.log("ERR " + (e && e.code)); }',
].join('\n');

describe('W-110 · shared 根导出关闭 + 五个子路径保留', () => {
  it('断言 0 · 包形状：无 main / types / exports["."]，五个子路径仍在（验收 1）', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      main?: unknown;
      types?: unknown;
      exports?: Record<string, unknown>;
    };

    expect(pkg.main).toBeUndefined();
    expect(pkg.types).toBeUndefined();
    expect(pkg.exports?.['.']).toBeUndefined();
    for (const sub of SUBPATHS) {
      expect(pkg.exports?.[`./${sub}`]).toBeDefined();
    }
    // 造红对照：加回任一被移除的键 → 对应 toBeUndefined 即红
  });

  it('断言 1 · 五个子路径逐个动态 import 成功（验收 2）', async () => {
    const load = vi.fn((specifier: string) => import(/* @vite-ignore */ specifier));

    for (const sub of SUBPATHS) {
      const specifier = `${PKG}/${sub}`;
      const mod = await load(specifier);
      // 逐个子路径都被真正调用过，且命中预期模块的命名导出（防解析到别的包/空壳）
      expect(load).toHaveBeenCalledWith(specifier);
      expect(Object.keys(mod)).toContain(EXPECTED_EXPORTS[sub]);
    }
    expect(load).toHaveBeenCalledTimes(SUBPATHS.length);
    // 造红对照：删掉任一子路径导出 → 对应 import reject，测试即红
  });

  // 【A-1 加固 · 2026-12-11】双向比对：期望清单 ↔ package.json 实际 exports。
  //
  // 为什么不能只补 SUBPATHS 两行：那只防「删旧项」，不防「加新项没同步」。
  // 本断言让两个方向都红：
  //   · 有人加 ./foo 却没更新 SUBPATHS        → ACTUAL 多一项 → 红
  //   · 有人删 ./rpg  却没更新 SUBPATHS        → ACTUAL 少一项 → 红
  //   · package.json 手抖删了一项             → 两侧不等   → 红
  //
  // 保持独立：SUBPATHS 是人工写的期望，ACTUAL 从被测对象读，不是自证。
  it('断言 0 · 期望子路径清单与 package.json exports 双向一致', () => {
    const pkgPath = join(HERE, '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      exports?: Record<string, unknown>;
    };
    const keys = Object.keys(pkg.exports ?? {});
    // "." 是根导出，W-110 已裁定移除；这里只比子路径
    expect(keys).not.toContain('.');

    const actual = keys.map((k) => k.replace(/^\.\//, '')).sort();
    const expected = [...SUBPATHS].sort();
    expect(actual).toEqual(expected);
  });

  it('断言 2 · 根导入必须 reject，且断言具体错误类型（验收 3 + 前置）', async () => {
    // ① vitest 运行期：先证发起导入（spy 记录），再证抛错与具体判词
    const rootLoad = vi.fn((specifier: string) => import(/* @vite-ignore */ specifier));
    let caught: unknown = null;
    try {
      await rootLoad(PKG);
    } catch (e) {
      caught = e;
    }
    expect(rootLoad).toHaveBeenCalledTimes(1);
    expect(rootLoad).toHaveBeenCalledWith(PKG); // 前置：确实尝试了根导入
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(
      `Missing "." specifier in "${PKG}" package`,
    );

    // ② 原生 Node：拿真实错误码，防止 Vite 把错误包装成泛化 resolve 失败
    const probe = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', NATIVE_PROBE],
      { cwd: HERE, encoding: 'utf8' },
    );
    expect(probe.error).toBeUndefined();
    expect(probe.status).toBe(0);
    expect(probe.stdout).toContain(`ATTEMPT ${PKG}`); // 前置：子进程确实发起了导入
    expect(probe.stdout.trim().split('\n').at(-1)).toBe(
      'ERR ERR_PACKAGE_PATH_NOT_EXPORTED',
    );
    // 造红对照：把 "." 加回 package.json（且文件存在）→ 根导入成功，ROOT_OK 出现、
    // ERR 行消失；只加回 "." 但无文件 → 包形状断言 0 先红。
  });
});
