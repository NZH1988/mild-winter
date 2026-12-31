import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/engine/core';
import { FightActionBuffer, FightMatch, canCancelMove } from '../src/combat/fighting';
import type { CancelContext, FightingOptions } from '../src/combat/fighting';
import type { InputFrame, LevelConfig } from '../src/types';
import { payloadOf } from './envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function makeLevel(): LevelConfig {
  return {
    id: 'fighting',
    name: 'Fighting',
    width: 1200,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [
      { id: 'p', pos: { x: 300, y: 100 }, type: 'player' },
      { id: 'e', pos: { x: 500, y: 100 }, type: 'enemy', enemyId: 'slime' },
    ],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 500 }, max: { x: 1200, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 1200, y: 600 } },
    cameraLerp: 0.1,
    music: '',
  };
}

function makeEngine(): GameEngine {
  const engine = new GameEngine({ level: makeLevel(), seed: 42 });
  for (const entity of engine.state.entities.values()) delete entity.ai;
  return engine;
}

function input(frame: number, button?: 'attack' | 'heavy' | 'skill1'): InputFrame {
  return {
    frame,
    buttons: (button ? {
      [button]: { pressed: true, released: false, held: true, heldFrames: 1 },
    } : {}) as InputFrame['buttons'],
    stick: { x: 0, y: 0 },
  };
}

function makeMatch(engine = makeEngine(), overrides: Partial<FightingOptions> = {}): FightMatch {
  return new FightMatch(engine, {
    opponentId: 'enemy_slime_0',
    introFrames: 0,
    roundResetFrames: 1,
    bestOf: 1,
    ...overrides,
  });
}

const hitContext: CancelContext = {
  frameIndex: 4,
  cancelWindow: true,
  lastAttackResult: 'hit',
  meter: 50,
};

describe('November 格斗控制层', () => {
  it('六帧动作缓冲按截止帧过期且保持先进先出', () => {
    const buffer = new FightActionBuffer(6);
    buffer.push('attack', false, 10);
    buffer.push('attack', true, 11);
    expect(buffer.consume(10, () => false)).toBeNull();
    expect(buffer.consume(16, () => true)).toEqual({ button: 'attack', held: false, expiresAt: 16 });
    expect(buffer.consume(17, () => true)).toEqual({ button: 'attack', held: true, expiresAt: 17 });
    expect(buffer.consume(18, () => true)).toBeNull();
  });

  it('取消规则同时校验动画、目标、窗口和命中条件', () => {
    const rule = {
      from: 'attack-light-1',
      to: ['attack-light-2'],
      window: [3, 6] as [number, number],
      conditions: [{ type: 'on-hit' as const }, { type: 'meter' as const, min: 40 }],
    };
    expect(canCancelMove(rule, 'attack-light-1', 'attack-light-2', hitContext)).toBe(true);
    expect(canCancelMove(rule, 'attack-light-1', 'attack-heavy', hitContext)).toBe(false);
    expect(canCancelMove(rule, 'attack-light-1', 'attack-light-2', { ...hitContext, frameIndex: 7 })).toBe(false);
    expect(canCancelMove(rule, 'attack-light-1', 'attack-light-2', { ...hitContext, lastAttackResult: 'whiff' })).toBe(false);
    expect(canCancelMove(rule, 'attack-light-1', 'attack-light-2', { ...hitContext, meter: 39 })).toBe(false);
  });

  it('普通受击锁定输入，但显式受击取消规则可恢复操作', () => {
    const engine = makeEngine();
    const match = makeMatch(engine, {
      moveMap: { skill1: 'getup' },
      cancelRules: [{
        from: 'hurt',
        to: ['getup'],
        window: [4, 8],
        conditions: [{ type: 'on-hit' }],
      }],
    });
    const player = match.player;
    player.anim.current = 'hurt';
    player.anim.frameIndex = 5;
    player.anim.lastAttackResult = 'hit';
    player.combat!.hitstunFrames = 8;
    expect(match.canActivate('skill1')).toBe(true);
    player.anim.lastAttackResult = 'whiff';
    expect(match.canActivate('skill1')).toBe(false);
  });

  it('命中取消把缓冲的轻攻击接到第二段', () => {
    const engine = makeEngine();
    const match = makeMatch(engine, {
      moveMap: { attack: 'attack-light-2' },
      cancelRules: [{
        from: 'attack-light-1',
        to: ['attack-light-2'],
        window: [2, 6],
        conditions: [{ type: 'on-hit' }],
      }],
    });
    const player = match.player;
    player.anim.current = 'attack-light-1';
    player.anim.frameIndex = 3;
    player.anim.lastAttackResult = 'hit';
    match.step(input(0, 'attack'));
    expect(player.anim.current).toBe('attack-light-2');
  });

  it('KO 结束回合并记录胜场，间隔后恢复满状态进入下一回合', () => {
    const engine = makeEngine();
    const match = makeMatch(engine, { bestOf: 3 });
    match.step();
    match.opponent.combat!.hp = 0;
    match.step();
    expect(match.state.phase).toBe('round-over');
    expect(match.state.history[0]).toMatchObject({ winnerId: 'player', reason: 'ko', round: 1 });
    expect(match.winsFor('player')).toBe(1);

    match.step();
    expect(match.state.phase).toBe('fighting');
    expect(match.state.round).toBe(2);
    expect(match.opponent.combat!.hp).toBe(match.opponent.combat!.maxHp);
    expect(match.player.combat!.hp).toBe(match.player.combat!.maxHp);
  });

  it('超时按剩余血量比例判胜，同比例判平', () => {
    const engine = makeEngine();
    const match = makeMatch(engine, { roundFrames: 1 });
    match.step();
    match.player.combat!.hp = 50;
    match.opponent.combat!.hp = 25;
    match.step();
    expect(match.state.history[0]).toMatchObject({ winnerId: null, reason: 'timeout' });
    expect(match.state.phase).toBe('match-over');
  });

  it('best-of 胜场达标后结束整场', () => {
    const engine = makeEngine();
    const match = makeMatch(engine, { bestOf: 3 });
    match.step();
    for (let round = 0; round < 2; round++) {
      match.opponent.combat!.hp = 0;
      match.step();
      if (round === 0) match.step();
    }
    expect(match.winsFor('player')).toBe(2);
    expect(match.state.phase).toBe('match-over');
    expect(match.state.matchWinnerId).toBe('player');
  });

  it('快照、回放和逐帧校验覆盖格斗状态与输入缓冲', () => {
    const original = makeMatch(makeEngine(), { bestOf: 3, introFrames: 2 });
    original.step();
    original.step();
    original.player.anim.current = 'attack-light-1';
    original.player.anim.frameIndex = 0;
    original.startRecording();
    original.step(input(3, 'attack'));
    for (let i = 4; i < 12; i++) original.step(input(i));
    const replay = original.stopRecording();

    const restored = makeMatch(makeEngine(), { bestOf: 3, introFrames: 2 });
    restored.replay(replay);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.state).toEqual(original.state);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('外部缓冲动作按输入边界记录并在回放中重建', () => {
    const original = makeMatch();
    original.startRecording();
    original.queueAction('attack', true);
    original.step(input(0));
    original.queueAction('heavy');
    const replay = original.stopRecording();

    const restored = makeMatch(makeEngine());
    restored.replay(replay);
    expect(replay.queueActions).toEqual([
      { beforeInput: 0, button: 'attack', held: true },
      { beforeInput: 1, button: 'heavy', held: false },
    ]);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('引擎原生回放记录并重建格斗目标动作', () => {
    const original = makeEngine();
    expectErrorCode(() => original.queueFightMove('enemy_slime_0', 'attack-light-2'), 'fighting-target-player-only');
    original.startReplayRecording();
    original.queueFightMove('player', 'attack-light-2');
    original.injectInput(input(0));
    original.update(1 / 60);
    const envelope = original.stopRecording();
    expect(payloadOf(envelope).controls).toContainEqual({
      tick: 0,
      type: 'fightMove',
      entityId: 'player',
      animationName: 'attack-light-2',
    });

    const restored = makeEngine();
    restored.replay(envelope);
    expect(restored.state.entities.get('player')!.anim.current).toBe('attack-light-2');
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
  });

  it('拒绝被篡改的格斗快照与回放校验和', () => {
    const match = makeMatch();
    const snapshot = match.createSnapshot();
    snapshot.state.scores[0]!.wins = 99;
    expectErrorCode(() => match.restoreSnapshot(snapshot), 'fighting-snapshot-checksum-mismatch');

    match.startRecording();
    match.step(input(0, 'attack'));
    const replay = match.stopRecording();
    replay.checksums[1] = (replay.checksums[1]! + 1) >>> 0;
    expectErrorCode(() => match.replay(replay), 'fighting-replay-checksum-mismatch');
  });
});
