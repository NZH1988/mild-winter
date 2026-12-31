/** November JSON 精灵帧表：解析、校验与纯绘制。元数据只属于渲染层。 */

import type { MinimalCanvasImageSource, MinimalCanvasRenderingContext2D } from '../types';

export interface SpriteFrameAnchor { x: number; y: number }
export interface SpriteSourceRect { x: number; y: number; width: number; height: number }

export interface SpriteSourceFrame {
  atlasFrame: number;
  sourceRect: SpriteSourceRect;
  anchor: SpriteFrameAnchor;
  baseFacing: 1 | -1;
}

export interface SpriteFrameState {
  start: number;
  frames: number;
  fps: number;
  loop: boolean;
  anchor: SpriteFrameAnchor;
  sourceFrames: SpriteSourceFrame[];
}

export interface SpriteFrameTable {
  version: 1;
  image: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
  anchor: SpriteFrameAnchor;
  states: Record<string, SpriteFrameState>;
  aliases: Record<string, string>;
}

export type SpriteFrameFallbackReason = 'missing-table' | 'missing-sheet' | 'missing-state' | 'missing-frame';

export interface SpriteFrameSelection {
  state: string;
  simulationFrame: number;
  atlasFrame: number;
  sourceRect: SpriteSourceRect;
  anchor: SpriteFrameAnchor;
  baseFacing: 1 | -1;
}

export type SpriteFrameLookup =
  | { status: 'ok'; selection: SpriteFrameSelection }
  | { status: Exclude<SpriteFrameFallbackReason, 'missing-sheet'> };

interface FrameEntry {
  atlasFrame?: number;
  frame?: number;
  index?: number;
  rect?: SpriteSourceRect | number;
  sourceRect?: SpriteSourceRect | number;
  anchor?: SpriteFrameAnchor;
  baseFacing?: number;
}

type RawFrameEntry = number | FrameEntry;
type RawState = RawFrameEntry[] | Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || (value as number) <= 0) throw new Error(`${label} 必须是正整数`);
  return value as number;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || (value as number) < 0) throw new Error(`${label} 必须是非负整数`)
  return value as number
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} 必须是有限数`)
  return value
}

function stateName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]*$/.test(value)) throw new Error(`${label} 无效：${String(value)}`)
  return value
}

function parseAnchor(value: unknown, fallback: SpriteFrameAnchor, width: number, height: number, label: string): SpriteFrameAnchor {
  if (value === undefined) return { ...fallback }
  if (!isRecord(value)) throw new Error(`${label} 必须是对象`)
  const anchor = {
    x: finiteNumber(value.x, `${label}.x`),
    y: finiteNumber(value.y, `${label}.y`),
  }
  if (anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height) {
    throw new Error(`${label} 超出帧尺寸`)
  }
  return anchor
}

function parseBaseFacing(value: unknown, label: string): 1 | -1 {
  if (value === undefined) return 1
  if (value !== 1 && value !== -1) throw new Error(`${label} 必须是 1 或 -1`)
  return value
}

function parseRect(
  value: unknown,
  width: number,
  height: number,
  sheetWidth: number,
  sheetHeight: number,
  label: string,
): SpriteSourceRect {
  if (!isRecord(value)) throw new Error(`${label} 必须是对象`)
  const rect = {
    x: nonNegativeInteger(value.x, `${label}.x`),
    y: nonNegativeInteger(value.y, `${label}.y`),
    width: positiveInteger(value.width, `${label}.width`),
    height: positiveInteger(value.height, `${label}.height`),
  }
  if (rect.width > width || rect.height > height || rect.x + rect.width > sheetWidth || rect.y + rect.height > sheetHeight) {
    throw new Error(`${label} 超出图集范围`)
  }
  return rect
}

function gridRect(index: number, table: Pick<SpriteFrameTable, 'columns' | 'frameWidth' | 'frameHeight'>): SpriteSourceRect {
  return {
    x: (index % table.columns) * table.frameWidth,
    y: Math.floor(index / table.columns) * table.frameHeight,
    width: table.frameWidth,
    height: table.frameHeight,
  }
}

function parseFrameEntry(
  entry: RawFrameEntry,
  stateAnchor: SpriteFrameAnchor,
  grid: Pick<SpriteFrameTable, 'columns' | 'rows' | 'frameWidth' | 'frameHeight'>,
  capacity: number,
  label: string,
): SpriteSourceFrame {
  const atlasFrame = typeof entry === 'number'
    ? nonNegativeInteger(entry, `${label}.atlasFrame`)
    : nonNegativeInteger(entry.atlasFrame ?? entry.frame ?? entry.index, `${label}.atlasFrame`)
  if (atlasFrame >= capacity) throw new Error(`${label}.atlasFrame 超出图集范围`)
  const rect = typeof entry === 'number' || (entry.sourceRect === undefined && entry.rect === undefined)
    ? gridRect(atlasFrame, grid)
    : typeof entry.sourceRect === 'number'
      ? gridRect(entry.sourceRect, grid)
      : parseRect(entry.sourceRect ?? entry.rect, grid.frameWidth, grid.frameHeight, grid.columns * grid.frameWidth, grid.rows * grid.frameHeight, `${label}.sourceRect`)
  const anchor = typeof entry === 'number'
    ? { ...stateAnchor }
    : parseAnchor(entry.anchor, stateAnchor, rect.width, rect.height, `${label}.anchor`)
  const baseFacing = typeof entry === 'number' ? 1 : parseBaseFacing(entry.baseFacing, `${label}.baseFacing`)
  return { atlasFrame, sourceRect: rect, anchor, baseFacing }
}

function parseState(
  raw: RawState,
  grid: Pick<SpriteFrameTable, 'columns' | 'rows' | 'frameWidth' | 'frameHeight'>,
  tableAnchor: SpriteFrameAnchor,
  label: string,
  inferredStart = 0,
  inferredFrames?: number,
): SpriteFrameState {
  const capacity = grid.columns * grid.rows
  const anchor = parseAnchor(isRecord(raw) ? raw.anchor : undefined, tableAnchor, grid.frameWidth, grid.frameHeight, `${label}.anchor`)
  let entries: RawFrameEntry[]
  let start = inferredStart
  let fps = 12
  let loop = false

  if (Array.isArray(raw)) {
    if (!raw.length) throw new Error(`${label} 至少需要一帧`)
    entries = raw
  } else {
    fps = finiteNumber(raw.fps ?? 12, `${label}.fps`)
    if (fps <= 0) throw new Error(`${label}.fps 必须大于 0`)
    loop = raw.loop === true
    start = nonNegativeInteger(raw.start ?? inferredStart, `${label}.start`)
    const frameMap = raw.frameMap
    const sourceRects = raw.sourceRects ?? raw.rects
    const sourceAnchors = raw.sourceAnchors
    const baseFacings = raw.baseFacings
    const rawFrames = raw.frames
    if (frameMap !== undefined || sourceRects !== undefined) {
      if (start !== inferredStart && raw.start !== undefined) throw new Error(`${label} 的 start 不能与 frameMap/sourceRects 同用`)
      start = 0
      if (frameMap !== undefined && !Array.isArray(frameMap)) throw new Error(`${label}.frameMap 必须是数组`)
      if (sourceRects !== undefined && !Array.isArray(sourceRects)) throw new Error(`${label}.sourceRects 必须是数组`)
      if (sourceAnchors !== undefined && !Array.isArray(sourceAnchors)) throw new Error(`${label}.sourceAnchors 必须是数组`)
      if (baseFacings !== undefined && !Array.isArray(baseFacings)) throw new Error(`${label}.baseFacings 必须是数组`)
      const mapping = (frameMap ?? sourceRects) as unknown[]
      if (!mapping.length) throw new Error(`${label} 至少需要一帧`)
      if (frameMap !== undefined && sourceRects !== undefined && frameMap.length !== sourceRects.length) {
        throw new Error(`${label}.frameMap 与 sourceRects 长度不一致`)
      }
      if (sourceAnchors !== undefined && sourceAnchors.length !== mapping.length) {
        throw new Error(`${label}.sourceAnchors 长度不一致`)
      }
      if (baseFacings !== undefined && baseFacings.length !== mapping.length) {
        throw new Error(`${label}.baseFacings 长度不一致`)
      }
      entries = mapping.map((value, index) => {
        const metadata = {
          ...(sourceAnchors === undefined ? {} : { anchor: sourceAnchors[index] as SpriteFrameAnchor }),
          ...(baseFacings === undefined ? {} : { baseFacing: baseFacings[index] as number }),
        }
        if (frameMap !== undefined) {
          const atlasFrame = nonNegativeInteger(value, `${label}.frameMap[${index}]`)
          return sourceRects === undefined
            ? { atlasFrame, ...metadata }
            : { atlasFrame, sourceRect: sourceRects[index] as SpriteSourceRect, ...metadata }
        }
        return typeof value === 'number' ? { atlasFrame: value, ...metadata } : { ...(value as FrameEntry), ...metadata }
      })
    } else if (Array.isArray(rawFrames)) {
      if (!rawFrames.length) throw new Error(`${label} 至少需要一帧`)
      entries = rawFrames as RawFrameEntry[]
      start = 0
    } else {
      const count = positiveInteger(rawFrames ?? inferredFrames, `${label}.frames`)
      if (start + count > capacity) throw new Error(`${label} 帧区间超出图集范围`)
      entries = Array.from({ length: count }, (_, index) => start + index)
    }
  }

  const sourceFrames = entries.map((entry, index) => parseFrameEntry(entry, anchor, grid, capacity, `${label}[${index}]`))
  return { start, frames: sourceFrames.length, fps, loop, anchor, sourceFrames }
}

function resolveAlias(name: string, aliases: Record<string, string>): string {
  const seen = new Set<string>()
  let current = name
  while (aliases[current]) {
    if (seen.has(current)) throw new Error(`帧表别名存在循环：${current}`)
    seen.add(current)
    current = aliases[current]!
  }
  return current
}

/** 解析并深拷贝帧表。aliases 可补充引擎状态到美术状态的映射。 */
export function parseSpriteFrameTable(value: unknown, aliases: Record<string, string> = {}): SpriteFrameTable {
  if (!isRecord(value)) throw new Error('精灵帧表顶层必须是对象')
  if (value.version !== 1) throw new Error('精灵帧表 version 必须为 1')
  if (typeof value.image !== 'string' || !value.image.trim() || value.image.includes('..') || value.image.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(value.image)) {
    throw new Error('精灵帧表 image 无效')
  }
  const grid = {
    frameWidth: positiveInteger(value.frameWidth, 'frameWidth'),
    frameHeight: positiveInteger(value.frameHeight, 'frameHeight'),
    columns: positiveInteger(value.columns, 'columns'),
    rows: positiveInteger(value.rows, 'rows'),
  }
  const capacity = grid.columns * grid.rows
  const tableAnchor = parseAnchor(value.anchor, { x: grid.frameWidth / 2, y: grid.frameHeight }, grid.frameWidth, grid.frameHeight, 'anchor')
  const rawStates = value.states ?? value.frames
  const states: Record<string, SpriteFrameState> = {}

  if (rawStates !== undefined) {
    if (!isRecord(rawStates) || !Object.keys(rawStates).length) throw new Error('精灵帧表 states 必须是非空对象')
    for (const [name, raw] of Object.entries(rawStates)) {
      const validName = stateName(name, '状态名')
      if (!Array.isArray(raw) && !isRecord(raw)) throw new Error(`状态 ${validName} 必须是对象或数组`)
      states[validName] = parseState(raw as RawState, grid, tableAnchor, `states.${validName}`)
    }
  } else if (Array.isArray(value.actions)) {
    const fps = isRecord(value.fps) ? value.fps : {}
    const directions = Array.isArray(value.directions) ? value.directions.length : 1
    const framesPerAction = Math.max(1, Math.floor(grid.columns / Math.max(1, directions)))
    value.actions.forEach((action, index) => {
      const name = stateName(action, '动作名')
      if (index * framesPerAction + framesPerAction > capacity) throw new Error(`动作 ${name} 帧区间超出图集范围`)
      states[name] = parseState({ frames: framesPerAction, fps: fps[name] ?? 12, loop: name === 'idle' || name === 'move' }, grid, tableAnchor, `actions.${name}`, index * framesPerAction, framesPerAction)
    })
  } else if (isRecord(value.groups)) {
    for (const [name, row] of Object.entries(value.groups)) {
      const validName = stateName(name, '组名')
      const start = nonNegativeInteger(row, `groups.${validName}`) * grid.columns
      states[validName] = parseState({ frames: grid.columns, fps: value.fps ?? 12, loop: true }, grid, tableAnchor, `groups.${validName}`, start, grid.columns)
    }
  } else {
    throw new Error('精灵帧表缺少 states/actions/groups')
  }

  const rawAliases = { ...(isRecord(value.aliases) ? value.aliases : {}), ...(isRecord(value.stateAliases) ? value.stateAliases : {}), ...aliases }
  const parsedAliases: Record<string, string> = {}
  for (const [alias, target] of Object.entries(rawAliases)) {
    const validAlias = stateName(alias, '别名')
    const validTarget = stateName(target, '别名目标')
    if (states[validAlias]) throw new Error(`帧表别名与状态重名：${validAlias}`)
    parsedAliases[validAlias] = validTarget
  }
  for (const alias of Object.keys(parsedAliases)) {
    const target = resolveAlias(alias, parsedAliases)
    if (!states[target]) throw new Error(`帧表别名目标不存在：${alias} -> ${target}`)
  }

  return { version: 1, image: value.image, ...grid, anchor: tableAnchor, states, aliases: parsedAliases }
}

export function getSpriteFrameState(table: SpriteFrameTable | null | undefined, state: string): SpriteFrameState | undefined {
  if (!table) return undefined
  return table.states[resolveAlias(state, table.aliases)]
}

/** simulationFrame 可通过 frameMap 显式映射到图集帧；越界不钳制，交给调用方回退。 */
export function resolveSpriteFrame(
  table: SpriteFrameTable | null | undefined,
  state: string,
  simulationFrame: number,
  frameMap?: readonly number[],
): SpriteFrameLookup {
  if (!table) return { status: 'missing-table' }
  const resolvedState = getSpriteFrameState(table, state)
  if (!resolvedState) return { status: 'missing-state' }
  if (!Number.isInteger(simulationFrame) || simulationFrame < 0) return { status: 'missing-frame' }
  const atlasFrame = frameMap
    ? frameMap[simulationFrame]
    : resolvedState.sourceFrames[simulationFrame]?.atlasFrame
  if (atlasFrame === undefined) return { status: 'missing-frame' }
  const source = frameMap
    ? resolvedState.sourceFrames.find(frame => frame.atlasFrame === atlasFrame)
    : resolvedState.sourceFrames[simulationFrame]
  if (!source) return { status: 'missing-frame' }
  return {
    status: 'ok',
    selection: {
      state: resolveAlias(state, table.aliases),
      simulationFrame,
      atlasFrame,
      sourceRect: { ...source.sourceRect },
      anchor: { ...source.anchor },
      baseFacing: source.baseFacing,
    },
  }
}

export interface DrawSpriteFrameOptions {
  ctx: MinimalCanvasRenderingContext2D
  image?: MinimalCanvasImageSource | null
  table?: SpriteFrameTable | null
  state: string
  simulationFrame: number
  x: number
  y: number
  facing?: number
  frameMap?: readonly number[]
  fallback?: (reason: SpriteFrameFallbackReason) => void
}

export type DrawSpriteFrameResult =
  | { drawn: true; selection: SpriteFrameSelection }
  | { drawn: false; reason: SpriteFrameFallbackReason };

/** 以实体 physics.pos 为原点绘制；不读取或修改任何模拟状态。 */
export function drawSpriteFrame(options: DrawSpriteFrameOptions): DrawSpriteFrameResult {
  const { ctx, image, table, state, simulationFrame, x, y } = options
  if (!table) {
    options.fallback?.('missing-table')
    return { drawn: false, reason: 'missing-table' }
  }
  if (!image) {
    options.fallback?.('missing-sheet')
    return { drawn: false, reason: 'missing-sheet' }
  }
  const lookup = resolveSpriteFrame(table, state, simulationFrame, options.frameMap)
  if (lookup.status !== 'ok') {
    options.fallback?.(lookup.status)
    return { drawn: false, reason: lookup.status }
  }
  const { sourceRect, anchor, baseFacing } = lookup.selection
  ctx.save()
  ctx.translate(x, y)
  ctx.scale((options.facing === -1 ? -1 : 1) * baseFacing, 1)
  ctx.drawImage(
    image,
    sourceRect.x, sourceRect.y, sourceRect.width, sourceRect.height,
    -anchor.x, -anchor.y, sourceRect.width, sourceRect.height,
  )
  ctx.restore()
  return { drawn: true, selection: lookup.selection }
}
