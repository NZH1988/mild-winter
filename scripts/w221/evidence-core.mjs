/**
 * W-221 · S9R-1 证据/反馈夹具核心（纯 Node，无依赖）
 *
 * 规则：
 *  - 正式评估态一态一路径，写入前 reserve，写入用 exclusive-create（wx），不可覆盖；
 *  - 账本 append-only + 哈希链，verifyLedger 可独立复算；
 *  - 正式评估态硬上限 6（S0 也占 1 态），第 7 态在分配前拒绝；
 *  - 每轮报告 / 游戏侧 diff / 失败尝试（failures.json）三件齐全才算完整；
 *  - FEEDBACK-Rn 与 REPLY 分轨，小甜中性校验留痕；
 *  - 日志统一命名 R<n>-<phase>-a<attempt>-<traceId>.log，带 trace-ID；
 *  - 作者可读写边界、禁引擎转译源码包，路径检查 fail-closed。
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';

export const MAX_FORMAL_STATES = 6;

export const ERR = Object.freeze({
  STATE_LIMIT_EXCEEDED: 'STATE_LIMIT_EXCEEDED',
  STATE_ALREADY_RESERVED: 'STATE_ALREADY_RESERVED',
  STATE_NOT_RESERVED: 'STATE_NOT_RESERVED',
  PATH_COLLISION: 'PATH_COLLISION',
  OVERWRITE_FORBIDDEN: 'OVERWRITE_FORBIDDEN',
  AUTHOR_PATH_FORBIDDEN: 'AUTHOR_PATH_FORBIDDEN',
  TRANSPILE_NOT_ALLOWED: 'TRANSPILE_NOT_ALLOWED',
  INVALID_ROUND: 'INVALID_ROUND',
  INVALID_INPUT: 'INVALID_INPUT',
  NEUTRAL_CHECK_EXISTS: 'NEUTRAL_CHECK_EXISTS',
  INVALID_STATE_ID: 'INVALID_STATE_ID',
});

export class W221Error extends Error {
  constructor(code, message) {
    super(`[${code}] ${message}`);
    this.name = 'W221Error';
    this.code = code;
  }
}

function fail(code, message) {
  throw new W221Error(code, message);
}

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** 稳定 JSON：对象键递归排序，数组保持顺序。 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function ledgerPath(root) {
  return join(root, 'ledger.jsonl');
}

function readLedgerLines(root) {
  const file = ledgerPath(root);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  if (text.length === 0) return [];
  return text.split(/\r?\n/).filter((line) => line.length > 0).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      fail(ERR.OVERWRITE_FORBIDDEN, `ledger.jsonl 第 ${index + 1} 行不是合法 JSON（账本可能被改写）`);
    }
  });
}

export function verifyLedger(root) {
  const lines = readLedgerLines(root);
  const issues = [];
  let prev = '0'.repeat(64);
  lines.forEach((entry, index) => {
    const expectedSeq = index + 1;
    if (entry.seq !== expectedSeq) issues.push(`seq 应为 ${expectedSeq}，实际 ${String(entry.seq)}`);
    if (entry.prev !== prev) issues.push(`第 ${expectedSeq} 条 prev 不匹配上一条 chainHash`);
    const { chainHash, ...body } = entry;
    const expectedHash = sha256Text(`${prev}\n${canonicalJson({ ...body, prev })}`);
    if (chainHash !== expectedHash) issues.push(`第 ${expectedSeq} 条 chainHash 复算不一致`);
    prev = typeof chainHash === 'string' ? chainHash : prev;
  });
  return {
    ok: issues.length === 0,
    count: lines.length,
    head: prev,
    issues,
  };
}

export function readLedger(root) {
  return readLedgerLines(root);
}

export function appendRecord(root, fields, options = {}) {
  mkdirSync(root, { recursive: true });
  const existing = verifyLedger(root);
  if (!existing.ok) fail(ERR.OVERWRITE_FORBIDDEN, `账本哈希链已坏，禁止继续追加：${existing.issues.join('; ')}`);
  const lines = readLedgerLines(root);
  const prev = existing.head;
  const body = {
    seq: lines.length + 1,
    type: fields.type,
    at: fields.at ?? new Date().toISOString(),
    ...fields,
  };
  // type/at 已在 body 中，避免重复展开顺序不确定（canonicalJson 会排序，无影响）
  const chainHash = sha256Text(`${prev}\n${canonicalJson({ ...body, prev })}`);
  const entry = { ...body, prev, chainHash };
  writeFileSync(ledgerPath(root), `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });
  return entry;
}

function exclusiveWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, text, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error && error.code === 'EEXIST') fail(ERR.OVERWRITE_FORBIDDEN, `路径已存在，拒绝覆盖：${path}`);
    throw error;
  }
}

function exclusiveWriteBytes(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, bytes, { flag: 'wx' });
  } catch (error) {
    if (error && error.code === 'EEXIST') fail(ERR.OVERWRITE_FORBIDDEN, `路径已存在，拒绝覆盖：${path}`);
    throw error;
  }
}

export function listStateRecords(root) {
  return readLedgerLines(root).filter((entry) => entry.type === 'state_reserved');
}

export function countFormalStates(root) {
  return new Set(listStateRecords(root).map((entry) => entry.stateId)).size;
}

export function reserveState(root, options) {
  const { stateId, round, kind = 'round-after', at } = options ?? {};
  if (typeof stateId !== 'string' || !/^S\d+$/.test(stateId)) {
    fail(ERR.INVALID_STATE_ID, `stateId 必须形如 S0…S5，收到 ${String(stateId)}`);
  }
  const records = listStateRecords(root);
  if (records.some((record) => record.stateId === stateId)) {
    fail(ERR.STATE_ALREADY_RESERVED, `${stateId} 已分配，不可复用`);
  }
  if (records.length >= MAX_FORMAL_STATES) {
    fail(ERR.STATE_LIMIT_EXCEEDED, `正式评估态上限 ${MAX_FORMAL_STATES} 已用尽，${stateId} 为第 ${records.length + 1} 态，硬拒跑`);
  }
  const stateDir = join(root, 'states', stateId);
  if (existsSync(stateDir)) fail(ERR.PATH_COLLISION, `状态目录已存在但账本无分配记录：${stateDir}`);
  mkdirSync(stateDir, { recursive: true });
  const allocation = {
    schema: 'w221-state-allocation-v1',
    stateId,
    round: round ?? null,
    kind,
    path: `states/${stateId}`,
    at: at ?? new Date().toISOString(),
  };
  const allocationText = `${JSON.stringify(allocation, null, 2)}\n`;
  exclusiveWrite(join(stateDir, 'allocation.json'), allocationText);
  const entry = appendRecord(root, {
    type: 'state_reserved',
    stateId,
    round: round ?? null,
    kind,
    path: allocation.path,
    allocationSha256: sha256Text(allocationText),
    at: at ?? new Date().toISOString(),
  });
  return { allocation, ledger: entry };
}

export function sealState(root, options) {
  const { stateId, payload, at } = options ?? {};
  const records = listStateRecords(root);
  const allocation = records.find((record) => record.stateId === stateId);
  if (!allocation) fail(ERR.STATE_NOT_RESERVED, `${String(stateId)} 尚未 reserve，禁止写入`);
  const stateDir = join(root, 'states', stateId);
  const resultPath = join(stateDir, 'result.json');
  if (existsSync(resultPath)) fail(ERR.OVERWRITE_FORBIDDEN, `${stateId} 结果已封存，禁止覆盖`);
  const result = {
    schema: 'w221-state-result-v1',
    stateId,
    round: allocation.round ?? null,
    kind: allocation.kind,
    payload,
    at: at ?? new Date().toISOString(),
  };
  const text = `${JSON.stringify(result, null, 2)}\n`;
  exclusiveWrite(resultPath, text);
  const entry = appendRecord(root, {
    type: 'state_sealed',
    stateId,
    path: `states/${stateId}/result.json`,
    resultSha256: sha256Text(text),
    at: at ?? new Date().toISOString(),
  });
  return { result, ledger: entry };
}

export function writeStateOutput(root, options) {
  const { stateId, name, content } = options ?? {};
  if (!/^(stdout|stderr)\.log$/.test(name)) fail(ERR.INVALID_INPUT, '只允许写 stdout.log / stderr.log');
  const records = listStateRecords(root);
  if (!records.some((record) => record.stateId === stateId)) fail(ERR.STATE_NOT_RESERVED, `${stateId} 未分配`);
  const path = join(root, 'states', stateId, name);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  exclusiveWriteBytes(path, bytes);
  return { path, sha256: sha256Text(bytes.toString('utf8')), bytes: bytes.length };
}

export function verifySealedStates(root) {
  const lines = readLedgerLines(root);
  const reserved = lines.filter((entry) => entry.type === 'state_reserved');
  const sealed = lines.filter((entry) => entry.type === 'state_sealed');
  const issues = [];
  const reservedIds = new Map();
  for (const entry of reserved) {
    if (reservedIds.has(entry.stateId)) issues.push(`重复分配状态 ${entry.stateId}`);
    reservedIds.set(entry.stateId, entry);
    const allocPath = join(root, entry.path, 'allocation.json');
    if (!existsSync(allocPath)) {
      issues.push(`状态 ${entry.stateId} 缺 allocation.json`);
    } else if (sha256File(allocPath) !== entry.allocationSha256) {
      issues.push(`状态 ${entry.stateId} allocation.json 哈希不符（可能被改写）`);
    }
  }
  for (const [stateId, entry] of reservedIds) {
    const resultPath = join(root, entry.path, 'result.json');
    const sealRecords = sealed.filter((item) => item.stateId === stateId);
    if (sealRecords.length > 1) issues.push(`状态 ${stateId} 出现多条封存记录（疑似覆盖/重复写）`);
    if (sealRecords.length === 1) {
      if (!existsSync(resultPath)) issues.push(`状态 ${stateId} 缺 result.json`);
      else if (sha256File(resultPath) !== sealRecords[0].resultSha256) issues.push(`状态 ${stateId} result.json 哈希不符（可能被改写）`);
    }
  }
  // 账本中引用的所有路径不得重复出现
  const paths = new Map();
  for (const entry of lines) {
    if (typeof entry.path !== 'string') continue;
    if (paths.has(entry.path) && entry.type !== 'round_submitted' && entry.type !== 'state_sealed') {
      issues.push(`账本路径重复引用（疑似覆盖）：${entry.path}`);
    }
    paths.set(entry.path, entry.type);
  }
  return { ok: issues.length === 0, issues };
}

export function writeRoundArtifacts(root, options) {
  const { round, report, diff, failures, beforeState, afterState, at } = options ?? {};
  if (!Number.isInteger(round) || round < 1) fail(ERR.INVALID_ROUND, 'round 必须为正整数');
  const dir = join(root, 'rounds', `R${round}`);
  mkdirSync(dir, { recursive: true });
  if (typeof report !== 'string' || report.trim().length === 0) fail(ERR.INVALID_INPUT, 'REPORT 不能为空');
  if (typeof diff !== 'string' || diff.trim().length === 0) fail(ERR.INVALID_INPUT, 'game.diff 不能为空');
  if (!Array.isArray(failures)) fail(ERR.INVALID_INPUT, 'failures 必须为数组（可为空数组，但必须显式提交）');
  exclusiveWrite(join(dir, 'REPORT.md'), report.endsWith('\n') ? report : `${report}\n`);
  exclusiveWrite(join(dir, 'game.diff'), diff.endsWith('\n') ? diff : `${diff}\n`);
  exclusiveWrite(join(dir, 'failures.json'), `${JSON.stringify(failures, null, 2)}\n`);
  const entry = appendRecord(root, {
    type: 'round_submitted',
    round,
    beforeState: beforeState ?? null,
    afterState: afterState ?? null,
    reportSha256: sha256File(join(dir, 'REPORT.md')),
    diffSha256: sha256File(join(dir, 'game.diff')),
    failuresSha256: sha256File(join(dir, 'failures.json')),
    at: at ?? new Date().toISOString(),
  });
  return { dir, ledger: entry };
}

const GAME_DIFF_PATH = /^(?:diff --git a\/([^\s]+) b\/|(?:---|\+\+\+) (?:a\/|b\/)?)(games\/frost-warden\/src\/[^\s]+)/;

export function validateRoundComplete(root, round) {
  const dir = join(root, 'rounds', `R${round}`);
  const issues = [];
  const report = join(dir, 'REPORT.md');
  const diff = join(dir, 'game.diff');
  const failures = join(dir, 'failures.json');
  if (!existsSync(report)) issues.push(`R${round} 缺 REPORT.md`);
  else if (readFileSync(report, 'utf8').trim().length === 0) issues.push(`R${round} REPORT.md 为空`);
  if (!existsSync(diff)) {
    issues.push(`R${round} 缺 game.diff`);
  } else {
    const diffText = readFileSync(diff, 'utf8');
    if (diffText.trim().length === 0) issues.push(`R${round} game.diff 为空`);
    const changed = new Set();
    for (const line of diffText.split(/\r?\n/)) {
      const match = line.match(GAME_DIFF_PATH);
      if (match) changed.add(match[1] ?? match[2]);
      const header = line.match(/^(?:\+\+\+|---) (?:a\/|b\/)?(\S+)/);
      if (header && !header[1].startsWith('games/frost-warden/src/')) {
        issues.push(`R${round} game.diff 含游戏侧 src 之外的路径：${line.trim()}`);
      }
    }
    if (changed.size === 0 && !issues.some((item) => item.includes('game.diff 含'))) {
      issues.push(`R${round} game.diff 无非空游戏侧路径`);
    }
  }
  if (!existsSync(failures)) issues.push(`R${round} 缺 failures.json`);
  else {
    try {
      const parsed = JSON.parse(readFileSync(failures, 'utf8'));
      if (!Array.isArray(parsed)) issues.push(`R${round} failures.json 必须为数组`);
    } catch {
      issues.push(`R${round} failures.json 不是合法 JSON`);
    }
  }
  return { ok: issues.length === 0, round, issues };
}

export function listRoundDirs(root) {
  const base = join(root, 'rounds');
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^R\d+$/.test(entry.name))
    .map((entry) => Number(entry.name.slice(1)))
    .sort((a, b) => a - b);
}

export function validateLineage(root) {
  const records = readLedgerLines(root).filter((entry) => entry.type === 'round_submitted');
  const issues = [];
  const byRound = new Map();
  for (const entry of records) {
    if (byRound.has(entry.round)) issues.push(`账本出现重复 round_submitted R${entry.round}`);
    byRound.set(entry.round, entry);
    const reservedStates = new Set(listStateRecords(root).map((item) => item.stateId));
    if (entry.beforeState !== null && !reservedStates.has(entry.beforeState)) issues.push(`R${entry.round} beforeState ${entry.beforeState} 未分配`);
    if (entry.afterState !== null && !reservedStates.has(entry.afterState)) issues.push(`R${entry.round} afterState ${entry.afterState} 未分配`);
    if (entry.beforeState === entry.afterState && entry.beforeState !== null) issues.push(`R${entry.round} beforeState 与 afterState 不得相同（一态只计一次）`);
  }
  const rounds = [...byRound.keys()].sort((a, b) => a - b);
  for (let i = 0; i + 1 < rounds.length; i += 1) {
    const current = byRound.get(rounds[i]);
    const next = byRound.get(rounds[i + 1]);
    if (current.afterState !== next.beforeState) {
      issues.push(`相邻轮共享口径破坏：R${rounds[i]} after=${current.afterState} ≠ R${rounds[i + 1]} before=${next.beforeState}`);
    }
  }
  return { ok: issues.length === 0, issues, rounds };
}

export function writeFeedback(root, options) {
  const { round, text, at } = options ?? {};
  if (!Number.isInteger(round) || round < 1) fail(ERR.INVALID_ROUND, 'round 必须为正整数');
  if (typeof text !== 'string' || text.trim().length === 0) fail(ERR.INVALID_INPUT, 'FEEDBACK 不能为空');
  const rel = `feedback/FEEDBACK-R${round}.md`;
  const path = join(root, rel);
  exclusiveWrite(path, text.endsWith('\n') ? text : `${text}\n`);
  const entry = appendRecord(root, {
    type: 'feedback_created',
    round,
    path: rel,
    feedbackSha256: sha256File(path),
    at: at ?? new Date().toISOString(),
  });
  return { path, ledger: entry };
}

export function writeReply(root, options) {
  const { round, text, at } = options ?? {};
  if (!Number.isInteger(round) || round < 1) fail(ERR.INVALID_ROUND, 'round 必须为正整数');
  if (typeof text !== 'string' || text.trim().length === 0) fail(ERR.INVALID_INPUT, 'REPLY 不能为空');
  const rel = `replies/REPLY-R${round}.md`;
  const path = join(root, rel);
  exclusiveWrite(path, text.endsWith('\n') ? text : `${text}\n`);
  const entry = appendRecord(root, {
    type: 'reply_created',
    round,
    path: rel,
    replySha256: sha256File(path),
    at: at ?? new Date().toISOString(),
  });
  return { path, ledger: entry };
}

export function recordNeutralCheck(root, options) {
  const { round, checker = '小甜', result, notes = '', at } = options ?? {};
  if (!Number.isInteger(round) || round < 1) fail(ERR.INVALID_ROUND, 'round 必须为正整数');
  if (!['pass', 'fail'].includes(result)) fail(ERR.INVALID_INPUT, '中性校验 result 只能为 pass/fail');
  const feedbackPath = join(root, 'feedback', `FEEDBACK-R${round}.md`);
  if (!existsSync(feedbackPath)) fail(ERR.INVALID_INPUT, `R${round} 尚无 FEEDBACK，不能记中性校验`);
  const records = readLedgerLines(root);
  if (records.some((entry) => entry.type === 'feedback_neutral_check' && entry.round === round)) {
    fail(ERR.NEUTRAL_CHECK_EXISTS, `R${round} 中性校验已留痕，不可重复追加`);
  }
  const entry = appendRecord(root, {
    type: 'feedback_neutral_check',
    round,
    checker,
    result,
    notes,
    feedbackSha256: sha256File(feedbackPath),
    at: at ?? new Date().toISOString(),
  });
  return { ledger: entry };
}

export function validateFeedback(root, round) {
  const issues = [];
  const feedbackPath = join(root, 'feedback', `FEEDBACK-R${round}.md`);
  if (!existsSync(feedbackPath)) issues.push(`R${round} 缺 FEEDBACK 文件`);
  const records = readLedgerLines(root).filter((entry) => entry.round === round);
  const check = records.filter((entry) => entry.type === 'feedback_neutral_check');
  if (check.length !== 1) issues.push(`R${round} 中性校验记录数 ${check.length} ≠ 1`);
  else if (check[0].result !== 'pass') issues.push(`R${round} 中性校验未通过`);
  if (existsSync(feedbackPath) && check.length === 1 && sha256File(feedbackPath) !== check[0].feedbackSha256) {
    issues.push(`R${round} FEEDBACK 文件在留痕后被改写`);
  }
  if (existsSync(join(root, 'replies', `REPLY-R${round}.md`))) {
    // 分轨：reply 在 separate namespace，合法；不得同名覆盖 feedback（路径已分离）
  }
  return { ok: issues.length === 0, round, issues };
}

export function logFileName({ round, phase, attempt, traceId }) {
  if (!Number.isInteger(round) || round < 0) fail(ERR.INVALID_ROUND, 'round 必须为非负整数');
  if (!['before', 'after', 'retest', 'probe', 'verify'].includes(phase)) fail(ERR.INVALID_INPUT, `非法 phase：${String(phase)}`);
  if (!Number.isInteger(attempt) || attempt < 1) fail(ERR.INVALID_INPUT, 'attempt 必须为正整数');
  if (typeof traceId !== 'string' || !/^[A-Za-z0-9._-]{4,64}$/.test(traceId)) fail(ERR.INVALID_INPUT, 'traceId 必须为 4–64 位 [A-Za-z0-9._-]');
  return `R${round}-${phase}-a${attempt}-${traceId}.log`;
}

export function writeLog(root, options) {
  const { round, phase, attempt, traceId, text } = options ?? {};
  if (typeof text !== 'string') fail(ERR.INVALID_INPUT, '日志内容必须为字符串');
  const name = logFileName({ round, phase, attempt, traceId });
  const rel = `logs/${name}`;
  const path = join(root, rel);
  exclusiveWrite(path, text);
  const entry = appendRecord(root, {
    type: 'log_written',
    round,
    phase,
    attempt,
    traceId,
    path: rel,
    logSha256: sha256File(path),
  });
  return { path, rel, ledger: entry };
}

/** 作者可读写边界（目录级）与禁引擎转译源码包。 */
export function checkAuthorPath(relPath, mode = 'read') {
  const normalized = relPath.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
    fail(ERR.AUTHOR_PATH_FORBIDDEN, `越界路径：${relPath}`);
  }
  const clean = normalize(normalized).split(sep).join('/');
  if (/(^|\/)(node_modules|dist|build)(\/|$)/.test(clean)) fail(ERR.AUTHOR_PATH_FORBIDDEN, `禁止访问构建/依赖目录：${clean}`);
  if (/\.(?:bundle\.)?(?:m?js|cjs)$/.test(clean) && /(bundle|esbuild|transpil|\.bundle)/i.test(clean)) {
    fail(ERR.TRANSPILE_NOT_ALLOWED, `禁止生成/检索引擎转译源码包：${clean}`);
  }
  const writable = [
    'games/frost-warden/src/',
    'author/reports/',
    'author/scratch/',
    'author/logs/',
  ];
  const readable = [
    ...writable,
    'feedback/',
    'replies/',
    'rounds/',
    'states/',
  ];
  if (mode === 'write') {
    if (!writable.some((prefix) => clean.startsWith(prefix))) fail(ERR.AUTHOR_PATH_FORBIDDEN, `非作者可写区：${clean}`);
  } else if (!readable.some((prefix) => clean.startsWith(prefix))) {
    // 只读公开白名单以启动说明为准；工具层只放行工作区内业务面
    fail(ERR.AUTHOR_PATH_FORBIDDEN, `非作者可读区：${clean}`);
  }
  return { ok: true, path: clean, mode };
}

export function precheck(root) {
  const ledger = verifyLedger(root);
  const sealed = verifySealedStates(root);
  const overwriteOk = ledger.ok && sealed.ok;
  const overwriteIssues = [...ledger.issues, ...sealed.issues];

  const stateRecords = listStateRecords(root);
  const stateIds = [...new Set(stateRecords.map((entry) => entry.stateId))];
  const expectedIds = stateIds.map((_, index) => `S${index}`);
  const contiguous = stateIds.length === expectedIds.length && stateIds.every((id, index) => id === expectedIds[index]);
  const evalStateOk = stateIds.length <= MAX_FORMAL_STATES && contiguous;
  const evalStateIssues = [];
  if (stateIds.length > MAX_FORMAL_STATES) evalStateIssues.push(`评估态数 ${stateIds.length} > ${MAX_FORMAL_STATES}`);
  if (!contiguous) evalStateIssues.push(`状态编号不连续或乱序：${stateIds.join(',')}`);

  const rounds = listRoundDirs(root);
  const roundIssues = [];
  for (const round of rounds) {
    const result = validateRoundComplete(root, round);
    for (const issue of result.issues) roundIssues.push(issue);
  }
  const ledgerRounds = [...new Set(readLedgerLines(root).filter((entry) => entry.type === 'round_submitted').map((entry) => entry.round))].sort((a, b) => a - b);
  for (const round of ledgerRounds) {
    if (!rounds.includes(round)) roundIssues.push(`账本有 R${round} 提交记录但缺 rounds/R${round} 目录`);
  }
  const lineage = validateLineage(root);
  roundIssues.push(...lineage.issues);
  const roundOk = roundIssues.length === 0;

  return {
    schema: 'w221-precheck-v1',
    ok: overwriteOk && evalStateOk && roundOk,
    items: {
      overwriteCheck: { ok: overwriteOk, issues: overwriteIssues, ledger, sealed },
      evalStateCount: { ok: evalStateOk, count: stateIds.length, max: MAX_FORMAL_STATES, states: stateIds, issues: evalStateIssues },
      roundCompleteness: { ok: roundOk, rounds, issues: roundIssues, lineage },
    },
  };
}