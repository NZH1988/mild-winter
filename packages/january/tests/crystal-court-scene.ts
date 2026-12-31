/**
 * 晶庭 3D（Crystal Court 3D）· January 3D 低模微 ENSO 样机（阶段十一 S11-3 / W-212）
 * 说明：本文件为 lowpoly-3d 光照预设引用的冻结场景源码（承接自 W-212 原晶庭场景，逻辑与参数原样保留），
 * 置于 January 包测试夹具侧，使预设脱离 games/ 包独立复算；同名游戏包已迁入 AIGames games/january-lowpoly。
 *
 * 真实玩法：January 3D 物理走位＋触发器过关（进入发光庭院尽头的出口区即胜；40 秒＝
 * 2400 帧＝评测预算 未到达即超时负）；真值完全由 `GameEngine` 产生，AI/证据走
 * `createJanuaryEnsoProvider`（ENSO 唯一入口）。
 *
 * 表现层：只用程序化几何原语（box）＋少量实体色/emissive，零外部贴图/零外部素材；
 * 接 W-211 已过闸的 January 3D 最小表现协议（RenderOptions.lighting），
 * `lighting` 绝不写入 engine state / snapshot / replay / 存档。
 */
import {
  GameEngine,
  JANUARY_3D_RIG_CONTRACT_VERSION,
  createBoxCollider,
  directionFrom,
  type Entity3D,
  type LevelConfig,
  type LightRig,
  type RenderFrame,
  type RenderOptions,
  type Vec3,
} from '@mildwinter/january';
import { createJanuaryEnsoProvider, type JanuaryEnsoProvider } from '@mildwinter/january/enso';
import { guardLifecycle, guardProvider, type EnsoAction, type EnsoReplay, type EnsoSnapshot } from '@mildwinter/enso';

/** 固定 1/60 秒步长（60Hz；40 秒 × 60 = 2400 帧＝评测预算）。 */
export const CRYSTAL_COURT_FIXED_STEP = 1 / 60;
export const CRYSTAL_COURT_TIME_LIMIT_SECONDS = 40;
export const CRYSTAL_COURT_EVALUATION_FRAMES = CRYSTAL_COURT_TIME_LIMIT_SECONDS * 60; // 2400 帧＝评测预算
export const CRYSTAL_COURT_DEFAULT_SEED = 0x212c0a11;
export const CRYSTAL_COURT_LEVEL_ID = 212;

/** 可复现的初始灯（不是真值；仅表现层；与 `docs/光照-3D-最小表现协议.md` 低 ambient 同口径）。 */
export const CRYSTAL_COURT_LIGHTING: LightRig = {
  ambient: [0.35, 0.38, 0.48],
  directional: {
    direction: directionFrom(0.3, 1, 0.4),
    color: [1, 0.95, 0.8],
    intensity: 0.9,
  },
};

export const CRYSTAL_COURT_CLEAR_OPTIONS: RenderOptions = Object.freeze({ lighting: null });
export const CRYSTAL_COURT_NEUTRAL_OPTIONS: RenderOptions = Object.freeze({ lighting: Object.freeze({}) });

function crystalPositions(): Vec3[] {
  return [
    { x: 1.0, y: 0.35, z: 0.4 }, // 路径旁标石（不挡主走位）
    { x: -2.5, y: 0.55, z: 2.6 },
    { x: 2.5, y: 0.55, z: 2.6 },
    { x: -1.5, y: 1.05, z: -0.7 }, // 左祭台上
    { x: 1.5, y: 1.05, z: -0.7 }, // 右祭台上
    { x: -4.7, y: 0.45, z: -2.5 },
    { x: 4.7, y: 0.45, z: -2.5 },
    { x: -6.2, y: 0.45, z: 5.2 },
    { x: 6.2, y: 0.45, z: 5.2 },
    { x: -3.2, y: 1.65, z: 2.3 },
    { x: 3.2, y: 1.65, z: 2.3 },
    { x: 0, y: 1.2, z: 4.4 },
  ];
}

/** 关卡（真实物理/触发器/时间预算；5 碰撞体 + 13 实体，全程序化原语）。 */
export function createCrystalCourtLevel(seed: number = CRYSTAL_COURT_DEFAULT_SEED): LevelConfig {
  const colliders = [
    createBoxCollider(1, { x: -8, y: -1, z: -8 }, { x: 8, y: 0, z: 8 }, 'box', 'ground'),
    createBoxCollider(2, { x: -2.2, y: 0, z: -1.2 }, { x: -1.1, y: 0.8, z: -0.2 }, 'box', 'cover'),
    createBoxCollider(3, { x: 1.1, y: 0, z: -1.2 }, { x: 2.2, y: 0.8, z: -0.2 }, 'box', 'cover'),
    createBoxCollider(4, { x: -5.0, y: 0, z: 1.8 }, { x: -4.4, y: 2.6, z: 2.6 }, 'box', 'wall'),
    createBoxCollider(5, { x: 4.4, y: 0, z: 1.8 }, { x: 5.0, y: 2.6, z: 2.6 }, 'box', 'wall'),
  ];
  const spawnPoints: LevelConfig['spawnPoints'] = [
    { id: 'player', pos: { x: 0, y: 0.01, z: -4.8 }, yaw: 0, type: 'player', enemyId: 'hero' },
    ...crystalPositions().map((pos, index) => ({
      id: `crystal-${index + 1}`,
      pos,
      yaw: (index * Math.PI) / 6,
      type: 'item' as const,
      enemyId: 'crystal',
    })),
  ];
  return {
    id: CRYSTAL_COURT_LEVEL_ID,
    name: '晶庭 3D',
    seed,
    bounds: { min: { x: -12, y: -4, z: -12 }, max: { x: 12, y: 10, z: 12 } },
    spawnPoints,
    colliders,
    navCellSize: 1,
    gravity: 24,
    timeLimit: CRYSTAL_COURT_TIME_LIMIT_SECONDS,
    parTime: 3,
    triggers: [{
      id: 'exit-gate',
      bounds: { min: { x: -1.6, y: 0, z: 3.2 }, max: { x: 1.6, y: 2.6, z: 5.2 } },
      type: 'once',
      condition: { type: 'enter', tags: ['player'] },
      actions: [{ type: 'win' }],
      cooldown: 0,
    }],
    ambientColor: [0.25, 0.3, 0.4, 1],
    fogColor: [0.03, 0.05, 0.09, 1],
    fogNear: 18,
    fogFar: 52,
  };
}

const HERO_TEMPLATE: Partial<Entity3D> = {
  tags: ['player'],
  visual: {
    color: [0.2, 0.85, 0.45, 1],
    emissive: [0.02, 0.14, 0.06, 0],
    scale: { x: 0.8, y: 1.8, z: 0.8 },
    model: 'box',
    visible: true,
  },
};

const CRYSTAL_TEMPLATE: Partial<Entity3D> = {
  visual: {
    color: [0.35, 0.9, 1, 1],
    emissive: [0.05, 0.22, 0.32, 0],
    scale: { x: 0.38, y: 0.8, z: 0.38 },
    model: 'box',
    visible: true,
  },
};

export interface CrystalCourtCheckpoint {
  readonly version: 1;
  readonly seed: number;
  readonly engine: ReturnType<GameEngine['getSnapshot']>;
  readonly control: ReturnType<JanuaryEnsoProvider['captureControl']>;
}

export interface CrystalCourtRuntime {
  readonly seed: number;
  readonly engine: GameEngine;
  readonly provider: JanuaryEnsoProvider;
  /** 一步 = provider.act(action)（缺省 wait）+ engine.update(1/60)；只读回 ENSO 快照。 */
  tick(action?: EnsoAction): EnsoSnapshot;
  snapshot(): EnsoSnapshot;
  renderFrame(): RenderFrame;
  startRecording(): void;
  stopRecording(): EnsoReplay;
  replay(envelope: EnsoReplay): EnsoSnapshot;
  reset(): void;
  createCheckpoint(): CrystalCourtCheckpoint;
  restoreCheckpoint(checkpoint: CrystalCourtCheckpoint): void;
  dispose(): void;
}

export function createCrystalCourtRuntime(seed: number = CRYSTAL_COURT_DEFAULT_SEED): CrystalCourtRuntime {
  const level = createCrystalCourtLevel(seed);
  const engine = new GameEngine(level, {
    seed: level.seed,
    winWhenEnemiesDefeated: false,
    entityTemplates: {
      hero: HERO_TEMPLATE,
      crystal: CRYSTAL_TEMPLATE,
    },
  });
  const life = guardLifecycle(guardProvider(createJanuaryEnsoProvider(engine), 'crystal-court'), 'crystal-court');
  const provider = life.provider;
  const baselineCheckpoint = (): CrystalCourtCheckpoint => ({
    version: 1,
    seed,
    engine: engine.getSnapshot(),
    control: provider.captureControl(),
  });
  const fixedSeed = seed;

  return {
    seed: fixedSeed,
    engine,
    provider,
    tick(action: EnsoAction = { kind: 'wait' }): EnsoSnapshot {
      if (engine.state.status === 'playing') {
        provider.act(action);
        engine.advance(CRYSTAL_COURT_FIXED_STEP);
      }
      return provider.snapshot();
    },
    snapshot: () => provider.snapshot(),
    renderFrame: () => engine.createRenderFrame(),
    startRecording: () => engine.startRecording(),
    stopRecording: () => engine.stopRecording(),
    replay(envelope: EnsoReplay): EnsoSnapshot {
      engine.replay(envelope);
      return provider.snapshot();
    },
    reset(): void {
      provider.reset({ seed: fixedSeed });
    },
    createCheckpoint: baselineCheckpoint,
    restoreCheckpoint(checkpoint: CrystalCourtCheckpoint): void {
      if (!checkpoint || checkpoint.version !== 1 || !checkpoint.engine || !checkpoint.control) {
        throw new TypeError('CrystalCourtCheckpoint：必须是 version=1 的合法存档');
      }
      engine.restoreSnapshot(structuredClone(checkpoint.engine));
      provider.restoreControl(structuredClone(checkpoint.control));
    },
    dispose(): void {
      // W-237：释放生命周期句柄；此后旧 provider 引用五方法全抛 EnsoLifecycleError。
      life.dispose();
    },
  };
}

/** 表现协议版本核对（只断言不写状态）。 */
export function crystalCourtLightingContractVersion(): string {
  return JANUARY_3D_RIG_CONTRACT_VERSION;
}

/** 一个真实的一局：持续按住前进（`move y=1`）直到胜利或退出（ENSO 动作驱动，不碰引擎内部）。 */
export function playForwardToWin(runtime: CrystalCourtRuntime, maxFrames = 600): EnsoSnapshot {
  for (let frame = 0; frame < maxFrames; frame++) {
    const snapshot = runtime.snapshot();
    if (snapshot.status.phase !== 'playing') return snapshot;
    runtime.tick({ kind: 'move', params: { x: 0, y: 1 } });
  }
  return runtime.snapshot();
}

/** 一个真实的一局：原地等待直到超时负（40 秒＝2400 帧＝评测预算；浮点累计可能在紧邻下一帧触发）。 */
export function playIdleToTimeout(runtime: CrystalCourtRuntime): EnsoSnapshot {
  const limit = CRYSTAL_COURT_EVALUATION_FRAMES + 60;
  for (let frame = 0; frame < limit; frame++) {
    const snapshot = runtime.snapshot();
    if (snapshot.status.phase !== 'playing') return snapshot;
    runtime.tick({ kind: 'wait' });
  }
  return runtime.snapshot();
}
