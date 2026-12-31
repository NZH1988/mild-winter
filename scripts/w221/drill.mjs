#!/usr/bin/env node
/**
 * W-221 造红演练（fail-closed）：
 *   正常流程通过 → 故意越限（第 7 态）/覆盖（重复封存 + 篡改后验链）/缺 diff → 被拒绝/检出 → 还原 → 再通过。
 *
 * 用法：node scripts/w221/drill.mjs [--out <json>]
 * 退出码：0 全部演练符合预期；1 有演练未按预期拒绝/检出。
 */
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ERR,
  MAX_FORMAL_STATES,
  W221Error,
  precheck,
  recordNeutralCheck,
  reserveState,
  sealState,
  validateFeedback,
  writeFeedback,
  writeLog,
  writeReply,
  writeRoundArtifacts,
} from './evidence-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMP_BASE = process.env.W221_TMP_BASE || tmpdir();
mkdirSync(TEMP_BASE, { recursive: true });
const drillRoot = mkdtempSync(join(TEMP_BASE, 'w221-drill-'));
const AT = '2026-12-23T00:00:00.000Z';
const results = {};

function expectError(fn, expectedCode) {
  try {
    fn();
    return { ok: false, code: 'NO_ERROR', message: '预期拒绝但成功了' };
  } catch (error) {
    if (error instanceof W221Error && error.code === expectedCode) return { ok: true, code: error.code };
    return { ok: false, code: error?.code ?? 'WRONG_ERROR', message: error?.message ?? String(error) };
  }
}

function statePayload(stateId, framesMedian, hpMedian, hpUnder100, total = 64) {
  return {
    stateId,
    summary: { total, winRate: 1, framesMedian, hpMedian, hpUnder100, hpUnder100Ratio: hpUnder100 / total },
  };
}

try {
  // 1 正常流程：S0→S1→S2→S3（3 轮、4 态），每轮报告/diff/failures 齐全
  reserveState(drillRoot, { stateId: 'S0', round: 0, kind: 'baseline', at: AT });
  sealState(drillRoot, { stateId: 'S0', payload: statePayload('S0', 223, 85, 56), at: AT });
  const roundMatrix = [
    { round: 1, before: 'S0', after: 'S1', frames: 210, hp: 85, under: 56 },
    { round: 2, before: 'S1', after: 'S2', frames: 200, hp: 86, under: 52 },
    { round: 3, before: 'S2', after: 'S3', frames: 196, hp: 92, under: 32 },
  ];
  for (const item of roundMatrix) {
    reserveState(drillRoot, { stateId: item.after, round: item.round, kind: 'round-after', at: AT });
    sealState(drillRoot, { stateId: item.after, payload: statePayload(item.after, item.frames, item.hp, item.under), at: AT });
    writeRoundArtifacts(drillRoot, {
      round: item.round,
      beforeState: item.before,
      afterState: item.after,
      report: `# R${item.round}\n\n## 看见什么\n观测。\n\n## 假设\n假设。\n\n## 改了什么\n改动。\n\n## 复测\n复测。\n\n## 下一步\n下一步。\n`,
      diff: `diff --git a/games/frost-warden/src/arena.ts b/games/frost-warden/src/arena.ts\n--- a/games/frost-warden/src/arena.ts\n+++ b/games/frost-warden/src/arena.ts\n@@ -1 +1 @@\n-a\n+b\n`,
      failures: [{ attempt: 1, outcome: 'rejected', note: 'drill sample' }],
      at: AT,
    });
    writeFeedback(drillRoot, { round: item.round, text: `FEEDBACK-R${item.round}：仅观测，不含改法暗示。`, at: AT });
    writeReply(drillRoot, { round: item.round, text: `REPLY-R${item.round}：作者收到反馈。`, at: AT });
    recordNeutralCheck(drillRoot, { round: item.round, checker: '小甜', result: 'pass', notes: 'drill neutral', at: AT });
    writeLog(drillRoot, { round: item.round, phase: 'after', attempt: 1, traceId: `drill-R${item.round}`, text: `trace drill R${item.round}\n` });
  }
  const normalPrecheck = precheck(drillRoot);
  results.normalPrecheckOk = normalPrecheck.ok;
  results.normalFeedbackOk = validateFeedback(drillRoot, 1).ok;

  // 2 越限：补足 S4/S5 到 6 态；第 7 态 S6 必须被 wrapper 在起跑前拒跑（退出码 8），且不建目录
  reserveState(drillRoot, { stateId: 'S4', round: 4, kind: 'retest', at: AT });
  sealState(drillRoot, { stateId: 'S4', payload: statePayload('S4', 196, 92, 32), at: AT });
  reserveState(drillRoot, { stateId: 'S5', round: 4, kind: 'retest', at: AT });
  sealState(drillRoot, { stateId: 'S5', payload: statePayload('S5', 196, 92, 32), at: AT });
  const wrapper = join(ROOT, 'scripts', 'w221', 'formal-wrapper.mjs');
  const seventh = spawnSync(process.execPath, [
    wrapper, '--root', drillRoot, '--state', 'S6', '--kind', 'retest', '--round', '5',
    '--', process.execPath, '-e', 'console.log("SHOULD_NOT_RUN")',
  ], { encoding: 'utf8', timeout: 30000 });
  let seventhCode = null;
  try { seventhCode = JSON.parse(seventh.stderr.trim()).code; } catch { seventhCode = null; }
  results.stateLimit = {
    ok: seventh.status === 8 && seventhCode === ERR.STATE_LIMIT_EXCEEDED && !existsSync(join(drillRoot, 'states', 'S6')),
    exitCode: seventh.status,
    code: seventhCode,
    maxStates: MAX_FORMAL_STATES,
  };
  results.precheckAtSix = precheck(drillRoot).ok;

  // 3 覆盖：重复封存同一态必须被拒；直接篡改落盘 result.json 必须被 precheck 检出；还原后恢复通过
  const overwriteSeal = expectError(() => sealState(drillRoot, { stateId: 'S0', payload: statePayload('S0', 1, 1, 1), at: AT }), ERR.OVERWRITE_FORBIDDEN);
  const duplicateFeedback = expectError(() => writeFeedback(drillRoot, { round: 1, text: '覆盖尝试', at: AT }), ERR.OVERWRITE_FORBIDDEN);
  const resultPath = join(drillRoot, 'states', 'S0', 'result.json');
  const original = readFileSync(resultPath, 'utf8');
  writeFileSync(resultPath, `${original} `, 'utf8');
  const tampered = precheck(drillRoot);
  writeFileSync(resultPath, original, 'utf8');
  const restored = precheck(drillRoot);
  results.overwrite = {
    ok: overwriteSeal.ok && duplicateFeedback.ok && tampered.items.overwriteCheck.ok === false && restored.ok === true,
    sealRejected: overwriteSeal,
    feedbackRejected: duplicateFeedback,
    tamperDetected: tampered.items.overwriteCheck.ok === false,
    restoredPrecheckOk: restored.ok,
  };

  // 4 缺 diff：故意只放 REPORT/failures 不放 game.diff → 初核欠项；删除还原后恢复通过
  const badDir = join(drillRoot, 'rounds', 'R9');
  mkdirSync(badDir, { recursive: true });
  writeFileSync(join(badDir, 'REPORT.md'), '# R9\n', 'utf8');
  writeFileSync(join(badDir, 'failures.json'), '[]\n', 'utf8');
  const missing = precheck(drillRoot);
  const missingHit = missing.ok === false && missing.items.roundCompleteness.issues.some((issue) => issue.includes('R9 缺 game.diff'));
  rmSync(badDir, { recursive: true, force: true });
  const restoredAfterMissing = precheck(drillRoot);
  results.missingDiff = {
    ok: missingHit && restoredAfterMissing.ok === true,
    detected: missingHit,
    issues: missing.items.roundCompleteness.issues,
    restoredPrecheckOk: restoredAfterMissing.ok,
  };

  results.schema = 'w221-drill-v1';
  results.tempBase = TEMP_BASE.replace(/\\/g, '/');
  results.ok = Object.values(results)
    .filter((value) => value && typeof value === 'object' && 'ok' in value && typeof value.ok === 'boolean')
    .every((value) => value.ok);
  // 显式汇总布尔项
  results.ok = results.ok && results.normalPrecheckOk === true && results.normalFeedbackOk === true && results.precheckAtSix === true;
  const argv = process.argv.slice(2);
  const outIndex = argv.indexOf('--out');
  const text = `${JSON.stringify(results, null, 2)}\n`;
  if (outIndex !== -1 && argv[outIndex + 1]) writeFileSync(argv[outIndex + 1], text, 'utf8');
  console.log(text);
  process.exitCode = results.ok ? 0 : 1;
} finally {
  rmSync(drillRoot, { recursive: true, force: true });
}