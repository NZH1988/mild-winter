import { describe, it, expect } from 'vitest';
import { FrostGame, STEP_LIMIT, type FrostView } from '../src/game.js';
import { chooseAction } from '../src/ai.js';

function viewOf(game: FrostGame): FrostView {
  return game.view();
}

describe('FrostGame · 单场景闭环与确定性', () => {
  it('wait 到步数耗尽 → lost，reason 可读', () => {
    const game = new FrostGame(11);
    for (let i = 0; i < STEP_LIMIT; i += 1) game.step('wait');
    expect(game.phase).toBe('lost');
    expect(game.reason).toBe('steps-exhausted');
    expect(game.view().stepsLeft).toBe(0);
  });

  it('贪心路线可集齐三枚信标 → won', () => {
    const game = new FrostGame(7);
    for (let i = 0; i < STEP_LIMIT && game.phase === 'playing'; i += 1) {
      const { kind } = chooseAction(viewOf(game));
      game.step(kind);
    }
    expect(game.phase).toBe('won');
    expect(game.view().collectedCount).toBe(game.view().totalBeacons);
    expect(game.view().beacons).toEqual([]);
  });

  it('同 seed 双跑：N 个固定步后快照逐字段一致', () => {
    const run = () => {
      const game = new FrostGame(12345);
      const frames: string[] = [JSON.stringify(game.view())];
      for (let i = 0; i < 40; i += 1) {
        game.step('right');
        frames.push(JSON.stringify(game.view()));
      }
      return frames;
    };
    expect(run()).toEqual(run());
  });

  it('frame=N 语义：每步 frame+1，wait 也推进固定步', () => {
    const game = new FrostGame(3);
    expect(game.frame).toBe(0);
    game.step('wait');
    expect(game.frame).toBe(1);
    game.step('wait');
    expect(game.frame).toBe(2);
  });

  it('真值与表现分离：view() 不含画面字段，集合出口排序', () => {
    const game = new FrostGame(1);
    const view = viewOf(game);
    const text = JSON.stringify(view);
    expect(text).not.toContain('color');
    expect(text).not.toContain('sprite');
    const ids = view.beacons.map((beacon) => beacon.id);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });
});
