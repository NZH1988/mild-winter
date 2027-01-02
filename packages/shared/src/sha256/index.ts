/**
 * `@mildwinter/shared/sha256` —— 浏览器 / Node **同构**的纯 TypeScript SHA-256。
 *
 * 设计约束（W-308 / K-50）：
 * - **零 `node:*`、零 `Buffer`、零第三方库、零网络**，纯函数、无副作用；
 * - 同一份源码在浏览器与 Node 下产出**逐位相同**的摘要（不依赖任何平台内置哈希）；
 * - 实现按 **FIPS 180-4** 规范；
 * - 输入口径：
 *   - `string` → 按 **UTF-8** 编码为字节（含代理对，正确处理 4 字节字符）；
 *   - `Uint8Array` → 按**原始字节**，不做任何转码；
 * - 输出：**小写 64 位十六进制**字符串。
 *
 * 用途：给回放/存档信封提供"不引 `node:crypto` 也能算摘要"的公开入口（游戏侧浏览器打包不再需要 Node 内置模块）。
 */

/** FIPS 180-4 §4.2.2：64 个 32 位轮常量（SHA-256）。 */
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

/** FIPS 180-4 §5.3.3：初始哈希值（SHA-256）。 */
const H_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;

const BLOCK_BYTES = 64;

/** 32 位循环右移。 */
function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * 字符串 → UTF-8 字节。
 * 不依赖 `TextEncoder`（部分精简环境/类型配置下不可用），手写编码器保证**浏览器/Node 一致**。
 * 正确处理 BMP 外字符（代理对 → 4 字节）。
 */
function utf8Encode(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    // 代理对处理（WHATWG Encoding / Unicode 规范）：
    // - 有效代理对 → 组合成 0x10000..0x10FFFF（4 字节）
    // - **孤立代理**（高代理后无低代理、或孤立低代理）是无效码位 → 一律替换为 U+FFFD（与 Node Buffer.from(...,'utf8') 一致）
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

/** 按 FIPS 180-4 §5.1 做消息填充：追加 0x80，补零，末尾 64 位大端消息位数。 */
function padMessage(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  // 至少追加 1 字节 0x80 + 8 字节长度，向上取整到 64 字节块
  const totalBlocks = Math.floor((data.length + 9 + BLOCK_BYTES - 1) / BLOCK_BYTES);
  const padded = new Uint8Array(totalBlocks * BLOCK_BYTES);
  padded.set(data);
  padded[data.length] = 0x80;
  // 消息位长写入最后 8 字节（大端）。先写高 32 位再写低 32 位。
  const view = new DataView(padded.buffer);
  const high = Math.floor(bitLen / 0x100000000);
  const low = bitLen >>> 0;
  view.setUint32(padded.length - 8, high, false);
  view.setUint32(padded.length - 4, low, false);
  return padded;
}

/** 处理一个 64 字节块，就地更新工作变量。 */
function compressBlock(block: Uint8Array, offset: number, h: Uint32Array, w: Uint32Array): void {
  const view = new DataView(block.buffer, block.byteOffset + offset, BLOCK_BYTES);
  // 1) 前 16 个字直接读入（大端）
  for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(i * 4, false);
  // 2) 扩展到 64 个字
  for (let i = 16; i < 64; i += 1) {
    const w15 = w[i - 15]!;
    const w2 = w[i - 2]!;
    const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
    const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
  }

  let a = h[0]!;
  let b = h[1]!;
  let c = h[2]!;
  let d = h[3]!;
  let e = h[4]!;
  let f = h[5]!;
  let g = h[6]!;
  let hh = h[7]!;

  for (let i = 0; i < 64; i += 1) {
    const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = ((e & f) ^ (~e & g)) >>> 0;
    const temp1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
    const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
    const temp2 = (S0 + maj) >>> 0;

    hh = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  h[0] = (h[0]! + a) >>> 0;
  h[1] = (h[1]! + b) >>> 0;
  h[2] = (h[2]! + c) >>> 0;
  h[3] = (h[3]! + d) >>> 0;
  h[4] = (h[4]! + e) >>> 0;
  h[5] = (h[5]! + f) >>> 0;
  h[6] = (h[6]! + g) >>> 0;
  h[7] = (h[7]! + hh) >>> 0;
}

/** 计算字节序列的 SHA-256 摘要（32 字节原始值）。 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  const padded = padMessage(data);
  const h = new Uint32Array(H_INIT);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += BLOCK_BYTES) {
    compressBlock(padded, offset, h, w);
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, h[i]!, false);
  return out;
}

/** 字节 → 小写十六进制。 */
function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/**
 * 计算 SHA-256 摘要，返回**小写 64 位十六进制**。
 *
 * @param data `string` 按 UTF-8 编码；`Uint8Array` 按原始字节。
 */
export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? utf8Encode(data) : data;
  return toHex(sha256Bytes(bytes));
}
