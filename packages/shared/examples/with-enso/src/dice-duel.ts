/**
 * with-enso · 骰子对决 —— W-106 消费方②（ENSO 协议消费方）。
 *
 * 【玩法】回合制：玩家 roll/stay，掷出 1 本轮得分清零；停手锁分。玩家结算后
 *   AI 自动行动（本轮累计 <17 继续掷）。先到 target（默认 50）分者胜。
 *
 * 【为什么用这 3 个共享模块（03 §1.2 进栈四问逐条对答）】
 *   ① prng        —— deterministic:true 的底气：全部随机走受管随机源，
 *                    同 seed 重演逐帧一致；reset({seed}) 经 setState 复位位流。
 *   ② i18n        —— describe().summary / action.label / 终局 reason 是给 AI 与
 *                    玩家读的文案，双语字典 + 插值（{target}）走共享 i18n。
 *   ③ persistence —— 战绩（wins/losses）要跨对局留存；后端构造注入，Node 下 MemoryBackend。
 *   time 未用：回合制没有连续 dt，逻辑帧号 = 回合数，自己数就是语义本身。
 *   audio 未用：本游戏无音效需求——不为了"显得完整"而装配（适量化反例位）。
 *
 * 【ENSO 协议（唯一目的）】实现 EnsoProvider 五方法；act 只返回受理结果（口径 1），
 *   实际效果经下一帧 snapshot() 观察；测试用 @mildwinter/enso 的 validateProvider 全绿作协议硬证据。
 */

import { ENSO_VERSION, type EnsoAction, type EnsoFrame, type EnsoProvider, type EnsoResult, type EnsoSnapshot } from '@mildwinter/enso';
import type { ManagedRandom } from '@mildwinter/shared/prng';
import type { I18n } from '@mildwinter/shared/i18n';
import {
  createPersistence,
  type Persistence,
  type PersistenceBackend,
} from '@mildwinter/shared/persistence';

export const TARGET_DEFAULT = 50;
export const AI_HOLD_AT = 17;

export interface DiceDuelOptions {
  /** 开局随机源（受管，构造注入）。 */
  readonly rng: ManagedRandom;
  /** reset({seed}) 重建随机源用——种子语义归调用方（createRandom），本文件不硬编码任何位流算法。 */
  readonly createRng: (seed: number) => ManagedRandom;
  /** 文案（summary/label/reason）来源。 */
  readonly i18n: I18n;
  /** 战绩存档后端（构造注入）。 */
  readonly backend: PersistenceBackend;
  readonly target?: number;
}

interface DiceRecord {
  wins: number;
  losses: number;
}

function isRecord(data: unknown): data is DiceRecord {
  if (typeof data !== 'object' || data === null) return false;
  const r = data as { wins?: unknown; losses?: unknown };
  return (
    typeof r.wins === 'number' && Number.isInteger(r.wins) && r.wins >= 0 &&
    typeof r.losses === 'number' && Number.isInteger(r.losses) && r.losses >= 0
  );
}

export function createDiceDuelProvider(options: DiceDuelOptions): EnsoProvider {
  const target = options.target ?? TARGET_DEFAULT;
  if (!Number.isInteger(target) || target <= 0) {
    throw new RangeError(`createDiceDuelProvider: target 必须是正整数，收到 ${String(target)}`);
  }

  const storage: Persistence = createPersistence({
    namespace: 'dice-duel',
    version: 1,
    backend: options.backend,
  });

  // 战绩读档：三种失败都按 0/0 开局（战绩是元数据，失败语义由 persistence 显式给出）
  let record: DiceRecord = { wins: 0, losses: 0 };
  const loaded = storage.load('record');
  if (loaded.ok && isRecord(loaded.data)) {
    record = loaded.data;
  }

  let rng = options.rng;
  let round = 1;
  let playerTotal = 0;
  let aiTotal = 0;
  let playerRound = 0; // 玩家本轮累计（roll 爆 1 归零，stay 锁分）
  let phase: 'playing' | 'won' | 'lost' = 'playing';

  const snapshot = (): EnsoSnapshot => ({
    frame: round as EnsoFrame,
    status: {
      phase,
      ...(phase === 'won'
        ? { reason: options.i18n.t('end.player-win', { target }) }
        : phase === 'lost'
          ? { reason: options.i18n.t('end.ai-win', { target }) }
          : {}),
    },
    state: {
      round,
      playerTotal,
      aiTotal,
      playerRound,
      target,
    },
  });

  const saveRecordIfEnded = (): void => {
    if (phase === 'won') {
      record = { ...record, wins: record.wins + 1 };
      storage.save('record', record);
    } else if (phase === 'lost') {
      record = { ...record, losses: record.losses + 1 };
      storage.save('record', record);
    }
  };

  /** AI 回合：本轮累计 <17 就继续掷，掷出 1 爆零。 */
  const aiTurn = (): number => {
    let gained = 0;
    for (;;) {
      const die = rng.nextInt(1, 6);
      if (die === 1) return 0;
      gained += die;
      if (gained >= AI_HOLD_AT) return gained;
    }
  };

  const playRound = (playerStays: boolean): EnsoResult => {
    let playerGain = 0;
    let playerRoll: number | null = null;
    if (!playerStays) {
      playerRoll = rng.nextInt(1, 6);
      if (playerRoll !== 1) {
        playerRound += playerRoll;
        playerGain = playerRound;
      } else {
        playerGain = 0;
      }
    } else {
      playerGain = playerRound;
    }
    playerTotal += playerGain;
    playerRound = 0;

    const aiGain = aiTurn();
    aiTotal += aiGain;
    round += 1;

    // 平局不存在：玩家先查（同回合双达标判玩家胜，规则写死在 summary）
    if (playerTotal >= target) phase = 'won';
    else if (aiTotal >= target) phase = 'lost';
    saveRecordIfEnded();

    // W-240（Q4 3547841）：EnsoResult.events 已从协议类型移除。
    // act 只回受理结果；回合数据通过下一帧 snapshot/公开状态观测。
    return { ok: true };
  };

  return {
    describe() {
      return {
        id: 'mw-dice-duel',
        ensoVersion: ENSO_VERSION,
        timeModel: 'turn-based' as const,
        actionKinds: ['roll', 'stay'],
        deterministic: true,
        summary: options.i18n.t('desc.summary', { target }),
      };
    },

    snapshot,

    actions(): readonly EnsoAction[] {
      if (phase !== 'playing') return [];
      return [
        { kind: 'roll', label: options.i18n.t('action.roll') },
        { kind: 'stay', label: options.i18n.t('action.stay') },
      ];
    },

    act(action: EnsoAction): EnsoResult {
      if (phase !== 'playing') {
        return { ok: false, rejected: 'not-playing' };
      }
      if (action.kind === 'roll') return playRound(false);
      if (action.kind === 'stay') return playRound(true);
      return { ok: false, rejected: 'unknown-kind' };
    },

    reset(resetOptions?: { readonly seed?: number }): void {
      const seed = resetOptions?.seed ?? 0;
      rng = options.createRng(seed);
      round = 1;
      playerTotal = 0;
      aiTotal = 0;
      playerRound = 0;
      phase = 'playing';
    },
  };
}
