import { describe, expect, it } from 'vitest';
import {
  TurnBattle,
  type TurnBattleConfig,
  type TurnUnitConfig,
} from '../src/engine/turn-battle';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function unit(id: string, team: number, x: number, y: number, overrides: Partial<TurnUnitConfig> = {}): TurnUnitConfig {
  return {
    id,
    name: id,
    team,
    x,
    y,
    maxHp: 100,
    attack: 12,
    range: 3,
    speed: 3,
    initiative: 10,
    maxAp: 3,
    ...overrides,
  };
}

function config(overrides: Partial<TurnBattleConfig> = {}): TurnBattleConfig {
  return {
    width: 6,
    height: 5,
    units: [unit('hero', 0, 0, 0), unit('slime', 1, 4, 4)],
    blocked: ['2,2'],
    ...overrides,
  };
}

describe('December 确定性回合指挥', () => {
  it('先攻降序排列，同先攻按单位 ID 稳定排序', () => {
    const battle = new TurnBattle(config({
      units: [unit('z', 0, 0, 0, { initiative: 5 }), unit('a', 1, 4, 4, { initiative: 5 })],
    }));
    expect(battle.state.order).toEqual(['a', 'z']);
    expect(battle.state.activeUnitId).toBe('a');
  });

  it('移动按 AP 与移动力寻路，绕开墙和其他单位', () => {
    const battle = new TurnBattle(config({
      units: [
        unit('hero', 0, 0, 0, { maxAp: 4, speed: 4 }),
        unit('ally', 0, 1, 0, { initiative: 5 }),
        unit('slime', 1, 4, 4),
      ],
    }));
    const options = battle.availableMoves('hero');
    expect(options.some(move => move.x === 1 && move.y === 0)).toBe(false);
    expect(options.some(move => move.x === 2 && move.y === 2)).toBe(false);
    const route = options.find(move => move.x === 2 && move.y === 0);
    expect(route?.cost).toBe(4);
    expect(route?.path).toEqual([{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 0 }]);
  });

  it('移动消耗 AP，不可越界或踏入被占格', () => {
    const battle = new TurnBattle(config());
    expect(battle.submit({ type: 'move', unitId: 'hero', x: 1, y: 0 }).accepted).toBe(true);
    expect(battle.activeUnit?.ap).toBe(2);
    const before = battle.computeChecksum();
    expect(battle.submit({ type: 'move', unitId: 'hero', x: -1, y: 0 }).accepted).toBe(false);
    expect(battle.computeChecksum()).toBe(before);
  });

  it('攻击校验阵营、曼哈顿射程与墙体视线', () => {
    const battle = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 3, 0)],
      blocked: ['1,0'],
    }));
    expect(battle.hasLineOfSight({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false);
    expect(battle.submit({ type: 'attack', unitId: 'hero', targetId: 'slime' })).toMatchObject({
      accepted: false,
      reason: '目标超出射程或视线被遮挡',
    });

    const friendly = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('ally', 0, 1, 0), unit('slime', 1, 4, 4)],
    }));
    expect(friendly.submit({ type: 'attack', unitId: 'hero', targetId: 'ally' }).accepted).toBe(false);
  });

  it('防御减伤并持续到下一轮，受击后解除', () => {
    const battle = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 1, 0, { initiative: 5 })],
    }));
    battle.submit({ type: 'wait', unitId: 'hero' });
    expect(battle.submit({ type: 'guard', unitId: 'slime' }).accepted).toBe(true);
    expect(battle.state.round).toBe(2);
    const result = battle.submit({ type: 'attack', unitId: 'hero', targetId: 'slime' });
    expect(result.events).toContainEqual({ type: 'damage', unitId: 'hero', targetId: 'slime', amount: 6 });
    expect(battle.state.units.find(item => item.id === 'slime')).toMatchObject({ hp: 94, guarding: false });
  });

  it('击杀最后敌人立即获胜，玩家倒地立即失败', () => {
    const won = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 1, 0, { maxHp: 5 })],
    }));
    expect(won.submit({ type: 'attack', unitId: 'hero', targetId: 'slime' }).accepted).toBe(true);
    expect(won.state.phase).toBe('won');
    expect(won.state.activeUnitId).toBeNull();

    const lost = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0, { maxHp: 5, initiative: 5 }), unit('slime', 1, 1, 0)],
    }));
    lost.submit({ type: 'wait', unitId: 'hero' });
    lost.submit({ type: 'attack', unitId: 'slime', targetId: 'hero' });
    expect(lost.state.phase).toBe('lost');
  });

  it('击杀先攻序列中的后续单位后跳过死者继续行动', () => {
    const battle = new TurnBattle(config({
      units: [
        unit('hero', 0, 0, 0, { attack: 20 }),
        unit('slime-a', 1, 1, 0, { maxHp: 5, initiative: 9 }),
        unit('slime-b', 1, 4, 4, { initiative: 1 }),
      ],
    }));
    expect(battle.submit({ type: 'attack', unitId: 'hero', targetId: 'slime-a' }).accepted).toBe(true);
    expect(battle.submit({ type: 'wait', unitId: 'hero' }).accepted).toBe(true);
    expect(battle.state.activeUnitId).toBe('slime-b');
  });

  it('技能支持伤害、治疗与独立 AP 消耗', () => {
    const battle = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0, { maxHp: 50 }), unit('slime', 1, 1, 0)],
      skills: {
        mend: { id: 'mend', name: '治疗', apCost: 1, damage: 0, heal: 20, range: 2 },
        bolt: { id: 'bolt', name: '火球', apCost: 2, damage: 20, heal: 0, range: 3 },
      },
    }));
    battle.state.units[0]!.hp = 30;
    expect(battle.submit({ type: 'skill', unitId: 'hero', targetId: 'hero', skillId: 'mend' })).toMatchObject({
      accepted: true,
      events: [{ type: 'heal', amount: 20 }],
    });
    expect(battle.activeUnit?.ap).toBe(2);
    battle.submit({ type: 'skill', unitId: 'hero', targetId: 'slime', skillId: 'bolt' });
    expect(battle.state.units.find(item => item.id === 'slime')?.hp).toBe(80);
    expect(battle.state.activeUnitId).toBe('slime');
  });

  it('等待推进先攻序列，新回合重置 AP 与防御', () => {
    const battle = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('ally', 0, 2, 0, { initiative: 5 }), unit('slime', 1, 4, 4, { initiative: 1 })],
    }));
    battle.submit({ type: 'move', unitId: 'hero', x: 1, y: 0 });
    battle.submit({ type: 'wait', unitId: 'hero' });
    battle.submit({ type: 'wait', unitId: 'ally' });
    battle.submit({ type: 'wait', unitId: 'slime' });
    expect(battle.state.round).toBe(2);
    expect(battle.state.activeUnitId).toBe('hero');
    expect(battle.activeUnit?.ap).toBe(3);
  });

  it('actions 只返回当前单位可执行动作', () => {
    const battle = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 1, 0)],
    }));
    const actions = battle.actions();
    expect(actions).toContainEqual({ type: 'attack', unitId: 'hero', targetId: 'slime' });
    expect(actions).toContainEqual({ type: 'move', unitId: 'hero', x: 0, y: 1 });
    expect(actions.every(action => action.unitId === 'hero')).toBe(true);
    expect(battle.actions('slime')).toEqual([]);
  });

  it('非法命令不改变状态、AP 或回合', () => {
    const battle = new TurnBattle(config());
    const before = battle.createSnapshot();
    const result = battle.submit({ type: 'attack', unitId: 'slime', targetId: 'hero' });
    expect(result.accepted).toBe(false);
    expect(battle.createSnapshot()).toEqual(before);
    expect(battle.submit({ type: 'attack', unitId: 'hero', targetId: 'missing' }).accepted).toBe(false);
    expect(battle.createSnapshot()).toEqual(before);
  });

  it('快照可恢复且拒绝篡改', () => {
    const battle = new TurnBattle(config());
    battle.submit({ type: 'move', unitId: 'hero', x: 1, y: 0 });
    const snapshot = battle.createSnapshot();
    battle.submit({ type: 'wait', unitId: 'hero' });
    battle.restoreSnapshot(snapshot);
    expect(battle.createSnapshot()).toEqual(snapshot);

    snapshot.state.units[0]!.hp = 1;
    expectErrorCode(() => battle.restoreSnapshot(snapshot), 'turn-snapshot-checksum-mismatch');
  });

  it('命令回放逐帧校验一致并拒绝篡改', () => {
    const original = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 1, 0, { initiative: 5 })],
    }));
    original.startRecording();
    original.submit({ type: 'move', unitId: 'hero', x: 0, y: 1 });
    original.submit({ type: 'attack', unitId: 'hero', targetId: 'slime' });
    original.submit({ type: 'guard', unitId: 'slime' });
    const replay = original.stopRecording();

    const restored = new TurnBattle(config({
      units: [unit('hero', 0, 0, 0), unit('slime', 1, 1, 0, { initiative: 5 })],
    }));
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state).toEqual(original.state);

    replay.checksums[2] = (replay.checksums[2]! + 1) >>> 0;
    expectErrorCode(() => restored.replay(replay), 'turn-replay-command-checksum-mismatch');
  });

  it('拒绝重复占位、非法 AP、阻挡格与未知命令', () => {
    expectErrorCode(() => new TurnBattle(config({
      units: [unit('a', 0, 0, 0), unit('b', 1, 0, 0)],
    })), 'turn-unit-occupied');
    expectErrorCode(() => new TurnBattle(config({
      units: [unit('a', 0, 0, 0, { maxAp: 0 }), unit('b', 1, 4, 4)],
    })), 'turn-unit-ap-invalid');
    expectErrorCode(() => new TurnBattle(config({ blocked: ['0,0'] })), 'turn-unit-on-blocked-tile');
    expectErrorCode(() => new TurnBattle(config({ blocked: ['x,y'] })), 'turn-blocked-tile-invalid');
    expectErrorCode(() => new TurnBattle(config({
      skills: { key: { id: 'other', name: '技能', apCost: 1, damage: 1, heal: 0, range: 1 } },
    })), 'turn-skill-id-mismatch');

    const battle = new TurnBattle(config());
    const before = battle.computeChecksum();
    const invalid = { type: 'unknown', unitId: 'hero' } as unknown as import('../src/engine/turn-battle').TurnCommand;
    expect(battle.submit(invalid).accepted).toBe(false);
    expect(battle.submit(null as unknown as import('../src/engine/turn-battle').TurnCommand).accepted).toBe(false);
    expect(battle.computeChecksum()).toBe(before);
  });
});
