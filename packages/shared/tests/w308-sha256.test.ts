/**
 * W-308 · K-50 同构纯 TS `sha256Hex` 公开导出
 *
 * 覆盖：FIPS/NIST 向量、边界长度、UTF-8（含代理对）、Uint8Array 奇偶长度、空字节数组、
 * 与 Node `createHash('sha256')` 逐位对照（**仅测试层**使用 Node 标准库）、子路径可 import、
 * 以及"生产源不含 `node:*`"的静态依赖图断言。
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256Bytes, sha256Hex } from '@mildwinter/shared/sha256';

const nodeSha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(typeof data === 'string' ? data : Buffer.from(data)).digest('hex');

describe('W-308 · FIPS 180-4 / NIST 官方向量', () => {
  it('空串 ""', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('"abc"（FIPS 示例）', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"（56 字节，两段式填充示例）', () => {
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))
      .toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('一百万次 "a"（NIST 长消息向量）', () => {
    expect(sha256Hex('a'.repeat(1_000_000)))
      .toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });
});

describe('W-308 · 填充边界（56 / 63 / 64 / 65 / 119 / 120 / 128 字节）', () => {
  for (const len of [55, 56, 57, 63, 64, 65, 119, 120, 127, 128]) {
    it(`${len} 字节与 Node 逐位一致`, () => {
      const data = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) data[i] = (i * 37 + 11) & 0xff;
      expect(sha256Hex(data)).toBe(nodeSha256(data));
    });
  }
});

describe('W-308 · >64KB 分块', () => {
  it('70,000 字节随机填充与 Node 一致', () => {
    const data = new Uint8Array(70_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 131 + 7) & 0xff;
    expect(sha256Hex(data)).toBe(nodeSha256(data));
  });

  it('200,000 字节（多块 + 末尾不足一块）与 Node 一致', () => {
    const data = new Uint8Array(200_003);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 17 + 3) & 0xff;
    expect(sha256Hex(data)).toBe(nodeSha256(data));
  });
});

describe('W-308 · UTF-8 编码（中文 / 代理对）', () => {
  it('中文 "中文" 与 Node 一致（3 字节/字）', () => {
    expect(sha256Hex('中文')).toBe(nodeSha256('中文'));
  });

  it('中文长句与 Node 一致', () => {
    const s = '暖冬栈·浏览器与 Node 同构的 SHA-256 摘要工具，用于回放信封校验。';
    expect(sha256Hex(s)).toBe(nodeSha256(s));
  });

  it('代理对字符（emoji 😀 U+1F600）与 Node 一致（4 字节）', () => {
    expect(sha256Hex('😀')).toBe(nodeSha256('😀'));
  });

  it('混合 ASCII + 中文 + emoji 与 Node 一致', () => {
    const s = 'abc中文😀xyz🎯';
    expect(sha256Hex(s)).toBe(nodeSha256(s));
  });

  it('代理对未配对（孤立高代理）不抛错且与 Node 一致', () => {
    // 孤立代理在 UTF-8 编码中通常被替换为 U+FFFD；此处只断言"不抛错 + 与 Node 同口径"
    const s = `a${String.fromCharCode(0xd800)}b`;
    expect(() => sha256Hex(s)).not.toThrow();
    expect(sha256Hex(s)).toBe(nodeSha256(s));
  });
});

describe('W-308 · Uint8Array 口径（原始字节，不做转码）', () => {
  it('空字节数组', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  for (const len of [1, 2, 3, 4, 5]) {
    it(`奇数/偶数长度 ${len} 字节与 Node 一致`, () => {
      const data = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) data[i] = 0xff - i;
      expect(sha256Hex(data)).toBe(nodeSha256(data));
    });
  }

  it('含 0x00 与 0xff 的全字节范围与 Node 一致', () => {
    const data = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) data[i] = i;
    expect(sha256Hex(data)).toBe(nodeSha256(data));
  });

  it('Uint8Array 按原始字节、不做 UTF-8 解码（用非法 UTF-8 字节区分口径）', () => {
    // 0xff 不是合法 UTF-8 首字节：若实现错误地把字节"解码成字符串"再编码，结果会与 Node 的字节摘要不同
    const illegal = new Uint8Array([0xff]);
    expect(sha256Hex(illegal)).toBe(nodeSha256(illegal));
    // 与之对照：字符 U+00FF 的 UTF-8 是 [0xc3,0xbf]，摘要必然不同
    expect(sha256Hex(illegal)).not.toBe(sha256Hex('ÿ'));
    // 合法 UTF-8 字节与其对应字符串按设计**相同**（string 走 UTF-8 编码，这正是口径一致的表现）
    const zhong = new Uint8Array([0xe4, 0xb8, 0xad]);
    expect(sha256Hex(zhong)).toBe(sha256Hex('中'));
  });
});

describe('W-308 · 公开子路径与导出形状', () => {
  it('可从 @mildwinter/shared/sha256 导入且导出为函数', () => {
    expect(typeof sha256Hex).toBe('function');
    expect(typeof sha256Bytes).toBe('function');
  });

  it('输出恒为小写 64 位十六进制', () => {
    for (const input of ['', 'abc', '中文', new Uint8Array([1, 2, 3])]) {
      const hex = sha256Hex(input);
      expect(hex).toMatch(/^[0-9a-f]{64}$/);
      expect(hex).toBe(hex.toLowerCase());
    }
  });

  it('sha256Bytes 返回 32 字节且与 sha256Hex 一致', () => {
    const bytes = sha256Bytes(new Uint8Array([1, 2, 3]));
    expect(bytes.length).toBe(32);
    const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex).toBe(sha256Hex(new Uint8Array([1, 2, 3])));
  });

  it('同输入两次调用结果相同（纯函数无状态）', () => {
    expect(sha256Hex('deterministic')).toBe(sha256Hex('deterministic'));
  });
});

describe('W-308 · 生产源零 node:* 依赖（静态依赖图）', () => {
  const srcDir = join(process.cwd(), 'packages/shared/src/sha256');

  function walk(dir: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) files.push(...walk(full));
      else if (entry.endsWith('.ts')) files.push(full);
    }
    return files;
  }

  it('src/sha256/** 内不出现 import ... from "node:*" / "buffer" / "crypto"', () => {
    const files = walk(srcDir);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const matches = text.matchAll(/from\s+['"]([^'"]+)['"]/g);
      for (const m of matches) {
        const spec = m[1]!;
        if (spec.startsWith('node:') || spec === 'buffer' || spec === 'crypto' || spec === 'fs' || spec === 'path') {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('src/sha256/** 内不出现 Buffer 标识符使用（注释除外不做区分，故按词边界断言）', () => {
    const files = walk(srcDir);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      // 去掉块注释与行注释后再查，避免注释里提到 Buffer 造成误报
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      if (/\bBuffer\b/.test(stripped)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
