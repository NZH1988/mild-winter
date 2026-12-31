/**
 * minimal-game 测试 —— 覆盖 W-106 断言 1（完整流程）/ 5（无损换 rng）/ 7（Node 无浏览器），
 * 附带确定性重演与持久化闭环。
 *
 * 取证方式说明（2026-12-10，施工小虾）：本测试在 vitest node 环境下运行；
 * 包内测试 import 用包名（跨 examples 目录，@mildwinter/shared/* 经 exports 自引解析），
 * 相对路径仅用于引本目录的 fake-rng。
 */

import { describe, it, expect } from 'vitest';

import { createRandom } from '@mildwinter/shared/prng';
import { MemoryBackend } from '@mildwinter/shared/persistence';

import { createGuessGame } from '../src/game';
import { FixedRng } from './fake-rng';

describe('minimal-game · 猜数字（W-106 消费方①）', () => {
  it('断言1 · 完整流程：出题 → 猜错给提示 → 猜中 won（FixedRng 使 secret 可控）', () => {
    // seq 首项决定 secret：nextInt(1,100) 消耗 41 → secret = 1 + (41 % 100) = 42
    const game = createGuessGame({ rng: new FixedRng([41]), backend: new MemoryBackend() });

    expect(game.view.phase).toBe('playing');
    expect(game.view.lastHint).toBeNull();

    let v = game.guess(50);
    expect(v.lastHint).toBe('lower'); // 50 > 42 → 往低猜
    expect(v.attemptsLeft).toBe(6);

    v = game.guess(30);
    expect(v.lastHint).toBe('higher'); // 30 < 42 → 往高猜

    v = game.guess(42);
    expect(v.phase).toBe('won');
    expect(v.lastHint).toBe('correct');
    expect(v.attemptsLeft).toBe(4);
    expect(v.bestAttempts).toBe(3);
  });

  it('断言5 · 无损绕过：换 createRandom(真 prng) 与 FixedRng 各跑一局，接口不变、shared 零改动', () => {
    // 真 prng（同 seed 可复现）：两局同脚本，hint 序列必须一致
    const script = [75, 30, 60, 45, 52, 48, 50] as const;
    const play = (): string[] => {
      const game = createGuessGame({ rng: createRandom(20261201), backend: new MemoryBackend() });
      const hints: string[] = [];
      for (const n of script) {
        const v = game.guess(n);
        hints.push(v.lastHint ?? 'ended');
        if (v.phase !== 'playing') break;
      }
      return hints;
    };
    expect(play()).toEqual(play());

    // 换 FixedRng：同一个 createGuessGame 工厂，不 care 背后是谁
    const fake = createGuessGame({ rng: new FixedRng([41]), backend: new MemoryBackend() });
    expect(fake.guess(42).phase).toBe('won');
  });

  it('持久化闭环：won 后 best 落档，新实例从同一后端读出', () => {
    const backend = new MemoryBackend();
    const first = createGuessGame({ rng: new FixedRng([41]), backend });
    first.guess(1);
    first.guess(100);
    const won = first.guess(42);
    expect(won.phase).toBe('won');
    expect(won.bestAttempts).toBe(3);

    // 第二局：读出上一局的 best（读档不是 not-found）
    const second = createGuessGame({ rng: new FixedRng([41]), backend });
    expect(second.view.bestAttempts).toBe(3);
    // 再赢一次用更少步数 → best 刷新
    expect(second.guess(42).bestAttempts).toBe(1);
  });

  it('失败路径：attempts 用尽 → lost；结束后再 guess 抛错', () => {
    // secret = 42；永远猜不到的序列
    const game = createGuessGame({ rng: new FixedRng([41]), backend: new MemoryBackend(), maxAttempts: 2 });
    expect(game.guess(7).phase).toBe('playing');
    expect(game.guess(8).phase).toBe('lost');
    expect(() => game.guess(42)).toThrow(/对局已结束/);
  });

  it('失败语义：非法输入与非法构造一律 RangeError（不静默）', () => {
    const game = createGuessGame({ rng: new FixedRng([41]), backend: new MemoryBackend() });
    expect(() => game.guess(0)).toThrow(RangeError);
    expect(() => game.guess(101)).toThrow(RangeError);
    expect(() => game.guess(1.5)).toThrow(RangeError);
    expect(() => createGuessGame({ rng: new FixedRng([1]), backend: new MemoryBackend(), low: 100, high: 1 })).toThrow(RangeError);
    expect(() => createGuessGame({ rng: new FixedRng([1]), backend: new MemoryBackend(), maxAttempts: 0 })).toThrow(RangeError);
  });

  it('断言7 · Node 无浏览器：全程不触 window/localStorage（MemoryBackend 注入即足够）', () => {
    // 能跑完这局本身就是证据：环境是 node，没有 window 可碰
    const game = createGuessGame({ rng: createRandom(1), backend: new MemoryBackend() });
    expect('window' in globalThis).toBe(false);
    expect(game.view.phase).toBe('playing');
  });
});
