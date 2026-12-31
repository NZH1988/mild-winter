/**
 * W-102 · prng 无偏性与拒绝采样——工单 §七 断言 3 / 4 / 5 / 5c + 手工推导映射锚点。
 *
 * 2026-12-10 修复（开工令 20261210-173808-73883a，大王 17:36 令）：
 *   F1 断言 3 重写为 golden test 三段（小美 364955f/8be0fe2 重裁——原「0/1 频率」
 *      表述把闭区间 [0,2] 当硬币写，期望 0.5 与 range=3 互斥，恒红而非 flaky）；
 *   F3 补断言 5c「位流末状态与独立计数复算逐位一致」（P2 完整覆盖，堵 M9′
 *      「重取时多耗原语」盲区）。
 *   golden 数值已由代跑人小甜实跑回填（run log 91927a8，见断言 3 注释三件事）。
 *
 * 本文件只承载断言文本与构造说明；施工人不执行测试（大王 12-02 令）。
 * 注入式构造值均经手工推导（修复自检报告附录给出逐组演算），
 * 不依赖「跑一遍看结果」——K-003 口径：量级与数值必须代入计算。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createRandom } from '../../src/prng';
import { unbiasedInt, type NextUint32 } from '../../src/prng/unbiased';

const PRNG_SRC_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../src/prng',
);

/**
 * 与 scripts/verify.mjs 门禁 5 同策略：剥注释与字符串后扫代码。
 * 注释里的教学示例（如「禁止取整法 floor(next() × n)」）不是可执行代码，
 * 不得参与匹配；字符串内容同理（等长空格替换，保留行号）。
 */
function stripCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  type State = 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tq';
  let state: State = 'code';
  const n = source.length;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        i += 2;
      } else if (c === '/' && next === '*') {
        state = 'block';
        i += 2;
      } else if (c === "'") {
        state = 'sq';
        out += ' ';
        i += 1;
      } else if (c === '"') {
        state = 'dq';
        out += ' ';
        i += 1;
      } else if (c === '`') {
        state = 'tq';
        out += ' ';
        i += 1;
      } else {
        out += c;
        i += 1;
      }
    } else if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += '\n';
      }
      i += 1;
    } else if (state === 'block') {
      if (c === '*' && next === '/') {
        state = 'code';
        i += 2;
      } else {
        if (c === '\n') out += '\n';
        i += 1;
      }
    } else {
      if (c === '\n') {
        out += '\n';
        i += 1;
      } else {
        if (c === '\\') i += 2;
        else i += 1;
        if (
          (state === 'sq' && c === "'") ||
          (state === 'dq' && c === '"') ||
          (state === 'tq' && c === '`')
        ) {
          state = 'code';
        }
      }
    }
  }
  return out;
}

/* ── F3 补例的独立复算器（oracle）─────────────────────────────
 * 按「工单 §四 字面算法」逐字转录，与被测实现零代码复用：
 *   - mulberry32 四步：黄金常数推进折回 int32 + Math.imul 32 位精确混合；
 *   - Lemire multiply-high 用 BigInt 精确计算商/余，不复用实现的 32 位拆乘——
 *     若实现拆乘有错，oracle（另一条数值路径）不会同错，末状态比对即红。
 * 状态口径与工单 §四 步骤 1 一致：内部状态为 int32（折回），
 * 对外比较时转 uint32（>>> 0），与 RandomState「uint32 形态」契约对齐。
 */
type OracleState = number; // int32 形态

function oracleNextUint32(a: OracleState): { value: number; state: OracleState } {
  const a1 = (a + 0x6d2b79f5) | 0; // 步骤 1：状态前进，恒折回 int32
  let t = Math.imul(a1 ^ (a1 >>> 15), 1 | a1); // 步骤 2
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; // 步骤 3
  return { value: (t ^ (t >>> 14)) >>> 0, state: a1 }; // 步骤 4
}

function oracleNextInt(
  state: OracleState,
  min: number,
  max: number,
): { value: number; state: OracleState } {
  const range = max - min + 1;
  if (range > 0x100000000) throw new RangeError('oracle: range 超 32 位域');
  for (;;) {
    const { value: x, state: next } = oracleNextUint32(state);
    state = next; // P2：每个候选（含被拒绝的）都消耗一个完整原语，位流不回退
    if (range === 0x100000000) return { value: min + x, state }; // 恒等映射特例
    // Lemire multiply-high：BigInt 精确商/余
    const m = BigInt(x) * BigInt(range);
    const high = Number(m >> 32n);
    const low = Number(m & 0xffffffffn);
    const threshold = (0x100000000 - range) % range;
    if (low < threshold) continue; // 拒绝重取
    return { value: min + high, state };
  }
}

describe('W-102 · 无偏映射（unbiased）', () => {
  it('断言 4 · src/prng 源码中不存在取整法 / 全局随机兜底模式（静态断言）', () => {
    const files = readdirSync(PRNG_SRC_DIR).filter((f) => f.endsWith('.ts'));
    // 防呆：扫描目标必须非空且覆盖四个交付文件，防止路径错误导致静默通过
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files).toEqual(
      expect.arrayContaining(['types.ts', 'mulberry32.ts', 'unbiased.ts', 'index.ts']),
    );

    // 取整法与全局随机的特征模式（等价形态尽量穷举；完备性说明见自检报告）
    const forbidden: Array<[RegExp, string]> = [
      [/Math\s*\.\s*floor\s*\(/, 'Math.floor( —— 取整法主形态'],
      [/\bfloor\s*\(/, 'floor( —— 任何取整调用（本实现不需要）'],
      [/\btrunc\s*\(/, 'trunc( —— 截断取整'],
      [/~~/, '~~ 双按位非取整'],
      [/\.next\s*\(\s*\)\s*\*/, '.next() * —— 位流直接乘系数（取整法前置形态）'],
      [/nextUint32\s*\(\s*\)\s*\*/, 'nextUint32() * —— 位流直接乘系数'],
      [/Math\s*\.\s*random\s*\(/, 'Math.random( —— 全局随机兜底（绝对禁止）'],
      [/\bDate\s*\.\s*now\s*\(/, 'Date.now( —— 真实时间（确定性破坏）'],
    ];

    for (const file of files) {
      const raw = readFileSync(join(PRNG_SRC_DIR, file), 'utf8');
      const code = stripCommentsAndStrings(raw);
      for (const [pattern, label] of forbidden) {
        expect(code, `${file} 命中禁止模式：${label}`).not.toMatch(pattern);
      }
    }
  });

  it('断言 5 · 构造 low < threshold 的输入 → 断言重取且位流前进（P2）', () => {
    // 构造：range = 3 → threshold = (2^32 - 3) % 3 = 1
    //   x = 0 → m = 0 → low = 0 < 1 → 拒绝（两次）
    //   x = 2^31 → m = 3 × 2^31 = 1.5 × 2^32 → high = 1, low = 2^31 ≥ 1 → 接受
    //   返回 min + high = 0 + 1 = 1
    let calls = 0;
    const scripted: number[] = [0, 0, 2147483648];
    const next: NextUint32 = () => {
      const value = scripted[calls];
      calls += 1;
      if (value === undefined) throw new Error('脚本输入耗尽');
      return value;
    };
    const result = unbiasedInt(next, 0, 2);
    expect(result).toBe(1);
    expect(calls).toBe(3); // 两次拒绝各消耗一个完整 uint32，第三次接受 —— 位流前进可观测
  });

  it('断言 5b · 无拒绝路径恰好消耗一个 uint32（位流边界，含拆乘进位路径）', () => {
    // 构造：range = 2^32 - 1 → threshold = (2^32 - (2^32-1)) % (2^32-1) = 1
    //   x = 2^32 - 1：P = (2^32-1)^2 = 2^64 - 2^33 + 1 → high = 2^32 - 2, low = 1
    //   low = 1 ≥ threshold = 1 → 接受，返回 min + high = 2^32 - 2
    //   该构造同时覆盖拆乘 carry = 1 路径（lowWide = 2^32 + 1）
    let calls = 0;
    const result = unbiasedInt(() => {
      calls += 1;
      return 4294967295;
    }, 0, 4294967294);
    expect(result).toBe(4294967294);
    expect(calls).toBe(1);
  });

  it('断言 5c · 位流末状态与独立计数复算逐位一致（P2 完整覆盖，F3 补例）', () => {
    // 组矩阵为本次修复自选（3 seed × 6 区间 = 18 组 × 40 次调用），非照抄审计 36 组。
    // 区间选取经手工推导（K-003：量级必须代入计算）：
    //   [0, 2147483648]  range=2^31+1 → threshold=(2^32-range)%range=2147483647 → 拒绝率≈50%
    //   [0, 1073741825]  range=2^30+1 → threshold=1073741818 → 拒绝率≈25%
    //     （4294967296-1073741826=3221225470；3221225470-2×1073741826=1073741818）
    //   [0, 2] / [1, 6]  小 range 与 golden 同款路径
    //   [-2147483648, 2147483647] range=2^32 → 恒等映射，无拒绝
    //   [0, 4294967294]  range=2^32-1 → threshold=1，覆盖 5b 同款界
    // 高拒绝率区间使「重取多耗/错耗原语」（M9′ 类变异）必然改变末状态 → 红。
    // seed 含 golden seed 3141592653（代跑人小甜实选，91927a8），锚定与断言 3 相同的实现路径。
    const SEEDS = [0, 7, 3141592653] as const;
    const RANGES: ReadonlyArray<readonly [number, number]> = [
      [0, 2],
      [1, 6],
      [0, 1073741825],
      [0, 2147483648],
      [-2147483648, 2147483647],
      [0, 4294967294],
    ];
    const CALLS = 40;
    for (const seed of SEEDS) {
      for (const [min, max] of RANGES) {
        const rng = createRandom(seed);
        let ostate: OracleState = seed | 0;
        for (let i = 0; i < CALLS; i++) {
          const r = oracleNextInt(ostate, min, max);
          ostate = r.state;
          // 逐值核对：实现返回值 === oracle 字面算法值
          expect(rng.nextInt(min, max)).toBe(r.value);
        }
        // 末状态逐位一致：实现 getState()（uint32 形态）=== oracle 独立复算位流位置。
        // 重取消耗数不同（多耗/错耗）→ ostate 错位 → 红；无消耗记录污染 → 红。
        expect(rng.getState().state).toBe(ostate >>> 0);
      }
    }
  });

  it('映射锚点 · range = 1（min === max）恒返回 min，消耗 1 次', () => {
    let calls = 0;
    const result = unbiasedInt(() => {
      calls += 1;
      return 12345;
    }, 7, 7);
    expect(result).toBe(7);
    expect(calls).toBe(1);
  });

  it('映射锚点 · range = 2^32 恒等映射（threshold = 0，无拒绝）', () => {
    let calls = 0;
    const result = unbiasedInt(() => {
      calls += 1;
      return 987654321;
    }, 0, 4294967295);
    expect(result).toBe(987654321);
    expect(calls).toBe(1);
  });

  it('映射锚点 · 负区间偏移（min ≠ 0）', () => {
    // x = 2^31, range = 3 → high = 1（同断言 5 构造），返回 min + 1 = -4
    let calls = 0;
    const result = unbiasedInt(() => {
      calls += 1;
      return 2147483648;
    }, -5, -3);
    expect(result).toBe(-4);
    expect(calls).toBe(1);
  });

  // ── 断言 3 · golden test（2026-12-10 小美重裁 364955f + 8be0fe2 σ 标称更正）──
  //
  // seed 与数据来源（工单 §七「独立性要求」，开工令要求注释写明三件事）：
  //   1. seed 选择人：代跑人小甜（大王 18:07 令「那就请你代跑吧」点将，第三方，
  //      非施工非复验），取自 π 前几位（3141592653，在 [0, 2^32-1] 内），
  //      与审计报告公开的 seed=2026 无关联（禁令合规：seed=2026 三计数已公开
  //      于 MCode 报告，同 seed 的 golden 无法区分自跑与照抄）。
  //   2. run log 路径：packages/shared/tests/prng/golden-run-log.txt
  //      （代跑人小甜实名落库，commit 91927a8——含命令、原始输出、时间戳、复现法）。
  //   3. 数据来源：golden 数字来自代跑人实跑；施工人 Loomy 按大王 12-02 令
  //      未重跑（tally 属长命令跑批）、未照抄任何人给的数——只做本文件的
  //      固化落位（开工令「你只填数写注释」）。
  //   原占位方案（seed=20261210 + null skipIf）见修复自检报告 §1.3/§1.4，
  //   因代跑人自带 seed 实跑而按结果替换；skipIf 守卫保留——GOLDEN_COUNTS
  //   若再置 null 用例自动挂起，防共享仓红窗（K-002）。
  const GOLDEN_SEED = 3141592653; // π 前几位
  // 代跑实测（小甜，91927a8）：0→333691 / 1→333244 / 2→333065，sum=1000000
  const GOLDEN_COUNTS: readonly [number, number, number] | null = [
    333691,
    333244,
    333065,
  ];

  it.skipIf(GOLDEN_COUNTS === null)(
    '断言 3 · nextInt(0,2)（range=3）golden：总数前置 + 1/3±10% 防退化（≈70σ）+ 固定 seed 精确计数',
    () => {
      const rng = createRandom(GOLDEN_SEED);
      const N = 1_000_000;
      const counts: [number, number, number] = [0, 0, 0];
      for (let i = 0; i < N; i++) {
        const v = rng.nextInt(0, 2);
        if (v === 0) counts[0] += 1;
        else if (v === 1) counts[1] += 1;
        else if (v === 2) counts[2] += 1;
        else throw new Error(`nextInt(0,2) 返回域外值 ${v}`); // 闭区间语义防御
      }

      // ① 非空跑前置：总数必须恰为 100 万
      expect(counts[0] + counts[1] + counts[2]).toBe(N);

      // ② 防退化：三值各在 1/3 ± 10%（界 (300000, 366000) 开区间；±10% of 期望
      //    ≈ 33,333 次 ≈ 70σ——σ = √(10⁶ × ⅓ × ⅔) ≈ 471.4，零 flaky；
      //    只抓常量返回 / 严重偏斜。σ 标称按 8be0fe2 更正口径写 70σ，非旧版 212σ）
      for (const v of [0, 1, 2] as const) {
        expect(counts[v]).toBeGreaterThan(300_000);
        expect(counts[v]).toBeLessThan(366_000);
      }

      // ③ golden 精确计数：任何算法 / 映射 / 位流变化都会红（零 flaky）
      expect(counts).toEqual(GOLDEN_COUNTS);
    },
  );
});
