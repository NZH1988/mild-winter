import { readGlbFixture } from './glb-fixture.js';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { identityMat4 } from '../../src/math3d.js';
import { parseGLB, sampleCharacterModel } from '../../src/renderer/model.js';

/**
 * W-120（搬测试的路径适配）＋ W-261（冷备份自足）：
 * GLB 资产原在**仓外**（旧仓 orbit-hunter 游戏的 public/assets/models），W-261 已将测试实际用到的
 * 5 个 GLB＋manifest.json 逐字节复制入仓 `packages/january/tests/assets/orbit-hunter-models/`。
 * 默认走仓内 fixture，仍支持 JANUARY_MODEL_DIR 环境变量覆盖；资产缺失时**照旧抛错**（不静默 skip）。
 */
const MODEL_DIR = process.env.JANUARY_MODEL_DIR
  ?? resolve(process.cwd(), 'packages/january/tests/assets/orbit-hunter-models');

const load = (name: string): ArrayBuffer => {
  const bytes = readGlbFixture(MODEL_DIR, name);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

describe('January GLB articulated character models', () => {
  it.each(['orbit-ranger', 'orbit-drone', 'orbit-gunner', 'orbit-sentinel', 'orbit-overmind'])('parses original asset %s with five clips and valid meshes', name => {
    const model = parseGLB(load(name));
    expect([...model.clips.keys()].sort()).toEqual(['attack', 'death', 'hurt', 'idle', 'move']);
    expect(model.nodes.length).toBeGreaterThan(15);
    const meshes = model.nodes.filter(node => node.mesh !== undefined);
    expect(meshes.length).toBeGreaterThan(12);
    for (const node of meshes) {
      expect(node.mesh!.vertices.length % 8).toBe(0);
      expect(node.mesh!.indices.length % 3).toBe(0);
      expect(node.mesh!.indices.every(index => index < node.mesh!.vertices.length / 8)).toBe(true);
      expect(Array.from(node.mesh!.vertices).every(Number.isFinite)).toBe(true);
    }
  });

  it('samples hierarchical articulation and clamps one-shot death animation', () => {
    const model = parseGLB(load('orbit-ranger'));
    const idleA = sampleCharacterModel(model, 'idle', 0, identityMat4());
    const idleB = sampleCharacterModel(model, 'idle', 0.25, identityMat4());
    expect(idleA).toHaveLength(idleB.length);
    expect(idleA.some((part, index) => part.matrix.some((value, component) => Math.abs(value - idleB[index]!.matrix[component]!) > 1e-5))).toBe(true);
    const chest = idleA.find(part => part.node.name === 'chest-plate')!;
    expect(chest.matrix[13]).toBeGreaterThan(1.2);
    expect(chest.matrix[13]).toBeLessThan(1.4);
    expect(chest.matrix[14]).toBeCloseTo(0.25, 4);
    const death = sampleCharacterModel(model, 'death', 20, identityMat4());
    const deathEnd = sampleCharacterModel(model, 'death', 1.1, identityMat4());
    expect(death.map(part => Array.from(part.matrix))).toEqual(deathEnd.map(part => Array.from(part.matrix)));
  });

  it('applies the entity transform exactly once to every articulated part', () => {
    const model = parseGLB(load('orbit-ranger'));
    const entity = new Float32Array([
      -1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, -1, 0,
      0, 0.02, -12, 1,
    ]);
    const parts = sampleCharacterModel(model, 'idle', 0.2, entity);
    const chest = parts.find(part => part.node.name === 'chest-plate')!;
    expect(chest.matrix[12]).toBeCloseTo(0, 3);
    expect(chest.matrix[13]).toBeCloseTo(1.33, 4);
    expect(chest.matrix[14]).toBeCloseTo(-12.25, 4);
    expect(parts.every(part => part.matrix[15] === 1)).toBe(true);
  });

  it('adds grounded procedural strides, idle reset and a phase-independent air pose', () => {
    const model = parseGLB(load('orbit-ranger'));
    const idle = sampleCharacterModel(model, 'idle', 0, identityMat4());
    const stride = sampleCharacterModel(model, 'idle', 0, identityMat4(), { phase: Math.PI / 2, speed: 5.2, grounded: true, verticalVelocity: 0 });
    expect(stride.some((part, index) => part.matrix.some((value, component) => Math.abs(value - idle[index]!.matrix[component]!) > 1e-5))).toBe(true);
    const stopped = sampleCharacterModel(model, 'idle', 0, identityMat4(), { phase: Math.PI, speed: 0, grounded: true, verticalVelocity: 0 });
    expect(stopped.map(part => Array.from(part.matrix))).toEqual(idle.map(part => Array.from(part.matrix)));
    const airA = sampleCharacterModel(model, 'idle', 0, identityMat4(), { phase: 0, speed: 3, grounded: false, verticalVelocity: 6 });
    const airB = sampleCharacterModel(model, 'idle', 0, identityMat4(), { phase: 2, speed: 3, grounded: false, verticalVelocity: 6 });
    expect(airA.map(part => Array.from(part.matrix))).toEqual(airB.map(part => Array.from(part.matrix)));
  });

  it('rejects malformed headers and truncated chunks', () => {
    expect(() => parseGLB(new ArrayBuffer(4))).toThrow(/Invalid GLB/);
    const source = load('orbit-ranger');
    expect(() => parseGLB(source.slice(0, source.byteLength - 4))).toThrow(/Invalid GLB/);
    const badHeader = source.slice(0);
    new DataView(badHeader).setUint32(4, 1, true);
    expect(() => parseGLB(badHeader)).toThrow(/GLB 2.0/);
  });
});
