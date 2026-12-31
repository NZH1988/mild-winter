/**
 * W-296 · 内容包回归：65 关固定清单、纯 JSON、全量 isSolvable 真跑、负控、RNG 严格隔离。
 */
import { describe, expect, it } from 'vitest';
import { stableStringify } from '@mildwinter/shared/canonicalize';
import {
  DIFFICULTY_ORDER, LEVEL_COUNTS, LEVEL_TOTAL, TARGET_SCORE_RATIO,
  createMatch3Provider, generateAllLevels, generateLevel, getLevel, isSolvable, simulateGreedy,
  type Match3LevelConfig,
} from '../src/index.js';

const BASE_SEED = 20261231;
const levels = generateAllLevels(BASE_SEED);

/** 字节序列化：产出纯 JSON 证明（无函数/类/undefined/循环）。 */
function jsonBytes(value: unknown): string {
  return stableStringify(JSON.parse(JSON.stringify(value)) as unknown);
}

describe('W-296 · 内容包 65 关与纯 JSON', () => {
  it('① 65 关数量、id 1..65 唯一、难度分布 20/20/15/10 与确定性生成', () => {
    expect(levels.length).toBe(LEVEL_TOTAL);
    expect(LEVEL_TOTAL).toBe(65);
    expect(new Set(levels.map((l) => l.levelId)).size).toBe(65);
    expect(levels.map((l) => l.levelId)).toEqual(Array.from({ length: 65 }, (_, i) => i + 1));
    for (const d of DIFFICULTY_ORDER) {
      expect(levels.filter((l) => l.difficulty === d).length).toBe(LEVEL_COUNTS[d]);
    }
    expect(stableStringify(generateAllLevels(BASE_SEED))).toBe(stableStringify(levels));
    for (const level of levels) {
      expect(getLevel(level.levelId, BASE_SEED)).toEqual(level);
      expect(jsonBytes(level)).toBe(stableStringify(level)); // 纯 JSON
      expect(level.targetScore).toBeGreaterThanOrEqual(1000);
    }
  });

  it('② 65 关全量 isSolvable 逐关真实运行全为 true（不抽样、不恒真）', () => {
    for (const level of levels) {
      const greedy = simulateGreedy(level);
      expect(greedy.score, `关卡 ${level.levelId}/${level.difficulty} 贪心分`).toBeGreaterThan(0);
      expect(isSolvable(level), `关卡 ${level.levelId}/${level.difficulty} 应可解`).toBe(true);
      // 目标分机制：贪心基准 × 0.8（按 50 取整，下限 1000）
      expect(level.targetScore).toBe(Math.max(1000, Math.round((greedy.score * TARGET_SCORE_RATIO) / 50) * 50));
    }
  });

  it('③ 构造不可解负控 ≥2 判 false（证明 isSolvable 非恒真）', () => {
    const base = levels[0]!;
    const impossibleScore: Match3LevelConfig = { ...base, targetScore: Number.MAX_SAFE_INTEGER };
    const impossibleMoves: Match3LevelConfig = { ...base, maxMoves: 1, targetScore: 1000000 };
    expect(isSolvable(impossibleScore)).toBe(false);
    expect(isSolvable(impossibleMoves)).toBe(false);
    expect(simulateGreedy(impossibleScore).score).toBeGreaterThan(0); // 基准分非 0，只是远不达目标
  });

  it('④ 生成器预演与对局 RNG 严格隔离：预演不改变 Provider 后续 act 序列', () => {
    const level = levels[7]!;
    const clean = createMatch3Provider(level, level.seed);
    const polluted = createMatch3Provider(level, level.seed);
    expect(stableStringify(polluted.snapshot())).toBe(stableStringify(clean.snapshot()));

    // 反复调用预演与可解性（临时独立 createRandom，不留闭包游标）
    for (let i = 0; i < 3; i += 1) {
      expect(simulateGreedy(level).score).toBeGreaterThan(0);
      expect(isSolvable(level)).toBe(true);
      expect(generateLevel(8, level.difficulty, BASE_SEED)).toEqual(level);
    }
    expect(stableStringify(polluted.snapshot())).toBe(stableStringify(clean.snapshot()));

    // 同一动作序列逐步比对快照，证明对局 refill/洗牌 RNG 零污染
    for (let step = 0; step < 12; step += 1) {
      const snap = clean.snapshot();
      if (snap.status.phase !== 'playing') break;
      const actions = clean.actions();
      if (actions.length === 0) break;
      const act = actions[0]!;
      const rClean = clean.act(act);
      const rPolluted = polluted.act(act);
      expect(rPolluted).toEqual(rClean);
      expect(stableStringify(polluted.snapshot())).toBe(stableStringify(clean.snapshot()));
    }
  });

  it('⑤ 公开内容 API 确定性可重复、不修改输入配置', () => {
    const level = levels[42]!;
    const frozen = stableStringify(level);
    expect(stableStringify(getLevel(43, BASE_SEED))).toBe(stableStringify(levels[42]!));
    expect(stableStringify(level)).toBe(frozen);
    expect(stableStringify(generateAllLevels(BASE_SEED + 1))).not.toBe(stableStringify(levels));
  });
});
