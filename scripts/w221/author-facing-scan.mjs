#!/usr/bin/env node
/**
 * W-221 作者-facing 扫描：作者题面/启动说明不得出现 holdout 数量/池/盐/明细、旧答案/旧 holdout 指纹。
 *
 * 用法：node scripts/w221/author-facing-scan.mjs --files path1,path2 [--out json]
 * 退出码：0 无泄漏；1 有命中；2 参数错误。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const LEAK_PATTERNS = [
  { id: 'holdout-pool-range', re: /(?:pool|池)[^\n]{0,24}\d{2,}\s*[-–—~至]\s*\d{2,}/i },
  { id: 'holdout-pool-key', re: /\bpool\b\s*[:：=]\s*\S+/i },
  { id: 'holdout-salt', re: /\bsalt\b\s*[:：=]\s*\S+/i },
  { id: 'holdout-count-key', re: /holdout[^\n]{0,24}(?:数量|count|明细|list)\s*[:：=]\s*\d+/i },
  { id: 'holdout-count-prose', re: /holdout[^\n]{0,16}\d{1,5}\s*(?:个|条|行|组)/i },
  { id: 'old-holdout-hash', re: /\bb56a3b6f[0-9a-f]*/i },
  { id: 'old-answer-paths', re: /W-19[68][^\n]{0,30}(?:answer|答案|改后|证据)|W-200[^\n]{0,20}(?:副本|日志)|holdout-freeze/i },
  { id: 'old-anchor-pair', re: /\b(?:238\s*\/\s*85|199\s*\/\s*85)\b/ },
];

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--files') options.files = argv[++i];
    else if (argv[i] === '--out') options.out = argv[++i];
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (!options.files) {
  console.error(JSON.stringify({ ok: false, code: 'INVALID_ARGS', message: '需要 --files path1,path2' }));
  process.exit(2);
}
const files = options.files.split(',').map((s) => s.trim()).filter(Boolean);
const hits = [];
for (const file of files) {
  if (!existsSync(file)) {
    hits.push({ file, id: 'missing-file', line: 0, excerpt: '文件不存在' });
    continue;
  }
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const { id, re } of LEAK_PATTERNS) {
      if (re.test(line)) hits.push({ file, id, line: index + 1, excerpt: line.trim().slice(0, 120) });
    }
  });
}
const result = { schema: 'w221-author-facing-scan-v1', files, hitCount: hits.length, ok: hits.length === 0, hits };
const text = `${JSON.stringify(result, null, 2)}\n`;
if (options.out) writeFileSync(options.out, text, 'utf8');
console.log(text);
process.exit(result.ok ? 0 : 1);