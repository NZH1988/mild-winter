import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 读取测试用 GLB 夹具字节：
 * - 若目录下存在真实 `<name>.glb`，直接读取（兼容 `JANUARY_MODEL_DIR` 指向外部原始资产目录）；
 * - 否则读取同名 `<name>.glb.b64` 纯文本夹具，base64 解码回逐字节相同的 GLB Buffer。
 * 采用 base64 文本夹具是为了让测试资产以纯文本形式随仓分发（不依赖二进制上传/存储通道），
 * 解码后的字节与原始 GLB 完全一致，所有 sha256 与结构锚断言保持不变。
 */
export function readGlbFixture(modelDir: string, name: string): Buffer<ArrayBuffer> {
  const glbPath = resolve(modelDir, `${name}.glb`);
  if (existsSync(glbPath)) return readFileSync(glbPath);
  const encoded = readFileSync(`${glbPath}.b64`, 'utf8');
  return Buffer.from(encoded.replace(/\s+/g, ''), 'base64');
}
