#!/usr/bin/env node
/**
 * 从 W-221 多 seed 基线 JSON 独立推导阈值与 δ。
 * 用法：node scripts/w221/derive-thresholds.mjs --input <baseline.json> [--out <json>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deriveThresholds, summarizeRuns } from './metric-rules.mjs';

const argv = process.argv.slice(2);
const get = (flag) => { const i = argv.indexOf(flag); return i === -1 ? null : argv[i + 1]; };
const input = get('--input');
if (!input) {
  console.error(JSON.stringify({ ok: false, code: 'INVALID_ARGS', message: '需要 --input <baseline.json>' }));
  process.exit(2);
}
const raw = JSON.parse(readFileSync(input, 'utf8'));
const summary = summarizeRuns(raw.rows);
const derived = deriveThresholds(summary);
const text = `${JSON.stringify(derived, null, 2)}\n`;
const out = get('--out');
if (out) writeFileSync(out, text, 'utf8');
console.log(text);