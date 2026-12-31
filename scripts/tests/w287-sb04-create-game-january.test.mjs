/**
 * W-287 · SB-04 回归：`create-game --engine january`（January 最小 Provider 模板）
 *
 * 背景（W-287 · SB-04）：`scripts/create-game.mjs` 的 ENGINE_CONFIG 只有 december/november，
 * `--engine january` 直接报「不支持的引擎」。本单把脚手架补成可选 January 的真实起点：
 * 模板 `templates/engine/january-provider/` 只用**公开 API** 接线
 * （`@mildwinter/january` 的 createArenaLevel/GameEngine/WebGL3DRenderer、`@mildwinter/january/enso`
 * 的 createJanuaryEnsoProvider、`@mildwinter/enso` 的 guardProvider/guardLifecycle、`@mildwinter/runtime` 的 RunLoop），
 * 依赖 january/enso/runtime 三个 workspace 包，零相对 import 指向 `packages/`。
 *
 * 本测试钉住四件事：
 *   1. ENGINE_CONFIG 登记 january（模板 january-provider、依赖映射正确），de/nov 两项原样保留；
 *   2. 模板生成清单齐（src 4 + tests 2 + page 2），README 在位；
 *   3. 模板零 `packages/` 相对 import（因此不依赖 W-286 的深度重写），接线走公开 API；
 *   4. 深度差 −1 拷贝不改模板字节（模板本身就是可移植写法）。
 *
 * 纯逻辑测试：不生成游戏、不写仓库、不跑子进程；零新依赖。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENGINE_CONFIG, collectTemplateFiles, relativePackageImportLevels } from '../create-game.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_DIR = join(ROOT, 'templates', 'engine', 'january-provider');

const REQUIRED_DEPS = ['@mildwinter/january', '@mildwinter/enso', '@mildwinter/runtime'];

describe('W-287 · SB-04 · 引擎选项表与依赖映射', () => {
  it('ENGINE_CONFIG 登记 january（模板 january-provider），de/nov 两项保持原样', () => {
    expect(ENGINE_CONFIG.january).toBeTruthy();
    expect(ENGINE_CONFIG.january.label).toBe('January');
    expect(ENGINE_CONFIG.january.template).toBe('january-provider');
    expect(Object.keys(ENGINE_CONFIG).sort()).toEqual(['custom', 'december', 'january', 'november']);
    expect(ENGINE_CONFIG.december.template).toBe('december-provider');
    expect(ENGINE_CONFIG.november.template).toBe('november-provider');
  });

  it('january 依赖含 january/enso/runtime，均为 workspace:* + link:../../packages/<pkg>', () => {
    const deps = ENGINE_CONFIG.january.dependencies;
    expect(Object.keys(deps).sort()).toEqual([...REQUIRED_DEPS].sort());
    for (const dep of REQUIRED_DEPS) {
      expect(deps[dep].specifier).toBe('workspace:*');
      const pkg = dep.replace('@mildwinter/', '');
      expect(deps[dep].link).toBe(`link:../../packages/${pkg}`);
      expect(existsSync(join(ROOT, 'packages', pkg, 'package.json'))).toBe(true);
    }
  });

  it('january 模板目录存在，含 src/tests/page 三段与 README', () => {
    for (const section of ['src', 'tests', 'page']) {
      expect(existsSync(join(TEMPLATE_DIR, section)), `缺 ${section}/`).toBe(true);
    }
    expect(existsSync(join(TEMPLATE_DIR, 'README.md'))).toBe(true);
  });
});

describe('W-287 · SB-04 · 模板清单与公开 API 接线', () => {
  // 生成深度：games/<name>（比模板 templates/engine/<tpl> 少一层）
  const files = collectTemplateFiles(TEMPLATE_DIR, -1);
  const byRel = new Map(files.map((file) => [file.rel, file.content.toString('utf8')]));

  it('生成清单齐：src 4 + tests 2 + page 2', () => {
    expect([...byRel.keys()].sort()).toEqual([
      'page/index.html',
      'page/main.ts',
      'src/placeholder-scene.ts',
      'src/provider.ts',
      'src/render-mount.ts',
      'src/runtime.ts',
      'tests/enso/provider.test.ts',
      'tests/renderer/render-mount.test.ts',
    ]);
  });

  it('零 packages/ 相对 import（不依赖 W-286 深度重写）', () => {
    let hits = 0;
    for (const [, text] of byRel) hits += relativePackageImportLevels(text).length;
    expect(hits, 'january 模板不应有任何指向 packages/ 的相对 import').toBe(0);
    for (const [rel, text] of byRel) {
      expect(text, `${rel} 出现 packages/ 相对路径`).not.toMatch(/from\s*['"](?:\.\.\/)+packages\//);
    }
  });

  it('接线走公开 API：createJanuaryEnsoProvider + guardProvider + guardLifecycle + RunLoop + WebGL3DRenderer', () => {
    const provider = byRel.get('src/provider.ts');
    expect(provider).toContain('createJanuaryEnsoProvider');
    expect(provider).toContain("from '@mildwinter/january/enso'");
    expect(provider).toContain('guardProvider');
    const scene = byRel.get('src/placeholder-scene.ts');
    expect(scene).toContain('createArenaLevel');
    expect(scene).toContain('new GameEngine(');
    const runtime = byRel.get('src/runtime.ts');
    expect(runtime).toContain('guardLifecycle');
    expect(runtime).toContain('RunLoop');
    const mount = byRel.get('src/render-mount.ts');
    expect(mount).toContain('WebGL3DRenderer');
    expect(mount).toContain('createEngineRenderFrame');
  });

  it('模板测试含五方法要点（validateProvider / act / reset / same seed）', () => {
    const test = byRel.get('tests/enso/provider.test.ts');
    expect(test).toContain('validateProvider');
    expect(test).toContain('isGuardedProvider');
    expect(test).toContain('reset({ seed: 7 })');
    expect(test).toContain('act({ kind:');
  });

  it('深度差 −1 拷贝不改模板字节（模板原位与生成产物逐字节相同）', () => {
    const at0 = collectTemplateFiles(TEMPLATE_DIR, 0);
    expect(at0.length).toBe(files.length);
    for (let index = 0; index < files.length; index += 1) {
      expect(files[index].content.equals(at0[index].content), files[index].rel).toBe(true);
      expect(at0[index].content.equals(readFileSync(join(TEMPLATE_DIR, at0[index].rel)))).toBe(true);
    }
  });
});
