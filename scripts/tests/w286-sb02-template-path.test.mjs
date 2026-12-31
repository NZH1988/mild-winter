/**
 * W-286 · K-16 之外的 SB-02 回归：模板生成后的 PlaytestHostPump 相对导入路径
 *
 * 背景（W-286 · SB-02）：
 *   模板 `templates/engine/{december,november}-provider/tests/runtime/host-pump.test.ts` 里
 *   `import type { PlaytestHostPump } from '../../../../../packages/playtest/src/index.js';`
 *   在**模板原位**（深度 5）能解析到仓库根的 packages/playtest；经 `scripts/create-game.mjs`
 *   拷到 `games/<name>/tests/runtime/`（深度 4）后**多退一层**，生成游戏 tsc 报 TS2307。
 *
 * 本测试钉住三件事：
 *   1. 模板原位仍然解析得到 packages/playtest（模板文件本身不被改动）；
 *   2. 生成器（scripts/create-game.mjs 的真实拷贝逻辑）按目标深度重写该相对 import；
 *   3. 反向证明「不重写就必然坏」——把旧 5 层写法放进生成位置，解析必然落空。
 *
 * 纯逻辑测试：不生成游戏、不写仓库、不跑子进程；零新依赖。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  collectTemplateFiles,
  relativePackageImportLevels,
  rewriteRelativePackageImports,
} from '../create-game.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const ENGINES = [
  { key: 'december', template: 'december-provider' },
  { key: 'november', template: 'november-provider' },
];

/** 模板里 host-pump.test.ts 相对仓库根的位置 */
const templateTestRel = (template) => `templates/engine/${template}/tests/runtime/host-pump.test.ts`;
/** 生成后同名文件相对仓库根的位置（games/<name>/tests/runtime/） */
const generatedTestRel = (name) => `games/${name}/tests/runtime/host-pump.test.ts`;

/** 生成位置的目录深度（games/<name>/tests/runtime） */
const generatedDirDepth = 4;
/** 模板位置的目录深度（templates/engine/<tpl>/tests/runtime） */
const templateDirDepth = 5;

/**
 * 模拟 TS 的 .js → .ts 解析：把 import 说明符解析到真实存在的文件。
 * @returns {string|null} 命中的真实文件路径；解析不到返回 null
 */
function resolveToRealFile(fromDir, specifier) {
  const abs = resolve(fromDir, specifier);
  const candidates = [abs, abs.replace(/\.js$/, '.ts'), abs.replace(/\.js$/, '.tsx')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

describe('W-286 · SB-02 · 模板原位相对导入仍解析到 packages/playtest', () => {
  for (const { key, template } of ENGINES) {
    it(`${key}：模板 host-pump.test.ts 的 packages 相对 import 为 ${templateDirDepth} 层且解析到真实文件`, () => {
      const abs = join(ROOT, templateTestRel(template));
      expect(existsSync(abs), `模板文件不存在：${templateTestRel(template)}`).toBe(true);
      const text = readFileSync(abs, 'utf8');
      const levels = relativePackageImportLevels(text);
      expect(levels, '模板里应有且仅有一处指向 packages/ 的相对 import').toHaveLength(1);
      expect(levels[0]).toBe(templateDirDepth);
      const hit = resolveToRealFile(dirname(abs), '../../../../../packages/playtest/src/index.js');
      expect(hit, '模板原位的 5 层写法必须解析到真实文件').not.toBeNull();
      expect(hit.replace(/\\/g, '/')).toContain('packages/playtest/src/index.ts');
    });
  }
});

describe('W-286 · SB-02 · 生成位置（games/<name>/tests/runtime）', () => {
  for (const { key } of ENGINES) {
    it(`${key}：旧 5 层写法在生成位置解析落空（先红机制成立）`, () => {
      const dir = resolve(ROOT, dirname(generatedTestRel('tmp-sample')));
      const hit = resolveToRealFile(dir, '../../../../../packages/playtest/src/index.js');
      expect(hit, '旧 5 层写法在生成位置不应解析到任何文件').toBeNull();
    });

    it(`${key}：改写后的 ${generatedDirDepth} 层写法在生成位置解析到 packages/playtest`, () => {
      const dir = resolve(ROOT, dirname(generatedTestRel('tmp-sample')));
      const hit = resolveToRealFile(dir, '../../../../packages/playtest/src/index.js');
      expect(hit, '生成位置的 4 层写法必须解析到真实文件').not.toBeNull();
      expect(hit.replace(/\\/g, '/')).toContain('packages/playtest/src/index.ts');
    });
  }
});

describe('W-286 · SB-02 · 生成器拷贝逻辑（scripts/create-game.mjs 真码）', () => {
  for (const { key, template } of ENGINES) {
    it(`${key}：按目标深度（−1）拷贝后，host-pump.test.ts 的相对 import 变为 ${generatedDirDepth} 层`, () => {
      const templateDir = join(ROOT, 'templates', 'engine', template);
      const files = collectTemplateFiles(templateDir, -1);
      const entry = files.find((file) => file.rel === 'tests/runtime/host-pump.test.ts');
      expect(entry, '模板收集结果里应有 tests/runtime/host-pump.test.ts').toBeTruthy();
      const levels = relativePackageImportLevels(entry.content.toString('utf8'));
      expect(levels).toHaveLength(1);
      expect(levels[0]).toBe(generatedDirDepth);
    });

    it(`${key}：深度差为 0（模板原位）时产物保持 ${templateDirDepth} 层，模板文件本身不被改写`, () => {
      const templateDir = join(ROOT, 'templates', 'engine', template);
      const files = collectTemplateFiles(templateDir, 0);
      const entry = files.find((file) => file.rel === 'tests/runtime/host-pump.test.ts');
      expect(entry).toBeTruthy();
      const levels = relativePackageImportLevels(entry.content.toString('utf8'));
      expect(levels[0]).toBe(templateDirDepth);
      // 模板原文件字节未变（生成器只改拷贝产物）
      const onDisk = join(ROOT, templateTestRel(template));
      expect(entry.content.equals(readFileSync(onDisk))).toBe(true);
    });

    it(`${key}：重写只动那一处 import，其余字节不变`, () => {
      const templateDir = join(ROOT, 'templates', 'engine', template);
      const files = collectTemplateFiles(templateDir, 0);
      const original = files.find((file) => file.rel === 'tests/runtime/host-pump.test.ts').content.toString('utf8');
      const rewritten = rewriteRelativePackageImports(Buffer.from(original, 'utf8'), -1).toString('utf8');
      const strip = (text) => text.replace(/from\s*(['"])(?:\.\.\/)+packages\//g, 'from $1PACKAGES/');
      expect(strip(rewritten)).toBe(strip(original));
      expect(rewritten).not.toBe(original);
    });

    it(`${key}：模板内除该处外没有别的 packages 相对 import（重写面最小）`, () => {
      const templateDir = join(ROOT, 'templates', 'engine', template);
      const files = collectTemplateFiles(templateDir, 0);
      let hits = 0;
      for (const file of files) {
        hits += relativePackageImportLevels(file.content.toString('utf8')).length;
      }
      expect(hits, '一个模板里指向 packages/ 的相对 import 应恰好一处').toBe(1);
    });
  }
});
