/**
 * W-288 · SB-04 余项回归：`create-game --engine custom`（纯 ENSO 自写 Provider 最小骨架）
 *
 * 背景（W-288 · SB-04）：`scripts/create-game.mjs` 的 ENGINE_CONFIG 只有 december/november/january，
 * `--engine custom` 直接报「不支持的引擎」。本单把脚手架补成可选 Custom 的真实起点：
 * 模板 `templates/engine/custom-provider/` 只依赖 `@mildwinter/enso`（纯 ENSO 五方法），
 * 零相对 import 指向 `packages/`，不绑定任何物理引擎。
 *
 * 本测试钉住四件事：
 *   1. ENGINE_CONFIG 登记 custom（模板 custom-provider），de/nov/jan 两项原样保留；
 *   2. custom 依赖只含 enso，为 workspace:* + link:../../packages/enso；
 *   3. 模板目录存在，含 src/tests/page 三段与 README；
 *   4. 模板零 `packages/` 相对 import（不依赖 W-286 的深度重写），接线走 enso 公开 API；
 *   5. 深度差 −1 拷贝不改模板字节（模板本身就是可移植写法）。
 *
 * 纯逻辑测试：不生成游戏、不写仓库、不跑子进程；零新依赖。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENGINE_CONFIG, collectTemplateFiles, relativePackageImportLevels } from '../create-game.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_DIR = join(ROOT, 'templates', 'engine', 'custom-provider');

const REQUIRED_DEPS = ['@mildwinter/enso'];

describe('W-288 · SB-04 · 引擎选项表与依赖映射', () => {
  it('ENGINE_CONFIG 登记 custom（模板 custom-provider），de/nov/jan 两项保持原样', () => {
    expect(ENGINE_CONFIG.custom).toBeTruthy();
    expect(ENGINE_CONFIG.custom.label).toBe('Custom');
    expect(ENGINE_CONFIG.custom.template).toBe('custom-provider');
    expect(Object.keys(ENGINE_CONFIG).sort()).toEqual([
      'custom',
      'december',
      'january',
      'november',
    ]);
    expect(ENGINE_CONFIG.december.template).toBe('december-provider');
    expect(ENGINE_CONFIG.november.template).toBe('november-provider');
    expect(ENGINE_CONFIG.january.template).toBe('january-provider');
  });

  it('custom 依赖只含 enso，均为 workspace:* + link:../../packages/enso', () => {
    const deps = ENGINE_CONFIG.custom.dependencies;
    expect(Object.keys(deps).sort()).toEqual([...REQUIRED_DEPS].sort());
    for (const dep of REQUIRED_DEPS) {
      expect(deps[dep].specifier).toBe('workspace:*');
      const pkg = dep.replace('@mildwinter/', '');
      expect(deps[dep].link).toBe(`link:../../packages/${pkg}`);
      expect(existsSync(join(ROOT, 'packages', pkg, 'package.json'))).toBe(true);
    }
  });

  it('custom 模板目录存在，含 src/tests/page 三段与 README', () => {
    for (const section of ['src', 'tests', 'page']) {
      expect(existsSync(join(TEMPLATE_DIR, section)), `缺 ${section}/`).toBe(true);
    }
    expect(existsSync(join(TEMPLATE_DIR, 'README.md'))).toBe(true);
  });
});

describe('W-288 · SB-04 · 模板清单与公开 API 接线', () => {
  // 生成深度：games/<name>（比模板 templates/engine/<tpl> 少一层）
  const files = collectTemplateFiles(TEMPLATE_DIR, -1);
  const byRel = new Map(files.map((file) => [file.rel, file.content.toString('utf8')]));

  it('生成清单齐：src/index.ts + provider.ts + tests/enso/provider.test.ts + page/*', () => {
    expect([...byRel.keys()].sort()).toEqual([
      'page/index.html',
      'page/main.ts',
      'src/index.ts',
      'src/provider.ts',
      'tests/enso/provider.test.ts',
    ]);
  });

  it('零 packages/ 相对 import（不依赖 W-286 深度重写）', () => {
    let hits = 0;
    for (const [, text] of byRel) hits += relativePackageImportLevels(text).length;
    expect(hits, 'custom 模板不应有任何指向 packages/ 的相对 import').toBe(0);
    for (const [rel, text] of byRel) {
      expect(text, `${rel} 出现 packages/ 相对路径`).not.toMatch(/from\s*['"](?:\.\.\/)+packages\//);
    }
  });

  it('接线走 enso 公开 API：guardProvider / validateProvider / ENSO_VERSION / EnsoProvider', () => {
    const provider = byRel.get('src/provider.ts');
    expect(provider).toContain('guardProvider');
    expect(provider).toContain("from '@mildwinter/enso'");
    expect(provider).toContain('ENSO_VERSION');
    expect(provider).toContain('implements EnsoProvider');
    const index = byRel.get('src/index.ts');
    expect(index).toContain('createCustomProvider');
  });

  it('模板测试含五方法要点（validateProvider / act / reset / same seed）', () => {
    const test = byRel.get('tests/enso/provider.test.ts');
    expect(test).toContain('validateProvider');
    expect(test).toContain('createCustomProvider');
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
