#!/usr/bin/env node
/**
 * Mild Winter · pre-push hook 安装器（跨平台，一次）
 *
 * 用法：node scripts/install-hooks.mjs
 *
 * hook 装到 .git/hooks/pre-push（不进版本库），仅在有远端执行 git push 时触发（本仓无远端，日常不触发）。
 * 日常验证按 AGENTS.md §四.3 执行：工单跑 tsc + 定向测试，阶段收束跑一次全量 verify。
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

let gitDir = join(ROOT, '.git');
if (existsSync(gitDir) && !statSync(gitDir).isDirectory()) {
  // .git 是文件（worktree / submodule）：解析 gitdir: 指向
  const content = readFileSync(gitDir, 'utf8').trim();
  const match = content.match(/^gitdir:\s*(.+)$/m);
  if (match) gitDir = match[1].trim();
}
if (!existsSync(gitDir)) {
  console.error('✗ 找不到 .git —— 必须在 Mild Winter 仓库根运行本脚本');
  process.exit(1);
}

const hooksDir = join(gitDir, 'hooks');
mkdirSync(hooksDir, { recursive: true });
const hookPath = join(hooksDir, 'pre-push');

const script = [
  '#!/bin/sh',
  '# Mild Winter pre-push hook —— 推送前强制 verify（门禁 1–3）',
  '# 由 scripts/install-hooks.mjs 生成，不进版本库；仅在存在远端 push 时触发',
  'repo_root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 1',
  'exec node "$repo_root/scripts/verify.mjs"',
  '',
].join('\n');

writeFileSync(hookPath, script, 'utf8');
console.log(`✓ pre-push hook 已安装：${hookPath}`);
console.log('  仅当配置了远端并执行 git push 时触发；本仓无远端不触发，日常按章程跑 tsc + 定向测试。');
