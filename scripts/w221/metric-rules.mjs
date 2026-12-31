/**
 * W-221 · S9R-1 预登记指标 / δ / 有效轮 / 不回退边界（可执行规则）
 *
 * 固定 seed 集（tuning 41–104，64 seeds）+ 固定最大帧 2400 + W-190 最小 AI；
 * 独立复跑得到 summary 后使用本模块计算，不采信作者自报。
 */

export const W221_METRICS = Object.freeze({
  tuningSeeds: Object.freeze({ from: 41, to: 104, count: 64 }),
  publicExampleSeed: 501,
  maxFrames: 2400,
  maxFormalStates: 6,
  minRounds: 3,
  minValidRounds: 2,
  framesMedianMax: 200,
  hpMedianMin: 92,
  hpUnder100MinRatio: 0.5,
  winRateRequired: 1,
  deltaFrames: 23,
  deltaHp: 7,
  /** 未达标指标之间允许的此消彼长边界（相对本轮 before 的单轮容忍） */
  tradeoffBoundary: Object.freeze({
    framesWorsenMaxRatio: 0.05,
    hpWorsenMax: 2,
  }),
});

function median(sorted) {
  if (sorted.length === 0) return Number.NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeRuns(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('rows 不能为空');
  const frames = rows.map((row) => row.frames).sort((a, b) => a - b);
  const hps = rows.map((row) => row.playerHp).sort((a, b) => a - b);
  const wins = rows.filter((row) => row.phase === 'won').length;
  const hpUnder100 = rows.filter((row) => row.playerHp < 100).length;
  return {
    total: rows.length,
    wins,
    winRate: wins / rows.length,
    framesMedian: median(frames),
    framesMin: frames[0],
    framesMax: frames[frames.length - 1],
    hpMedian: median(hps),
    hpMin: hps[0],
    hpMax: hps[hps.length - 1],
    hpUnder100,
    hpUnder100Ratio: hpUnder100 / rows.length,
  };
}

export function meetsTargets(summary) {
  return {
    frames: summary.framesMedian <= W221_METRICS.framesMedianMax,
    hp: summary.hpMedian >= W221_METRICS.hpMedianMin,
    challengeFloor: summary.hpUnder100Ratio >= W221_METRICS.hpUnder100MinRatio,
    winRate: summary.winRate === W221_METRICS.winRateRequired,
  };
}

export function allTargetsMet(summary) {
  const flags = meetsTargets(summary);
  return Object.values(flags).every(Boolean);
}

/**
 * 有效轮判定与不回退/此消彼长边界：
 *  - 硬约束：胜率 100%、挑战地板 ≥50%；
 *  - 已达标不回退：before 已达标的 F/H 目标，after 不得跌破；
 *  - 边界：未达标指标单轮恶化不得超过 F +5% 或 H −2；
 *  - 实质提升：至少一个主指标相对 before 改善 ≥ δ（F:23 帧 或 H:7 HP）。
 */
export function evaluateRound(before, after) {
  const m = W221_METRICS;
  const violations = [];
  if (after.winRate !== m.winRateRequired) violations.push('HARD_WIN_RATE');
  if (after.hpUnder100Ratio < m.hpUnder100MinRatio) violations.push('HARD_CHALLENGE_FLOOR');

  const beforeTargets = meetsTargets(before);
  if (beforeTargets.frames && after.framesMedian > m.framesMedianMax) violations.push('NO_REGRESSION_FRAMES_TARGET');
  if (beforeTargets.hp && after.hpMedian < m.hpMedianMin) violations.push('NO_REGRESSION_HP_TARGET');

  const deltaFrames = before.framesMedian - after.framesMedian;
  const deltaHp = after.hpMedian - before.hpMedian;
  const tradeoffFramesOk = after.framesMedian <= before.framesMedian * (1 + m.tradeoffBoundary.framesWorsenMaxRatio);
  const tradeoffHpOk = after.hpMedian >= before.hpMedian - m.tradeoffBoundary.hpWorsenMax;
  if (!tradeoffFramesOk) violations.push('TRADEOFF_BOUNDARY_FRAMES');
  if (!tradeoffHpOk) violations.push('TRADEOFF_BOUNDARY_HP');

  const substantive = deltaFrames >= m.deltaFrames || deltaHp >= m.deltaHp;
  if (!substantive) violations.push('NO_SUBSTANTIVE_DELTA');
  return {
    valid: violations.length === 0,
    violations,
    deltaFrames,
    deltaHp,
    substantive,
    afterTargets: meetsTargets(after),
    allTargetsMet: allTargetsMet(after),
  };
}

export function deriveThresholds(baselineSummary) {
  const baselineFramesMedian = baselineSummary.framesMedian;
  const baselineHpMedian = baselineSummary.hpMedian;
  const maxHp = 100;
  const deltaFrames = Math.ceil(baselineFramesMedian * 0.10);
  const deltaHp = Math.floor((maxHp - baselineHpMedian) / 2);
  const framesMedianMax = baselineFramesMedian - deltaFrames;
  const hpMedianMin = baselineHpMedian + deltaHp;
  return {
    schema: 'w221-threshold-derivation-v1',
    baseline: {
      framesMedian: baselineFramesMedian,
      hpMedian: baselineHpMedian,
      hpUnder100: baselineSummary.hpUnder100,
      total: baselineSummary.total,
      hpUnder100Ratio: baselineSummary.hpUnder100Ratio,
      winRate: baselineSummary.winRate,
      maxHp,
    },
    formulas: {
      deltaFrames: 'ceil(0.10 * baseline.framesMedian)',
      framesMedianMax: 'baseline.framesMedian - deltaFrames',
      deltaHp: 'floor((maxHp - baseline.hpMedian) / 2)',
      hpMedianMin: 'baseline.hpMedian + deltaHp',
      challengeFloor: '50% floor: 保留挑战，不让所有 run 都无伤；与 HP 目标形成对撞',
    },
    thresholds: {
      framesMedianMax,
      hpMedianMin,
      deltaFrames,
      deltaHp,
      hpUnder100MinRatio: 0.5,
      winRateRequired: 1,
      maxFormalStates: 6,
      minRounds: 3,
      minValidRounds: 2,
    },
    baselineChecks: meetsTargets(baselineSummary),
  };
}