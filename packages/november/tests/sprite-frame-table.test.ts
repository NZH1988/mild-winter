import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { drawSpriteFrame, getSpriteFrameState, parseSpriteFrameTable, resolveSpriteFrame } from '../src/renderer/sprite-frame-table';
import type { SpriteFrameTable } from '../src/renderer/sprite-frame-table';
import type { MinimalCanvasRenderingContext2D, MinimalImageElement } from '../src/types';

/**
 * W-132（搬运路径适配）＋ W-261（冷备份自足）：
 * ① 帧表资产原在**仓外**（旧仓 `AIGames/assets/frame-tables/`），W-261 已将测试实际用到的
 *    `neon-player.json` 逐字节复制入仓 `packages/november/tests/assets/frame-tables/`。
 *    默认走仓内 fixture，仍支持 `NOVEMBER_FRAME_TABLE_DIR` 覆盖；**缺资产照旧抛错，不静默 skip**。
 * ② 仓内 lib 无 DOM，DOM 名改用 `src/types.ts` 的最小形状（与 W-120 同款做法，
 *    不加全局 .d.ts、不用 as any）。
 */
const frameTablePath = resolve(
  process.env.NOVEMBER_FRAME_TABLE_DIR ?? resolve(process.cwd(), 'packages/november/tests/assets/frame-tables'),
  'neon-player.json',
)

const base = {
  version: 1,
  image: 'sprites/demo.png',
  frameWidth: 16,
  frameHeight: 16,
  columns: 4,
  rows: 2,
  anchor: { x: 8, y: 16 },
  states: {
    idle: { start: 0, frames: 2, fps: 8 },
    attack: { start: 3, frames: 1, fps: 12 },
  },
}

function fakeContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
  }
}

describe('November JSON 精灵帧表', () => {
  it('解析真实 Neon 帧表、别名、每帧矩形与底部锚点', () => {
    const json = JSON.parse(readFileSync(frameTablePath, 'utf8'))
    const table = parseSpriteFrameTable(json, {
      'attack-light-1': 'attack-light',
      'attack-light-2': 'attack-light',
      'attack-light-3': 'attack-light',
      'heavy-attack': 'attack-heavy',
      'air-attack': 'attack-air',
    })
    const parryAnchor = json.states['parry-success'].sourceAnchors[0]
    expect(table).toMatchObject({ frameWidth: 128, frameHeight: 128, columns: 7, rows: 5, anchor: { x: 64, y: json.anchor.y } })
    expect(getSpriteFrameState(table, 'attack-light-2')).toBe(table.states['attack-light'])
    expect(getSpriteFrameState(table, 'heavy-attack')).toBe(table.states['attack-heavy'])
    expect(getSpriteFrameState(table, 'air-attack')).toBe(table.states['attack-air'])
    expect(resolveSpriteFrame(table, 'parry-success', 0)).toMatchObject({
      status: 'ok',
      selection: { atlasFrame: 33, sourceRect: { x: 640, y: 512, width: 128, height: 128 }, anchor: parryAnchor, baseFacing: 1 },
    })
  })

  it('支持显式 frameMap、sourceRects、逐状态与逐帧锚点', () => {
    const table = parseSpriteFrameTable({
      ...base,
      states: {
        slash: {
          frames: 2,
          frameMap: [7, 2],
          sourceRects: [
            { x: 16, y: 0, width: 8, height: 12 },
            { x: 0, y: 16, width: 10, height: 14 },
          ],
          anchor: { x: 4, y: 12 },
          fps: 20,
          loop: true,
        },
      },
    })
    expect(resolveSpriteFrame(table, 'slash', 0)).toMatchObject({ status: 'ok', selection: { atlasFrame: 7, sourceRect: { x: 16, y: 0, width: 8, height: 12 }, anchor: { x: 4, y: 12 } } })
    expect(resolveSpriteFrame(table, 'slash', 1)).toMatchObject({ status: 'ok', selection: { atlasFrame: 2, sourceRect: { x: 0, y: 16, width: 10, height: 14 }, anchor: { x: 4, y: 12 } } })
    expect(resolveSpriteFrame(table, 'slash', 0, [2])).toMatchObject({ status: 'ok', selection: { atlasFrame: 2, sourceRect: { x: 0, y: 16 } } })
    expect(resolveSpriteFrame(table, 'slash', 0, [3])).toEqual({ status: 'missing-frame' })

    const custom = parseSpriteFrameTable({
      ...base,
      states: {
        slash: [{ atlasFrame: 1, rect: { x: 0, y: 0, width: 9, height: 11 }, anchor: { x: 3, y: 10 } }],
      },
    })
    expect(custom.states.slash?.sourceFrames[0]?.anchor).toEqual({ x: 3, y: 10 })
  })

  it('支持数组帧、stateAliases、别名链和 actions/groups 推断', () => {
    const table = parseSpriteFrameTable({
      ...base,
      states: { idle: [0, 2] },
      stateAliases: { step: 'move' },
      aliases: { move: 'walk' },
    }, { walk: 'idle' })
    expect(getSpriteFrameState(table, 'step')?.frames).toBe(2)
    expect(() => parseSpriteFrameTable({ ...base, aliases: { first: 'second', second: 'first' } })).toThrow(/循环/)
    expect(() => parseSpriteFrameTable({ ...base, aliases: { broken: 'missing' } })).toThrow(/目标不存在/)

    const actions = parseSpriteFrameTable({ ...base, states: undefined, actions: ['idle', 'run'], fps: { idle: 6 } })
    expect(actions.states.idle).toMatchObject({ start: 0, frames: 4, fps: 6, loop: true })
    expect(actions.states.run).toMatchObject({ start: 4, frames: 4, fps: 12 })
    const groups = parseSpriteFrameTable({ ...base, states: undefined, groups: { idle: 0, run: 1 }, fps: 9 })
    expect(groups.states.run).toMatchObject({ start: 4, frames: 4, fps: 9 })
  })

  it.each([
    ['非对象', null],
    ['版本错误', { ...base, version: 2 }],
    ['外部图片路径', { ...base, image: 'https://example.invalid/a.png' }],
    ['零帧尺寸', { ...base, frameWidth: 0 }],
    ['空状态', { ...base, states: {} }],
    ['越界帧区间', { ...base, states: { idle: { start: 7, frames: 2 } } }],
    ['非法帧号', { ...base, states: { idle: [-1] } }],
    ['别名与状态重名', { ...base, aliases: { idle: 'attack' } }],
    ['别名目标不存在', { ...base, aliases: { dead: 'missing' } }],
  ])('拒绝非法帧表：%s', (_name, value) => {
    expect(() => parseSpriteFrameTable(value)).toThrow()
  })

  it('缺失表、图集、状态和帧分别给出可回退结果', () => {
    const table: SpriteFrameTable = parseSpriteFrameTable(base)
    expect(resolveSpriteFrame(null, 'idle', 0)).toEqual({ status: 'missing-table' })
    expect(resolveSpriteFrame(table, 'missing', 0)).toEqual({ status: 'missing-state' })
    expect(resolveSpriteFrame(table, 'idle', -1)).toEqual({ status: 'missing-frame' })
    expect(resolveSpriteFrame(table, 'idle', 99, [0, 1])).toEqual({ status: 'missing-frame' })
    const ctx = fakeContext()
    expect(drawSpriteFrame({ ctx: ctx as unknown as MinimalCanvasRenderingContext2D, table, state: 'idle', simulationFrame: 0, x: 10, y: 20 })).toEqual({ drawn: false, reason: 'missing-sheet' })
    expect(ctx.drawImage).not.toHaveBeenCalled()
  })

  it('支持逐帧 baseFacing 并与实体朝向合成最终镜像', () => {
    const table = parseSpriteFrameTable({
      ...base,
      states: {
        idle: {
          frames: 2,
          frameMap: [0, 1],
          sourceAnchors: [{ x: 8, y: 16 }, { x: 8, y: 16 }],
          baseFacings: [1, -1],
        },
      },
    })
    expect(resolveSpriteFrame(table, 'idle', 1)).toMatchObject({ status: 'ok', selection: { baseFacing: -1 } })
    const ctx = fakeContext()
    drawSpriteFrame({ ctx: ctx as unknown as MinimalCanvasRenderingContext2D, image: {} as MinimalImageElement, table, state: 'idle', simulationFrame: 1, x: 0, y: 0, facing: -1 })
    expect(ctx.scale).toHaveBeenCalledWith(1, 1)
    expect(() => parseSpriteFrameTable({
      ...base,
      states: { idle: { frames: 1, frameMap: [0], baseFacings: [0] } },
    })).toThrow(/baseFacing/)
  })

  it.each([1, -1] as const)('以 pos 原点绘制，facing=%s 仅反射图像且不修改表', facing => {
    const table = parseSpriteFrameTable(base)
    const before = structuredClone(table)
    const image = {} as MinimalImageElement
    const ctx = fakeContext()
    const result = drawSpriteFrame({ ctx: ctx as unknown as MinimalCanvasRenderingContext2D, image, table, state: 'idle', simulationFrame: 1, x: 40, y: 60, facing })
    expect(result).toMatchObject({ drawn: true, selection: { sourceRect: { x: 16, y: 0 }, anchor: { x: 8, y: 16 } } })
    expect(ctx.translate).toHaveBeenCalledWith(40, 60)
    expect(ctx.scale).toHaveBeenCalledWith(facing === -1 ? -1 : 1, 1)
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 16, 0, 16, 16, -8, -16, 16, 16)
    expect(ctx.save).toHaveBeenCalledOnce()
    expect(ctx.restore).toHaveBeenCalledOnce()
    expect(table).toEqual(before)
  })
})
