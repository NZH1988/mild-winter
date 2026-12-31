/**
 * W-235 · December look 是连续轴（不是边沿）：一次性消费、与边沿/持续/move 同窗互不覆盖
 *
 * 【旧行为】`EDGE_ACTIONS` 含 `look`（死成员，`act` 在 look 连续轴分支提前拦截）且 summary 写
 * 「边沿（…look…，按下当帧生效一次）」——误导 AI；且 act look 后同窗再投 jump 会把 look 覆盖掉
 * （与 `01 §4.4-5` 非冲突意图不互相覆盖相悖）。
 * 本文件钉住：look 走连续轴分支；消费一次即归零不重放；同窗与 jump/持续通投互不覆盖；
 * 重复投递覆盖（最后值）；pressed:false 归零；缺省 x/y 按 0。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core.js';
import { DecemberEnsoProvider } from '../../src/enso/index.js';
import { PHYSICS_DT, vec3 } from '../../src/types.js';
import { testLevel } from '../fixtures.js';

const STEP = PHYSICS_DT;

function setup() {
  const level = testLevel({ spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }] });
  const engine = new GameEngine(level, 7);
  const provider = new DecemberEnsoProvider(engine, { stepSeconds: STEP });
  for (let i = 0; i < 60 && playerView(provider).grounded !== true; i += 1) engine.step();
  return { engine, provider };
}

function playerView(provider: DecemberEnsoProvider): { grounded: boolean; facing: number } {
  const player = provider.snapshot().state['player'] as Record<string, unknown>;
  return { grounded: player['grounded'] === true, facing: player['facing'] as number };
}

const inputLook = (engine: GameEngine): { x: number; y: number } | undefined =>
  (engine as unknown as { aigameInput?: { look?: { x: number; y: number } } }).aigameInput?.look;

describe('W-235 · December look 连续轴与一次性消费', () => {
  it('look 与 jump 同窗：互不覆盖（既转身又起跳）', () => {
    const { engine, provider } = setup();
    expect(playerView(provider).grounded).toBe(true);
    expect(playerView(provider).facing).toBe(0);

    expect(provider.act({ kind: 'look', params: { x: 1, y: 0 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'jump' })).toEqual({ ok: true });
    // 未消费输入里 look 与 jump 都在场
    expect(inputLook(engine)).toEqual({ x: 1, y: 0 });
    expect((engine as unknown as { aigameInput?: { jump?: boolean } }).aigameInput?.jump).toBe(true);

    engine.step();
    const after = playerView(provider);
    expect(after.facing, '后到的 jump 不得吞掉 look（朝向=右=2）').toBe(2);
    expect(after.grounded, '后到的 look 不得吞掉 jump').toBe(false);
  });

  it('一次性消费：边界后 look 归零，不随后续无关动作重放', () => {
    const { engine, provider } = setup();
    provider.act({ kind: 'look', params: { x: 1, y: 0 } });
    engine.step();
    expect(playerView(provider).facing).toBe(2);
    expect(inputLook(engine), '边界消费后 aigameInput.look 必须已删键').toBeUndefined();

    // 后续 move 向左：朝向由 move 决定（6），不再被陈旧 look 覆盖回 2
    expect(provider.act({ kind: 'move', params: { x: -1, y: 0 } })).toEqual({ ok: true });
    expect(inputLook(engine), 'move 不得继承已消费的 look').toBeUndefined();
    engine.step();
    expect(playerView(provider).facing).toBe(6);
  });

  it('look 重复投递同窗＝覆盖（最后值）', () => {
    const pair = setup();
    pair.provider.act({ kind: 'look', params: { x: 1, y: 0 } });
    pair.provider.act({ kind: 'look', params: { x: -1, y: 0 } });
    expect(inputLook(pair.engine)).toEqual({ x: -1, y: 0 });
    pair.engine.step();

    const single = setup();
    single.provider.act({ kind: 'look', params: { x: -1, y: 0 } });
    single.engine.step();

    expect(playerView(pair.provider).facing).toBe(6);
    expect(pair.provider.snapshot().state).toEqual(single.provider.snapshot().state);
  });

  it('look pressed:false 归零：同窗覆盖为零，不产生转向', () => {
    const { engine, provider } = setup();
    provider.act({ kind: 'look', params: { x: 1, y: 0 } });
    expect(provider.act({ kind: 'look', params: { pressed: false } })).toEqual({ ok: true });
    expect(inputLook(engine)).toEqual({ x: 0, y: 0 });
    engine.step();
    expect(playerView(provider).facing).toBe(0);
  });

  it('look 缺省 x/y＝0：不转；显式非法值 → invalid-params 且不改已有 look', () => {
    const { engine, provider } = setup();
    expect(provider.act({ kind: 'look' })).toEqual({ ok: true });
    expect(inputLook(engine)).toEqual({ x: 0, y: 0 });
    engine.step();
    expect(playerView(provider).facing).toBe(0);

    provider.act({ kind: 'look', params: { x: 1, y: 0 } });
    for (const bad of [Number.NaN, Infinity, -Infinity, '1']) {
      expect(provider.act({ kind: 'look', params: { x: bad } }), String(bad)).toEqual({ ok: false, rejected: 'invalid-params' });
    }
    expect(inputLook(engine)).toEqual({ x: 1, y: 0 });
  });

  it('持续键/通投不吞 look：look→held(left)→boundary 仍转向', () => {
    const { engine, provider } = setup();
    provider.act({ kind: 'look', params: { x: 1, y: 0 } });
    provider.act({ kind: 'left' });
    engine.step();
    const view = playerView(provider);
    expect(view.facing, '后到的持续键不得吞掉 look').toBe(2);
  });
});
