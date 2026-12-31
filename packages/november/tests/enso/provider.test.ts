/**
 * W-119 · November ENSO 适配器常驻用例
 *
 * 覆盖（工单 §五/§三/§四/§二·五/§二·六）：
 *   A. 六规则过堂（静态 + 运行时两路）
 *   B. 三颗专属雷（全量透出 / hitPause 数值 / special 统一名）
 *   C. 手感七项逐项（每项都必须能从快照读到真实数值）
 *   D. undefined 递归债（投影出口零 undefined）
 *   E. 三态显式断言（未锁定 / 已锁定 / 丢目标）——不靠"跑若干帧再扫"间接覆盖
 *   F. 判据③：同一个 AI 驱动器，November 与弹跳球都能驱动（驱动器不改一行）
 *   G. 出口守卫：适配器过 validateProvider + guardProvider 不抛
 *   H. reset 语义（同 seed 同开局；换 seed 抛错不静默）
 */

import { describe, expect, it } from 'vitest';
import { ENSO_VERSION, guardProvider, validateProvider, type EnsoAction, type EnsoSnapshot } from '@mildwinter/enso';
import { AiDriver, type InputSource } from '../../../runtime/src/index.js';
import { GameEngine } from '../../src/engine/core.js';
import { createNovemberEnsoProvider, NOVEMSO_ACTION_KINDS } from '../../src/enso/index.js';
import { BouncingBallProvider } from '../../../enso/examples/bouncing-ball/src/provider.js';
import type { LevelConfig } from '../../src/types.js';

const DT = 1 / 60;

function makeLevel(spawnPoints: LevelConfig['spawnPoints']): LevelConfig {
  return {
    id: 'enso',
    name: 'enso',
    width: 2000,
    height: 600,
    gravity: { x: 0, y: 1500 },
    spawnPoints,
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

const PLAYER = { id: 'player', pos: { x: 300, y: 100 }, type: 'player' as const };
const enemyAt = (id: string, x: number) => ({ id, pos: { x, y: 100 }, type: 'enemy' as const, enemyId: 'grunt' });

function idle(frame: number): any {
  const buttons: Record<string, unknown> = {};
  for (const name of ['left', 'right', 'up', 'down', 'jump', 'dash', 'attack', 'heavy', 'guard', 'reload', 'skill1', 'skill2', 'skill3', 'skill4', 'pause', 'menu']) {
    buttons[name] = { pressed: false, released: false, held: false, heldFrames: 0 };
  }
  return { frame, buttons, stick: { x: 0, y: 0 } };
}

function step(engine: GameEngine, frames: number): void {
  for (let i = 0; i < frames; i += 1) {
    engine.injectInput(idle(engine.state.frame));
    engine.update(DT);
  }
}

function buildEngine(spawnPoints: LevelConfig['spawnPoints'] = [PLAYER], seed = 7): GameEngine {
  return new GameEngine({ level: makeLevel(spawnPoints), seed });
}

/* ───────────────── 扫描器：投影出口零 undefined ───────────────── */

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

describe('W-119 · A 六规则过堂', () => {
  it('规则一/二/三/六（静态）：适配器源码不出现引擎字段直通与杂物袋深挖', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const here = fileURLToPath(new URL('../../src/enso/', import.meta.url));
    const strip = (source: string): string => source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n');
    const projection = strip(readFileSync(join(here, 'projection.ts'), 'utf8'));
    const provider = strip(readFileSync(join(here, 'provider.ts'), 'utf8'));
    const code = `${projection}\n${provider}`;

    // 雷 1：绝不出现 slice(0, 16) 这类静默截断
    expect(code).not.toMatch(/\.slice\s*\(\s*0\s*,\s*16\s*\)/);
    // 规则三：不读动画表现层
    expect(code).not.toMatch(/anim\.current/);
    expect(code).not.toMatch(/anim\.frameIndex/);
    // 规则二：不深挖 data 杂物袋（covers `.data[`、`.data.` 两种读法）
    expect(code).not.toMatch(/\.data\[/);
    expect(code).not.toMatch(/\.data\./);
    // 雷 2 的反面：不投那两个死字段
    expect(code).not.toMatch(/hitPauseRemaining\b/);
    expect(code).not.toMatch(/hitPauseTimer/);
    // 规则六：不出现裸 cooldownFrames 作为对外字段名（允许作为读取引擎字段的表达式）
    expect(provider).not.toMatch(/cooldownSeconds/);
  });

  it('规则一/四/六（运行时）：快照里没有引擎字段名（按 key 逐层核，不靠子串匹配）', () => {
    const provider = createNovemberEnsoProvider(buildEngine());
    const snapshot = provider.snapshot();
    // 引擎专有字段名一律不许出现在 key 上（值里出现字符串无所谓）
    const bannedKeys = new Set(['physics', 'anim', 'pos', 'vel', 'data', 'current', 'cooldownFrames', 'zIndex', 'depth', 'prevPos', 'aabb', 'localAABB']);
    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return;
      if (Array.isArray(value)) { value.forEach(walk); return; }
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        keys.push(key);
        walk(child);
      }
    };
    walk(snapshot.state);
    expect(keys.filter((key) => bannedKeys.has(key))).toEqual([]);

    // 语义化命名应在位（规则六：单位写进字段名）
    expect(keys).toContain('hitPauseRemainingFrames');
    expect(keys).toContain('coyoteFrames');
    expect(keys).toContain('position');
    expect(keys).toContain('velocity');
  });

  it('规则五：实体按 id 显式排序（Map 插入序不影响输出序）', () => {
    const forward = buildEngine([PLAYER, enemyAt('e-b', 900), enemyAt('e-a', 1200)]);
    const backward = buildEngine([PLAYER, enemyAt('e-a', 1200), enemyAt('e-b', 900)]);
    const idsOf = (engine: GameEngine): string[] =>
      (createNovemberEnsoProvider(engine).snapshot().state['entities'] as Array<{ id: string }>).map((e) => e.id);

    expect(idsOf(forward)).toEqual([...idsOf(forward)].sort());
    expect(idsOf(forward)).toEqual(idsOf(backward));
  });
});

/* ───────────────── B. 三颗雷 ───────────────── */

describe('W-119 · B 三颗专属雷', () => {
  it('雷 1：超过 16 个实体也全量透出（不静默截断）', () => {
    const spawns = [PLAYER, ...Array.from({ length: 20 }, (_, i) => enemyAt(`e-${String(i).padStart(2, '0')}`, 500 + i * 10))];
    const provider = createNovemberEnsoProvider(buildEngine(spawns));
    const state = provider.snapshot().state as Record<string, unknown>;
    const entities = state['entities'] as unknown[];
    const counts = state['counts'] as { activeEntities: number };

    expect(counts.activeEntities).toBeGreaterThan(16);
    expect(entities.length).toBe(counts.activeEntities); // 全量，不是 16
  });

  it('雷 2：hitPause 投的是剩余帧数（number），不是布尔', () => {
    const provider = createNovemberEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 360)]));
    const timing = provider.snapshot().state['timing'] as { hitPauseRemainingFrames: unknown };
    expect(typeof timing.hitPauseRemainingFrames).toBe('number');
    expect(timing.hitPauseRemainingFrames).toBe(0); // 干净态无停顿时为 0，不是 false
  });

  /**
   * P-1（小浣熊审计 RED-1 暴露）：上面那条只断言"干净态是 0"——
   * **恒 0 的坏实现与正确实现不可区分**。所以补一条活性断言：
   * 造一次真实的攻击命中，必须观测到 `> 0`，且停顿结束后回到 0。
   * 只管 `src` 一行不改，本用例靠真实引擎命中路径（`core.ts:1186/1224` triggerHitPause）。
   */
  it('雷 2 活性：真实命中后 hitPauseRemainingFrames > 0，并在停顿结束后归 0（抗恒 0）', () => {
    // 玩家 100 / 敌人 130：贴脸，攻击当帧即可命中
    const engine = buildEngine([{ ...PLAYER, pos: { x: 100, y: 100 } }, { ...enemyAt('e-1', 130), pos: { x: 130, y: 100 } }]);
    const provider = createNovemberEnsoProvider(engine);
    step(engine, 5);

    const attackFrame = idle(engine.state.frame);
    attackFrame.buttons['attack'] = { pressed: true, released: false, held: false, heldFrames: 0 };
    engine.injectInput(attackFrame);
    engine.update(DT);

    let maxSeen = 0;
    let sawZeroAfter = false;
    for (let i = 0; i < 30; i += 1) {
      const value = (provider.snapshot().state['timing'] as { hitPauseRemainingFrames: number }).hitPauseRemainingFrames;
      maxSeen = Math.max(maxSeen, value);
      if (maxSeen > 0 && value === 0) sawZeroAfter = true;
      step(engine, 1);
    }

    // 恒 0 的坏实现必然在这里红
    expect(maxSeen, '攻击命中后必须观测到非 0 的全局 hitPause 剩余帧').toBeGreaterThan(0);
    expect(sawZeroAfter, '停顿是有限帧，结束后必须回到 0（不是一直挂着）').toBe(true);
  });

  it('雷 3：动作名只有 special，没有 skill1；summary 写清两者同一件事', () => {
    const provider = createNovemberEnsoProvider(buildEngine());
    const kinds = provider.snapshot() && NOVEMSO_ACTION_KINDS;
    expect(kinds).toContain('special');
    expect(kinds).not.toContain('skill1');
    expect(provider.describe().actionKinds).not.toContain('skill1');
    const summary = provider.describe().summary;
    expect(summary).toContain('special');
    expect(summary).toContain('skill1');
  });

  it('W-233：summary 公开声明 pressed 参数语义，且只承诺本引擎真有的类别（01 §4.4 不变量 6）', () => {
    const provider = createNovemberEnsoProvider(buildEngine());
    const summary = provider.describe().summary;
    expect(summary).toContain('pressed');
    expect(summary).toContain('字面 false');
    expect(summary).toContain('松开即停'); // 持续类
    expect(summary).toContain('摇杆归零'); // move
    expect(summary).toContain('不产生新边沿'); // 边沿与技能类
    expect(summary).not.toContain('look'); // November 没有 look 动作，文字不得承诺它
  });

  it('雷 3：act("special") 落到引擎的 skill1 按钮（受理≠生效，只置 pressed）', () => {
    const engine = buildEngine();
    const provider = createNovemberEnsoProvider(engine);
    const result = provider.act({ kind: 'special' });
    expect(result.ok).toBe(true);
    const input = (engine as unknown as { aigameInput?: { buttons: Record<string, { pressed: boolean }> } }).aigameInput;
    expect(input?.buttons['skill1']?.pressed).toBe(true);
    expect(input?.buttons['skill2']?.pressed).toBe(false);
  });
});

/* ───────────────── C. 手感七项 ───────────────── */

describe('W-119 · C 手感七项逐项可读（每项都是真实剩余帧/向量，不是"声明引擎没有"）', () => {
  it('七项字段都在快照里，且是有限数', () => {
    const provider = createNovemberEnsoProvider(buildEngine());
    const player = provider.snapshot().state['player'] as Record<string, unknown>;
    const feel = player['feel'] as Record<string, number>;

    for (const key of ['coyoteFrames', 'jumpBufferFrames', 'hitstopFrames', 'invulnerableFrames', 'hitstunFrames', 'guardStunFrames']) {
      expect(typeof feel[key], `手感项 ${key} 必须可读`).toBe('number');
      expect(Number.isFinite(feel[key]!), `${key} 应是有限数`).toBe(true);
      expect(feel[key]!).toBeGreaterThanOrEqual(0);
    }
    // 第七项「击退」不以独立向量保存：引擎直接改速度，所以速度必须在快照里
    const velocity = player['velocity'] as { x: number; y: number };
    expect(Number.isFinite(velocity.x)).toBe(true);
    expect(Number.isFinite(velocity.y)).toBe(true);
  });

  it('无敌投的是剩余帧数，且真的递减（不是死字段/布尔）', () => {
    const engine = buildEngine();
    const player = engine.state.entities.get('player')!;
    player.combat!.invincFrames = 3;
    const provider = createNovemberEnsoProvider(engine);
    const read = (): number => (provider.snapshot().state['player'] as any).feel.invulnerableFrames;

    const before = read();
    expect(before).toBeGreaterThan(0);
    step(engine, 1);
    expect(read()).toBe(Math.max(0, before - 1)); // 每帧递减（core.ts:1813）
  });
});

/* ───────────────── D. undefined 债 ───────────────── */

describe('W-119 · D 投影出口零 undefined（含 ai.targetId 嵌套与可选窗口字段）', () => {
  it('敌人 AI 未锁定目标时，targetId 投影成 null（不是 undefined、也不是缺键）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 1400)]);
    step(engine, 1);
    const provider = createNovemberEnsoProvider(engine);
    const entities = provider.snapshot().state['entities'] as Array<{ id: string; ai: Record<string, unknown> }>;
    const enemy = entities.find((entity: any) => entity.kind === 'enemy')!;
    expect(enemy.id.startsWith('enemy_grunt_'), '敌人 id 由引擎生成（enemy_<enemyId>_<n>），不是 spawn id').toBe(true);
    expect('targetId' in enemy.ai).toBe(true);
    expect(enemy.ai['targetId']).toBe(null);
  });

  it('整棵快照零 undefined（递归任意深度）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 400)]);
    step(engine, 30);
    const provider = createNovemberEnsoProvider(engine);
    expect(findUndefined(provider.snapshot())).toEqual([]);
  });
});

/* ───────────────── E. 三态显式断言 ───────────────── */

describe('W-119 · E 三态（未锁定 / 已锁定 / 丢目标）逐态显式断言', () => {
  it('态一 未锁定：targetId=null，AI 不在 chase', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 1400)]);
    step(engine, 1);
    const entities = createNovemberEnsoProvider(engine).snapshot().state['entities'] as Array<any>;
    const enemy = entities.find((entity: any) => entity.kind === 'enemy')!;
    expect(enemy.ai.state).not.toBe('chase');
    expect(enemy.ai.targetId).toBe(null);
  });

  it('态二 已锁定：AI 进 chase 且 targetId 是玩家', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 380)]);
    step(engine, 90);
    const entities = createNovemberEnsoProvider(engine).snapshot().state['entities'] as Array<any>;
    const enemy = entities.find((entity: any) => entity.kind === 'enemy')!;
    expect(enemy.ai.state).toBe('chase');
    expect(enemy.ai.targetId).toBe('player');
  });

  it('态三 丢目标：回到非 chase，且 targetId 回到 null（键仍在）', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 380)]);
    step(engine, 90);
    const player = engine.state.entities.get('player')!;
    player.physics.pos = { x: 1900, y: 100 };
    step(engine, 90);

    const entities = createNovemberEnsoProvider(engine).snapshot().state['entities'] as Array<any>;
    const enemy = entities.find((entity: any) => entity.kind === 'enemy')!;
    expect(enemy.ai.state).not.toBe('chase');
    expect(enemy.ai.targetId).toBe(null);
  });
});

/* ───────────────── F. 判据③ 双引擎驱动器 ───────────────── */

describe('W-119 · F 判据③：同一个 AI 驱动器驱动 November 与弹跳球（驱动器零改动）', () => {
  /** 只认协议快照的驱动器：不知道自己是 2D 格斗还是弹跳球。 */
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

  it('同一个驱动器类，两套 provider 都能跑（协议面一致）', () => {
    const november = createNovemberEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 900)]));
    const bounce = new BouncingBallProvider(3);

    for (const [provider, target] of [[november, 'engine'], [bounce, 'bounce']] as const) {
      const driver = new AiDriver(new ProtocolSource(target), { sampleEveryNthTick: 1 });
      const snapshot = provider.snapshot();
      const action = driver.sampleAt(0, snapshot);
      expect(action, `${provider.describe().id} 应能被同一驱动器采样`).toBeDefined();
      const result = provider.act(action!);
      expect(result.ok).toBe(true);
    }
  });
});

/* ───────────────── G. 出口守卫 ───────────────── */

describe('W-119 · G 适配器合规：validateProvider 通过、过守卫不抛', () => {
  it('describe 合规 + 快照可过 ENSO 检查', () => {
    const provider = createNovemberEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 500)]));
    step2(provider);
    const result = validateProvider(provider);
    expect(result.violations).toEqual([]);
    expect(provider.describe().ensoVersion).toBe(ENSO_VERSION);
  });

  it('包上 guardProvider 后逐帧仍不抛（坏值出不去 · W-134）', () => {
    const guarded = guardProvider(createNovemberEnsoProvider(buildEngine([PLAYER, enemyAt('e-1', 500)])));
    expect(() => guarded.snapshot()).not.toThrow();
  });

  function step2(provider: ReturnType<typeof createNovemberEnsoProvider>): void {
    for (let i = 0; i < 20; i += 1) {
      provider.snapshot();
      provider.act({ kind: 'right' });
    }
  }
});

/* ───────────────── H. reset ───────────────── */

describe('W-119 · H reset 语义（协议 §4.5）', () => {
  it('同 seed reset 回到开局：帧号与快照一致', () => {
    const engine = buildEngine([PLAYER, enemyAt('e-1', 600)], 11);
    const provider = createNovemberEnsoProvider(engine, { seed: 11 });
    const opening = JSON.stringify(provider.snapshot().state);
    step(engine, 40);
    expect(JSON.stringify(provider.snapshot().state)).not.toBe(opening);

    provider.reset({ seed: 11 });
    expect(JSON.stringify(provider.snapshot().state)).toBe(opening);
  });

  it('W-239：换 seed 的 reset 按目标种子重建开局（等价以 99 新建引擎），不再抛 RangeError', () => {
    // 旧口径「换种子抛 RangeError」被 Q1 裁定 A 取代（01 §4.5 不变量 3/6）：seed 在 checksum 内，
    // 因此必须走引擎纯初始化口 createInitialSnapshot(99) 真正重建，而不是改写旧快照。
    const provider = createNovemberEnsoProvider(buildEngine([PLAYER], 11), { seed: 11 });
    provider.reset({ seed: 99 });
    const fresh = createNovemberEnsoProvider(buildEngine([PLAYER], 99), { seed: 99 });
    expect(provider.snapshot().frame).toBe(0);
    expect(JSON.stringify(provider.snapshot().state)).toBe(JSON.stringify(fresh.snapshot().state));
  });
});
