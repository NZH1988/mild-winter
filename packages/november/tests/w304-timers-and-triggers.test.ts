/**
 * W-304 · K-42 前两项永久回归（原 G-002 复现脚本转正，断言已按修复后语义反转）
 *
 * 1) AI 黑板计时器：单固定步只递减一次（40→39，不再是 38）；零界语义全模块统一为「<=0 移除键」。
 * 2) processTriggers：once 冷却能推进（40 跑 10 帧 → 30）；调用方旧 Map / 旧 state 对象不被原地篡改。
 */
import { describe, expect, it } from 'vitest'
import type { AIBlackboard, Entity, Trigger } from '../src/types'
import { Blackboard } from '../src/ai/decision'
import { createPatrolBlackboard, updateBlackboard } from '../src/ai/presets'
import { processTriggers, type TriggerState } from '../src/level/triggers'

/** 最小 Entity 桩：只有黑板创建与 updateBlackboard 会读到的字段。 */
function makeEntity(id = 'player', x = 0, y = 0): Entity {
  return {
    id,
    type: 'player',
    active: true,
    physics: { pos: { x, y }, aabb: { min: { x: -8, y: -16 }, max: { x: 8, y: 0 } } },
  } as unknown as Entity
}

function makeBlackboard(entity: Entity): AIBlackboard {
  return createPatrolBlackboard(entity, { aggroRange: 200, loseRange: 400 })
}

/** processTriggers 的最小 world 桩。 */
function makeWorld(frame = 1) {
  return {
    entities: new Map<string, Entity>(),
    flags: new Map<string, boolean>(),
    frame,
    spawnPoints: new Map<string, unknown>(),
    pendingSpawns: [] as unknown[],
    audio: null,
    cameraShake: null,
    onCustomAction: null,
    pendingDialogue: '',
  }
}

function makeOnceTrigger(cooldown = 40): Trigger {
  return {
    id: 't-once',
    aabb: { min: { x: -1e9, y: -1e9 }, max: { x: 1e9, y: 1e9 } },
    type: 'once',
    condition: { type: 'flag', flag: 'never', value: true },
    actions: [],
    cooldown,
  }
}

describe('W-304-A · AI 黑板计时器：单点递减 + 零界统一', () => {
  it('A1 一个固定步（tickTimers + updateBlackboard）后 40 → 39，不再双减成 38', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    Blackboard.setTimer(bb, 'attack', 40)

    // 模拟一个固定步内的两次既有调用（顺序与引擎一致：先 tickTimers，再帧末 updateBlackboard）
    Blackboard.tickTimers(bb)
    updateBlackboard(bb, entity, null, 1)

    expect(Blackboard.getTimer(bb, 'attack')).toBe(39)
    expect(bb.timers['attack']).toBe(39)
  })

  it('A2 连跑 5 个固定步：40 → 35（每步恰好 1）', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    Blackboard.setTimer(bb, 'attack', 40)
    for (let i = 0; i < 5; i += 1) {
      Blackboard.tickTimers(bb)
      updateBlackboard(bb, entity, null, i + 1)
    }
    expect(Blackboard.getTimer(bb, 'attack')).toBe(35)
  })

  it('A3 零界统一为「<=0 移除键」：初值 1 一步后被移除，getTimer 读作 0', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    Blackboard.setTimer(bb, 'spark', 1)

    Blackboard.tickTimers(bb)
    updateBlackboard(bb, entity, null, 1)

    expect('spark' in bb.timers).toBe(false)
    expect(Blackboard.getTimer(bb, 'spark')).toBe(0)
  })

  it('A4 updateBlackboard 不再重新引入已移除的键（零界只有一套）', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    Blackboard.setTimer(bb, 'spark', 1)
    Blackboard.tickTimers(bb)
    expect('spark' in bb.timers).toBe(false)

    updateBlackboard(bb, entity, null, 2)
    expect('spark' in bb.timers).toBe(false)
    expect(Object.keys(bb.timers)).toEqual([])
  })

  it('A5 updateBlackboard 其它职责不受影响（custom.frame 仍更新）', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    updateBlackboard(bb, entity, null, 42)
    expect(bb.custom['frame']).toBe(42)
  })
})

describe('W-304-B · processTriggers：once 冷却推进 + 不可变更新', () => {
  it('B1 once 已触发（active=false, cooldown=40）跑 10 帧 → 30（修复前恒 40）', () => {
    const triggers = new Map([['t-once', makeOnceTrigger(40)]])
    let states = new Map<string, TriggerState>([
      ['t-once', { triggerId: 't-once', cooldown: 40, active: false, lastActivatedFrame: 0 }],
    ])
    const world = makeWorld()
    for (let frame = 1; frame <= 10; frame += 1) {
      world.frame = frame
      states = processTriggers(triggers, states, new Map(), world)
    }
    expect(states.get('t-once')!.cooldown).toBe(30)
  })

  it('B2 调用方传入的旧 Map 与旧 state 对象逐字节未被篡改（不可变更新）', () => {
    const triggers = new Map([['t-once', makeOnceTrigger(40)]])
    const oldState: TriggerState = { triggerId: 't-once', cooldown: 40, active: true, lastActivatedFrame: 0 }
    const oldStates = new Map<string, TriggerState>([['t-once', oldState]])
    const beforeState = JSON.stringify(oldState)
    const beforeMap = JSON.stringify([...oldStates.entries()])

    const world = makeWorld()
    const next = processTriggers(triggers, oldStates, new Map(), world)

    expect(JSON.stringify(oldState)).toBe(beforeState)
    expect(JSON.stringify([...oldStates.entries()])).toBe(beforeMap)
    expect(oldStates.get('t-once')!.cooldown).toBe(40)
    // 新 Map 是独立推进后的状态
    expect(next.get('t-once')!.cooldown).toBe(39)
    expect(next).not.toBe(oldStates)
  })

  it('B3 冷却是新对象而非同一引用（newStates 里存的是拷贝）', () => {
    const triggers = new Map([['t-once', makeOnceTrigger(40)]])
    const oldState: TriggerState = { triggerId: 't-once', cooldown: 40, active: false, lastActivatedFrame: 0 }
    const oldStates = new Map<string, TriggerState>([['t-once', oldState]])
    const next = processTriggers(triggers, oldStates, new Map(), makeWorld())
    expect(next.get('t-once')).not.toBe(oldState)
  })

  it('B4 repeat 路径语义不变：冷却中同样单点递减', () => {
    const repeat: Trigger = { ...makeOnceTrigger(20), id: 't-repeat', type: 'repeat' }
    const triggers = new Map([['t-repeat', repeat]])
    let states = new Map<string, TriggerState>([
      ['t-repeat', { triggerId: 't-repeat', cooldown: 20, active: true, lastActivatedFrame: 0 }],
    ])
    const world = makeWorld()
    for (let frame = 1; frame <= 10; frame += 1) {
      world.frame = frame
      states = processTriggers(triggers, states, new Map(), world)
    }
    expect(states.get('t-repeat')!.cooldown).toBe(10)
  })

  it('B5 once 冷却到 0 后仍不再触发（active=false 语义保持）', () => {
    const triggers = new Map([['t-once', makeOnceTrigger(2)]])
    let states = new Map<string, TriggerState>([
      ['t-once', { triggerId: 't-once', cooldown: 2, active: false, lastActivatedFrame: 0 }],
    ])
    const world = makeWorld()
    for (let frame = 1; frame <= 5; frame += 1) {
      world.frame = frame
      states = processTriggers(triggers, states, new Map(), world)
    }
    const st = states.get('t-once')!
    expect(st.cooldown).toBe(0)
    expect(st.active).toBe(false)
  })
})

describe('W-304-C · 快照 timers 键形与既有语义', () => {
  it('C1 缺失的计时器键读出 0（getTimer 的 || 0 契约，删键不改变调用方读到值）', () => {
    const bb = makeBlackboard(makeEntity())
    expect('never-set' in bb.timers).toBe(false)
    expect(Blackboard.getTimer(bb, 'never-set')).toBe(0)
  })

  it('C2 快照内 timers 为普通对象，键移除后仍可 JSON 往返（旧存档读取不受影响）', () => {
    const entity = makeEntity()
    const bb = makeBlackboard(entity)
    Blackboard.setTimer(bb, 'attack', 2)
    Blackboard.tickTimers(bb)
    Blackboard.tickTimers(bb)
    expect('attack' in bb.timers).toBe(false)
    const roundTrip = JSON.parse(JSON.stringify(bb.timers)) as Record<string, number>
    expect(roundTrip).toEqual({})
    expect(Blackboard.getTimer({ ...bb, timers: roundTrip } as AIBlackboard, 'attack')).toBe(0)
  })
})
