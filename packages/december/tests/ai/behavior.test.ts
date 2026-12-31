import { describe, expect, it } from 'vitest';
import { AI_PRESETS, createBlackboard, updateAI } from '../../src/ai';
import { GameEngine } from '../../src/engine/core';
import { vec3 } from '../../src/types';
import { testLevel } from '../fixtures';

describe('确定性 AI', () => {
  it('检测视线内玩家并追击，脱离范围后清空目标', () => {
    const engine = new GameEngine(testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(96, 96, 32) },
      { id: 'e', type: 'enemy', pos: vec3(96, 32, 32) },
    ] }), 1 /* W-138 保原值: 原默认 seed=1 */);
    let state = updateAI(engine.state, 1 / 60);
    state = updateAI(state, 1 / 60);
    const enemy = state.entities.find(entity => entity.type === 'enemy')!;
    expect(enemy.ai?.targetId).toBe(state.playerId);
    expect(enemy.aiInput?.move.y).toBeGreaterThan(0);
    enemy.pos = vec3(96, 512, 32);
    state = updateAI({ ...state, entities: state.entities.map(item => item.id === enemy.id ? enemy : item) }, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.ai?.targetId).toBeUndefined();
  });

  it('低血量优先逃跑且相同输入得到相同结果', () => {
    const level = testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(96, 96, 32) },
      { id: 'e', type: 'enemy', pos: vec3(96, 32, 32) },
    ] });
    const a = new GameEngine(level, 42);
    const b = new GameEngine(level, 42);
    for (const engine of [a, b]) engine.state.entities.find(item => item.type === 'enemy')!.meta.aiType = 'coward';
    const first = updateAI(a.state, 1 / 60);
    const second = updateAI(b.state, 1 / 60);
    expect(first).toEqual(second);
    const enemy = first.entities.find(item => item.type === 'enemy')!;
    enemy.combat!.hp = 5;
    const fleeing = updateAI({ ...first, entities: first.entities.map(item => item.id === enemy.id ? enemy : item) }, 1 / 60).entities.find(item => item.id === enemy.id)!;
    expect(fleeing.aiInput?.dash).toBe(true);
    expect(fleeing.aiInput?.move.y).toBeLessThan(0);
  });

  it('行为权重固定且黑板实例隔离', () => {
    const a = createBlackboard();
    const b = createBlackboard();
    a.patrolPoints.push({ x: 1, y: 2 });
    expect(b.patrolPoints).toEqual([]);
    expect(AI_PRESETS.chaser!.map(item => item.name)).toEqual(['detect', 'chase']);
  });

  it('远程技能遵守 MP 与冷却，逃跑冲刺遵守冷却', () => {
    const level = testLevel({ spawnPoints: [
      { id: 'p', type: 'player', pos: vec3(96, 96, 32) },
      { id: 'e', type: 'enemy', pos: vec3(96, 32, 32) },
    ] });
    const engine = new GameEngine(level, 1 /* W-138 保原值: 原默认 seed=1 */);
    const enemy = engine.state.entities.find(item => item.type === 'enemy')!;
    enemy.meta.aiType = 'archer';
    enemy.skills = { special: { animation: 'attack', mp: 10, cooldown: 2 } };
    let state = updateAI(engine.state, 1 / 60);
    state = updateAI(state, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.aiInput?.special).toBe(true);
    enemy.combat!.cooldowns.special = 1;
    state = updateAI(state, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.aiInput?.special).toBe(false);
    enemy.combat!.cooldowns.special = 0;
    enemy.combat!.mp = 0;
    state = updateAI(state, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.aiInput?.special).toBe(false);

    enemy.meta.aiType = 'coward';
    enemy.combat!.hp = 5;
    state = updateAI(state, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.aiInput?.dash).toBe(true);
    enemy.combat!.cooldowns.dash = 1;
    state = updateAI(state, 1 / 60);
    expect(state.entities.find(item => item.id === enemy.id)?.aiInput?.dash).toBe(false);
  });
});
