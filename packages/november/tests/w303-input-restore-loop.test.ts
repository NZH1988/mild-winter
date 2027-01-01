/**
 * W-303 · K-47：NovemberEnsoProvider 持续输入态（held/analogMove）存读闭环回归测试
 *
 * 覆盖工单关键验收：
 *   1. ['right','guard','wait'] 含持续键 guard 的中间存读往返：只调 engine.restoreSnapshot(saved)
 *      （不调 provider.restoreControl）后继续同序列，与无中断参照逐帧/终局 deepEqual、checksum 一致；
 *      多次读同一快照幂等；
 *   2. 「按 A 键存档→按 B 键跑动→读 A 档」交叉污染：读档后不残留读档前 held/analogMove，且续跑与干净参照一致；
 *   3. 对照组 ['right','jump','right'] 行为保持相等；
 *   4. 持续方向键与模拟摇杆叠加（rawStick 精确重建 analogMove）、reset 清输入态与 restore 初始档清输入态。
 */
import { describe, expect, it } from 'vitest';
import type { EnsoAction } from '@mildwinter/enso';
import { GameEngine } from '../src/engine/core.js';
import type { LevelConfig } from '../src/types.js';
import { createNovemberEnsoProvider } from '../src/enso/index.js';

const DT = 1 / 60;
const SEED = 7;

function makeLevel(): LevelConfig {
  return {
    id: 'w303',
    name: 'w303',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground',
      aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8,
      restitution: 0,
      oneWay: false,
      oneWayDir: 'up',
      surfaceType: 'ground',
    }],
    platforms: [],
    triggers: [],
    parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } },
    cameraLerp: 0.1,
    music: 'm',
  };
}

interface Rig {
  readonly engine: GameEngine;
  readonly provider: ReturnType<typeof createNovemberEnsoProvider>;
  settle(): void;
  step(frames?: number): void;
  act(action: EnsoAction): void;
}

function makeRig(): Rig {
  const engine = new GameEngine({ level: makeLevel(), seed: SEED });
  const provider = createNovemberEnsoProvider(engine);
  return {
    engine,
    provider,
    settle: () => {
      for (let i = 0; i < 60; i += 1) {
        const player = provider.snapshot().state['player'] as { grounded?: boolean } | null;
        if (player?.grounded === true) break;
        engine.update(DT);
      }
    },
    step: (frames = 1) => {
      for (let i = 0; i < frames; i += 1) engine.update(DT);
    },
    act: (action) => {
      expect(provider.act(action), `动作 ${action.kind} 必须受理`).toEqual({ ok: true });
    },
  };
}

interface FrameRecord {
  readonly provider: string;
  readonly engine: string;
  readonly checksum: number;
}

function record(rig: Rig): FrameRecord {
  return {
    provider: JSON.stringify(rig.provider.snapshot()),
    engine: JSON.stringify(rig.engine.createSnapshot()),
    checksum: rig.engine.computeChecksum(),
  };
}

function inputOf(rig: Rig): { held: string[]; move: { x: number; y: number }; look: { x: number; y: number } } {
  const state = rig.provider.snapshot().state as Record<string, unknown>;
  return state['input'] as { held: string[]; move: { x: number; y: number }; look: { x: number; y: number } };
}

describe('W-303 · NovemberEnsoProvider 持续输入态存读闭环', () => {
  it("['right','guard','wait'] 中间只恢复引擎快照：逐帧/终局与无中断参照 deepEqual、checksum 一致，多次读档幂等", () => {
    const reference = makeRig();
    reference.settle();
    reference.act({ kind: 'right' });
    reference.step(3);
    reference.act({ kind: 'guard' });
    reference.step(3);

    const savedEngine = reference.engine.createSnapshot();
    const savedChecksum = reference.engine.computeChecksum();
    const savedProvider = JSON.stringify(reference.provider.snapshot());

    const continuation: ReadonlyArray<{ action?: EnsoAction; frames: number }> = [
      { action: { kind: 'wait' }, frames: 4 },
      { action: { kind: 'right', params: { pressed: false } }, frames: 3 },
      { action: { kind: 'guard', params: { pressed: false } }, frames: 2 },
      { action: { kind: 'right' }, frames: 2 },
      { action: { kind: 'jump' }, frames: 2 },
    ];
    const expected: FrameRecord[] = [];
    for (const segment of continuation) {
      if (segment.action) reference.act(segment.action);
      for (let i = 0; i < segment.frames; i += 1) {
        reference.step();
        expected.push(record(reference));
      }
    }

    const loaded = makeRig();
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.step(3);
    loaded.act({ kind: 'guard' });
    loaded.step(3);
    expect(JSON.stringify(loaded.engine.createSnapshot()), '存档点引擎快照与参照逐字节一致').toBe(JSON.stringify(savedEngine));
    expect(JSON.stringify(loaded.provider.snapshot()), '存档点协议快照与参照逐字节一致').toBe(savedProvider);

    // 走到 B：读档前把引擎与 Provider 的输入态都弄脏
    loaded.act({ kind: 'left' });
    loaded.act({ kind: 'up' });
    loaded.act({ kind: 'move', params: { x: 0.8, y: -0.3 } });
    loaded.step(4);
    expect(inputOf(loaded).held).toEqual(['guard', 'left', 'right', 'up']);

    // 只恢复引擎快照（不调用 restoreControl）
    loaded.engine.restoreSnapshot(savedEngine);
    expect(loaded.engine.computeChecksum()).toBe(savedChecksum);
    const firstRead = loaded.provider.snapshot();
    const secondRead = loaded.provider.snapshot();
    expect(secondRead, '多次读同一快照幂等').toEqual(firstRead);
    expect(JSON.stringify(firstRead), '读档后协议快照回到存档点').toBe(savedProvider);
    expect(inputOf(loaded), '读档后不残留读档前 held/move').toEqual({ held: ['guard', 'right'], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } });

    // 再弄脏并重复读同一快照，仍然幂等
    loaded.act({ kind: 'left' });
    loaded.step(2);
    loaded.engine.restoreSnapshot(savedEngine);
    expect(JSON.stringify(loaded.provider.snapshot())).toBe(savedProvider);
    loaded.engine.restoreSnapshot(savedEngine);
    expect(JSON.stringify(loaded.provider.snapshot())).toBe(savedProvider);

    // 继续同序列：逐帧比对引擎快照/协议快照/checksum
    let index = 0;
    for (const segment of continuation) {
      if (segment.action) loaded.act(segment.action);
      for (let i = 0; i < segment.frames; i += 1) {
        loaded.step();
        expect(record(loaded), `续跑第 ${index + 1} 帧必须与无中断参照一致`).toEqual(expected[index]);
        index += 1;
      }
    }
    expect(index).toBe(expected.length);
    expect(loaded.engine.computeChecksum()).toBe(reference.engine.computeChecksum());
  });

  it('交叉污染：按 A 键存档→按 B 键跑动→读 A 档，不残留读档前按键与摇杆，续跑与干净参照一致', () => {
    const reference = makeRig();
    reference.settle();
    reference.act({ kind: 'right' });
    reference.step(2);
    reference.act({ kind: 'guard' });
    reference.step(2);
    reference.act({ kind: 'move', params: { x: 0.7, y: -0.4 } });
    reference.step(2);
    const savedEngine = reference.engine.createSnapshot();
    const savedInput = inputOf(reference);
    expect(savedInput).toEqual({ held: ['guard', 'right'], move: { x: 0.7, y: -0.4 }, look: { x: 0, y: 0 } });

    reference.act({ kind: 'wait' });
    reference.step(3);
    const expected = record(reference);

    const loaded = makeRig();
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.step(2);
    loaded.act({ kind: 'guard' });
    loaded.step(2);
    loaded.act({ kind: 'move', params: { x: 0.7, y: -0.4 } });
    loaded.step(2);
    expect(JSON.stringify(loaded.engine.createSnapshot())).toBe(JSON.stringify(savedEngine));
    expect(inputOf(loaded)).toEqual(savedInput);

    // B 路径：松开 A 档按键并改按完全不同的键与摇杆跑动
    loaded.act({ kind: 'right', params: { pressed: false } });
    loaded.act({ kind: 'guard', params: { pressed: false } });
    loaded.act({ kind: 'left' });
    loaded.act({ kind: 'down' });
    loaded.act({ kind: 'move', params: { x: -0.9, y: 0.8 } });
    loaded.step(5);
    expect(inputOf(loaded)).toEqual({ held: ['down', 'left'], move: { x: -0.9, y: 0.8 }, look: { x: 0, y: 0 } });

    // 读回 A 档：旧 left/down/负摇杆不得残留
    loaded.engine.restoreSnapshot(savedEngine);
    expect(inputOf(loaded), '读档后只保留 A 档的 held/move').toEqual(savedInput);
    loaded.act({ kind: 'wait' });
    loaded.step(3);
    expect(record(loaded)).toEqual(expected);
  });

  it("对照组 ['right','jump','right']：中间存读往返行为保持相等", () => {
    const reference = makeRig();
    reference.settle();
    reference.act({ kind: 'right' });
    reference.step(2);
    reference.act({ kind: 'jump' });
    reference.step(2);
    const savedEngine = reference.engine.createSnapshot();
    reference.act({ kind: 'right' });
    reference.step(4);
    const expected = record(reference);

    const loaded = makeRig();
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.step(2);
    loaded.act({ kind: 'jump' });
    loaded.step(2);
    expect(JSON.stringify(loaded.engine.createSnapshot())).toBe(JSON.stringify(savedEngine));

    loaded.act({ kind: 'left' });
    loaded.step(3);
    loaded.engine.restoreSnapshot(savedEngine);
    expect(inputOf(loaded).held).toEqual(['right']);
    loaded.act({ kind: 'right' });
    loaded.step(4);
    expect(record(loaded)).toEqual(expected);
  });

  it('方向键 + 模拟摇杆叠加（归一化超过 1）：恢复后 analogMove 原值不丢，续跑一致', () => {
    const reference = makeRig();
    reference.settle();
    reference.act({ kind: 'right' });
    reference.act({ kind: 'guard' });
    reference.act({ kind: 'move', params: { x: 0.9, y: -0.8 } });
    reference.step(3);
    const savedEngine = reference.engine.createSnapshot();
    const savedInput = inputOf(reference);
    expect(savedInput).toEqual({ held: ['guard', 'right'], move: { x: 0.9, y: -0.8 }, look: { x: 0, y: 0 } });

    reference.act({ kind: 'wait' });
    reference.step(4);
    const expected = record(reference);

    const loaded = makeRig();
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.act({ kind: 'guard' });
    loaded.act({ kind: 'move', params: { x: 0.9, y: -0.8 } });
    loaded.step(3);
    loaded.act({ kind: 'left' });
    loaded.act({ kind: 'move', params: { x: -1, y: 1 } });
    loaded.step(3);
    loaded.engine.restoreSnapshot(savedEngine);
    expect(inputOf(loaded)).toEqual(savedInput);
    loaded.act({ kind: 'wait' });
    loaded.step(4);
    expect(record(loaded)).toEqual(expected);
  });

  it('reset({seed}) 与恢复初始快照都清空持续输入态；reset 后与全新一局逐帧一致', () => {
    const reference = makeRig();
    reference.settle();
    reference.act({ kind: 'right' });
    reference.step(3);
    reference.act({ kind: 'wait' });
    reference.step(2);
    const expected = record(reference);

    const loaded = makeRig();
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.act({ kind: 'guard' });
    loaded.act({ kind: 'move', params: { x: 0.5, y: 0.2 } });
    loaded.step(5);
    loaded.provider.reset({ seed: SEED });
    expect(inputOf(loaded)).toEqual({ held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } });
    loaded.settle();
    loaded.act({ kind: 'right' });
    loaded.step(3);
    loaded.act({ kind: 'wait' });
    loaded.step(2);
    expect(record(loaded)).toEqual(expected);

    // 恢复开局快照（aigameInput 为空）同样清空残留输入态
    const clean = makeRig();
    clean.settle();
    clean.act({ kind: 'right' });
    clean.act({ kind: 'guard' });
    clean.act({ kind: 'move', params: { x: 0.5, y: 0.2 } });
    clean.step(3);
    const initial = new GameEngine({ level: makeLevel(), seed: SEED }).createSnapshot();
    clean.engine.restoreSnapshot(initial);
    expect(inputOf(clean)).toEqual({ held: [], move: { x: 0, y: 0 }, look: { x: 0, y: 0 } });
    clean.act({ kind: 'wait' });
    clean.step(1);
    const fresh = makeRig();
    fresh.act({ kind: 'wait' });
    fresh.step(1);
    expect(record(clean)).toEqual(record(fresh));
  });
});
