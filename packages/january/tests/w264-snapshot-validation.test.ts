/**
 * W-264 · 阶段十七 HB-02 · January 快照本体字段合法性。
 * 覆盖：state.time !== frame × fixedDt、snapshot.rpg.version !== RPG_VERSION
 * 在 validateSnapshot / restoreSnapshot 本体拒收，并带公共 code 与可诊断 message。
 */

import { describe, expect, it } from 'vitest';
import { createArenaLevel, GameEngine } from '../src/engine/core.js';
import { vec3 } from '../src/types.js';
import { RPG_VERSION } from '../src/rpg.js';

function setup(): GameEngine {
  const level = createArenaLevel({
    spawnPoints: [{ id: 'player', pos: vec3(0, 0.01, 0), type: 'player' }],
    triggers: [],
  });
  return new GameEngine(level, { seed: level.seed, aiBehaviors: [], winWhenEnemiesDefeated: false });
}

function caught(fn: () => unknown): { code?: string; canonicalCode?: string; message?: string } {
  try {
    fn();
  } catch (error) {
    return error as { code?: string; canonicalCode?: string; message?: string };
  }
  throw new Error('预期抛错但未抛');
}

describe('W-264 · January 快照本体字段校验', () => {
  it('合法快照仍可 validate/restore，state.time = frame × fixedDt 与 RPG_VERSION 不变', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt * 2);
    const snapshot = engine.getSnapshot();
    expect(snapshot.state.time).toBe(snapshot.state.frame * snapshot.config.fixedDt);
    expect(snapshot.rpg.version).toBe(RPG_VERSION);
    const target = setup();
    expect(() => target.validateSnapshot(snapshot)).not.toThrow();
    expect(() => target.restoreSnapshot(snapshot)).not.toThrow();
    expect(target.state.frame).toBe(snapshot.state.frame);
    expect(target.state.time).toBe(snapshot.state.time);
  });

  it('rejects state.time=123 (W-260 漏洞) via restoreSnapshot and validateSnapshot with snapshot-invalid', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    for (const invoke of [
      (bad: ReturnType<GameEngine['getSnapshot']>) => engine.validateSnapshot(bad),
      (bad: ReturnType<GameEngine['getSnapshot']>) => setup().restoreSnapshot(bad),
    ]) {
      const snapshot = structuredClone(engine.getSnapshot());
      snapshot.state.time = 123;
      const error = caught(() => invoke(snapshot));
      expect(error.code).toBe('snapshot-invalid');
      expect(error.canonicalCode).toBe('snapshot-invalid');
      expect(error.message).toContain('Snapshot time is invalid');
      expect(error.message).toContain('expected=');
      expect(error.message).toContain('got=123');
    }
  });

  it('rejects time drift +1e-12 (Dec 同式严格相等，不放宽 W-262 现有锚)', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const snapshot = structuredClone(engine.getSnapshot());
    snapshot.state.time += 1e-12;
    const error = caught(() => setup().restoreSnapshot(snapshot));
    expect(error.code).toBe('snapshot-invalid');
    expect(error.message).toContain('Snapshot time is invalid');
  });

  it('rejects snapshot.rpg.version=999.0.0 via restoreSnapshot and validateSnapshot', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const snapshot = structuredClone(engine.getSnapshot());
    (snapshot.rpg as { version: string }).version = '999.0.0';
    for (const invoke of [
      (bad: typeof snapshot) => engine.validateSnapshot(bad),
      (bad: typeof snapshot) => setup().restoreSnapshot(bad),
    ]) {
      const error = caught(() => invoke(snapshot));
      expect(error.code).toBe('snapshot-invalid');
      expect(error.canonicalCode).toBe('snapshot-invalid');
      expect(error.message).toContain('Snapshot RPG version is invalid');
      expect(error.message).toContain(RPG_VERSION);
      expect(error.message).toContain('999.0.0');
    }
  });

  it('rejects snapshot.rpg.config.version mismatch too (与 Dec fromSnapshot 对齐)', () => {
    const engine = setup();
    const snapshot = structuredClone(engine.getSnapshot());
    (snapshot.rpg.config as { version: string }).version = '999.0.0';
    const error = caught(() => setup().restoreSnapshot(snapshot));
    expect(error.code).toBe('snapshot-invalid');
    expect(error.message).toContain('Snapshot RPG version is invalid');
  });

  it('被拒快照不改运行态（restoreSnapshot 先校验再赋值）', () => {
    const engine = setup();
    engine.advance(engine.config.fixedDt);
    const target = setup();
    const before = target.state;
    const bad = structuredClone(engine.getSnapshot());
    bad.state.time = 123;
    expect(() => target.restoreSnapshot(bad)).toThrow();
    expect(target.state).toBe(before);
  });
});