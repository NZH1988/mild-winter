/**
 * W-170 · 显式注册表（游戏工厂 / 策略插件）。
 *
 * 通用夹具只按 id 与公开 descriptor 选择；游戏差异只在各自策略插件与公开 Provider 里，
 * registry 本身无任何 `if game === ...` 分支。
 */
import type { EnsoDescriptor, EnsoProvider } from '@mildwinter/enso';
import { PlayerContractError, PlaytestError } from './errors.js';
import type {
  PlayerStrategy,
  PlayerStrategyPlugin,
  PlayerStrategyRegistry,
} from './player-contract.js';

/** 实时游戏宿主泵绑定：`provider` 与推进它的 `advanceTick` 必须来自同一局宿主实例。 */
export interface PlaytestHostPump {
  readonly provider: EnsoProvider;
  advanceTick(count: number): void;
}

/** 游戏工厂插件：按 descriptor.id 注册；`create(seed)` 返回公开五方法 provider。 */
export interface PlaytestGamePlugin {
  readonly id: string;
  readonly description?: string;
  create(seed: number): EnsoProvider;
  /** 实时制宿主装配口：返回 ENSO 入口与真实 RunLoop 驱动的宿主泵；turn-based 可不提供。 */
  createWithPump?(seed: number): PlaytestHostPump;
}

/** 游戏注册表（显式注册；未知/重复 id 显式失败）。 */
export class GameRegistry {
  private readonly plugins = new Map<string, PlaytestGamePlugin>();

  register(plugin: PlaytestGamePlugin): void {
    if (typeof plugin.id !== 'string' || plugin.id.length === 0) {
      throw new PlaytestError('game id 必须是非空字符串', 'invalid-game-plugin');
    }
    if (this.plugins.has(plugin.id)) {
      throw new PlaytestError(`游戏 id 重复注册：${plugin.id}`, 'duplicate-game-id');
    }
    this.plugins.set(plugin.id, plugin);
  }

  list(): readonly PlaytestGamePlugin[] {
    return [...this.plugins.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(gameId: string): PlaytestGamePlugin {
    const plugin = this.plugins.get(gameId);
    if (!plugin) throw new PlaytestError(`未注册的游戏：${gameId}`, 'unknown-game');
    return plugin;
  }

  create(gameId: string, seed: number): EnsoProvider {
    return this.get(gameId).create(seed);
  }
}

/** 策略注册表（草案 §四；重复 id 抛 duplicate-policy-id）。 */
export class StrategyRegistry implements PlayerStrategyRegistry {
  private readonly plugins = new Map<string, PlayerStrategyPlugin>();

  register(plugin: PlayerStrategyPlugin): void {
    if (typeof plugin.id !== 'string' || plugin.id.length === 0) {
      throw new PlayerContractError('策略 id 必须是非空字符串', 'invalid-policy-plugin');
    }
    if (!Array.isArray(plugin.compatibleGames) || plugin.compatibleGames.length === 0) {
      throw new PlayerContractError(`策略 ${plugin.id} 的 compatibleGames 必须是非空数组`, 'policy-game-mismatch');
    }
    if (this.plugins.has(plugin.id)) {
      throw new PlayerContractError(`策略 id 重复注册：${plugin.id}`, 'duplicate-policy-id');
    }
    this.plugins.set(plugin.id, plugin);
  }

  list(): readonly PlayerStrategyPlugin[] {
    return [...this.plugins.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  create(policyId: string, descriptor: EnsoDescriptor): PlayerStrategy {
    const plugin = this.plugins.get(policyId);
    if (!plugin) throw new PlayerContractError(`未注册的策略：${policyId}`, 'unknown-policy');
    if (!plugin.compatibleGames.includes(descriptor.id)) {
      throw new PlayerContractError(
        `策略 ${policyId} 不适用于游戏 ${descriptor.id}（兼容：${plugin.compatibleGames.join(', ')}）`,
        'policy-game-mismatch',
      );
    }
    let strategy: PlayerStrategy;
    try {
      strategy = plugin.create();
    } catch (error) {
      throw new PlayerContractError(`策略 ${policyId} 创建失败`, 'strategy-error', { cause: error });
    }
    if (typeof strategy.id !== 'string' || strategy.id !== plugin.id) {
      throw new PlayerContractError(
        `策略实例 id 与插件 id 不一致（插件 ${plugin.id}，实例 ${String(strategy.id)}）`,
        'policy-instance-mismatch',
      );
    }
    if (!Array.isArray(strategy.compatibleGames) || !strategy.compatibleGames.includes(descriptor.id)) {
      throw new PlayerContractError(
        `策略实例 ${strategy.id} 的 compatibleGames 不含游戏 ${descriptor.id}`,
        'policy-game-mismatch',
      );
    }
    return strategy;
  }
}
