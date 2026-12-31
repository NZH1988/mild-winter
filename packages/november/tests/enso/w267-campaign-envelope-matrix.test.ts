/**
 * W-267 · 三引擎 Campaign 默认 codec / 信封统一（HB-06）矩阵
 *
 * 覆盖：三引擎单参 encode/decode 不再 TypeError、注入 codec 覆盖生效、
 * 非法 codec 有公共码、坏值（undefined）保留 message + 公共码、
 * W-264 外层完整性篡改拒绝、campaign 不复用 replay opt-out。
 */
import { describe, expect, it } from 'vitest';
import { GameEngine as NovemberEngine } from '../../src/engine/core.js';
import type { LevelConfig as NovLevelConfig } from '../../src/types.js';
import { encodeCampaignSnapshot as novEncode, decodeCampaignSnapshot as novDecode, type CampaignSnapshot as NovSnapshot } from '../../src/persistence.js';
import { GameEngine as DecemberEngine, vec3 as decemberVec3 } from '@mildwinter/december';
import type { IsoLevelConfig as DecLevelConfig } from '@mildwinter/december';
import { encodeCampaignSnapshot as decEncode, decodeCampaignSnapshot as decDecode, type CampaignSnapshot as DecSnapshot } from '@mildwinter/december';
import { GameEngine as JanuaryEngine, createArenaLevel } from '@mildwinter/january';
import { encodeCampaignSnapshot as janEncode, decodeCampaignSnapshot as janDecode, type CampaignSnapshot as JanSnapshot } from '@mildwinter/january';
import { DEFAULT_CLIPS } from '../../../january/src/animation/index.js';
import { chase, attack, idle } from '../../../january/src/ai/index.js';
import type { CampaignValueCodec } from '@mildwinter/shared/canonicalize';

function novemberLevel(): NovLevelConfig {
  return {
    id: 'w267', name: 'w267', width: 2000, height: 600, gravity: { x: 0, y: 1500 },
    spawnPoints: [{ id: 'player', pos: { x: 300, y: 100 }, type: 'player' }],
    staticColliders: [{
      id: 'ground', aabb: { min: { x: 0, y: 104 }, max: { x: 2000, y: 600 } },
      friction: 0.8, restitution: 0, oneWay: false, oneWayDir: 'up', surfaceType: 'ground',
    }],
    platforms: [], triggers: [], parallaxLayers: [],
    cameraBounds: { min: { x: 0, y: 0 }, max: { x: 2000, y: 600 } }, cameraLerp: 0.1, music: 'm',
  };
}

function decemberLevel(): DecLevelConfig {
  return {
    id: 1, name: 'w267', width: 8, height: 8, tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'player', type: 'player', pos: decemberVec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
}

interface EngineRig {
  readonly id: 'november' | 'december' | 'january';
  snapshot(): unknown;
  encode(snapshot: unknown, codec?: CampaignValueCodec): unknown;
  decode(value: unknown, codec?: CampaignValueCodec): unknown;
}

function novRig(): EngineRig {
  const engine = new NovemberEngine({ level: novemberLevel(), seed: 7 });
  return {
    id: 'november',
    snapshot: () => engine.createSnapshot(),
    encode: (snapshot, codec) => novEncode(snapshot as NovSnapshot, codec),
    decode: (value, codec) => novDecode(value, codec),
  };
}

function decRig(): EngineRig {
  const engine = new DecemberEngine(decemberLevel(), 42);
  return {
    id: 'december',
    snapshot: () => engine.createSnapshot(),
    encode: (snapshot, codec) => decEncode(snapshot as DecSnapshot, codec),
    decode: (value, codec) => decDecode(value, codec),
  };
}

function janRig(): EngineRig {
  const engine = new JanuaryEngine(createArenaLevel({
    spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }],
  }), {
    seed: 123, clips: { ...DEFAULT_CLIPS }, aiBehaviors: [chase, attack, idle ], winWhenEnemiesDefeated: false,
  });
  return {
    id: 'january',
    snapshot: () => engine.getSnapshot(),
    encode: (snapshot, codec) => janEncode(snapshot as JanSnapshot, codec),
    decode: (value, codec) => janDecode(value, codec),
  };
}

const RIGS = [novRig, decRig, janRig];

function catchError(fn: () => unknown): unknown {
  try { fn(); return undefined; } catch (error) { return error; }
}

describe('W-267 HB-06 · 三引擎 Campaign 信封矩阵', () => {
  for (const make of RIGS) {
    it(`${make().id}：单参 encode/decode 不再 TypeError，往返深相等且版本一致`, () => {
      const rig = make();
      const snapshot = rig.snapshot();
      const encoded = rig.encode(snapshot) as Record<string, unknown>;
      expect(encoded['integrityChecksum']).toBeTypeOf('number');
      expect(encoded['integrity']).toBeTypeOf('object');
      const decoded = rig.decode(encoded) as { version: string };
      expect(decoded).toEqual(snapshot);
      expect(decoded.version).toBe((snapshot as { version: string }).version);
    });

    it(`${make().id}：显式注入 codec 覆盖默认（ena/decode 各一次，往返等价）`, () => {
      const rig = make();
      const snapshot = rig.snapshot();
      const calls = { encode: 0, decode: 0 };
      const codec: CampaignValueCodec = {
        encode: (value) => { calls.encode += 1; return JSON.parse(JSON.stringify(value)); },
        decode: (value) => { calls.decode += 1; return JSON.parse(JSON.stringify(value)); },
      };
      const encoded = rig.encode(snapshot, codec);
      expect(calls.encode).toBe(1);
      expect(rig.decode(encoded, codec)).toEqual(snapshot);
      expect(calls.decode).toBe(1);
    });

    it(`${make().id}：非法 codec（null/空对象）→ 公共码 format-unsupported，不静默回退`, () => {
      const rig = make();
      const snapshot = rig.snapshot();
      for (const bad of [null, {}, { encode: () => 1 }]) {
        const error = catchError(() => rig.encode(snapshot, bad as unknown as CampaignValueCodec));
        expect(error, String(bad)).toBeInstanceOf(Error);
        expect((error as { code?: string }).code).toBe('format-unsupported');
      }
    });

    it(`${make().id}：坏值（undefined）保留 codec 原 message 并附 persistence-serialize-failed`, () => {
      const rig = make();
      const dirty = { ...(rig.snapshot() as object), extraBad: undefined };
      let caught: unknown;
      try { rig.encode(dirty); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain('undefined');
      expect((caught as { code?: string }).code).toBe('persistence-serialize-failed');
    });

    it(`${make().id}：W-264 外层完整性拒绝篡改（snapshot-checksum-mismatch）`, () => {
      const rig = make();
      const encoded = rig.encode(rig.snapshot()) as Record<string, unknown>;
      const tampered = { ...encoded, __tamper: 1 };
      const error = catchError(() => rig.decode(tampered));
      expect((error as { code?: string }).code).toBe('snapshot-checksum-mismatch');
    });
  }
});
