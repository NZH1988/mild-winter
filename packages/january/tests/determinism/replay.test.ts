import { describe, expect, it } from 'vitest';
import { emptyInput, JAN_ENGINE_VERSION, vec3, type AnimationClip } from '../../src/types.js';
import { checksum, createPRNG, stableStringify } from '../../src/prng.js';
import { createArenaLevel, GameEngine } from '../../src/engine/core.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';
import { payloadOf, withPayload } from '../envelope-helpers.js';

/** W-148：断言错误码而非消息文本（消息文案不再是契约）。 */
function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

const customClip: AnimationClip = { name: 'custom', frames: 3, fps: 10, loop: true, events: [{ frame: 1, type: 'custom', data: { value: 7 } }] };

function createEngine() {
  return new GameEngine(createArenaLevel({ spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }] }), { clips: { ...DEFAULT_CLIPS, custom: customClip }, config: { moveSpeed: 7 }, seed: 42 });
}

describe('deterministic simulation', () => {
  it('produces identical checksums for identical input streams', () => {
    const a = createEngine();
    const b = createEngine();
    for (let frame = 0; frame < 240; frame++) {
      const input = { ...emptyInput(), move: { x: Math.sin(frame / 20), y: Math.cos(frame / 31) }, jump: frame === 20 || frame === 100, attack: frame === 50, timestamp: frame };
      a.step(input);
      b.step(input);
      expect(checksum(a.state)).toBe(checksum(b.state));
    }
  });

  it('canonicalizes object key order and normalizes negative zero', () => {
    // 【W-136（D-026 三）· 契约断言同步更新 + 理由】
    // 本文件原先断言的是 January **自带**的 `stableStringify`（非有限数→`'null'`、undefined→`'null'`、
    // filter 掉 undefined 键）。W-136 把它改为转发 shared 的显式标记口径，四条断言**逐条复核**：
    //   ① `stableStringify({ b: 2, a: 1 })` → `'{"a":1,"b":2}'`：键升序不变，shared 同样按键升序 ✅ 不变
    //   ② `checksum({ x: -0 }) === checksum({ x: 0 })`：`JSON.stringify(-0)` = `"0"`，与旧实现显式
    //      `Object.is(v,-0) ? 0 : v` 结果相同 ✅ 不变
    //   ③ `checksum({ a: [1,2] }) !== checksum({ a: [2,1] })`：数组**顺序敏感**，shared 逐元素归一化
    //      不排序数组 ✅ 不变
    //   ④（新增）坏值可区分：旧口径下 `checksum({v:Infinity}) === checksum({v:null})`（W-133 实测同为
    //      `1307797536`）；新口径下必须**不等**——这是本单的核心验收（验收 2）。
    expect(stableStringify({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(checksum({ x: -0 })).toBe(checksum({ x: 0 }));
    expect(checksum({ a: [1, 2] })).not.toBe(checksum({ a: [2, 1] }));

    // 新口径：坏值与 null 可区分（验收 2；旧口径此处全部相等）
    expect(checksum({ v: Number.POSITIVE_INFINITY })).not.toBe(checksum({ v: null }));
    expect(checksum({ v: Number.NaN })).not.toBe(checksum({ v: null }));
    expect(checksum({ v: undefined })).not.toBe(checksum({ v: null }));
    // 键存在但值为 undefined ≠ 键不存在（旧口径 filter 掉键，两者同值）
    expect(checksum({ v: undefined })).not.toBe(checksum({}));
  });

  it('keeps PRNG state portable and repeatable', () => {
    const a = createPRNG(123);
    const b = createPRNG(123);
    const values = Array.from({ length: 20 }, () => a.next());
    expect(values).toEqual(Array.from({ length: 20 }, () => b.next()));
    const state = a.getState();
    b.setState(state);
    expect(a.next()).toBe(b.next());
  });
});

describe('snapshots and replay', () => {
  it('restores custom clips, config and exact state', () => {
    const engine = createEngine();
    for (let i = 0; i < 30; i++) engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    const snapshot = engine.getSnapshot();
    const expected = checksum(engine.state);
    engine.step({ ...emptyInput(), move: { x: -1, y: 0 } });
    engine.config.moveSpeed = 1;
    engine.clips.custom!.frames = 99;
    engine.restoreSnapshot(snapshot);
    expect(checksum(engine.state)).toBe(expected);
    expect(engine.config.moveSpeed).toBe(7);
    expect(engine.clips.custom!.frames).toBe(3);
  });

  it('rejects duplicate and stale entity IDs without replacing live state', () => {
    const engine = createEngine();
    const before = checksum(engine.state);
    const duplicate = engine.getSnapshot();
    duplicate.state.entities.push(structuredClone(duplicate.state.entities[0]!));
    expect(() => engine.restoreSnapshot(duplicate)).toThrow(/entity/i);
    const stale = engine.getSnapshot();
    stale.state.nextEntityId = stale.state.entities[0]!.id;
    expect(() => engine.restoreSnapshot(stale)).toThrow(/nextEntityId/i);
    expect(checksum(engine.state)).toBe(before);
  });

  it('records and verifies a complete local replay', () => {
    const engine = createEngine();
    engine.startRecording();
    for (let frame = 0; frame < 180; frame++) {
      engine.step({ ...emptyInput(), move: { x: frame < 90 ? 1 : -1, y: 0 }, jump: frame === 10 || frame === 120, attack: frame === 60, timestamp: frame });
    }
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = checksum(engine.state);
    const verified = payloadOf(engine.replay(envelope));
    expect(verified.finalChecksum).toBe(final);
    expect(verified.inputs).toHaveLength(180);
    expect(verified.operations).toHaveLength(180);
    expect(verified.checksums).toEqual(replay.checksums);
    expect(verified.operationChecksums).toEqual(replay.operationChecksums);
  });

  it('replays queued input, variable advance batches and the initial accumulator exactly', () => {
    const engine = createEngine();
    engine.queueInput({ ...emptyInput(), move: { x: 1, y: 0 } });
    engine.startRecording();
    engine.advance(1.5 / 60);
    engine.queueInput({ ...emptyInput(), attack: true });
    engine.advance(0.5 / 60);
    engine.step({ ...emptyInput(), look: { x: 120, y: -30 } });
    engine.advance(1.25 / 60);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = checksum(engine.state);
    const accumulator = engine.state.accumulator;
    const verified = payloadOf(engine.replay(envelope));
    expect(verified.finalChecksum).toBe(final);
    expect(verified.accumulator).toBe(accumulator);
    expect(verified.operations?.map(operation => operation.type)).toEqual(['advance', 'input', 'advance', 'step', 'advance']);
  });

  it('replays hit-pause attempts without consuming an attack twice', () => {
    const immediateAttack: AnimationClip = {
      name: 'attack', frames: 4, fps: 12, loop: false, events: [], cancelInto: ['dash', 'hurt'],
      hitboxes: [{ id: 'slash', offset: vec3(0, 0, 1), size: vec3(1.2, 1.5, 1.6), damage: 20, knockback: vec3(3, 1, 3), hitPause: 2, hitStun: 8, guardStun: 10, flags: [], start: 0, end: 0 }],
    };
    const level = createArenaLevel({ spawnPoints: [
      { id: 'player', pos: vec3(0, 0.01, 0), type: 'player' },
      { id: 'enemy', pos: vec3(0, 0.01, 1.2), type: 'enemy', enemyId: 'grunt' },
    ] });
    const engine = new GameEngine(level, { seed: level.seed, clips: { ...DEFAULT_CLIPS, attack: immediateAttack }, aiBehaviors: [], winWhenEnemiesDefeated: false });
    const attackInput = { ...emptyInput(), attack: true };
    const neutral = emptyInput();
    engine.startRecording();
    engine.step(attackInput);
    engine.step(neutral);
    engine.step(neutral);
    engine.step(attackInput);
    engine.step(neutral);
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const final = checksum(engine.state);
    const hp = engine.state.entities.find(entity => entity.type === 'enemy')!.combat!.hp;
    expect(replay.inputs).toHaveLength(3);
    expect(hp).toBe(40);
    expect(payloadOf(engine.replay(envelope)).finalChecksum).toBe(final);
    expect(engine.state.entities.find(entity => entity.type === 'enemy')!.combat!.hp).toBe(hp);
  });

  it(`只接受精确 ${JAN_ENGINE_VERSION} 回放与快照，旧版和未来版均拒绝且不修改运行态`, () => {
    const engine = createEngine();
    engine.startRecording();
    engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    engine.step({ ...emptyInput(), attack: true });
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    const snapshot = engine.getSnapshot();
    const restored = createEngine();
    restored.step({ ...emptyInput(), move: { x: -1, y: 0 } });
    const before = checksum(restored.state);

    for (const version of ['0.5.2', '0.6.0']) {
      expectErrorCode(() => restored.replay(withPayload(envelope, { ...structuredClone(replay), version })), 'replay-version-unsupported');
      expect(checksum(restored.state)).toBe(before);

      const oldInitialSnapshot = structuredClone(replay);
      oldInitialSnapshot.initialSnapshot.version = version;
      expectErrorCode(() => restored.replay(withPayload(envelope, oldInitialSnapshot)), 'snapshot-invalid');
      expect(checksum(restored.state)).toBe(before);

      const mismatchedSnapshot = structuredClone(snapshot);
      mismatchedSnapshot.version = version;
      expectErrorCode(() => restored.restoreSnapshot(mismatchedSnapshot), 'snapshot-invalid');
      expect(checksum(restored.state)).toBe(before);
    }
  });

  it('detects replay tampering', () => {
    const engine = createEngine();
    engine.startRecording();
    for (let i = 0; i < 20; i++) engine.step({ ...emptyInput(), move: { x: 1, y: 0 } });
    const envelope = engine.stopRecording();
    const replay = payloadOf(envelope);
    replay.inputs[10]!.move.x = -1;
    expect(() => engine.replay(withPayload(envelope, replay))).toThrow(/checksum mismatch/i);
  });
});
