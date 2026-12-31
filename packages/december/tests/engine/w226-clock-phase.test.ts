/**
 * W-226 · December 逻辑时钟与指纹相位
 *
 * 覆盖：
 *   A-1  整数逻辑步计数（≥100,000 步不漂；reset / restoreSnapshot / replay 恢复路径）；
 *   N-2  accumulator 边界归一化（等价调用同 checksum；不同真实相位仍可区分；
 *        accumulator 保留在 checksum 中不被剔除）；
 *   N-2  超 maxSubSteps 的 discard 溢出策略与小数余量；
 *   N-2  step() 与 update(dt) 混用规则（非边界响亮报错，边界合法）。
 */

import { describe, expect, it } from 'vitest';
import { GameEngine } from '../../src/engine/core';
import { DecemberEnsoProvider } from '../../src/enso/index.js';
import { PHYSICS_DT } from '../../src/types';
import type { RpgConfigOptions } from '../../src/rpg';
import { input, testLevel } from '../fixtures';

const STEP = PHYSICS_DT;

function setup(seed = 7) {
  const engine = new GameEngine(testLevel(), seed);
  const provider = new DecemberEnsoProvider(engine, { stepSeconds: STEP });
  return { engine, provider };
}

function expectErrorCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}

describe('W-226 · A-1 整数逻辑时钟', () => {
  it('连跑 100,000 步 frame 不漂（含旧失效点 22,785），time 与 frame 一致；restoreSnapshot 续跑不丢帧', () => {
    const engine = new GameEngine(testLevel(), 7);
    const provider = new DecemberEnsoProvider(engine, { stepSeconds: STEP });
    const checkpoints = new Set([1, 22785, 50000, 100000]);

    for (let i = 1; i <= 100000; i++) {
      engine.update(STEP);
      if (checkpoints.has(i)) {
        expect(engine.state.frame).toBe(i);
        expect(provider.snapshot().frame).toBe(i);
        expect(engine.state.time).toBe(i * STEP);
      }
    }
    expect(engine.state.frame).toBe(100000);
    expect(provider.snapshot().frame).toBe(100000);

    const restored = new GameEngine(testLevel(), 7);
    restored.restoreSnapshot(engine.createSnapshot());
    const restoredProvider = new DecemberEnsoProvider(restored, { stepSeconds: STEP });
    expect(restored.state.frame).toBe(100000);
    expect(restored.state.time).toBe(100000 * STEP);
    expect(restoredProvider.snapshot().frame).toBe(100000);
    restored.update(STEP);
    expect(restored.state.frame).toBe(100001);
    expect(restoredProvider.snapshot().frame).toBe(100001);
  });

  it('Provider.reset 回到整数帧 0，重新推进后帧号仍准确', () => {
    const { engine, provider } = setup();
    for (let i = 0; i < 10; i++) engine.step();
    expect(provider.snapshot().frame).toBe(10);

    provider.reset();
    expect(engine.state.frame).toBe(0);
    expect(engine.state.time).toBe(0);
    expect(provider.snapshot().frame).toBe(0);

    engine.step();
    expect(engine.state.frame).toBe(1);
    expect(provider.snapshot().frame).toBe(1);
  });

  it('replay 恢复路径保持整数 frame 且逐帧校验通过（含半步相位记录与边界单步）', () => {
    const original = new GameEngine(testLevel(), 7);
    original.startReplayRecording();
    for (let i = 0; i < 20; i++) original.update(STEP);
    original.update(STEP * 1.5); // 1 步 + 0.5 步相位
    original.update(STEP * 0.5); // 补到边界再走 1 步
    for (let i = 0; i < 5; i++) original.step();
    const envelope = original.stopRecording();
    expect(original.state.frame).toBe(27);

    const restored = new GameEngine(testLevel(), 7);
    const restoredProvider = new DecemberEnsoProvider(restored, { stepSeconds: STEP });
    expect(() => restored.replay(envelope)).not.toThrow();
    expect(restored.state.frame).toBe(27);
    expect(restoredProvider.snapshot().frame).toBe(27);
    expect(restored.computeChecksum()).toBe(original.computeChecksum());
  });

  it('快照校验拒绝缺失或非整数的 frame（旧形快照按重置窗口径拒收）', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.step();
    const snapshot = engine.createSnapshot();

    const missing = structuredClone(snapshot);
    delete (missing.state as { frame?: number }).frame;
    expect(() => engine.restoreSnapshot(missing)).toThrow();

    const fractional = structuredClone(snapshot);
    (fractional.state as { frame?: number }).frame = 1.5;
    expect(() => engine.restoreSnapshot(fractional)).toThrow();

    const negative = structuredClone(snapshot);
    (negative.state as { frame?: number }).frame = -1;
    expect(() => engine.restoreSnapshot(negative)).toThrow();

    // state.time 必须等于 frame × fixedDt（时间由整数帧派生，不接受时钟与帧不一致的快照）
    const inconsistent = structuredClone(snapshot);
    (inconsistent.state as { time?: number }).time = 123;
    expect(() => engine.restoreSnapshot(inconsistent)).toThrow();
  });
});

describe('W-226 · N-2 指纹相位与边界归一化', () => {
  it('update(5*dt) 与 5 次 update(dt) 逻辑等价时 checksum / 快照完全一致', () => {
    const a = new GameEngine(testLevel(), 7);
    const b = new GameEngine(testLevel(), 7);
    a.update(STEP * 5);
    for (let i = 0; i < 5; i++) b.update(STEP);

    expect(a.state.frame).toBe(5);
    expect(b.state.frame).toBe(5);
    expect(a.state.accumulator).toBe(0);
    expect(b.state.accumulator).toBe(0);
    expect(a.state.time).toBe(b.state.time);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
    expect(a.createSnapshot()).toEqual(b.createSnapshot());
  });

  it('带真实输入（边沿注入 / 持续 AI 输入）的等价调用 checksum 仍一致', () => {
    const edgeA = new GameEngine(testLevel(), 7);
    const edgeB = new GameEngine(testLevel(), 7);
    edgeA.injectInput(input({ jump: true }));
    edgeB.injectInput(input({ jump: true }));
    edgeA.update(STEP * 5);
    for (let i = 0; i < 5; i++) edgeB.update(STEP);
    expect(edgeA.state.frame).toBe(5);
    expect(edgeA.state.accumulator).toBe(0);
    expect(edgeA.computeChecksum()).toBe(edgeB.computeChecksum());

    const moveA = new GameEngine(testLevel(), 7);
    const moveB = new GameEngine(testLevel(), 7);
    moveA.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    moveB.setAIGameInput(input({ move: { x: 1, y: 0 } }));
    moveA.update(STEP * 5);
    for (let i = 0; i < 5; i++) moveB.update(STEP);
    expect(moveA.state.frame).toBe(5);
    expect(moveA.state.accumulator).toBe(0);
    expect(moveA.computeChecksum()).toBe(moveB.computeChecksum());
  });

  it('反例：真实半步相位差仍被 checksum 区分（accumulator 保留在指纹内）', () => {
    const a = new GameEngine(testLevel(), 7);
    const b = new GameEngine(testLevel(), 7);
    a.update(STEP);
    b.update(STEP * 1.5);

    expect(a.state.frame).toBe(1);
    expect(b.state.frame).toBe(1);
    expect(a.state.accumulator).toBe(0);
    expect(b.state.accumulator).toBeCloseTo(STEP / 2, 12);
    expect(b.state.accumulator).toBeGreaterThan(0);
    expect(b.computeChecksum()).not.toBe(a.computeChecksum());

    // 相位真实影响下一步：b 已欠半步，再补半步就推进；a 只积到半步。
    a.update(STEP * 0.5);
    b.update(STEP * 0.5);
    expect(a.state.frame).toBe(1);
    expect(b.state.frame).toBe(2);

    // a 补完剩余半步后两者到达同一逻辑状态，checksum 重新相等。
    a.update(STEP * 0.5);
    expect(a.state.frame).toBe(2);
    expect(a.state.accumulator).toBe(0);
    expect(a.computeChecksum()).toBe(b.computeChecksum());
  });

  it('超 maxSubSteps 采用 discard 策略：丢整步、保留小数余量、不积压补跑', () => {
    const engine = new GameEngine(testLevel(), 7); // 默认 maxSubSteps = 8
    engine.update(STEP * 60);
    expect(engine.state.frame).toBe(8);
    expect(engine.state.accumulator).toBe(0);
    expect(engine.state.time).toBe(8 * STEP);

    // 被丢弃的 52 个整步不会在后续 update 里积压补跑
    engine.update(0);
    expect(engine.state.frame).toBe(8);
    engine.update(STEP);
    expect(engine.state.frame).toBe(9);

    const phased = new GameEngine(testLevel(), 7);
    phased.update(STEP * 60 + STEP * 0.25);
    expect(phased.state.frame).toBe(8);
    expect(phased.state.accumulator).toBeCloseTo(STEP * 0.25, 12);
    expect(phased.state.accumulator).toBeLessThan(STEP);

    // 保留的 0.25 步余量不丢：再补 0.75 步恰好推进一步（不是补 52 步）
    phased.update(STEP * 0.75);
    expect(phased.state.frame).toBe(9);
    expect(phased.state.accumulator).toBe(0);
  });

  it('step() 与 update(dt) 混用规则：非边界响亮报错且不改状态；边界可安全交替', () => {
    const engine = new GameEngine(testLevel(), 7);
    engine.update(STEP * 0.5);
    expect(engine.state.frame).toBe(0);
    expect(engine.state.accumulator).toBeCloseTo(STEP * 0.5, 12);

    expectErrorCode(() => engine.step(), 'step-phase-misaligned');
    expect(engine.state.frame).toBe(0);
    expect(engine.state.time).toBe(0);
    expect(engine.state.accumulator).toBeCloseTo(STEP * 0.5, 12);

    // 补完当前步边界后，step() 合法
    engine.update(STEP * 0.5);
    expect(engine.state.frame).toBe(1);
    expect(engine.state.accumulator).toBe(0);
    engine.step();
    expect(engine.state.frame).toBe(2);

    // 边界上 update 与 step 交替不产生相位错位
    engine.update(STEP);
    expect(engine.state.frame).toBe(3);
    expect(engine.state.accumulator).toBe(0);
    engine.step();
    expect(engine.state.frame).toBe(4);
    expect(engine.state.accumulator).toBe(0);

    // update 留下真实余量后再 step 仍响亮拒绝
    engine.update(STEP * 1.5);
    expect(engine.state.frame).toBe(5);
    expectErrorCode(() => engine.step(), 'step-phase-misaligned');
    expect(engine.state.frame).toBe(5);
  });

  it('混用报错不改真值：带 Provider 时非边界 step() 不会先结算待处理离散意图', () => {
    const engine = new GameEngine(testLevel(), 7, {}, {}, {
      items: { charm: { id: 'charm', name: '护符', slot: 'armor', price: 1, maxStack: 1, defense: 1 } },
    } as RpgConfigOptions);
    const provider = new DecemberEnsoProvider(engine, { stepSeconds: STEP });
    engine.grantItem('charm');
    provider.act({ kind: 'equip', params: { itemId: 'charm' } });
    engine.update(STEP * 0.5);

    expectErrorCode(() => engine.step(), 'step-phase-misaligned');
    expect(engine.state.rpg.equipment.armor).toBeNull();

    // 走完当前边界后正常结算；后续 step() 在边界上仍合法
    engine.update(STEP * 0.5);
    expect(engine.state.rpg.equipment.armor).toBe('charm');
    engine.step();
    expect(engine.state.frame).toBe(2);
  });
});
