
import { describe, expect, it, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// W-185 件1：symlink 显式拒绝。本机（Windows 无开发者特权）无法真实创建 symlink（EPERM 1314），
// 因此用 vi.mock('node:fs') 注入伪 readdirSync 返回 isSymbolicLink()===true 的 dirent，
// 真实执行 walkFiles 的新分支；不把"本机验不了"说成已验——静态哨兵另有一条防退化断言。

const REAL_FS = await vi.importActual('node:fs');

vi.mock('node:fs', async () => {
  const actual = await vi.importActual('node:fs');
  return {
    ...actual,
    readdirSync: (dirPath, opts) => {
      if (opts && opts.withFileTypes && String(dirPath).includes('fake-symlink-dir')) {
        return [{
          isFile: () => false,
          isDirectory: () => false,
          isSymbolicLink: () => true,
          name: 'link.png',
        }];
      }
      return actual.readdirSync(dirPath, opts);
    },
  };
});

describe('W-185 件1 · validator symlink 显式报错（W-181 O-4）', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('目录扫描遇符号链接 → 抛 symlink-denied 明确错误（伪 dirent 注入，不依赖真实 symlink 特权）', async () => {
    const { validateDirectory } = await import('../lib/asset-compliance.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'w185-symlink-'));
    try {
      // 目录名含 fake-symlink-dir 标记 → mock 的 readdirSync 会在第一层返回 symlink dirent
      const marked = join(dir, 'fake-symlink-dir');
      REAL_FS.mkdirSync(marked, { recursive: true });
      let thrown = null;
      try { validateDirectory(marked); } catch (e) { thrown = e; }
      expect(thrown).not.toBeNull();
      expect(String(thrown.message)).toContain('symlink-denied');
      expect(String(thrown.message)).toContain('link.png');
      expect(String(thrown.message)).toContain('不得出现在素材目录');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('防退化哨兵：walkFiles 分支仍在源码（symlink-denied 显式报错不被静默移除）', async () => {
    const { readFileSync } = await vi.importActual('node:fs');
    const src = readFileSync(new URL('../lib/asset-compliance.mjs', import.meta.url), 'utf8');
    expect(src).toContain("symlink-denied");
    expect(src).toContain('isSymbolicLink()');
  });

  it('防退化哨兵（CLI）：symlink-denied 走 EXIT 1 分支的源码仍在（不对"本机验不了"宣称已验）', async () => {
    const { readFileSync } = await vi.importActual('node:fs');
    const cliSrc = readFileSync(new URL('../validate-assets.mjs', import.meta.url), 'utf8');
    expect(cliSrc).toContain("message.includes('symlink-denied')");
    expect(cliSrc).toContain('素材来源合规校验失败');
  });
});
