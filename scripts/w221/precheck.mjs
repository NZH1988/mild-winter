#!/usr/bin/env node
/**
 * W-221 小甜初核固定三项（可执行）：
 *   1. 同路径覆盖检查（账本哈希链 + 封存哈希 + 重复路径）
 *   2. 评估态计数 ≤ 6
 *   3. 逐轮报告与 diff 齐全（含 failures.json）
 *
 * 用法：node scripts/w221/precheck.mjs --root <证据根>
 * 退出码：0 通过；1 三项中任一失败；2 参数错误。
 */
import { precheck } from './evidence-core.mjs';

function parseRoot(argv) {
  const index = argv.indexOf('--root');
  return index === -1 ? null : argv[index + 1];
}

const root = parseRoot(process.argv.slice(2));
if (!root) {
  console.error(JSON.stringify({ ok: false, code: 'INVALID_ARGS', message: '需要 --root <证据根>' }));
  process.exit(2);
}
const result = precheck(root);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);