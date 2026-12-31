/**
 * W-276（阶段十八 Wave B · K-15）· `scripts/mutation-check.mjs` 短测试（dev-only；不进 verify 门禁编排）
 *
 * 覆盖（工单 §二 验收/造红）：
 *   1. 合成 fixture `guard(x){return x < limit ? …}` + 只测正常路径的测试 → `<→<=` 存活被抓（工具必须有牙）；
 *   2. 主树零写：越出仓外临时副本的写入被拒（WRITE_OUTSIDE_TEMP）；fixture 只落临时副本、仓内不留痕；
 *   3. 联接安全：含 junction 的目录**禁止**直接递归强删（REFUSE_RECURSIVE_REMOVE_WITH_LINK），
 *      `removeTempWorkspace` 先拆联接再删目录 → 目标（主树 node_modules 的替身）纹丝不动；
 *   4. 等价声明规则：空口「等价」/探针分歧 → 被拒，变异体仍归非等价存活（拿「等价」盖漏测抓得到）；
 *   5. 超时杀进程树：+↔- 造死循环 → per-mutant timeout 生效、子进程 pid 确实消失；
 *   6. 防退化哨兵：`scripts/verify.mjs` 里不出现 mutation-check（默认不挂门禁）。
 *
 * 全部真跑（spawn 子 vitest）；临时副本在 os.tmpdir() 下 `mw-mutation-*`，跑完零残留。
 */

import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const mod = await import('../mutation-check.mjs');
const {
  LIMITS,
  MutationSafetyError,
  REPO_ROOT,
  applyMutant,
  assertInside,
  assertTempRootShape,
  forceRemoveTree,
  loadEquivalences,
  removeTempWorkspace,
  runMutationCheck,
  scanLinks,
  validateEquivalenceShape,
  writeIntoWorkspace,
} = mod;

const createdBases = [];
function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdBases.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdBases) {
    if (!existsSync(dir)) continue;
    for (const link of scanLinks(dir)) {
      try {
        rmdirSync(link);
      } catch {
        try { unlinkSync(link); } catch { /* 兜底 */ }
      }
    }
    if (existsSync(dir) && scanLinks(dir).length === 0) rmSync(dir, { recursive: true, force: true });
  }
});

const GUARD_TEST_NO_BOUNDARY = [
  "import { describe, expect, it } from 'vitest';",
  "import { guard } from './guard.js';",
  '// 故意只测正常路径：没有 x === limit 的边界断言',
  "describe('fixture', () => {",
  "  it('界内', () => { expect(guard(1, 3)).toBe('in-bounds'); });",
  "  it('越界', () => { expect(guard(5, 3)).toBe('out-of-bounds'); });",
  '});',
  '',
].join('\n');

const GUARD_TS = "export function guard(x: number, limit: number): string {\n  return x < limit ? 'in-bounds' : 'out-of-bounds';\n}\n";

function guardTarget(tier) {
  return {
    id: 'fixture-guard',
    title: 'fixture',
    fixture: true,
    file: 'packages/shared/tests/__w276_fixture__/guard.ts',
    tests: ['packages/shared/tests/__w276_fixture__/guard.test.ts'],
    fixtureFiles: {
      'packages/shared/tests/__w276_fixture__/guard.ts': GUARD_TS,
      'packages/shared/tests/__w276_fixture__/guard.test.ts': GUARD_TEST_NO_BOUNDARY,
    },
    mutants: [
      {
        id: 'fixture-guard-lt-to-le',
        tier,
        kind: 'lt->le',
        note: '边界等号',
        from: "return x < limit ? 'in-bounds' : 'out-of-bounds';",
        to: "return x <= limit ? 'in-bounds' : 'out-of-bounds';",
      },
    ],
  };
}

describe('W-276 · 护栏原语（仓外临时副本边界 / 目录名形状）', () => {
  it('越出临时副本的写入被拒（WRITE_OUTSIDE_TEMP），且不落任何文件', () => {
    const base = scratch('w276-safety-');
    const workspace = join(base, 'mw-mutation-workspace');
    mkdirSync(workspace, { recursive: true });
    expect(() => assertInside(workspace, join(base, 'escape.txt'))).toThrow(MutationSafetyError);
    let caught = null;
    try {
      writeIntoWorkspace(workspace, '../escape.txt', 'should-not-exist');
    } catch (error) {
      caught = error;
    }
    expect(caught).not.toBeNull();
    expect(caught.code).toBe('WRITE_OUTSIDE_TEMP');
    expect(existsSync(join(base, 'escape.txt'))).toBe(false);
  });

  it('临时副本目录名必须以 mw-mutation 开头、且不得落在仓内', () => {
    expect(() => assertTempRootShape(join(tmpdir(), 'some-other-dir'))).toThrow(/TEMP_ROOT_SHAPE/);
    expect(() => assertTempRootShape(join(REPO_ROOT, 'packages'))).toThrow(/TEMP_INSIDE_REPO/);
    expect(() => assertTempRootShape(join(REPO_ROOT, 'mw-mutation-inside-repo'))).toThrow(/TEMP_INSIDE_REPO/);
  });

  it('硬上限：并发 >2 被拒、单变异超时 >30s 被拒', async () => {
    const base = scratch('w276-limits-');
    await expect(runMutationCheck({ targets: [], concurrency: 3, tempRoot: join(base, 'mw-mutation-c3') }))
      .rejects.toThrow(/CONCURRENCY_LIMIT/);
    await expect(runMutationCheck({ targets: [], timeoutMs: LIMITS.perMutantTimeoutMs + 1, tempRoot: join(base, 'mw-mutation-t1') }))
      .rejects.toThrow(/TIMEOUT_LIMIT/);
  });
});

describe('W-276 · 联接安全（先拆联接再删目录，禁止带联接递归强删）', () => {
  it('forceRemoveTree 遇 junction 直接拒；removeTempWorkspace 拆联接后连目录一起清，目标纹丝不动', () => {
    const base = scratch('w276-clean-');
    const victim = join(base, 'victim-node-modules-lookalike');
    mkdirSync(join(victim, 'nested'), { recursive: true });
    writeFileSync(join(victim, 'marker.txt'), 'must-survive', 'utf8');
    writeFileSync(join(victim, 'nested', 'dep.txt'), 'dep', 'utf8');

    const temp = join(base, 'mw-mutation-junction-test');
    mkdirSync(join(temp, 'packages'), { recursive: true });
    writeFileSync(join(temp, 'packages', 'junk.txt'), 'junk', 'utf8');
    symlinkSync(victim, join(temp, 'node_modules'), 'junction');

    // 先拆联接再删的守卫：真实 junction 被 scanLinks 认出
    expect(scanLinks(temp).length).toBe(1);

    // 未拆联接就递归强删 → 显式拒绝（否则 Windows 上会穿透到主树 node_modules）
    let caught = null;
    try {
      forceRemoveTree(temp);
    } catch (error) {
      caught = error;
    }
    expect(caught).not.toBeNull();
    expect(caught.code).toBe('REFUSE_RECURSIVE_REMOVE_WITH_LINK');
    expect(existsSync(temp)).toBe(true);
    expect(existsSync(join(victim, 'marker.txt'))).toBe(true);

    // 正常清理路径：先拆联接本身，再递归删临时目录
    const r = removeTempWorkspace(temp);
    expect(r.removed).toBe(true);
    expect(r.linksUnlinked).toBe(1);
    expect(existsSync(temp)).toBe(false);
    // 目标（主树 node_modules 的替身）里的文件一个不少 → 没有穿透删除
    expect(readFileSync(join(victim, 'marker.txt'), 'utf8')).toBe('must-survive');
    expect(existsSync(join(victim, 'nested', 'dep.txt'))).toBe(true);
  });
});

describe('W-276 · 变异锚点与等价声明规则', () => {
  it('applyMutant：锚点必须恰好命中 1 次（0 次 / 2 次都拒）', () => {
    expect(applyMutant('const a = 1 < 2;', { id: 'm', from: '1 < 2', to: '1 <= 2' })).toBe('const a = 1 <= 2;');
    expect(() => applyMutant('x', { id: 'm', from: 'nope', to: 'y' })).toThrow(/MUTATION_ANCHOR_NOT_UNIQUE/);
    expect(() => applyMutant('a a', { id: 'm', from: 'a', to: 'b' })).toThrow(/命中 2 次/);
  });

  it('validateEquivalenceShape：空探针 / 短理由 / 非闭集 kind 都被规则拒', () => {
    const good = {
      file: 'x.ts',
      mutantId: 'm1',
      kind: 'comparator-tie-order',
      reason: '这是一段足够四十字以上的等价理由：只在比较器两侧文本相等时变号，元素互换后输出文本逐字节一致，没有可观测差异。',
      witness: { export: 'f', style: 'single', probes: ['1'] },
    };
    expect(validateEquivalenceShape(good)).toEqual([]);
    expect(validateEquivalenceShape({ ...good, witness: { export: 'f', style: 'single', probes: [] } }).join()).toContain('probes 为空');
    expect(validateEquivalenceShape({ ...good, reason: '太短' }).join()).toContain('reason 不足');
    expect(validateEquivalenceShape({ ...good, kind: '我猜的' }).join()).toContain('kind 不在闭集');
    expect(validateEquivalenceShape({ ...good, witness: { export: 'f', style: 'weird', probes: ['1'] } }).join()).toContain('style');
  });

  it('工具侧等价清单（scripts/mutation-equivalences.json）每条形状合法、理由 ≥40 字', () => {
    const entries = loadEquivalences();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(validateEquivalenceShape(entry), `${entry.mutantId}`).toEqual([]);
      expect(entry.reason.trim().length).toBeGreaterThanOrEqual(LIMITS.minReasonLength);
      expect(entry.reason).not.toMatch(/^\s*$/);
    }
  });
});

describe('W-276 · 集成：合成 fixture 边界存活被抓 + 主树零写 + 临时物零残留', () => {
  it('guard <→<= 存活被工具抓出；非等价存活 0；清理干净；仓内不留 fixture 痕迹', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const tempRoot = join(tmpdir(), `mw-mutation-w276test-${stamp}`);
    const before = readFileSync(join(REPO_ROOT, 'packages/shared/src/canonicalize/index.ts'), 'utf8');
    const report = await runMutationCheck({
      targetIds: ['fixture-guard'],
      tempRoot,
      budgetSeconds: 120,
      timeoutMs: 20000,
      runId: `w276test-${stamp}`,
    });
    expect(report.summary.exitCode).toBe(0);
    expect(report.summary.expectedSurvivors).toEqual(['fixture-guard-lt-to-le']);
    expect(report.summary.expectedSurvivorMissing).toEqual([]);
    expect(report.summary.nonEquivalentSurvivors).toEqual([]);
    expect(report.summary.equivalenceClaimsRejected).toEqual([]);
    expect(report.mutants[0].status).toBe('survived');
    expect(report.cleanup.removed).toBe(true);
    expect(report.cleanup.linksUnlinked).toBe(1);
    expect(existsSync(tempRoot)).toBe(false);
    // 主树零写：fixture 不落仓；主树目标文件原样
    expect(existsSync(join(REPO_ROOT, 'packages/shared/tests/__w276_fixture__'))).toBe(false);
    expect(readFileSync(join(REPO_ROOT, 'packages/shared/src/canonicalize/index.ts'), 'utf8')).toBe(before);
  }, 120000);

  it('把真非等价存活用「等价」理由硬盖 → 差分探针分歧 → 声明被拒、变异体留非等价存活、退出码 1', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const tempRoot = join(tmpdir(), `mw-mutation-w276claim-${stamp}`);
    const claim = {
      file: 'packages/shared/tests/__w276_fixture__/guard.ts',
      mutantId: 'fixture-guard-lt-to-le',
      kind: 'algebraic-identity',
      reason: '（故意硬盖的假等价）这句话写满四十字也不代表等价：边界 x===limit 上两侧输出不同，差分探针必须抓到并拒绝。',
      witness: { export: 'guard', style: 'args', probes: ['[3, 3]'] },
    };
    const report = await runMutationCheck({
      targets: [guardTarget('kill')],
      tempRoot,
      equivalences: [claim],
      budgetSeconds: 120,
      timeoutMs: 20000,
      runId: `w276claim-${stamp}`,
    });
    expect(report.summary.exitCode).toBe(1);
    expect(report.equivalences[0].accepted).toBe(false);
    expect(report.equivalences[0].witnessStatus).toBe('killed');
    expect(report.summary.equivalenceClaimsRejected[0].rejected.join()).toContain('WITNESS_DIVERGED');
    expect(report.summary.nonEquivalentSurvivors.map((x) => x.mutantId)).toEqual(['fixture-guard-lt-to-le']);
    expect(report.cleanup.removed).toBe(true);
    expect(existsSync(tempRoot)).toBe(false);
  }, 120000);

  it('口径：白名单里没被杀的非等价变异体 = 真实测试缺口 → 计入 nonEquivalentSurvivors、退出码 1（不写成「非等价存活 0」）', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const tempRoot = join(tmpdir(), `mw-mutation-w276count-${stamp}`);
    const report = await runMutationCheck({
      targets: [guardTarget('kill')],
      tempRoot,
      equivalences: [],
      budgetSeconds: 120,
      timeoutMs: 20000,
      runId: `w276count-${stamp}`,
    });
    expect(report.summary.exitCode).toBe(1);
    expect(report.summary.survived).toBe(1);
    expect(report.summary.nonEquivalentSurvivors.map((x) => x.mutantId)).toEqual(['fixture-guard-lt-to-le']);
    expect(report.summary.nonEquivalentSurvivors[0].tier).toBe('kill');
    // gaps 字段保留且与非等价存活清单同源（不得把缺口移走/改名掩盖）
    expect(report.summary.gaps.map((x) => x.mutantId)).toEqual(['fixture-guard-lt-to-le']);
    expect(report.cleanup.removed).toBe(true);
    expect(existsSync(tempRoot)).toBe(false);
  }, 120000);

  it('同等价声明但探针为空 → 规则关直接拒（不进探针环节），变异体仍归非等价存活', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const tempRoot = join(tmpdir(), `mw-mutation-w276shape-${stamp}`);
    const claim = {
      file: 'packages/shared/tests/__w276_fixture__/guard.ts',
      mutantId: 'fixture-guard-lt-to-le',
      kind: 'algebraic-identity',
      reason: '（故意硬盖的假等价）空口说等价、不给任何差分探针，规则关必须拒绝，不能放它过关。',
      witness: { export: 'guard', style: 'args', probes: [] },
    };
    const report = await runMutationCheck({
      targets: [guardTarget('kill')],
      tempRoot,
      equivalences: [claim],
      budgetSeconds: 120,
      timeoutMs: 20000,
      runId: `w276shape-${stamp}`,
    });
    expect(report.summary.exitCode).toBe(1);
    expect(report.equivalences[0].accepted).toBe(false);
    expect(report.equivalences[0].rejected.join()).toContain('probes 为空');
    expect(report.summary.nonEquivalentSurvivors.map((x) => x.mutantId)).toEqual(['fixture-guard-lt-to-le']);
    expect(existsSync(tempRoot)).toBe(false);
  }, 120000);
});

describe('W-276 · 超时杀进程树（+↔- 造死循环）', () => {
  it('per-mutant timeout 生效：status=timeout、退出码 1、子进程 pid 已消失、临时物零残留', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    const tempRoot = join(tmpdir(), `mw-mutation-w276timeout-${stamp}`);
    const spinTarget = {
      id: 'fixture-spin',
      title: 'spin',
      fixture: true,
      file: 'packages/shared/tests/__w276_timeout__/spin.ts',
      tests: ['packages/shared/tests/__w276_timeout__/spin.test.ts'],
      fixtureFiles: {
        'packages/shared/tests/__w276_timeout__/spin.ts': 'export function countdown(n: number): number {\n  let i = 0;\n  let steps = 0;\n  while (i < n) {\n    i = i + 1;\n    steps += 1;\n  }\n  return steps;\n}\n',
        'packages/shared/tests/__w276_timeout__/spin.test.ts': "import { describe, expect, it } from 'vitest';\nimport { countdown } from './spin.js';\ndescribe('spin', () => { it('counts', () => { expect(countdown(3)).toBe(3); }); });\n",
      },
      mutants: [
        { id: 'spin-plus-to-minus', tier: 'kill', kind: 'plus->minus', note: '死循环', from: 'i = i + 1;', to: 'i = i - 1;' },
      ],
    };
    const report = await runMutationCheck({
      targets: [spinTarget],
      tempRoot,
      timeoutMs: 2500,
      budgetSeconds: 60,
      runId: `w276timeout-${stamp}`,
    });
    const outcome = report.mutants[0];
    expect(outcome.status).toBe('timeout');
    expect(report.summary.exitCode).toBe(1);
    expect(report.cleanup.removed).toBe(true);
    expect(existsSync(tempRoot)).toBe(false);
    // 杀进程树的留证哨兵（写进临时副本 __evidence__，随副本删除；此处只剩报告里的文本）
    expect(String(outcome.timeoutKill)).toContain('treeKill=true');
    const pid = Number(/pid=(\d+)/.exec(String(outcome.timeoutKill))?.[1] ?? 0);
    expect(pid).toBeGreaterThan(0);
    if (process.platform === 'win32') {
      const alive = () => {
        const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8', windowsHide: true });
        return String(r.stdout).includes(String(pid));
      };
      for (let i = 0; i < 20 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
      expect(alive()).toBe(false);
    }
  }, 120000);
});

describe('W-276 · 防退化哨兵', () => {
  it('scripts/verify.mjs 未挂 mutation-check（纯 dev-only，默认不进日常门禁）', () => {
    const verify = readFileSync(join(REPO_ROOT, 'scripts', 'verify.mjs'), 'utf8');
    expect(verify.includes('mutation-check')).toBe(false);
    expect(verify.includes('mutation')).toBe(false);
  });

  it('等价理由不进生产 .ts 注释：目标文件里不出现「等价/等效/equivalent」这类变异体注记', () => {
    for (const file of [
      'packages/shared/src/canonicalize/index.ts',
      'packages/shared/src/errors/index.ts',
      'packages/shared/src/projection-guards/index.ts',
    ]) {
      const src = readFileSync(join(REPO_ROOT, file), 'utf8');
      expect(src.includes('mutant'), file).toBe(false);
      expect(src.includes('等价变异'), file).toBe(false);
      expect(src.includes('等价理由'), file).toBe(false);
    }
  });
});
