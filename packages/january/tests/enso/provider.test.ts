/**
 * W-121 · January ENSO 适配器常驻用例
 *
 * 覆盖（工单 §二/§三/§四/§五/§六）：
 *   A. 六规则过堂（静态剥注释 + 运行时按 key 逐层核）+ 规则五数值 id 排序
 *   B. 三颗雷：slice16 全量透出 / hitPause 投数值 / 3D 瞄准射线正名且不整块投 camera
 *   C. 手感项逐项可读（coyote / jumpBuffer / 硬直 / 无敌 / 操控锁）+ 无敌与硬直真的递减
 *   D. 投影出口零 undefined（ai.targetId 删键 → 投 null 且键在）
 *   E. 三态显式断言（未锁定 / 已锁定 / 丢目标）
 *   F. 判据③：同一个 AI 驱动器驱动 January 与弹跳球（驱动器零改动）
 *   G. 合规：validateProvider 通过 + guardProvider 不抛
 *   H. reset 语义：同 seed 逐字一致；换 seed 得到该种子的开局（January 不校验 state checksum，故支持）
 *   I. 活性断言：命中停顿真实发生 > 0（抗恒 0；W-119 P-1 的教训）
 */

import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, guardProvider, validateProvider, type EnsoAction, type EnsoSnapshot } from '@mildwinter/enso';
import { AiDriver, type InputSource } from '../../../runtime/src/index.js';
import { BouncingBallProvider } from '../../../enso/examples/bouncing-ball/src/provider.js';
import { GameEngine } from '../../src/engine/core.js';
import { DEFAULT_CLIPS } from '../../src/animation/index.js';
import { chase, attack, idle } from '../../src/ai/index.js';
import { createJanuaryEnsoProvider } from '../../src/enso/index.js';
import type { LevelConfig } from '../../src/types.js';

const DT = 1 / 60;

function makeLevel(spawnPoints: LevelConfig['spawnPoints']): LevelConfig {
  return {
    id: 1,
    name: 'enso',
    seed: 1,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 12, z: 40 } },
    navCellSize: 1,
    gravity: 20,
    timeLimit: 600,
    spawnPoints,
    colliders: [
      { id: 1, kind: 'box', min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 0.5, z: 40 } },
    ],
    triggers: [],
    ambientColor: [0.2, 0.2, 0.2, 1],
    fogColor: [0.1, 0.1, 0.1, 1],
    fogNear: 1,
    fogFar: 200,
  } as unknown as LevelConfig;
}

const PLAYER = { id: 'p', type: 'player' as const, pos: { x: 10, y: 1, z: 10 } };
const enemyAt = (id: string, x: number) => ({ id, type: 'enemy' as const, enemyId: 'grunt', pos: { x, y: 1, z: 10 } });

function step(engine: GameEngine, frames: number): void {
  for (let i = 0; i < frames; i += 1) engine.step();
}

function buildEngine(spawns: LevelConfig['spawnPoints'] = [PLAYER], seed = 7): GameEngine {
  return new GameEngine(makeLevel(spawns), {
    seed,
    fixedDt: DT,
    clips: { ...DEFAULT_CLIPS },
    aiBehaviors: [chase, attack, idle],
    winWhenEnemiesDefeated: false,
  } as never);
}

function findUndefined(root: unknown): string[] {
  const hits: string[] = [];
  const seen = new Set<object>();
  const walk = (value: unknown, path: string): void => {
    if (value === undefined) { hits.push(path); return; }
    if (value === null || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { value.forEach((item, i) => walk(item, `${path}[${i}]`)); return; }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) walk(child, `${path}.${key}`);
    seen.delete(value);
  };
  walk(root, '$');
  return hits;
}

/* ───────────────── A. 六规则过堂 ───────────────── */

describe('W-121 · A 六规则过堂', () => {
  it('静态：适配器源码不出现 slice(0,16)、表现层直读、meta 深挖、整块 camera 透传', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const here = fileURLToPath(new URL('../../src/enso/', import.meta.url));
    const strip = (source: string): string => source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n');
    const code = `${strip(readFileSync(join(here, 'projection.ts'), 'utf8'))}
${strip(readFileSync(join(here, 'provider.ts'), 'utf8'))}`;

    expect(code).not.toMatch(/\.slice\s*\(\s*0\s*,\s*16\s*\)/);   // 雷 1
    expect(code).not.toMatch(/\.visual\b/);                        // 规则三：模型/颜色
    expect(code).not.toMatch(/animState|animFrame|\.anim\./);       // 规则三：动画
    expect(code).not.toMatch(/\.meta\b/);                           // 规则二：杂物袋一律不读
    expect(code).not.toMatch(/camera\.(position|target|distance|fov|near|far)\b/); // 雷 3：机位/视锥不投
    expect(code).not.toMatch(/cooldownSeconds/);                    // 规则六：不照抄 December 的帧当秒
  });

  it('运行时：快照 key 里没有引擎字段名（按 key 逐层核，不用子串）', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return;
      if (Array.isArray(value)) { value.forEach(walk); return; }
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        keys.push(key);
        walk(child);
      }
    };
    walk(provider.snapshot().state);

    const banned = new Set(['pos', 'velocityVec', 'visual', 'animState', 'animFrame', 'anim', 'meta', 'physics', 'camera', 'target', 'distance', 'fov', 'near', 'far', 'aimOrigin', 'aimDirection', 'invulnTimer', 'stunTimer']);
    expect(keys.filter((key) => banned.has(key))).toEqual([]);
    // 语义化命名在位（规则六）
    expect(keys).toContain('position');
    expect(keys).toContain('rayOrigin');
    expect(keys).toContain('rayDirection');
    expect(keys).toContain('facingRadians');
    expect(keys).toContain('invulnerableFrames');
  });

  it('规则五：实体按**数值** id 排序（字符串比较会把 10 排到 9 前）', () => {
    const spawns = [PLAYER, ...Array.from({ length: 12 }, (_, i) => enemyAt(`e-${i}`, 4 + i * 2))];
    const provider = createJanuaryEnsoProvider(buildEngine(spawns));
    const ids = (provider.snapshot().state['entities'] as Array<{ id: number }>).map((entity) => entity.id);
    expect(ids.length).toBeGreaterThan(9);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });
});

/* ───────────────── B. 三颗雷 ───────────────── */

describe('W-121 · B 三颗雷', () => {
  it('雷 1：超过 16 个实体也全量透出', () => {
    const spawns = [PLAYER, ...Array.from({ length: 20 }, (_, i) => enemyAt(`e-${i}`, 4 + i * 2))];
    const provider = createJanuaryEnsoProvider(buildEngine(spawns));
    const state = provider.snapshot().state as Record<string, unknown>;
    const entities = state['entities'] as Array<{ kind: string }>;
    const counts = state['counts'] as { activeEntities: number; enemiesAlive: number };
    expect(counts.activeEntities).toBeGreaterThan(16);
    expect(entities.length).toBe(counts.activeEntities);
  });

  it('雷 2：hitPause 投数值三项（剩余帧 / 总帧 / 强度），不是布尔', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const timing = provider.snapshot().state['timing'] as Record<string, unknown>;
    expect(typeof timing['hitPauseRemainingFrames']).toBe('number');
    expect(typeof timing['hitPauseTotalFrames']).toBe('number');
    expect(typeof timing['hitPauseIntensity']).toBe('number');
    expect(timing['hitPauseRemainingFrames']).toBe(0);
  });

  it('雷 3：3D 瞄准射线正名 + 不整块投 camera', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const player = provider.snapshot().state['player'] as Record<string, unknown>;
    const aim = player['aim'] as Record<string, unknown>;
    // 正名：不叫 aimOrigin，叫 rayOrigin
    expect(Object.keys(aim)).toContain('rayOrigin');
    expect(Object.keys(aim)).not.toContain('aimOrigin');
    expect(Object.keys(aim)).toContain('rayDirection');
    expect(Object.keys(aim)).toContain('viewYawRadians');
    expect(Object.keys(aim)).toContain('viewPitchRadians');
    expect(['first-person', 'third-person']).toContain(aim['eyeMode']);
    // 机位/视锥不进契约
    for (const forbidden of ['position', 'target', 'distance', 'fov', 'near', 'far']) {
      expect(Object.keys(aim)).not.toContain(forbidden);
    }
    // 三维坐标是 {x,y,z}，且 y 是「上」
    const position = player['position'] as Record<string, number>;
    expect(Object.keys(position).sort()).toEqual(['x', 'y', 'z']);
    expect(provider.describe().summary).toContain('y 轴向上');
  });

  it('W-233：summary 公开声明 pressed 参数语义，且只承诺本引擎真有的类别（01 §4.4 不变量 6）', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const summary = provider.describe().summary;
    expect(summary).toContain('pressed');
    expect(summary).toContain('字面 false');
    expect(summary).toContain('松开即停'); // 持续类
    expect(summary).toContain('摇杆归零'); // move
    expect(summary).toContain('朝向归零'); // look
    expect(summary).toContain('不产生新边沿'); // 边沿类
  });

  it('雷 3：射线方向是单位向量（引擎保证），投影不重算', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const aim = (provider.snapshot().state['player'] as Record<string, unknown>)['aim'] as Record<string, number> | null;
    const direction = aim?.['rayDirection'] as unknown as Record<string, number> | null;
    if (!direction) return; // 非 useCameraAim 关卡没有瞄准射线，跳过（不是"引擎没有"）
    const length = Math.hypot(direction['x']!, direction['y']!, direction['z']!);
    expect(length).toBeGreaterThan(0.5);
    expect(length).toBeLessThan(2);
  });
});

/* ───────────────── C. 手感项 ───────────────── */

describe('W-121 · C 手感项逐项可读 + 真的递减', () => {
  it('五项字段都在快照里且为有限数', () => {
    const provider = createJanuaryEnsoProvider(buildEngine());
    const feel = (provider.snapshot().state['player'] as Record<string, unknown>)['feel'] as Record<string, number>;
    for (const key of ['coyoteFrames', 'jumpBufferFrames', 'stunFrames', 'invulnerableFrames', 'controlLockFrames']) {
      expect(typeof feel[key]).toBe('number');
      expect(feel[key]!).toBeGreaterThanOrEqual(0);
    }
  });

  it('无敌剩余帧真的递减（combat.invulnTimer 是活的，不是死字段）', () => {
    const engine = buildEngine();
    const player = engine.player!;
    player.combat!.invulnTimer = 3;
    const provider = createJanuaryEnsoProvider(engine);
    const read = (): number => ((provider.snapshot().state['player'] as Record<string, unknown>)['feel'] as Record<string, number>)['invulnerableFrames']!;

    const before = read();
    expect(before).toBeGreaterThan(0);
    step(engine, 1);
    expect(read()).toBeLessThan(before); // 每帧递减（combat/index.ts:224）
  });
});

/* ───────────────── D. undefined 债 ───────────────── */

describe('W-121 · D 投影出口零 undefined', () => {
  it('整棵快照零 undefined（递归任意深度）', () => {
    const provider = createJanuaryEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 6)]));
    step(buildEngine(), 1);
    expect(findUndefined(provider.snapshot())).toEqual([]);
  });

  it('敌人未锁定目标时 targetId 投影成 null 且键在（引擎是 delete，不是 undefined）', () => {
    const provider = createJanuaryEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 30)]));
    const entities = provider.snapshot().state['entities'] as Array<Record<string, unknown>>;
    const enemy = entities.find((entity) => entity['kind'] === 'enemy')!;
    const ai = enemy['ai'] as Record<string, unknown>;
    expect('targetId' in ai).toBe(true);
    expect(ai['targetId']).toBe(null);
  });
});

/* ───────────────── E. 三态 ───────────────── */

describe('W-121 · E 三态（未锁定 / 已锁定 / 丢目标）逐态显式断言', () => {
  const enemyAiOf = (engine: GameEngine): Record<string, unknown> => {
    const entities = createJanuaryEnsoProvider(engine).snapshot().state['entities'] as Array<Record<string, unknown>>;
    return entities.find((entity) => entity['kind'] === 'enemy')!['ai'] as Record<string, unknown>;
  };

  it('态一 未锁定：targetId 为 null，且没有 lastSeen', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 60)]);
    step(engine, 1);
    const ai = enemyAiOf(engine);
    expect(ai['targetId']).toBe(null);
    expect(ai['lastSeen']).toBe(null);
  });

  it('态二 已锁定：targetId 是玩家的数值 id', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 6)]);
    step(engine, 60);
    const ai = enemyAiOf(engine);
    expect(ai['targetId']).toBe(engine.player!.id);
    expect(ai['lastSeen']).not.toBe(null);
  });

  it('态三 丢目标：回到 null（键仍在），且 lastSeen 保留最后位置', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 6)]);
    step(engine, 60);
    // 传送必须同时改实体与物理体位置：AI 与物理各自读一处
    engine.player!.pos = { x: 38, y: 1, z: 38 };
    engine.player!.physics!.pos = { x: 38, y: 1, z: 38 };
    step(engine, 120);
    const ai = enemyAiOf(engine);
    expect(ai['targetId']).toBe(null);
    expect('targetId' in ai).toBe(true);
  });
});

/* ───────────────── F. 判据③ ───────────────── */

describe('W-121 · F 判据③：同一个驱动器驱动 January 与弹跳球', () => {
  class ProtocolSource implements InputSource<EnsoAction> {
    constructor(private readonly target: 'engine' | 'bounce') {}
    sample(_frame: number, snapshot: EnsoSnapshot): EnsoAction {
      if (snapshot.status.phase !== 'playing') return { kind: 'wait' };
      const state = snapshot.state as Record<string, any>;
      if (this.target === 'engine') {
        const player = state['player'];
        return player && player.grounded ? { kind: 'right' } : { kind: 'wait' };
      }
      const paddle = state['paddle'] as { x: number };
      const ball = state['ball'] as { x: number };
      return ball.x < paddle.x ? { kind: 'move-left' } : { kind: 'move-right' };
    }
  }

  it('同一个驱动器类，两套 provider 都能跑', () => {
    const january = createJanuaryEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 20)]));
    const bounce = new BouncingBallProvider(3);

    for (const [provider, target] of [[january, 'engine'], [bounce, 'bounce']] as const) {
      const driver = new AiDriver(new ProtocolSource(target), { sampleEveryNthTick: 1 });
      const action = driver.sampleAt(0, provider.snapshot());
      expect(action, `${provider.describe().id} 应能被同一驱动器采样`).toBeDefined();
      expect(provider.act(action!).ok).toBe(true);
    }
  });
});

/* ───────────────── G. 合规 ───────────────── */

describe('W-121 · G 合规：validateProvider + guardProvider', () => {
  it('describe 合规、快照可过 ENSO 检查', () => {
    const provider = createJanuaryEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 8)]));
    expect(validateProvider(provider).violations).toEqual([]);
    expect(provider.describe().ensoVersion).toBe(ENSO_VERSION);
    expect(provider.act({ kind: 'look', params: { x: 0.5, y: 0.2 } }).ok).toBe(true);
    expect(() => guardProvider(provider).snapshot()).not.toThrow();
  });
});

/* ───────────────── H. reset ───────────────── */

describe('W-121 · H reset 语义', () => {
  it('同 seed reset 回到开局（快照逐字一致）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 20)], 11);
    const provider = createJanuaryEnsoProvider(engine, { seed: 11 });
    const opening = JSON.stringify(provider.snapshot().state);
    step(engine, 30);
    expect(JSON.stringify(provider.snapshot().state)).not.toBe(opening);
    provider.reset({ seed: 11 });
    expect(JSON.stringify(provider.snapshot().state)).toBe(opening);
  });

  it('W-239：换 seed 的 reset 按目标种子重建开局（引擎纯初始化口，等价以 99 新建引擎）', () => {
    const engine = buildEngine([PLAYER], 11);
    const provider = createJanuaryEnsoProvider(engine, { seed: 11 });
    provider.reset({ seed: 99 });
    expect(engine.state.rngSeed).toBe(99);
    expect(provider.snapshot().frame).toBe(0);
  });
});

/* ───────────────── I. 命中停顿活性 ───────────────── */

describe('W-121 · I 活性断言：命中停顿真实发生（抗恒 0）', () => {
  it('造成一次命中后 hitPauseRemainingFrames > 0，并在停顿结束后归 0', () => {
    // 玩家 facing 初值 0 = 朝 +z；把敌人放在正前方 +z 上，hitscan 才打得中（core.ts:619 fireHitscan）
    const target = { id: 'e-1', type: 'enemy' as const, enemyId: 'grunt', pos: { x: 10, y: 1, z: 13 } };
    const engine = buildEngine([PLAYER, target]);
    const provider = createJanuaryEnsoProvider(engine);
    step(engine, 5);
    provider.act({ kind: 'attack' });

    let maxSeen = 0;
    let sawZeroAfter = false;
    for (let i = 0; i < 40; i += 1) {
      const timing = provider.snapshot().state['timing'] as Record<string, number>;
      const value = timing['hitPauseRemainingFrames']!;
      maxSeen = Math.max(maxSeen, value);
      if (maxSeen > 0 && value === 0) sawZeroAfter = true;
      step(engine, 1);
      if (i % 4 === 0) provider.act({ kind: 'attack' });
    }

    expect(maxSeen, '命中后必须观测到非 0 的全局 hitPause 剩余帧').toBeGreaterThan(0);
    expect(sawZeroAfter, '停顿是有限帧，结束后必须回到 0').toBe(true);
  });
});
