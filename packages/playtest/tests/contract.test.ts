import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, type EnsoDescriptor } from '@mildwinter/enso';
import {
  PlayerContractError,
  StrategyRegistry,
  type PlayerStrategy,
  type PlayerStrategyPlugin,
} from '../src/index.js';

const descriptor: EnsoDescriptor = {
  id: 'fake',
  ensoVersion: ENSO_VERSION,
  timeModel: 'turn-based',
  actionKinds: ['step'],
  deterministic: true,
  summary: 'fake',
};

function strategy(id: string, games: readonly string[] = ['fake']): PlayerStrategy {
  return {
    id,
    compatibleGames: [...games],
    decide: () => null,
  };
}

function plugin(
  id: string,
  games: readonly string[] = ['fake'],
  create: () => PlayerStrategy = () => strategy(id, games),
): PlayerStrategyPlugin {
  return { id, compatibleGames: [...games], create };
}

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof PlayerContractError ? error.code : undefined;
  }
  return undefined;
}

describe('W-170 玩家合同 · 策略注册表', () => {
  it('重复 id → duplicate-policy-id', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('p'));
    expect(codeOf(() => registry.register(plugin('p')))).toBe('duplicate-policy-id');
  });

  it('未知策略 → unknown-policy', () => {
    const registry = new StrategyRegistry();
    expect(codeOf(() => registry.create('nope', descriptor))).toBe('unknown-policy');
  });

  it('compatibleGames 不含 descriptor.id → policy-game-mismatch（reset 前失败）', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('p', ['other']));
    expect(codeOf(() => registry.create('p', descriptor))).toBe('policy-game-mismatch');
  });

  it('插件/实例 id 漂移 → policy-instance-mismatch（Tokeny O-3 显式化）', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('p', ['fake'], () => strategy('other', ['fake'])));
    expect(codeOf(() => registry.create('p', descriptor))).toBe('policy-instance-mismatch');
  });

  it('实例 compatibleGames 漂移 → policy-game-mismatch', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('p', ['fake'], () => strategy('p', ['other'])));
    expect(codeOf(() => registry.create('p', descriptor))).toBe('policy-game-mismatch');
  });

  it('插件 create 抛错 → strategy-error（保留 cause）', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('p', ['fake'], () => { throw new Error('create boom'); }));
    try {
      registry.create('p', descriptor);
      expect.unreachable('应抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(PlayerContractError);
      expect((error as PlayerContractError).code).toBe('strategy-error');
      expect(((error as PlayerContractError).cause as Error).message).toBe('create boom');
    }
  });

  it('register 拒绝空 compatibleGames → policy-game-mismatch', () => {
    const registry = new StrategyRegistry();
    expect(codeOf(() => registry.register({ id: 'p', compatibleGames: [], create: () => strategy('p') })))
      .toBe('policy-game-mismatch');
  });

  it('list 按 id 排序', () => {
    const registry = new StrategyRegistry();
    registry.register(plugin('b'));
    registry.register(plugin('a'));
    expect(registry.list().map((p) => p.id)).toEqual(['a', 'b']);
  });
});
