/**
 * W-237 · 阶段十四 · 三家同一 lifecycle 序矩阵 + 默认装配路径接线（Q2 终裁 3547841）
 *
 * 必测④：Nov / Dec / Jan 三家跑同一 lifecycle 序，结果逐字段一致（不分裂）；
 * 必测①：组合释放后 `loop.stepOnce()` 抛 RunLoopError，且外部旧 provider 引用五方法全抛
 *        EnsoLifecycleError / code provider-disposed / message 含 context；
 * 必测⑤：未释放时原功能（无参/同 seed reset、realtime pump、snapshot、actions/act）不回退；
 * 默认装配路径：三家适配器的宿主 runtime / host pump 已接 guardLifecycle 与成对释放。
 */
import { describe, expect, it } from 'vitest';
import {
  EnsoLifecycleError,
  guardLifecycle,
  guardProvider,
  validateProvider,
  type EnsoLifecycleHandle,
  type EnsoProvider,
  type EnsoSnapshot,
} from '@mildwinter/enso';
import { RunLoop, RunLoopError } from '@mildwinter/runtime';
import { GameEngine as NovemberEngine } from '../../src/engine/core.js';
import type { LevelConfig as NovLevelConfig } from '../../src/types.js';
import { createNovemberEnsoProvider } from '../../src/enso/index.js';
import {
  GameEngine as DecemberEngine,
  vec3 as decemberVec3,
  PHYSICS_DT as DEC_DT,
  type IsoLevelConfig as DecLevelConfig,
} from '@mildwinter/december';
import { createDecemberEnsoProvider } from '@mildwinter/december/enso';
import { GameEngine as JanuaryEngine, createArenaLevel } from '@mildwinter/january';
import { createJanuaryEnsoProvider } from '@mildwinter/january/enso';
import { DEFAULT_CLIPS } from '../../../january/src/animation/index.js';
import { chase, attack, idle } from '../../../january/src/ai/index.js';
import { createGameRuntime as createJanuaryTemplateRuntime } from '../../../../templates/engine/january-provider/src/runtime.js';
import {
  createGameRuntime as createDecemberTemplateRuntime,
  createRealtimeHostPump as createDecemberTemplatePump,
} from '../../../../templates/engine/december-provider/src/runtime.js';
import {
  createGameRuntime as createNovemberTemplateRuntime,
  createRealtimeHostPump as createNovemberTemplatePump,
} from '../../../../templates/engine/november-provider/src/runtime.js';

const DT = 1 / 60;
const SEED = 7;

interface EngineHarness {
  readonly id: 'november' | 'december' | 'january';
  readonly context: string;
  readonly raw: EnsoProvider;
  readonly guarded: EnsoProvider;
  readonly life: EnsoLifecycleHandle<EnsoProvider>;
  readonly provider: EnsoProvider;
  readonly loop: RunLoop;
}

function novemberHarness(): EngineHarness {
  const level: NovLevelConfig = {
    id: 'w237',
    name: 'w237',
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
    music: 'w237',
    seed: SEED,
  };
  const engine = new NovemberEngine({ level, seed: SEED });
  const raw = createNovemberEnsoProvider(engine);
  const context = 'w237-november';
  const guarded = guardProvider(raw, context);
  const life = guardLifecycle(guarded, context);
  const loop = new RunLoop({ step: () => { engine.update(DT); } }, { tickRate: 60 });
  return { id: 'november', context, raw, guarded, life, provider: life.provider, loop };
}

function decemberHarness(): EngineHarness {
  const level: DecLevelConfig = {
    id: 1,
    name: 'w237',
    width: 8,
    height: 8,
    tileSize: 64,
    tiles: Array.from({ length: 64 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'player', type: 'player' as const, pos: decemberVec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
  };
  const engine = new DecemberEngine(level, SEED);
  const raw = createDecemberEnsoProvider(engine, { stepSeconds: DEC_DT });
  const context = 'w237-december';
  const guarded = guardProvider(raw, context);
  const life = guardLifecycle(guarded, context);
  const loop = new RunLoop({ step: () => { engine.step(); } }, { tickRate: 1 / DEC_DT });
  return { id: 'december', context, raw, guarded, life, provider: life.provider, loop };
}

function januaryHarness(): EngineHarness {
  const level = createArenaLevel({
    seed: SEED,
    spawnPoints: [{ id: 'player', type: 'player', pos: { x: 0, y: 0.01, z: 0 } }],
  });
  const engine = new JanuaryEngine(level, {
    seed: SEED,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  });
  const raw = createJanuaryEnsoProvider(engine);
  const context = 'w237-january';
  const guarded = guardProvider(raw, context);
  const life = guardLifecycle(guarded, context);
  const loop = new RunLoop({ step: () => { engine.step(); } }, { tickRate: 60 });
  return { id: 'january', context, raw, guarded, life, provider: life.provider, loop };
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

interface MethodErrorView {
  readonly name: string;
  readonly code: string;
  readonly messageHasContext: boolean;
  readonly messageHasMethod: boolean;
}

interface LifecycleOutcome {
  readonly pre: {
    readonly validateOk: boolean;
    readonly frame: number;
    readonly hasActions: boolean;
    readonly legalActOk: boolean;
    readonly rejectedActOk: boolean;
    readonly rejectedActReason: string;
    readonly nonProtocolOk: boolean;
  };
  readonly pumpedAdvanced: boolean;
  readonly disposedAfterFirst: boolean;
  readonly disposeTwiceOk: boolean;
  readonly disposedAfterSecond: boolean;
  readonly providerRefStable: boolean;
  readonly post: Readonly<Record<string, MethodErrorView>>;
  readonly loopStepErrorName: string;
  readonly rawStillWorks: boolean;
}

const PROTOCOL_METHODS: readonly string[] = ['describe', 'snapshot', 'actions', 'act', 'reset'];

function invokeProtocolMethod(provider: EnsoProvider, method: string): unknown {
  switch (method) {
    case 'describe':
      return provider.describe();
    case 'snapshot':
      return provider.snapshot();
    case 'actions':
      return provider.actions();
    case 'act':
      return provider.act({ kind: '__w237_unknown__' });
    case 'reset':
      return provider.reset();
    default:
      throw new Error(`未知方法 ${method}`);
  }
}

function runLifecycleSequence(harness: EngineHarness): LifecycleOutcome {
  const provider = harness.provider;
  const firstAction = provider.actions()[0];
  if (!firstAction) throw new Error(`${harness.id}: actions() 不应为空`);
  const snapshotBefore = provider.snapshot();
  const nonProtocol = (provider as unknown as { captureControl?: () => unknown }).captureControl;
  const pre = {
    validateOk: validateProvider(provider).ok,
    frame: snapshotBefore.frame,
    hasActions: provider.actions().length > 0,
    legalActOk: provider.act({ kind: firstAction.kind }).ok,
    rejectedActOk: provider.act({ kind: '__w237_unknown__' }).ok === false,
    rejectedActReason: String(provider.act({ kind: '__w237_unknown__' }).rejected),
    nonProtocolOk: typeof nonProtocol === 'function'
      && (nonProtocol.call(provider) !== null && typeof nonProtocol.call(provider) === 'object'),
  };

  const frameBeforePump = provider.snapshot().frame;
  harness.loop.stepOnce();
  const pumpedAdvanced = provider.snapshot().frame > frameBeforePump;

  // 释放前 reset 正常（同 seed 重开，三家都不抛）
  provider.reset({ seed: SEED });
  provider.reset();

  const oldProvider = provider;
  // 宿主成对释放：loop.dispose() 与生命周期句柄 dispose() 在同一流程调用
  harness.loop.dispose();
  harness.life.dispose();
  const disposedAfterFirst = harness.life.disposed;
  let disposeTwiceOk = true;
  try {
    harness.life.dispose();
  } catch {
    disposeTwiceOk = false;
  }
  const disposedAfterSecond = harness.life.disposed;
  const providerRefStable = harness.life.provider === oldProvider;

  const post: Record<string, MethodErrorView> = {};
  for (const method of PROTOCOL_METHODS) {
    const error = captureError(() => invokeProtocolMethod(oldProvider, method));
    post[method] = {
      name: error instanceof Error ? error.name : 'NO_ERROR',
      code: (error as { readonly code?: string } | undefined)?.code ?? 'NO_CODE',
      messageHasContext: error instanceof Error && error.message.includes(harness.context),
      messageHasMethod: error instanceof Error && error.message.includes(method),
    };
  }
  const loopError = captureError(() => harness.loop.stepOnce());
  let rawStillWorks = true;
  try {
    harness.raw.snapshot();
    harness.raw.reset();
  } catch {
    rawStillWorks = false;
  }
  return {
    pre,
    pumpedAdvanced,
    disposedAfterFirst,
    disposeTwiceOk,
    disposedAfterSecond,
    providerRefStable,
    post,
    loopStepErrorName: loopError instanceof Error ? loopError.name : 'NO_ERROR',
    rawStillWorks,
  };
}

describe('W-237 · 三家同一 lifecycle 序结果一致（Nov/Dec/Jan 不分裂）', () => {
  const harnesses: readonly EngineHarness[] = [novemberHarness(), decemberHarness(), januaryHarness()];
  const outcomes = harnesses.map(runLifecycleSequence);

  it('三家记录逐字段全等（生命周期结论不分裂）', () => {
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(outcomes[1]).toEqual(outcomes[2]);
  });

  it('释放前：三家 validateProvider 通过、帧 0、动作非空、合法/非法 act 与 reset/pump 正常', () => {
    for (const outcome of outcomes) {
      expect(outcome.pre).toEqual({
        validateOk: true,
        frame: 0,
        hasActions: true,
        legalActOk: true,
        rejectedActOk: true,
        rejectedActReason: 'unknown-kind',
        nonProtocolOk: true,
      });
      expect(outcome.pumpedAdvanced).toBe(true);
    }
  });

  it('释放后：dispose 幂等/不可逆/句柄 provider 引用稳定；loop.stepOnce 抛 RunLoopError；原裸 provider 仍可用', () => {
    for (const outcome of outcomes) {
      expect(outcome.disposedAfterFirst).toBe(true);
      expect(outcome.disposeTwiceOk).toBe(true);
      expect(outcome.disposedAfterSecond).toBe(true);
      expect(outcome.providerRefStable).toBe(true);
      expect(outcome.loopStepErrorName).toBe('RunLoopError');
      expect(outcome.rawStillWorks).toBe(true);
    }
  });

  it('释放后：旧 provider 引用五方法（含 describe）全抛 EnsoLifecycleError/code provider-disposed/message 含 context', () => {
    for (const outcome of outcomes) {
      for (const method of PROTOCOL_METHODS) {
        expect(outcome.post[method]).toEqual({
          name: 'EnsoLifecycleError',
          code: 'provider-disposed',
          messageHasContext: true,
          messageHasMethod: true,
        });
      }
    }
  });

  it('释放前功能不回退（对照）：同一 provider 未 dispose 时五方法仍正常返回', () => {
    const harness = novemberHarness();
    expect(harness.provider.snapshot().frame).toBe(0);
    expect(harness.provider.describe().ensoVersion).toBe('1.0');
    expect(harness.provider.act({ kind: 'wait' })).toEqual({ ok: true });
    expect(harness.provider.act({ kind: '__w237_unknown__' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    harness.provider.reset();
    harness.loop.stepOnce();
    expect(harness.provider.snapshot().frame).toBe(1);
    expect(harness.life.disposed).toBe(false);
  });
});

/* ───────────────── 默认装配路径：三家 runtime / host pump ───────────────── */

interface HostUnderTest {
  readonly name: string;
  readonly context: string;
  readonly provider: EnsoProvider;
  readonly loop: RunLoop | undefined;
  dispose(): void;
}

function hostCases(): readonly HostUnderTest[] {
  const decemberRuntime = createDecemberTemplateRuntime({ seed: SEED });
  const decemberPump = createDecemberTemplatePump({ seed: SEED });
  const novemberRuntime = createNovemberTemplateRuntime({ seed: SEED });
  const novemberPump = createNovemberTemplatePump({ seed: SEED });
  const januaryRuntime = createJanuaryTemplateRuntime({ seed: SEED });
  return [
    { name: 'december template GameRuntime', context: 'december-provider-template', provider: decemberRuntime.provider, loop: decemberRuntime.loop, dispose: () => decemberRuntime.dispose() },
    { name: 'december template RealtimeHostPump', context: 'december-provider-template', provider: decemberPump.provider, loop: decemberPump.loop, dispose: () => decemberPump.dispose() },
    { name: 'november template GameRuntime', context: 'november-provider-template', provider: novemberRuntime.provider, loop: novemberRuntime.loop, dispose: () => novemberRuntime.dispose() },
    { name: 'november template RealtimeHostPump', context: 'november-provider-template', provider: novemberPump.provider, loop: novemberPump.loop, dispose: () => novemberPump.dispose() },
    { name: 'january template GameRuntime', context: 'january-provider-template', provider: januaryRuntime.provider, loop: januaryRuntime.loop, dispose: () => januaryRuntime.dispose() },
  ];
}

describe('W-237 · 默认装配路径已接 guardLifecycle 与成对释放', () => {
  it('五条官方模板默认装配路径：释放前 validateProvider 通过；释放后旧 provider 五方法全抛 EnsoLifecycleError 且 loop 抛 RunLoopError', () => {
    for (const host of hostCases()) {
      expect(validateProvider(host.provider).ok, `${host.name} validate`).toBe(true);
      const before = host.provider.snapshot() as EnsoSnapshot;
      expect(JSON.parse(JSON.stringify(before)), `${host.name} snapshot JSON`).toEqual(before);
      const old = host.provider;
      host.dispose();
      host.dispose(); // 成对释放函数幂等
      for (const method of PROTOCOL_METHODS) {
        const error = captureError(() => invokeProtocolMethod(old, method));
        expect(error, `${host.name} ${method}`).toBeInstanceOf(EnsoLifecycleError);
        const lifecycle = error as EnsoLifecycleError;
        expect(lifecycle.name).toBe('EnsoLifecycleError');
        expect(lifecycle.code).toBe('provider-disposed');
        expect(lifecycle.message).toContain(host.context);
        expect(lifecycle.message).toContain(method);
      }
      if (host.loop) {
        expect(host.loop.isDisposed, `${host.name} loop disposed`).toBe(true);
        const loopError = captureError(() => host.loop!.stepOnce());
        expect(loopError, `${host.name} loop stepOnce`).toBeInstanceOf(RunLoopError);
      }
    }
  });

  it('host pump 的 hostPump.provider 与 provider 同引用，释放后同一旧引用抛生命周期错误', () => {
    const pump = createDecemberTemplatePump({ seed: SEED });
    expect(pump.hostPump.provider).toBe(pump.provider);
    const old = pump.hostPump.provider;
    expect(old.snapshot().frame).toBe(0);
    pump.dispose();
    expect(pump.hostPump.provider).toBe(old);
    expect(captureError(() => old.describe())).toBeInstanceOf(EnsoLifecycleError);
    expect(captureError(() => pump.submitAction({ kind: 'wait' }))).toBeInstanceOf(EnsoLifecycleError);
    expect(captureError(() => pump.advanceTick(1))).toBeInstanceOf(RunLoopError);
  });

  it('三家官方模板 GameRuntime 释放后 provider 五方法与 loop 均按生命周期失败', () => {
    for (const rt of [
      createDecemberTemplateRuntime({ seed: SEED }),
      createNovemberTemplateRuntime({ seed: SEED }),
      createJanuaryTemplateRuntime({ seed: SEED }),
    ]) {
      const old = rt.provider;
      rt.dispose();
      expect(captureError(() => old.snapshot())).toBeInstanceOf(EnsoLifecycleError);
      expect(captureError(() => rt.loop.stepOnce())).toBeInstanceOf(RunLoopError);
    }
  });
});
