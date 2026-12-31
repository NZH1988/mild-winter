/**
 * with-enso 测试 —— 覆盖 W-106 断言 3（ENSO 全流程）/ 7（Node 无浏览器），
 * 并用 @mildwinter/enso 的 validateProvider 作协议硬证据。
 *
 * i18n 字典就地提供（zh/en，defaultLocale 跟随选项）；
 * 随机源用 createRandom（真 prng，确定性重演）与 FixedRng（无损绕过）各测一轮。
 */

import { describe, it, expect } from 'vitest';

import { ENSO_VERSION, validateProvider, type EnsoSnapshot } from '@mildwinter/enso';
import { createRandom } from '@mildwinter/shared/prng';
import { createI18n } from '@mildwinter/shared/i18n';
import { MemoryBackend } from '@mildwinter/shared/persistence';

import { createDiceDuelProvider } from '../src/dice-duel';
import { FixedRng } from './fake-rng';

function makeI18n(locale: 'zh' | 'en' = 'zh') {
  return createI18n({
    defaultLocale: locale,
    dictionaries: {
      zh: {
        'desc.summary': '骰子对决：先到 {target} 分者胜，掷出 1 本轮清零。',
        'action.roll': '掷骰',
        'action.stay': '停手',
        'end.player-win': '玩家先到 {target} 分，胜。',
        'end.ai-win': 'AI 先到 {target} 分，负。',
      },
      en: {
        'desc.summary': 'Dice duel: first to {target} points wins; rolling a 1 wipes the turn.',
        'action.roll': 'Roll',
        'action.stay': 'Stay',
        'end.player-win': 'Player reached {target} first. Win.',
        'end.ai-win': 'AI reached {target} first. Loss.',
      },
    },
  });
}

function makeProvider(locale: 'zh' | 'en' = 'zh', seed = 20261201) {
  const provider = createDiceDuelProvider({
    rng: createRandom(seed),
    createRng: (s) => createRandom(s),
    i18n: makeI18n(locale),
    backend: new MemoryBackend(),
  });
  return provider;
}

function playToCompletion(
  provider: ReturnType<typeof makeProvider>,
  pick: (snap: EnsoSnapshot) => { kind: string },
): EnsoSnapshot[] {
  const frames: EnsoSnapshot[] = [provider.snapshot()];
  let guard = 0;
  while (provider.snapshot().status.phase === 'playing') {
    const r = provider.act(pick(provider.snapshot()));
    expect(r.ok).toBe(true);
    frames.push(provider.snapshot());
    guard += 1;
    if (guard > 500) throw new Error('对局未在 500 回合内终局——实现漂移');
  }
  return frames;
}

describe('with-enso · 骰子对决（W-106 消费方②）', () => {
  it('describe 形状 + validateProvider 全绿（协议硬证据）', () => {
    const provider = makeProvider();
    const d = provider.describe();
    expect(d.id).toBe('mw-dice-duel');
    expect(d.ensoVersion).toBe(ENSO_VERSION);
    expect(d.timeModel).toBe('turn-based');
    expect(d.deterministic).toBe(true);
    expect(d.actionKinds).toEqual(['roll', 'stay']);
    expect(d.summary).toContain('50'); // 插值 {target} 生效

    const check = validateProvider(provider);
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it('断言3 · ENSO 全流程：describe → snapshot → actions → act → 终局 → reset', () => {
    const provider = makeProvider();
    provider.reset({ seed: 42 });

    const acts = provider.actions();
    expect(acts.map((a) => a.kind)).toEqual(['roll', 'stay']);
    expect(acts[0]?.label).toBe('掷骰');

    const first = provider.snapshot();
    expect(first.status.phase).toBe('playing');
    expect(first.frame).toBe(1);

    const frames = playToCompletion(provider, () => ({ kind: 'roll' }));
    const end = frames[frames.length - 1];
    expect(['won', 'lost']).toContain(end?.status.phase);
    expect(end?.frame).toBeGreaterThan(first.frame);
    // act 只返回受理结果：效果是在后续 snapshot 帧出现的（口径 1）
    expect(frames.length).toBeGreaterThan(2);

    // reset：回开局，帧号归 1
    provider.reset({ seed: 42 });
    expect(provider.snapshot().frame).toBe(1);
    expect(provider.snapshot().status.phase).toBe('playing');

    // 终局态已随 reset 解除；但先在终局态验证拒绝码
    const endProvider = makeProvider();
    const done = playToCompletion(endProvider, () => ({ kind: 'roll' }));
    expect(done.length).toBeGreaterThan(1);
    if (endProvider.snapshot().status.phase !== 'playing') {
      expect(endProvider.actions()).toEqual([]);
      const after = endProvider.act({ kind: 'roll' });
      expect(after.ok).toBe(false);
      expect(after.rejected).toBe('not-playing');
    }
  });

  it('deterministic:true 的证据——同 seed 两遍，逐帧 snapshot 一致', () => {
    const run = (): string[] => {
      const provider = makeProvider();
      provider.reset({ seed: 20261201 });
      return playToCompletion(provider, (snap) => ({
        kind: typeof snap.state.playerRound === 'number' && snap.state.playerRound >= 10 ? 'stay' : 'roll',
      })).map((f) => JSON.stringify(f));
    };
    expect(run()).toEqual(run());
  });

  it('拒绝码：unknown-kind 拒绝；snapshot.state 全为 JSON 安全标量', () => {
    const provider = makeProvider();
    const r = provider.act({ kind: 'teleport' });
    expect(r.ok).toBe(false);
    expect(r.rejected).toBe('unknown-kind');

    const snap = provider.snapshot();
    expect(Object.values(snap.state).every((v) => typeof v === 'number')).toBe(true);
  });

  it('i18n：defaultLocale 决定初始语言，summary/label 跟随；插值 {target} 生效', () => {
    const zh = makeProvider('zh');
    const en = makeProvider('en');

    expect(zh.describe().summary).toContain('骰子对决');
    expect(zh.describe().summary).toContain('50');
    expect(zh.actions().map((a) => a.label)).toEqual(['掷骰', '停手']);

    expect(en.describe().summary).toContain('Dice duel');
    expect(en.actions().map((a) => a.label)).toEqual(['Roll', 'Stay']);
  });

  it('无损绕过：FixedRng 注入（首掷 6,5,6,5…）也能完整驱动对局到胜', () => {
    const provider = createDiceDuelProvider({
      rng: new FixedRng([6, 5, 6, 5, 6, 5, 6, 5, 6, 5, 6, 5]),
      createRng: (s) => createRandom(s),
      i18n: makeI18n(),
      backend: new MemoryBackend(),
    });
    // 玩家一路掷（6 不爆）→ 快速到 50 胜；AI 每轮 5+5+5+5=20 后 hold
    const frames = playToCompletion(provider, () => ({ kind: 'roll' }));
    const end = frames[frames.length - 1];
    expect(end?.status.phase).toBe('won');
  });

  it('战绩持久化：终局落档，经后端键直读信封核对 wins/losses', () => {
    const backend = new MemoryBackend();
    const provider = createDiceDuelProvider({
      rng: new FixedRng([6, 5, 6, 5, 6, 5, 6, 5, 6, 5, 6, 5]),
      createRng: (s) => createRandom(s),
      i18n: makeI18n(),
      backend,
    });
    playToCompletion(provider, () => ({ kind: 'roll' }));
    expect(provider.snapshot().status.phase).toBe('won');

    // persistence 的 key 契约：mw.persistence.<namespace>.<slot>；信封 {version, data}
    const keys = backend.keys().filter((k) => k.startsWith('mw.persistence.dice-duel.'));
    expect(keys).toContain('mw.persistence.dice-duel.record');
    const raw = backend.get('mw.persistence.dice-duel.record');
    expect(raw).not.toBeNull();
    const envelope = JSON.parse(raw ?? '{}') as { version: number; data: { wins: number; losses: number } };
    expect(envelope.version).toBe(1);
    expect(envelope.data.wins).toBe(1);
    expect(envelope.data.losses).toBe(0);
  });
});
