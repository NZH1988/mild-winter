#!/usr/bin/env node
/**
 * Mild Winter · 素材来源合规校验入口（W-178 · S6-3）
 *
 * 用法（仓库根执行）：
 *   node scripts/validate-assets.mjs <素材文件或目录>...
 *   node scripts/validate-assets.mjs --json <素材文件或目录>...
 *
 * 退出码：
 *   0  全部通过
 *   1  存在合规违规（含文件/边车不存在、sha256 不符、字段缺失、reviewedBy 非真人等）
 *   2  用法错误（未给路径、未知选项）或内部错误
 *
 * 约定：每个素材 `<name>.<ext>` 的同目录边车是 `<name>.<ext>.meta.json`；
 * 仅允许 PNG/WebP；单素材 ≤512KB、总量 ≤20MB，超限须在 notes 注记理由。
 * 依据：docs/素材来源合规.md v0.2、docs/素材技术规范.md v0.2、D-036。
 */

import { validateTargets } from './lib/asset-compliance.mjs';

function printUsage() {
  console.error('用法：node scripts/validate-assets.mjs [--json] <素材文件或目录>...');
  console.error('示例：node scripts/validate-assets.mjs assets/hero.png');
  console.error('      node scripts/validate-assets.mjs --json assets/');
}

function parseArgs(argv) {
  let json = false;
  const targets = [];
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (arg === '--help' || arg === '-h') { printUsage(); process.exit(0); }
    else if (arg.startsWith('--')) { console.error(`✗ 未知选项：${arg}`); printUsage(); process.exit(2); }
    else targets.push(arg);
  }
  if (targets.length === 0) { printUsage(); process.exit(2); }
  return { json, targets };
}

function formatBytes(bytes) {
  return `${bytes} bytes`;
}

function main() {
  const { json, targets } = parseArgs(process.argv.slice(2));
  let report;
  try {
    report = validateTargets(targets);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // W-185 · 件1（W-181 O-4）：symlink-denied 是明确合规失败（非内部错误）——按 EXIT 1 报告，
    // 让 CI/发布前门禁拿到确定的失败语义，而不是把「发现符号链接」混进内部错误 EXIT 2。
    if (message.includes('symlink-denied')) {
      console.error(`✗ 素材来源合规校验失败：${message}`);
      process.exit(1);
    }
    console.error(`✗ 校验内部错误：${message}`);
    process.exit(2);
  }

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  for (const result of report.results) {
    if (result.ok) {
      console.log(`✓ ${result.displayPath}  sha256=${result.sha256}  size=${formatBytes(result.sizeBytes)}`);
    } else {
      console.log(`✗ ${result.displayPath}`);
      for (const violation of result.violations) {
        const field = violation.field ? ` (field=${violation.field})` : '';
        console.log(`  - [${violation.code}] ${violation.message}${field}`);
      }
    }
  }
  const { assets, passed, failed, violations } = report.summary;
  console.log(`汇总：${assets} 个素材，通过 ${passed}，失败 ${failed}，违规 ${violations} 项；总大小 ${formatBytes(report.totalBytes)}；预算 单素材≤${report.limits.maxAssetBytes} bytes / 总量≤${report.limits.maxTotalBytes} bytes`);
  if (report.ok) {
    console.log('✓ 素材来源合规校验通过');
  } else {
    console.log('✗ 素材来源合规校验失败');
  }
  process.exit(report.ok ? 0 : 1);
}

main();
