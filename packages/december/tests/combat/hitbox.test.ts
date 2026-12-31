import { describe, expect, it } from 'vitest';
import { boxesOverlap, collectCombatHits, projectileAttack, resolveCombat, tickCombatState, tickCombatStates, updateProjectiles, worldHitbox } from '../../src/combat';
import { GameEngine, createCombatState, createEntity, createPhysicsBody } from '../../src/engine/core';
import { ENEMY_FILTER, PLAYER_FILTER, vec3, type Hitbox, type IsoEntity } from '../../src/types';
import { hitbox, testLevel } from '../fixtures';

function fighter(id: number, pos = vec3(64, 64, 32)): IsoEntity {
  return createEntity(id, {
    type: id === 1 ? 'player' : 'enemy', pos, team: id === 1 ? 0 : 1, facing8: 2,
    physics: createPhysicsBody({ pos, collisionFilter: { ...(id === 1 ? PLAYER_FILTER : ENEMY_FILTER) } }),
    combat: createCombatState(100), hurtboxes: [{ id: 'body', offset: vec3(0, 0, 16), size: vec3(24, 24, 32), invulnerable: false, armor: 0, properties: ['body'] }],
  });
}

function stateWith(entities: IsoEntity[]) {
  const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
  engine.state.entities = entities;
  return engine.state;
}

describe('命中框与受击框', () => {
  it('XYZ 三轴重叠判定', () => {
    expect(boxesOverlap(hitbox({ offset: vec3(20, 0, 16) }), { offset: vec3(0, 0, 16), size: vec3(24, 24, 32) }, vec3(0, 0, 32), vec3(30, 0, 32))).toBe(true);
    expect(boxesOverlap(hitbox({ offset: vec3(20, 0, 16) }), { offset: vec3(0, 0, 16), size: vec3(24, 24, 32) }, vec3(), vec3(100, 0, 32))).toBe(false);
    expect(boxesOverlap(hitbox(), { offset: vec3(0, 0, 96), size: vec3(24, 24, 32) }, vec3(), vec3())).toBe(false);
  });

  it('命中框按八方向旋转', () => {
    const east = { ...fighter(1), facing8: 2 as const };
    const north = { ...east, facing8: 0 as const };
    const box = worldHitbox(north, hitbox());
    expect(box.min.y).toBeLessThan(64);
    expect(box.max.y).toBeLessThan(64);
    expect(worldHitbox(east, hitbox()).min.x).toBeGreaterThan(64);
  });
});

describe('步前收集与统一结算', () => {
  it('友军、无敌、护甲与投射物免疫均生效', () => {
    const attacker = fighter(1);
    const defender = fighter(2, vec3(90, 64, 32));
    const state = stateWith([attacker, defender]);
    const attack = { attackerId: 1, hitbox: hitbox() as Hitbox };
    expect(collectCombatHits(state, [attack])).toHaveLength(1);
    defender.team = 0;
    expect(collectCombatHits(state, [attack])).toHaveLength(0);
    defender.team = 1; defender.combat!.invulnTimer = 2;
    expect(collectCombatHits(state, [attack])).toHaveLength(0);
    defender.combat!.invulnTimer = 0; defender.hurtboxes[0]!.armor = 4;
    defender.combat!.guarding = false;
    const damaged = resolveCombat(state, [attack]);
    expect(damaged.entities.find(item => item.id === 2)?.combat?.hp).toBe(94);
    expect(state.entities.find(item => item.id === 2)?.combat?.hp).toBe(100);
    defender.hurtboxes[0]!.properties = ['projectile-immune'];
    expect(collectCombatHits(state, [{ ...attack, hitbox: hitbox({ flags: ['projectile'] }) as Hitbox }])).toHaveLength(0);
  });

  it('no-attack-bonus 隔离投射物与技能的自定义攻击加成', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[0]!.combat!.attackBonus = 20;
    const scaled = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox({ damage: 10 }) as Hitbox }]);
    expect(scaled.entities[1]!.combat!.hp).toBe(70);
    const isolated = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox({ damage: 10, flags: ['projectile', 'no-attack-bonus'] }) as Hitbox }]);
    expect(isolated.entities[1]!.combat!.hp).toBe(90);
  });

  it('百分比减伤按整数百分点结算，避免 80% 减伤的浮点少扣', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[1]!.combat!.statusEffects = [{ id: 'shield', type: 'damage-reduction', stacks: 80, duration: 120, tickRate: 30, sourceId: 1 }];
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox({ damage: 100 }) as Hitbox }]);
    expect(next.entities[1]!.combat!.hp).toBe(80);
    expect(next.stats.damageDealt).toBe(20);
  });

  it('主动格挡减伤但仍受 chip damage', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[1]!.facing8 = 6;
    state.entities[1]!.combat!.guarding = true;
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]);
    expect(next.entities[1]!.combat!.hp).toBe(99);
    expect(next.entities[1]!.combat!.guard).toBe(40);
    state.entities[1]!.combat!.guard = 0;
    expect(resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!.combat!.hp).toBe(90);
  });

  it('只格挡前方攻击，背后命中完整受伤', () => {
    const front = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    front.entities[1]!.facing8 = 6;
    front.entities[1]!.combat!.guarding = true;
    const blocked = resolveCombat(front, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!;
    expect(blocked.combat).toMatchObject({ hp: 99, guard: 40, comboCount: 0, stunTimer: 0, guardStunTimer: 3, guarding: false });
    expect(blocked.anim.currentClip).toBe('idle');
    expect(blocked.physics?.vel).toEqual(vec3());
    expect(blocked.physics?.grounded).toBe(false);

    const back = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    back.entities[1]!.facing8 = 2;
    back.entities[1]!.combat!.guarding = true;
    const hurt = resolveCombat(back, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!;
    expect(hurt.combat).toMatchObject({ hp: 90, guard: 50, comboCount: 1, stunTimer: 5, guardStunTimer: 0, guarding: false });
    expect(hurt.anim.currentClip).toBe('hurt');
    expect(hurt.physics?.vel).toEqual(vec3(100, 0, 50));
    expect(hurt.physics?.grounded).toBe(false);
  });

  it('unblockable 绕过方向格挡', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[1]!.facing8 = 6;
    state.entities[1]!.combat!.guarding = true;
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox({ flags: ['unblockable'] }) as Hitbox }]);
    expect(next.entities[1]!.combat).toMatchObject({ hp: 90, guard: 50, stunTimer: 5, guarding: false });
  });

  it('格挡硬直期间不能再次格挡，结束后恢复', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    const defender = state.entities[1]!;
    defender.facing8 = 6;
    defender.combat!.guarding = true;
    defender.combat!.guardStunTimer = 2;
    const hurt = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!;
    expect(hurt.combat).toMatchObject({ hp: 90, stunTimer: 5, guardStunTimer: 2 });

    const recovered = tickCombatState(tickCombatState(hurt));
    expect(recovered.combat).toMatchObject({ guardStunTimer: 0, stunTimer: 3 });
    recovered.combat!.guarding = true;
    recovered.combat!.invulnTimer = 0;
    expect(resolveCombat(stateWith([fighter(1), recovered]), [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!.combat?.hp).toBe(89);
  });

  it('护槽耗尽触发破防硬直，期间按帧恢复', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[1]!.facing8 = 6;
    state.entities[1]!.combat!.guarding = true;
    state.entities[1]!.combat!.guard = 5;
    const broken = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!;
    expect(broken.combat).toMatchObject({ hp: 99, guard: 0, guardStunTimer: 30, guarding: false });

    let recovered = broken;
    for (let i = 0; i < 30; i++) recovered = tickCombatState(recovered);
    expect(recovered.combat).toMatchObject({ guard: 15, guardStunTimer: 0, guarding: false });
    recovered.combat!.guarding = true;
    expect(tickCombatState(recovered).combat?.guard).toBeCloseTo(14.75);
  });

  it('格挡不施加命中状态，也不打断当前动画', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    const defender = state.entities[1]!;
    defender.facing8 = 6;
    defender.combat!.guarding = true;
    defender.anim.currentClip = 'walk';
    defender.animState = 'walk';
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox({ flags: ['burn'] }) as Hitbox }]).entities[1]!;
    expect(next.combat?.statusEffects).toEqual([]);
    expect(next.anim.currentClip).toBe('walk');
  });

  it('护甲只取实际命中的受击框', () => {
    const defender = fighter(2, vec3(90, 64, 32));
    defender.hurtboxes.push({ id: 'head', offset: vec3(0, 0, 48), size: vec3(24, 24, 16), invulnerable: false, armor: 4, properties: ['head'] });
    const state = stateWith([fighter(1), defender]);
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]);
    expect(next.entities.find(item => item.id === 2)?.combat!.hp).toBe(90);
  });

  it('同一步多次命中同一目标只结算一次', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    const attack = { attackerId: 1, hitbox: hitbox({ id: 'a' }) as Hitbox };
    const next = resolveCombat(state, [attack, { ...attack, hitbox: hitbox({ id: 'b' }) as Hitbox }]);
    expect(next.entities.find(item => item.id === 2)?.combat?.hp).toBe(90);
  });

  it('死亡、统计与命中事件一致', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    state.entities[1]!.combat!.hp = 5;
    let deaths = 0;
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }], { onDeath: () => { deaths++; } });
    expect(next.entities.find(item => item.id === 2)?.active).toBe(false);
    expect(next.stats.kills).toBe(1);
    expect(next.stats.damageDealt).toBe(10);
    expect(deaths).toBe(1);
  });

  it('近战命中目标在同轮动画内不重复受伤', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    const next = resolveCombat(state, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]);
    expect(next.entities[0]!.anim.hitTargets).toEqual([2]);
    expect(resolveCombat(next, [{ attackerId: 1, hitbox: hitbox() as Hitbox }]).entities[1]!.combat!.hp).toBe(90);
  });

  it('持续伤害死亡按效果来源记统计并向钩子提交死亡后的状态', () => {
    const state = stateWith([fighter(1), fighter(2, vec3(90, 64, 32))]);
    const enemy = state.entities[1]!;
    enemy.combat!.hp = 1;
    enemy.combat!.statusEffects = [{ id: 'poison', type: 'poison', stacks: 5, duration: 1, tickRate: 1, sourceId: 1 }];
    let deaths = 0;
    let hookStateSawDeath = false;
    const next = tickCombatStates(state, { onDeath: (_entity, current) => {
      deaths++;
      hookStateSawDeath = current.entities.find(item => item.id === enemy.id)?.active === false;
    } });
    expect(next.entities.find(item => item.id === enemy.id)?.active).toBe(false);
    expect(next.stats.kills).toBe(1);
    expect(next.stats.damageDealt).toBe(1);
    expect(deaths).toBe(1);
    expect(hookStateSawDeath).toBe(true);
  });
});

describe('投射物', () => {
  it('沿速度移动、按目标去重并在消失时保留命中历史', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const owner = engine.spawnEntity(fighter(1));
    engine.state.entities = [owner];
    const projectile = engine.spawnProjectile(owner.id, hitbox({ id: 'bolt', offset: vec3(), flags: ['projectile'], size: vec3(8, 8, 8) }) as Hitbox, vec3(300, 0, 0), { lifetime: 2 });
    const defender = fighter(projectile.id + 1, vec3(80, 64, 32));
    engine.state.entities.push(defender);
    engine.state = updateProjectiles(engine.state, 1 / 60);
    const attack = projectileAttack(engine.state.entities.find(item => item.id === projectile.id)!)!;
    expect(attack.projectileId).toBe(projectile.id);
    engine.state = resolveCombat(engine.state, [attack]);
    expect(engine.state.entities.find(item => item.id === defender.id)?.combat?.hp).toBe(90);
    expect(engine.state.entities.find(item => item.id === projectile.id)?.active).toBe(false);
    expect(engine.state.entities.find(item => item.id === projectile.id)?.projectile?.hitTargets).toEqual([defender.id]);
  });

  it('高速投射物按行进方向判定格挡，不受当帧越位影响', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const owner = engine.spawnEntity(fighter(1));
    engine.state.entities = [owner];
    const projectile = engine.spawnProjectile(owner.id, hitbox({ id: 'guard-bolt', offset: vec3(), size: vec3(8, 8, 8), flags: ['projectile'] }) as Hitbox, vec3(12_000, 0, 0), { lifetime: 10 });
    const defender = fighter(projectile.id + 1, vec3(160, 64, 32));
    defender.facing8 = 6;
    defender.combat!.guarding = true;
    engine.state.entities.push(defender);

    engine.state = updateProjectiles(engine.state, 1 / 60);
    const moved = engine.state.entities.find(item => item.id === projectile.id)!;
    expect(moved.pos.x).toBeGreaterThan(defender.pos.x);
    const next = resolveCombat(engine.state, [projectileAttack(moved)!]);
    expect(next.entities.find(item => item.id === defender.id)!.combat).toMatchObject({ hp: 99, guard: 40, comboCount: 0 });
    expect(next.entities.find(item => item.id === defender.id)!.anim.currentClip).toBe('idle');
    expect(next.entities.find(item => item.id === defender.id)!.physics?.vel).toEqual(vec3());
    expect(next.entities.find(item => item.id === projectile.id)?.active).toBe(false);
  });

  it('穿透弹消耗 pierce 并记录多个不同目标', () => {
    const engine = new GameEngine(testLevel(), 1 /* W-138 保原值: 原默认 seed=1 */);
    const owner = engine.spawnEntity(fighter(1));
    engine.state.entities = [owner];
    const projectile = engine.spawnProjectile(owner.id, hitbox({ id: 'bolt', offset: vec3(), size: vec3(8, 8, 8), flags: ['projectile'] }) as Hitbox, vec3(300, 0, 0), { despawnOnHit: false, pierce: 1 });
    const first = fighter(projectile.id + 1, vec3(80, 64, 32));
    const second = fighter(projectile.id + 2, vec3(80, 64, 32));
    engine.state.entities.push(first, second);
    engine.state = updateProjectiles(engine.state, 1 / 60);
    engine.state = resolveCombat(engine.state, [projectileAttack(engine.state.entities.find(item => item.id === projectile.id)!)!]);
    expect(engine.state.entities.find(item => item.id === projectile.id)?.projectile?.hitTargets).toEqual([first.id, second.id]);
    expect(engine.state.entities.find(item => item.id === projectile.id)?.projectile?.pierce).toBe(0);
  });
});
