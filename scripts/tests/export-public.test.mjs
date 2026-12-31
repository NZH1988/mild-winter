/**
 * export-public.mjs 定向测试（只写系统临时目录 os.tmpdir()，测完清理；不依赖内部 docs/，在公开快照中同样可跑）。
 */

import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeOutDir,
  exportPublic,
  findTestDocsReferences,
  sanitizeDeadLinks,
} from '../export-public.mjs';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-export-public-test-'));

afterAll(() => {
  fs.rmSync(TMP_BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('export-public · 公开快照导出器', () => {
  it('路径防呆：拒绝源仓库内部、磁盘根目录与非空目录误覆盖', () => {
    expect(() => assertSafeOutDir(SRC_ROOT, SRC_ROOT)).toThrow();
    expect(() => assertSafeOutDir(path.join(SRC_ROOT, 'public-out'), SRC_ROOT)).toThrow();
    expect(() => assertSafeOutDir(path.parse(SRC_ROOT).root, SRC_ROOT)).toThrow();
  });

  it('死链替换只改失效相对链接，保留有效链接与外链', () => {
    const mdPath = path.join(SRC_ROOT, 'README.md');
    const sample = '见 [`内部契约`](docs/no-such-contract-file.md) 与 [根清单](package.json) 和 [外部](https://example.com/docs/x.md)。';
    const { text, replaced } = sanitizeDeadLinks(sample, mdPath);
    expect(replaced).toBe(1);
    expect(text).toContain('见 `内部契约` 与');
    expect(text).toContain('[根清单](package.json)');
    expect(text).toContain('[外部](https://example.com/docs/x.md)');
  });

  it('docs 路径扫描器有效性（栽赃测试）：读 docs 的测试能被抓出，正常包路径不误报', () => {
    const probeDir = path.join(TMP_BASE, 'probe');
    fs.mkdirSync(probeDir, { recursive: true });
    fs.writeFileSync(path.join(probeDir, 'bad.test.mjs'), "readFileSync('docs/内部契约.md', 'utf8');\n");
    fs.writeFileSync(path.join(probeDir, 'rel.test.ts'), "const p = '../../../../../docs/光照.md';\n");
    fs.writeFileSync(path.join(probeDir, 'ok.test.mjs'), "readFileSync('packages/enso/package.json', 'utf8');\n");
    const offenders = findTestDocsReferences(probeDir);
    expect(offenders).toHaveLength(2);
    expect(offenders.some((x) => x.startsWith('bad.test.mjs:'))).toBe(true);
    expect(offenders.some((x) => x.startsWith('rel.test.ts:'))).toBe(true);
  });

  it('完整导出到临时目录：无 docs/内部章程/邮箱映射，测试无 docs 依赖，README 与组件 README 齐整且零死链', () => {
    const outDir = path.join(TMP_BASE, 'snapshot');
    const res = exportPublic({ srcRoot: SRC_ROOT, outDir, force: true });
    expect(res.outDir).toBe(outDir);
    expect(fs.existsSync(path.join(outDir, 'docs'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'AGENTS.md'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, '.mailmap'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(outDir, 'LICENSE'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'packages', 'README.md'))).toBe(true);

    for (const pkg of ['enso', 'runtime', 'shared', 'december', 'november', 'january', 'sleet-match3', 'playtest', '_eval']) {
      expect(fs.existsSync(path.join(outDir, 'packages', pkg, 'README.md')), `${pkg} README`).toBe(true);
      const txt = fs.readFileSync(path.join(outDir, 'packages', pkg, 'README.md'), 'utf8');
      expect(txt).toContain('## English');
    }

    const publicReadme = fs.readFileSync(path.join(outDir, 'README.md'), 'utf8');
    expect(publicReadme).not.toContain('docs/');
    expect(publicReadme).not.toContain('AGENTS.md');
    expect(publicReadme).toContain('packages/README.md');

    // 3D 光照契约测试与黄金向量自包含在包内，不依赖 docs/
    const goldenPath = path.join(outDir, 'packages', 'january', 'tests', 'renderer', 'lighting-3d-golden.json');
    expect(fs.existsSync(goldenPath)).toBe(true);
    const janTest = fs.readFileSync(path.join(outDir, 'packages', 'january', 'tests', 'renderer', 'lighting-contract.test.ts'), 'utf8');
    expect(janTest).toContain('./lighting-3d-golden.json');

    expect(findTestDocsReferences(outDir)).toEqual([]);
  });
});
