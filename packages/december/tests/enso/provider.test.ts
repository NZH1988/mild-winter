/**
 * December ENSO 适配器 · W-116 验收（§五 1–9 + §5.1 8/9 + 判据 ③）
 *
 * 这份文件是**协议面**的验收，不是引擎行为的验收：
 *   - 引擎行为仍由 `tests/engine/*` 等 26 个搬来的文件守着；
 *   - 这里只问「AI 看到的世界」对不对。
 *
 * 判据 ③（换掉引擎实现，enso 调用方不用改）在最后一组用例里：同一个只用协议面的驱动器，
 * 跑 December 和弹跳球两个完全不同的引擎。
 */

import { describe, expect, it } from 'vitest';
import { validateProvider, type EnsoAction, type EnsoProvider } from '@mildwinter/enso';
import { GameEngine, createCombatState } from '../../src/engine/core.js';
import { DecemberEnsoProvider } from '../../src/enso/index.js';
import { PHYSICS_DT, vec3 } from '../../src/types.js';
import { testLevel } from '../fixtures.js';
import { BouncingBallProvider } from '../../../enso/examples/bouncing-ball/src/provider.js';

/* ───────────────────────── 夹具 ───────────────────────── */

const STEP = PHYSICS_DT;

/** player 在 (64,64)、敌人在正上方 24px、脚下有一堆金币。 */
const playableLevel = () => testLevel({
  spawnPoints: [
    { id: 'p', type: 'player', pos: vec3(64, 64, 32) },
    { id: 'e', type: 'enemy', pos: vec3(64, 40, 32), enemyId: 'dummy' },
    { id: 'l', type: 'loot', pos: vec3(64, 64, 32), loot: { kind: 'gold', quantity: 3 } },
  ],
});

function setup(seed = 7, stepSeconds = STEP) {
  const engine = new GameEngine(playableLevel(), seed);
  const provider = new DecemberEnsoProvider(engine, { stepSeconds });
  return { engine, provider };
}

const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (acc, key) => (acc as Record<string, unknown> | undefined)?.[key],
    root,
  );

function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.add(key);
      collectKeys(child, out);
    }
  }
  return out;
}

/* ───────────────────────── 1–4 · 说明书与投影 ───────────────────────── */

describe('describe()：AI 面对陌生引擎的第一份说明书', () => {
  it('五个协议字段齐备，summary 写清采样节奏/单位/拒绝规则', () => {
    const { provider } = setup();
    const descriptor = provider.describe();
    expect(descriptor.id).toBe('december');
    expect(descriptor.ensoVersion).toBe('1.0');
    expect(descriptor.timeModel).toBe('realtime');
    expect(descriptor.deterministic).toBe(true);
    expect(descriptor.actionKinds.length).toBeGreaterThan(0);
    // 采样节奏（逻辑帧 = stepSeconds 秒/帧）
    expect(descriptor.summary).toContain('帧');
    expect(descriptor.summary).toContain('秒');
    // W-224 重标：summary 必须区分「act 即时返回码」与「边界评估的 precondition」。
    for (const reason of ['not-playing', 'unknown-kind', 'invalid-params']) {
      expect(descriptor.summary).toContain(reason);
    }
    expect(descriptor.summary).toContain('precondition');
    expect(descriptor.summary).toContain('不是 act() 返回码');
  });

  it('validateProvider 零违规（协议合规的可执行形式）', () => {
    const { provider } = setup();
    const result = validateProvider(provider);
    expect(result.details).toEqual([]);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe('snapshot() 的语义投影（六规则 · 判据 ①②）', () => {
  it('没有引擎词汇、没有透传字段、没有引擎常量', () => {
    const { engine, provider } = setup();
    engine.step();
    const keys = collectKeys(provider.snapshot().state);

    /** 引擎内部词汇：出现即「整对象扩散 / 深挖 meta / 焊引擎常量」。 */
    const forbidden = [
      'physics', 'anim', 'meta', 'pos', 'tick', 'spriteKey', 'camera', 'cameraTarget',
      'zIndex', 'hurtboxes', 'hitbox', 'accumulator', 'timeScale', 'rngState', 'rngSeed',
      'collisionFilter', 'patrolPoints', 'attackSpeed', 'fixedDt', 'wasGrounded', 'prevPos',
      'moveInput', 'jumpPressed', 'invMass', 'restitution', 'screenShakes', 'triggerStates',
      'hitPauseTimer', 'PHYSICS_DT',
    ];
    expect([...keys].filter((key) => forbidden.includes(key))).toEqual([]);

    // 反面防呆：夹具里这些字段确实存在（否则上面的空数组毫无意义）
    expect(engine.state.entities[0]!.physics).toBeDefined();
    expect(engine.state.entities[0]!.anim).toBeDefined();
  });

  /** W-141 验收 2：一条断言同时看着「名字」和「值」——名必须是 Frames，值必须就是帧数。
   *  设武器冷却为已知帧数 17，投影出的 player.weapon.cooldownFramesRemaining 必须===17，
   *  且旧名 cooldownSeconds 必须消失。若采乙案 /60，此断言必红（17/60 != 17）。 */
  it('W-141 cooldownFramesRemaining：名实同单位（已知帧数 17 → 投影值 17，无 Seconds 旧名）', () => {
    const { engine, provider } = setup();
    const player = engine.state.entities.find((entity) => entity.id === engine.state.playerId)!;
    engine.equipWeapon(player.id, { fireInterval: 30, hitPause: 0 });
    player.weapon!.cooldownFrames = 17; // 已知帧数
    const weapon = at(provider.snapshot().state, 'player.weapon') as Record<string, unknown>;
    // 名字：单位写进字段名（规则六），旧名不得残留
    expect(weapon.cooldownFramesRemaining).toBeDefined();
    expect(weapon).not.toHaveProperty('cooldownSeconds');
    // 值：名与值同单位——帧数原样投影，不换算（甲案）
    expect(weapon.cooldownFramesRemaining).toBe(17);
  });

  it('state 里没有 undefined（ENSO 快照必须可 JSON 序列化）', () => {
    const { engine, provider } = setup();
    engine.step();
    const snapshot = provider.snapshot();
    expect(JSON.stringify(snapshot)).not.toContain('undefined');
    expect(validateProvider(provider).ok).toBe(true);
  });

  it('集合出口显式排序（规则五）：entities 按 id、装备按槽名、背包按 itemId', () => {
    const { engine, provider } = setup();
    const state = provider.snapshot().state as Record<string, unknown>;
    const entities = state['entities'] as ReadonlyArray<{ id: number }>;
    expect(entities.map((entity) => entity.id)).toEqual([...entities.map((entity) => entity.id)].sort((a, b) => a - b));

    const rpg = state['rpg'] as Record<string, unknown>;
    const inventory = rpg['inventory'] as ReadonlyArray<{ itemId: string }>;
    expect(inventory.map((stack) => stack.itemId)).toEqual([...inventory.map((stack) => stack.itemId)].sort());
    expect(engine.state.entities.length).toBeGreaterThan(0);
  });

  it('frame 由构造声明的 stepSeconds 决定，不是焊死的 PHYSICS_DT（规则四）', () => {
    const fast = setup(7, STEP);
    const slow = setup(7, STEP * 2);

    fast.engine.step();
    slow.engine.step();
    expect(fast.provider.snapshot().frame).toBe(1);
    expect(slow.provider.snapshot().frame).toBe(0);

    slow.engine.step();
    expect(slow.provider.snapshot().frame).toBe(1);
  });
});

/* ───────────────────────── 5 · §5.1 手感状态 ───────────────────────── */

describe('§5.1 手感状态：可查（断言 8）且往返不丢不变（断言 9）', () => {
  const seed = (engine: GameEngine) => {
    const player = engine.state.entities.find((entity) => entity.id === engine.state.playerId)!;
    player.combat!.invulnTimer = 12;
    player.combat!.stunTimer = 5;
    player.physics!.coyoteFrames = 4;
    player.physics!.jumpBufferFrames = 3;
    engine.state.hitPause = { timer: 4, totalFrames: 4, intensity: 1, attackerId: 1, defenderId: 2 };
    return player;
  };

  it('五项状态全部可从 snapshot().state 读出（含命中停顿的剩余帧，不只是布尔）', () => {
    const { engine, provider } = setup();
    seed(engine);
    const state = provider.snapshot().state;

    expect(at(state, 'player.feel.invulnerableFrames')).toBe(12);
    expect(at(state, 'player.feel.stunFrames')).toBe(5);
    expect(at(state, 'player.feel.coyoteFrames')).toBe(4);
    expect(at(state, 'player.feel.jumpBufferFrames')).toBe(3);
    expect(at(state, 'timing.hitPauseRemainingFrames')).toBe(4);
    // 击退的载体：引擎把击退加进速度，没有独立向量（见 provider.ts 注释）
    expect(at(state, 'player.velocity')).toBeDefined();
  });

  it('引擎快照往返后五项值不丢不变', () => {
    const source = setup(11);
    seed(source.engine);
    const before = source.provider.snapshot().state;

    const restoredEngine = new GameEngine(playableLevel(), 11);
    restoredEngine.restoreSnapshot(source.engine.createSnapshot());
    const restored = new DecemberEnsoProvider(restoredEngine, { stepSeconds: STEP }).snapshot().state;

    for (const path of [
      'player.feel.invulnerableFrames',
      'player.feel.stunFrames',
      'player.feel.coyoteFrames',
      'player.feel.jumpBufferFrames',
      'timing.hitPauseRemainingFrames',
      'player.velocity',
    ]) {
      expect(at(restored, path)).toEqual(at(before, path));
    }
  });
});

/* ───────────────────────── 6 · act 语义 ───────────────────────── */

describe('act()：受理≠生效，拒绝有原因码', () => {
  it('受理只改意图，效果等下一帧边界', () => {
    const { engine, provider } = setup();
    const before = provider.snapshot();
    expect(provider.act({ kind: 'right' })).toEqual({ ok: true });
    // 受理后世界没动（W-238：`state.input` 是输入态投影，受理当刻就反映未消费的持续键；
    // 其余世界状态逐字段不变）
    const after = provider.snapshot();
    const world = (state: Record<string, unknown>): Record<string, unknown> => {
      const { input: _input, ...rest } = state;
      return rest;
    };
    expect(world(after.state)).toEqual(world(before.state));
    expect(after.state['input'], 'W-238：受理后 state.input 立刻反映未消费的持续键').toEqual({
      held: ['right'],
      move: { x: 0, y: 0 },
      look: { x: 0, y: 0 },
    });
    expect(after.frame).toBe(before.frame);

    engine.step();
    const moved = at(provider.snapshot().state, 'player.position.x') as number;
    expect(moved).toBeGreaterThan(at(before.state, 'player.position.x') as number);
  });

  it('三类即时拒绝原因：not-playing / unknown-kind / invalid-params（precondition 改为固定步边界评估，见 W-224）', () => {
    const { engine, provider } = setup();
    expect(provider.act({ kind: 'fly' })).toEqual({ ok: false, rejected: 'unknown-kind' });
    expect(provider.act({ kind: 'equip' })).toEqual({ ok: false, rejected: 'invalid-params' });
    expect(provider.act({ kind: 'skill' })).toEqual({ ok: false, rejected: 'invalid-params' });
    // W-224 A-2：参数合法即受理（入队）；RPG precondition 在下一个固定步边界结算时评估。
    const rpgBefore = JSON.stringify(engine.state.rpg);
    expect(provider.act({ kind: 'equip', params: { itemId: 'not-in-bag' } })).toEqual({ ok: true });
    engine.update(PHYSICS_DT);
    expect(JSON.stringify(engine.state.rpg)).toBe(rpgBefore);

    engine.state.status = 'won';
    expect(provider.act({ kind: 'right' })).toEqual({ ok: false, rejected: 'not-playing' });
    expect(provider.actions()).toEqual([]);
  });

  it('reset() 回到构造时刻，且清掉持续按住', () => {
    const { engine, provider } = setup();
    const initial = provider.snapshot();
    provider.act({ kind: 'right' });
    engine.step();
    engine.step();
    expect(provider.snapshot().frame).toBe(2);

    provider.reset();
    expect(provider.snapshot()).toEqual(initial);

    // 按住状态已清：新的一帧不会再往右走
    engine.step();
    expect(at(provider.snapshot().state, 'player.position.x')).toBe(at(initial.state, 'player.position.x'));
  });
});

/* ───────────────────────── 7 · 最小可玩（验收 5） ───────────────────────── */

describe('最小可玩：只经 ENSO 面把一局玩到击杀 + 拾取', () => {
  it('移动 → 拾金币 → 连击杀敌 → 统计与实体数同步', () => {
    const { engine, provider } = setup();

    // 拾取：脚下那堆金币
    const currencyBefore = at(provider.snapshot().state, 'rpg.currency') as number;
    expect(provider.act({ kind: 'pickup' })).toEqual({ ok: true });
    engine.step();
    expect(at(provider.snapshot().state, 'rpg.currency')).toBeGreaterThan(currencyBefore);

    // 把木桩调弱一点，让 20 帧内能打死（这是布置场景，不是投影）
    const enemy = engine.state.entities.find((entity) => entity.type === 'enemy')!;
    enemy.ai = undefined;
    enemy.combat = createCombatState(10);

    for (let i = 0; i < 20; i++) {
      if (i % 8 === 0) expect(provider.act({ kind: 'attack' })).toEqual({ ok: true });
      engine.step();
    }

    const state = provider.snapshot().state;
    expect(at(state, 'progress.kills')).toBe(1);
    expect(at(state, 'counts.enemiesAlive')).toBe(0);
    expect(at(state, 'counts.activeEntities')).toBe(
      (at(state, 'entities') as ReadonlyArray<unknown>).length,
    );
  });
});

/* ───────────────────────── 8 · 判据 ③ ───────────────────────── */

/**
 * 只用协议面的帧驱动器：**不认识任何引擎**。
 *
 * `tick` 是宿主自己的帧泵（引擎特有，协议不管推进），
 * 决策与读取全在 `EnsoProvider` 上——这就是判据 ③ 的形状。
 */
function driveByProtocol(
  provider: EnsoProvider,
  tick: () => void,
  frames: number,
  pick: (actions: readonly EnsoAction[]) => EnsoAction | undefined,
): readonly number[] {
  const seen: number[] = [];
  for (let i = 0; i < frames; i++) {
    const action = pick(provider.actions());
    if (action) {
      const result = provider.act(action);
      expect(typeof result.ok).toBe('boolean');
      if (!result.ok) expect(typeof result.rejected).toBe('string');
    }
    tick();
    const snapshot = provider.snapshot();
    expect(Number.isInteger(snapshot.frame)).toBe(true);
    expect(typeof snapshot.status.phase).toBe('string');
    // 快照必须可 JSON 往返（协议不变量）
    expect(JSON.parse(JSON.stringify(snapshot.state))).toBeTruthy();
    seen.push(snapshot.frame);
  }
  return seen;
}

describe('判据 ③：同一份协议面代码，跑两个不同的引擎', () => {
  it('December（等距战斗）与弹跳球（2D 弹球）共用同一个驱动器', () => {
    const { engine, provider } = setup();
    const decemberFrames = driveByProtocol(
      provider,
      () => engine.step(),
      12,
      (actions) => actions.find((action) => action.kind === 'right'),
    );
    expect(decemberFrames.length).toBe(12);

    const ball = new BouncingBallProvider(3);
    const ballFrames = driveByProtocol(
      ball,
      () => ball.stepFrame(),
      12,
      (actions) => actions.find((action) => action.kind === 'move-left'),
    );
    expect(ballFrames.length).toBe(12);

    // 两者 frame 都严格递增 —— 驱动器不是空跑
    for (const frames of [decemberFrames, ballFrames]) {
      for (let i = 1; i < frames.length; i++) expect(frames[i]).toBeGreaterThan(frames[i - 1]!);
    }

    // 两个引擎的 describe() 走同一套校验器，都合格
    expect(validateProvider(provider).ok).toBe(true);
    expect(validateProvider(ball).ok).toBe(true);
  });
});
