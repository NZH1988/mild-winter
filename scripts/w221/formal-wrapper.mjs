#!/usr/bin/env node
/**
 * W-221 正式评估态 wrapper（可执行工具）
 *
 * 用法：
 *   node scripts/w221/formal-wrapper.mjs --root <证据根> --state S0 --kind baseline --round 0 [--at ISO] -- <命令> [参数...]
 *
 * 行为：
 *   1. 分配正式评估态（唯一 ID/路径；上限 6 态，第 7 态在起跑命令前硬拒，退出码 8）；
 *   2. 运行命令，捕获 stdout/stderr/退出码，写入只读封存路径（wx 独占，不可覆盖）；
 *   3. 封存 result.json 并追加账本哈希链；
 *   4. 不自动重试、不覆盖、不复用已分配 stateId。
 */
import { spawnSync } from 'node:child_process';
import { ERR, W221Error, sealState, writeStateOutput, reserveState } from './evidence-core.mjs';

function parseArgs(argv) {
  const options = {};
  let commandIndex = argv.indexOf('--');
  const head = commandIndex === -1 ? argv : argv.slice(0, commandIndex);
  const tail = commandIndex === -1 ? [] : argv.slice(commandIndex + 1);
  for (let i = 0; i < head.length; i += 1) {
    const key = head[i];
    if (key === '--root') options.root = head[++i];
    else if (key === '--state') options.state = head[++i];
    else if (key === '--kind') options.kind = head[++i];
    else if (key === '--round') options.round = Number(head[++i]);
    else if (key === '--at') options.at = head[++i];
    else throw new W221Error(ERR.INVALID_INPUT, `未知参数 ${key}`);
  }
  if (tail.length > 0) options.command = tail;
  return options;
}

function exitJson(code, payload) {
  console.error(JSON.stringify(payload));
  process.exit(code);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    exitJson(2, { ok: false, code: error.code ?? 'INVALID_ARGS', message: error.message });
  }
  if (!options.root || !options.state || !options.command || options.command.length === 0) {
    exitJson(2, { ok: false, code: 'INVALID_ARGS', message: '需要 --root --state -- <命令>' });
  }
  try {
    const reserved = reserveState(options.root, {
      stateId: options.state,
      round: options.round ?? null,
      kind: options.kind ?? 'round-after',
      at: options.at,
    });
    const [executable, ...args] = options.command;
    const child = spawnSync(executable, args, {
      encoding: 'utf8',
      timeout: 600000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env },
      shell: false,
    });
    const stdout = child.stdout ?? '';
    const stderr = child.stderr ?? '';
    const exitCode = child.status ?? 1;
    const stdoutInfo = writeStateOutput(options.root, { stateId: options.state, name: 'stdout.log', content: stdout });
    const stderrInfo = writeStateOutput(options.root, { stateId: options.state, name: 'stderr.log', content: stderr });
    sealState(options.root, {
      stateId: options.state,
      at: options.at,
      payload: {
        command: options.command,
        exitCode,
        signal: child.signal ?? null,
        timedOut: Boolean(child.error && child.error.code === 'ETIMEDOUT'),
        stdoutSha256: stdoutInfo.sha256,
        stderrSha256: stderrInfo.sha256,
        stdoutBytes: stdoutInfo.bytes,
        stderrBytes: stderrInfo.bytes,
      },
    });
    console.log(JSON.stringify({
      ok: exitCode === 0,
      stateId: options.state,
      exitCode,
      path: reserved.allocation.path,
      stdoutBytes: stdoutInfo.bytes,
      stderrBytes: stderrInfo.bytes,
    }));
    process.exit(exitCode === 0 ? 0 : exitCode);
  } catch (error) {
    const code = error instanceof W221Error ? error.code : 'WRAPPER_ERROR';
    const exit = code === ERR.STATE_LIMIT_EXCEEDED ? 8 : 9;
    exitJson(exit, { ok: false, code, message: error.message });
  }
}

main();