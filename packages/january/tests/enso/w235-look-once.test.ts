/**
 * W-235 · January look 一次性连续输入（不随后续无关动作重放）
 *
 * 【旧行为（工单实测）】January 适配器的 `look` 是持久字段，每次 `pushInput` 都把旧值重放：
 * look 0.5 → 退 1 步 → jump 会额外转 yaw（-0.12），再 jump 再转（-0.25）——同一意图被重复消费。
 * 本文件钉住修复后的口径：look 是连续轴、消费一次即归零；同窗口与边沿/持续/move 互不覆盖；
 * 重复投递覆盖（最后值）；pressed:false 归零；captureControl 的 look 是「待消费值」（边界后归零）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine, createArenaLevel } from '../../src/index.js';
import { createJanuaryEnsoProvider } from '../../src/enso/index.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';
import { chase, attack, idle } from '../../src/ai/index.js';

type PlayerView = {
  grounded: boolean;
  aim: { viewYawRadians: number };
  velocity: { x: number; z: number };
};

function setup() {
  const level = createArenaLevel({ spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }] });
  const engine = new GameEngine(level, {
    seed: level.seed,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
  const provider = createJanuaryEnsoProvider(engine);
  for (let i = 0; i < 60 && playerView(provider).grounded !== true; i += 1) engine.step();
  return { engine, provider };
}

function playerView(provider: ReturnType<typeof createJanuaryEnsoProvider>): PlayerView {
  const player = provider.snapshot().state['player'] as Record<string, unknown>;
  const aim = player['aim'] as Record<string, unknown>;
  const velocity = player['velocity'] as Record<string, unknown>;
  return {
    grounded: player['grounded'] === true,
    aim: { viewYawRadians: aim['viewYawRadians'] as number },
    velocity: { x: velocity['x'] as number, z: velocity['z'] as number },
  };
}

const yawOf = (provider: ReturnType<typeof createJanuaryEnsoProvider>): number => playerView(provider).aim.viewYawRadians;
const lookXOfInput = (engine: GameEngine): number | undefined => {
  const input = (engine as unknown as { aigameInput?: { look?: { x: number } } }).aigameInput;
  return input?.look?.x;
};
const controlLook = (provider: ReturnType<typeof createJanuaryEnsoProvider>): { x: number; y: number } =>
  // W-238：captureControl 的输入态迁到 `input` 子对象（与 snapshot().state.input 同形）。
  provider.captureControl().input.look;

describe('W-235 · January look 一次性连续输入', () => {
  it('look 0.5 → 边界 → jump：jump 不再重放旧 look（yaw 不再额外转）', () => {
    const { engine, provider } = setup();
    expect(playerView(provider).grounded).toBe(true);
    const yaw0 = yawOf(provider);

    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    expect(controlLook(provider)).toEqual({ x: 0.5, y: 0 });
    expect(lookXOfInput(engine)).toBeCloseTo(50, 10);
    engine.step();
    const yaw1 = yawOf(provider);
    expect(Math.abs(yaw1 - yaw0), 'look 必须在下一次固定步边界生效一次（yaw 转动）').toBeGreaterThan(0.05);
    expect(controlLook(provider), '边界消费后待消费 look 归零').toEqual({ x: 0, y: 0 });

    // 旧行为：这里 pushInput 会把持久 this.look=0.5 再送一次 → yaw 再转 -0.12
    expect(provider.act({ kind: 'jump' })).toEqual({ ok: true });
    expect(lookXOfInput(engine)).toBe(0);
    engine.step();
    expect(yawOf(provider), 'jump 不得重放已消费的 look').toBe(yaw1);
    expect(playerView(provider).grounded, 'jump 本身必须生效').toBe(false);

    // 再一个 jump 也不重放（工单实测 -0.25 的第二次累积）
    expect(provider.act({ kind: 'jump' })).toEqual({ ok: true });
    engine.step();
    expect(yawOf(provider)).toBe(yaw1);
  });

  it('look 与 jump 同窗：互不覆盖（既转视角又起跳）', () => {
    const { engine, provider } = setup();
    const yaw0 = yawOf(provider);
    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'jump' })).toEqual({ ok: true });
    expect(lookXOfInput(engine)).toBeCloseTo(50, 10);
    engine.step();
    expect(yawOf(provider), '后到的 jump 不得吞掉 look').not.toBe(yaw0);
    expect(playerView(provider).grounded, '后到的 look 不得吞掉 jump').toBe(false);
  });

  it('look 重复投递同窗＝覆盖（最后值），与只投最后值逐字段相同', () => {
    const pair = setup();
    pair.provider.act({ kind: 'look', params: { x: 0.5, y: 0 } });
    pair.provider.act({ kind: 'look', params: { x: -0.25, y: 0 } });
    expect(controlLook(pair.provider)).toEqual({ x: -0.25, y: 0 });
    pair.engine.step();

    const single = setup();
    single.provider.act({ kind: 'look', params: { x: -0.25, y: 0 } });
    single.engine.step();

    expect(pair.provider.snapshot().state).toEqual(single.provider.snapshot().state);
  });

  it('look pressed:false 归零：同窗覆盖为零，不产生转向', () => {
    const { engine, provider } = setup();
    const yaw0 = yawOf(provider);
    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'look', params: { pressed: false } })).toEqual({ ok: true });
    expect(controlLook(provider)).toEqual({ x: 0, y: 0 });
    expect(lookXOfInput(engine)).toBe(0);
    engine.step();
    expect(yawOf(provider)).toBe(yaw0);
  });

  it('look 缺省 x/y＝0：不转（缺省按 0，不是回落到移动方向）', () => {
    const { engine, provider } = setup();
    const yaw0 = yawOf(provider);
    expect(provider.act({ kind: 'look' })).toEqual({ ok: true });
    expect(controlLook(provider)).toEqual({ x: 0, y: 0 });
    engine.step();
    expect(yawOf(provider)).toBe(yaw0);
  });

  it('look 与 move 同窗：互不覆盖（既转视角又获得水平速度）', () => {
    const { engine, provider } = setup();
    const yaw0 = yawOf(provider);
    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    expect(provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    engine.step();
    const view = playerView(provider);
    expect(view.aim.viewYawRadians, '后到的 move 不得吞掉 look').not.toBe(yaw0);
    expect(Math.hypot(view.velocity.x, view.velocity.z), '后到的 look 不得吞掉 move').toBeGreaterThan(0);
  });

  it('look 不随后续 move 重放', () => {
    const { engine, provider } = setup();
    provider.act({ kind: 'look', params: { x: 0.5, y: 0 } });
    engine.step();
    const yaw1 = yawOf(provider);
    expect(provider.act({ kind: 'move', params: { x: 0.5, y: 0 } })).toEqual({ ok: true });
    expect(lookXOfInput(engine)).toBe(0);
    engine.step();
    expect(yawOf(provider)).toBe(yaw1);
  });
});
