import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { DEC_ENGINE_VERSION, PHYSICS_DT, type AIGameControlState, type AnimationClip, type InputFrame } from '../../src/types';
import { input, testLevel } from '../fixtures';
import { payloadOf, withPayload } from '../envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

function comboClip(name: string, nextClip?: string, comboWindowStart?: number): AnimationClip {
  return {
    name, frames: 4, fps: 60, loop: false, events: [], cancelInto: ['dash'],
    ...(nextClip ? { nextClip } : {}),
    ...(comboWindowStart !== undefined ? { comboWindowStart } : {}),
  };
}

describe('December 快照与回放', () => {
  it('同种子同输入得到完全相同的状态与校验和', () => {
    const level = testLevel();
    const a = new GameEngine(level, 2026);
    const b = new GameEngine(level, 2026);
    for (let i = 0; i < 120; i++) {
      const frame = input({ move: { x: Math.sin(i / 10), y: Math.cos(i / 13) }, jump: i % 37 === 0, attack: i % 41 === 0, guard: i % 37 < 10 });
      a.step(frame); b.step(frame);
    }
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(a.createSnapshot()).toEqual(b.createSnapshot());
  });

  it('快照与回放保留连击链和冲刺无敌状态', () => {
    const level = testLevel();
    const original = new GameEngine(level, 99);
    original.registerAnimation('attack', comboClip('attack', 'attack-2', 2));
    original.registerAnimation('attack-2', comboClip('attack-2', 'attack-3', 2));
    original.registerAnimation('attack-3', comboClip('attack-3'));
    const frames = Array.from({ length: 12 }, (_, index) => input({ attack: index <= 5, dash: index === 6 }));

    original.startReplayRecording();
    for (let index = 0; index < 2; index++) original.step(frames[index]!);
    const snapshot = original.createSnapshot();
    expect(snapshot.animationClips.attack).toMatchObject({ nextClip: 'attack-2', comboWindowStart: 2 });
    expect(snapshot.state.entities[0]!.anim).toMatchObject({ currentClip: 'attack', frame: 2, playing: true });

    const continued = new GameEngine(level, 99);
    continued.restoreSnapshot(snapshot);
    for (let index = 2; index < frames.length; index++) {
      original.step(frames[index]!);
      continued.step(frames[index]!);
    }
    expect(continued.createSnapshot()).toEqual(original.createSnapshot());
    expect(original.state.entities[0]!.anim.currentClip).toBe('dash');
    expect(original.state.entities[0]!.combat!.invulnTimer).toBeGreaterThan(0);

    const replay = original.stopRecording();
    const restored = new GameEngine(level, 99);
    restored.replay(replay);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
    expect(restored.computeChecksum()).toBe(payloadOf(replay).finalChecksum);
  });

  it('快照恢复后可继续模拟并得到一致结果', () => {
    const a = new GameEngine(testLevel(), 7);
    const b = new GameEngine(testLevel(), 7);
    for (let i = 0; i < 20; i++) a.step(input({ move: { x: 1, y: 0 } }));
    b.restoreSnapshot(a.createSnapshot());
    for (let i = 0; i < 30; i++) {
      const frame = input({ move: { x: 0, y: i % 2 }, jump: i === 5 });
      a.step(frame); b.step(frame);
    }
    expect(b.computeChecksum()).toBe(a.computeChecksum());
  });

  it('快照保留待消费的 AI 与注入输入，恢复后下一步一致', () => {
    const a = new GameEngine(testLevel(), 7);
    const b = new GameEngine(testLevel(), 7);
    a.equipWeapon(1, { magazineSize: 2, reserveAmmo: 2, reloadFrames: 2 });
    a.state.entities[0]!.weapon!.ammo = 0;
    a.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    a.injectInput(input({ reload: true }));
    const snapshot = a.createSnapshot();

    a.update(PHYSICS_DT);
    b.restoreSnapshot(snapshot);
    b.update(PHYSICS_DT);

    expect(b.computeChecksum()).toBe(a.computeChecksum());
    expect(b.state.entities[0]!.weapon!.reloadFramesRemaining).toBe(2);
    expect(b.state.entities[0]!.pos.x).toBeGreaterThan(64);
  });

  // W-126-B：原 act 驱动改为快照注入 aigameControl（簿记唯一写点是 restoreControl）。
  // 这条在验什么：注入的簿记经录制被原样写进回放数据（finalAigameControl），
  // replay 后由 restoreControl 复现、恢复实例与原机继续一致——回放读的就是 aigameControl 字段。
  const controlCases = [
    {
      label: 'held',
      controls: [{ held: ['right'] as string[], analogMove: { x: 0, y: 0 } }],
      expected: { held: ['right'] as string[], analogMove: { x: 0, y: 0 } },
    },
    {
      label: 'analog',
      controls: [{ held: [] as string[], analogMove: { x: 0.25, y: -0.5 } }],
      expected: { held: [] as string[], analogMove: { x: 0.25, y: -0.5 } },
    },
    {
      label: 'released',
      controls: [{ held: ['right'] as string[], analogMove: { x: 0, y: 0 } }, { held: [] as string[], analogMove: { x: 0, y: 0 } }],
      expected: { held: [] as string[], analogMove: { x: 0, y: 0 } },
    },
  ] as const;

  it.each(controlCases)('replays $label controls and continues identically after restore', ({ controls, expected }) => {
    const seed = (engine: GameEngine, value: AIGameControlState) => {
      const snapshot = engine.createSnapshot();
      snapshot.aigameControl = value;
      engine.restoreSnapshot(snapshot);
    };
    const level = testLevel();
    const original = new GameEngine(level, 99);
    const restored = new GameEngine(level, 99);
    original.startReplayRecording();
    for (const control of controls) {
      seed(original, control);
      original.step();
    }
    for (let i = 0; i < 3; i++) original.step();
    const envelope = original.stopRecording();
    const data = payloadOf(envelope);

    // 这条在验什么：簿记写入经录制出现在回放数据的 finalAigameControl 里（非空转：released 序列先经 held 变化）
    expect(data.aigameControls).toHaveLength(data.inputs.length);
    expect(data.finalAigameControl).toEqual(expected);
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());

    for (let i = 0; i < 6; i++) {
      original.step();
      restored.step();
    }
    // 这条在验什么：恢复实例与原机在无输入推进下保持 checksum 与快照一致（双方靠直接 step 达成，无少帧凑数）
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('merges AI input and injected input before subclass fixed-step adaptation', () => {
    class InputEngine extends GameEngine {
      readonly seen: InputFrame[] = [];

      protected override prepareFixedStepInput(frame: InputFrame): InputFrame {
        this.seen.push({ ...frame, move: { ...frame.move } });
        return frame;
      }
    }

    const engine = new InputEngine(testLevel(), 99);
    engine.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    engine.injectInput(input({ attack: true }));
    engine.update(PHYSICS_DT);

    expect(engine.seen).toHaveLength(1);
    expect(engine.seen[0]!.move).toEqual({ x: 1, y: 0 });
    expect(engine.seen[0]!.attack).toBe(true);
    expect(engine.state.time).toBe(PHYSICS_DT);
  });

  it('includes subclass fixed-step mutations in every replay checksum', () => {
    class ExtendedEngine extends GameEngine {
      protected override afterFixedStep(): void {
        this.state.stats.kills += 1;
      }
    }

    const original = new ExtendedEngine(testLevel(), 99);
    const restored = new ExtendedEngine(testLevel(), 99);
    original.startReplayRecording();
    for (let i = 0; i < 6; i++) original.step();
    const envelope = original.stopRecording();
    const data = payloadOf(envelope);

    expect(data.checksums).toHaveLength(7);
    expect(new Set(data.checksums).size).toBe(7);
    expect(original.state.stats.kills).toBe(6);
    restored.replay(envelope);
    expect(restored.state.stats.kills).toBe(6);
    expect(restored.computeChecksum()).toBe(data.finalChecksum);
  });

  it('keeps RPG checksums aligned when controls change between replay operations', () => {
    const level = testLevel();
    const original = new GameEngine(level, 99);
    const restored = new GameEngine(level, 99);
    original.startReplayRecording();
    // W-126-B：簿记驱动改为快照注入（原 act('right') / act({type:'move'}) 随透传面删除）；
    // 这条在验什么：RPG 操作间隔中的控制状态变化被逐操作录进 rpgAIGameControls，回放读取路径不变。
    const seed = (value: AIGameControlState) => {
      const snapshot = original.createSnapshot();
      snapshot.aigameControl = value;
      original.restoreSnapshot(snapshot);
    };
    seed({ held: ['right'], analogMove: { x: 0, y: 0 } });
    original.gainExperience(10);
    original.step();
    seed({ held: ['right'], analogMove: { x: 0.25, y: -0.5 } });
    original.gainExperience(20);
    const envelope = original.stopRecording();
    const data = payloadOf(envelope);

    expect(data.rpgAIGameControls).toEqual([
      { held: ['right'], analogMove: { x: 0, y: 0 } },
      { held: ['right'], analogMove: { x: 0.25, y: -0.5 } },
    ]);
    restored.replay(envelope);
    expect(restored.createSnapshot()).toEqual(original.createSnapshot());
  });

  it('rejects malformed control snapshots and replay control sequences', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    // W-126-B：簿记非平凡化改由快照注入（原 act('right') 随透传面删除）；
    // 这条在验什么：非法 held 值在 restoreSnapshot 与 replay 的控制状态校验处被拒。
    const seeded = engine.createSnapshot();
    seeded.aigameControl = { held: ['right'], analogMove: { x: 0, y: 0 } };
    engine.restoreSnapshot(seeded);
    const snapshot = engine.createSnapshot();
    const badSnapshot = structuredClone(snapshot);
    badSnapshot.aigameControl.held = ['fly'];
    expect(() => engine.restoreSnapshot(badSnapshot)).toThrow(/control state/);
    badSnapshot.aigameControl.held = new Array(1) as string[];
    expect(() => engine.restoreSnapshot(badSnapshot)).toThrow(/control state/);

    engine.startReplayRecording();
    engine.step();
    const envelope = engine.stopRecording();
    const data = payloadOf(envelope);
    const badControls = structuredClone(data);
    badControls.aigameControls[0]!.held = ['fly'];
    expect(() => engine.replay(withPayload(envelope, badControls))).toThrow(/control state/);
    badControls.aigameControls[0]!.held = new Array(1) as string[];
    expect(() => engine.replay(withPayload(envelope, badControls))).toThrow(/control state/);
    expect(() => engine.replay(withPayload(envelope, { ...data, aigameControls: [] }))).toThrow(/控制状态/);
    const missingBaseline = structuredClone(data) as Partial<typeof data>;
    delete missingBaseline.finalAigameResetBaseline;
    expect(() => engine.replay(withPayload(envelope, missingBaseline as typeof data))).toThrow(/重置基线/);
  });

  it('录制、回放并逐帧校验，接受高倍率多步余量', () => {
    const level = testLevel();
    const original = new GameEngine(level, 99);
    const replay = new GameEngine(level, 99);
    original.startReplayRecording();
    for (let i = 0; i < 20; i++) {
      original.injectInput(input({ move: { x: i % 2, y: 0 }, attack: i === 3 }));
      original.update(PHYSICS_DT * 4);
    }
    const envelope = original.stopRecording();
    const data = payloadOf(envelope);
    expect(data.accumulators.some(value => value >= PHYSICS_DT)).toBe(true);
    const final = original.computeChecksum();
    replay.replay(envelope);
    expect(replay.computeChecksum()).toBe(final);
    expect(replay.state).toEqual(original.state);
  });

  it(`只接受精确 ${DEC_ENGINE_VERSION} 回放与快照，旧版和未来版均拒绝且不修改运行态`, () => {
    const level = testLevel();
    const original = new GameEngine(level, 99);
    original.startReplayRecording();
    original.step(input());
    original.step(input({ move: { x: 1, y: 0 } }));
    const envelope = original.stopRecording();
    const data = payloadOf(envelope);
    const snapshot = original.createSnapshot();
    const restored = new GameEngine(level, 99);
    restored.step(input());
    const before = restored.computeChecksum();

    for (const version of ['0.7.0', '1.0.0']) {
      expectErrorCode(() => restored.replay(withPayload(envelope, { ...structuredClone(data), version })), 'replay-version-level-or-seed-mismatch');
      expect(restored.computeChecksum()).toBe(before);

      const oldInitialSnapshot = structuredClone(data);
      oldInitialSnapshot.initialSnapshot.version = version;
      expectErrorCode(() => restored.replay(withPayload(envelope, oldInitialSnapshot)), 'snapshot-version-mismatch');
      expect(restored.computeChecksum()).toBe(before);

      const mismatchedSnapshot = structuredClone(snapshot);
      mismatchedSnapshot.version = version;
      expectErrorCode(() => restored.restoreSnapshot(mismatchedSnapshot), 'snapshot-version-mismatch');
      expect(restored.computeChecksum()).toBe(before);
    }
  });

  it('拒绝篡改校验和、版本、长度和非法累加器', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    engine.startReplayRecording(); engine.step(input());
    const envelope = engine.stopRecording();
    const data = payloadOf(envelope);
    const replay = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    expectErrorCode(() => replay.replay(withPayload(envelope, { ...data, checksums: [...data.checksums.slice(0, -1), 0] })), 'replay-input-checksum-mismatch');
    expectErrorCode(() => replay.replay(withPayload(envelope, { ...data, version: 'bad' })), 'replay-version-level-or-seed-mismatch');
    expectErrorCode(() => replay.replay(withPayload(envelope, { ...data, accumulators: [Infinity] })), 'replay-accumulator-invalid');
    expectErrorCode(() => replay.replay(withPayload(envelope, { ...data, accumulators: [] })), 'replay-sequence-count-mismatch');
    expectErrorCode(() => replay.restoreSnapshot({ ...replay.createSnapshot(), version: 'bad' }), 'snapshot-version-mismatch');
  });
});
