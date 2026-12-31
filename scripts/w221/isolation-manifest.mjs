#!/usr/bin/env node
/**
 * W-221 隔离副本清单与零旧材料核验：
 *   node scripts/w221/isolation-manifest.mjs --root <副本目录> [--out <json>]
 *
 * 输出：排除 node_modules/.git 后的逐文件 sha256、聚合指纹、文件数、零旧材料扫描结果。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const argv = process.argv.slice(2);
const get = (flag) => { const i = argv.indexOf(flag); return i === -1 ? null : argv[i + 1]; };
const root = get('--root');
if (!root || !existsSync(root)) {
  console.error(JSON.stringify({ ok: false, code: 'INVALID_ARGS', message: '需要存在的 --root' }));
  process.exit(2);
}

const OLD_PATH_PATTERNS = [
  /(^|\/)(?:W?-?198|W?-?199|W?-?200|W?-?201)(?:\/|[^0-9]|$)/,
  /(^|\/)(?:W196-holdout|holdout-freeze|W198|W200)(?:\/|$)/i,
  /(^|\/)reports\/W(?:198|200)[^/]*\//i,
];

function walk(dir, files = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
    else if (entry.isSymbolicLink()) files.push(full);
  }
  return files;
}

const files = walk(root).sort();
const manifestRows = [];
const oldHits = [];
const contentScanExt = /\.(?:md|txt|json|ts|mjs|js|yaml|yml)$/i;
for (const full of files) {
  const rel = relative(root, full).replace(/\\/g, '/');
  const bytes = readFileSync(full);
  const sha = createHash('sha256').update(bytes).digest('hex');
  manifestRows.push({ path: rel, bytes: bytes.length, sha256: sha });
  for (const pattern of OLD_PATH_PATTERNS) {
    if (pattern.test(rel)) oldHits.push({ path: rel, reason: 'old-path-pattern' });
  }
  if (contentScanExt.test(rel) && bytes.length <= 2 * 1024 * 1024) {
    const text = bytes.toString('utf8');
    if (/W-198|W-200|W-201|W201-|holdout-freeze|W196-holdout/.test(text)) {
      oldHits.push({ path: rel, reason: 'old-material-token' });
    }
  }
}
const aggregateText = manifestRows.map((row) => `${row.path} ${row.sha256}`).join('\n') + '\n';
const aggregateSha256 = createHash('sha256').update(aggregateText, 'utf8').digest('hex');
const result = {
  schema: 'w221-isolation-manifest-v1',
  root: root.replace(/\\/g, '/'),
  generatedAt: new Date().toISOString(),
  fileCount: manifestRows.length,
  aggregateSha256,
  aggregateAlgorithm: 'sha256( sorted rows "path sha256" joined by LF + trailing LF )',
  zeroOldMaterial: oldHits.length === 0,
  oldHits,
  files: manifestRows,
};
const text = `${JSON.stringify(result, null, 2)}\n`;
const out = get('--out');
if (out) writeFileSync(out, text, 'utf8');
console.log(JSON.stringify({ fileCount: result.fileCount, aggregateSha256, zeroOldMaterial: result.zeroOldMaterial, oldHits: result.oldHits }, null, 2));
process.exitCode = result.zeroOldMaterial ? 0 : 1;