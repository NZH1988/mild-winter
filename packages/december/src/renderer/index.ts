/** December 渲染：显式关卡、等距地形、深度排序与视差层；光照契约见 `./lighting-contract.js` */

import type {
  GameState, IsoEntity, IsoTile, MinimalCanvas, MinimalCanvasImage, MinimalCanvasRenderingContext2D, MinimalImageElement, Vec2,
} from '../types.js';
import { WORLD_Z_STEP, worldToScreen } from '../types.js';
import { tileSurfaceHeight } from '../physics/index.js';
import { lootHoverOffset, lootRarityColor } from '../loot.js';
import { loadImageElement } from '@mildwinter/shared/minimal-dom';
import type { LightRig, LitSurface } from './lighting-contract.js';
import { beginLightPass } from './lighting-contract.js';
import { applyLightPass } from './light-pass.js';

export * from './lighting-contract.js';

/**
 * W-177：图片加载内核已换调 `@mildwinter/shared/minimal-dom` 的显式工厂（D-037 ②）——
 * 构造注入可整体替换（测试塞假 loader）；headless 下无 Image 时诚实失败（W-115 口径不变）。
 */

export const ART_DIRECTIONS = ['south', 'east', 'north', 'west'] as const;
export type ArtDirection = typeof ART_DIRECTIONS[number];

export interface SpriteAnimation {
  row: number;
  frames: number;
  framesPerRow: number;
  fps: number;
  loop: boolean;
}

export interface SpriteSheet {
  image: MinimalCanvasImage;
  frameWidth: number;
  frameHeight: number;
  framesPerRow: number;
  animations: Record<string, SpriteAnimation>;
  /** 与图集行顺序一致；缺省时保留旧版 animation.row 行为。 */
  directions?: readonly ArtDirection[];
  /** 帧内脚底锚点；缺省为帧底边中心。 */
  anchor?: Vec2;
}

export interface TileSpriteSheet {
  image: MinimalCanvasImage;
  frameWidth: number;
  frameHeight: number;
  framesPerRow: number;
  /** 变体名与帧序一致，由调用方显式选择。 */
  variants: readonly string[];
}

export interface RenderContext {
  canvas: MinimalCanvas;
  ctx: MinimalCanvasRenderingContext2D;
  sprites: Map<string, SpriteSheet>;
  /** 地形类型到等距图集的显式映射。 */
  tiles?: Map<string, TileSpriteSheet>;
  tileVariant?: (tile: IsoTile, tx: number, ty: number, variants: readonly string[]) => string;
  camera?: Vec2;
  debug?: boolean;
  /**
   * W-203「第一束光」：缺省 / `null` ＝ 无光路径（与没有这个字段时逐字节相同）。
   * 传入 `LightRig` 即声明世界层受这一盏灯照；HUD 等覆盖层画在光之后，不受光。
   * 每次渲染都会校验，非法值抛 `TypeError` / `RangeError`（失败关闭，不静默回退）。
   * 用法：`docs/光照-第一束光.md`
   */
  lighting?: LightRig | null;
  /**
   * W-203：受光表面工厂——光通道在「世界层画完、HUD 之前」调用它读写整帧像素（`LitSurface`）。
   * 宿主注入（软件画布直接给 pixels；浏览器在工厂里 getImageData、flush 里 putImageData）；
   * 要求了 `lighting` 却没有它时，渲染器抛错，而不是画出一帧没受光的画面。
   */
  litSurface?: () => LitSurface;
}

export interface SpriteFrameRect {
  sx: number;
  sy: number;
  width: number;
  height: number;
  row: number;
}

const FACING8_TO_ART: readonly ArtDirection[] = ['north', 'east', 'east', 'south', 'south', 'west', 'west', 'north'];

/** 实时实体朝向按世界 XY 主轴量化，NE/SE/SW/NW 归入最近的艺术四向。 */
export function quantizeFacing8(facing8: number): ArtDirection {
  return FACING8_TO_ART[((Math.trunc(facing8) % 8) + 8) % 8] ?? 'south';
}

export function selectTileVariant(tx: number, ty: number, variants: readonly string[]): string | undefined {
  if (!variants.length) return undefined;
  const index = ((tx * 7 + ty * 11) % variants.length + variants.length) % variants.length;
  return variants[index];
}

export function tileFrameRect(sheet: TileSpriteSheet, variant: string | undefined): SpriteFrameRect | undefined {
  const index = variant === undefined ? -1 : sheet.variants.indexOf(variant);
  if (index < 0) return undefined;
  return {
    sx: (index % sheet.framesPerRow) * sheet.frameWidth,
    sy: Math.floor(index / sheet.framesPerRow) * sheet.frameHeight,
    width: sheet.frameWidth,
    height: sheet.frameHeight,
    row: Math.floor(index / sheet.framesPerRow),
  };
}

export function spriteFrameRect(
  sheet: SpriteSheet,
  clipName: string,
  facing8: number,
  frame = 0,
): SpriteFrameRect | undefined {
  const animation = sheet.animations[clipName] ?? sheet.animations.idle;
  if (!animation || animation.frames < 1 || animation.framesPerRow < 1) return undefined;
  const direction = quantizeFacing8(facing8);
  const row = sheet.directions ? sheet.directions.indexOf(direction) : animation.row;
  if (row < 0) return undefined;
  const safeFrame = Math.min(Math.max(0, Math.trunc(frame)), animation.frames - 1);
  return {
    sx: (safeFrame % animation.framesPerRow) * sheet.frameWidth,
    sy: row * sheet.frameHeight,
    width: sheet.frameWidth,
    height: sheet.frameHeight,
    row,
  };
}

export function entityDepthKey(entity: IsoEntity): number {
  return entity.depth.layer * 1_000_000 + (entity.pos.x + entity.pos.y) * 100 + entity.pos.z * 10 + entity.depth.offset;
}

function screenPosition(entity: IsoEntity, _width: number, _height: number): Vec2 {
  return worldToScreen(entity.pos);
}

function drawBackground(ctx: RenderContext, state: GameState, camera: Vec2): void {
  const { canvas, ctx: c } = ctx;
  for (const layer of [...state.level.depthLayers].sort((a, b) => a.depth - b.depth)) {
    if (!layer.enabled) continue;
    c.save();
    c.globalAlpha = layer.opacity ?? 1;
    if (layer.image) {
      const image = ctx.sprites.get(layer.image)?.image;
      if (image) {
        const offsetX = layer.offset?.x ?? 0;
        const offsetY = layer.offset?.y ?? 0;
        const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        c.drawImage(image, offsetX - camera.x * layer.parallax % width, offsetY - camera.y * layer.parallax % height, width, height);
      }
    } else {
      c.fillStyle = `hsl(${215 + layer.depth * 8} 35% ${12 + layer.depth * 2}%)`;
      c.fillRect(0, 0, canvas.width, canvas.height);
    }
    c.restore();
  }
}

function tracePolygon(c: MinimalCanvasRenderingContext2D, points: Vec2[]): void {
  c.beginPath();
  c.moveTo(points[0]!.x, points[0]!.y);
  for (const point of points.slice(1)) c.lineTo(point.x, point.y);
  c.closePath();
}

function drawTile(ctx: RenderContext, state: GameState, tx: number, ty: number, tile: NonNullable<GameState['level']['tiles'][number]>): void {
  const { ctx: c } = ctx;
  const size = state.level.tileSize;
  const corners = [
    { x: tx * size, y: ty * size },
    { x: (tx + 1) * size, y: ty * size },
    { x: (tx + 1) * size, y: (ty + 1) * size },
    { x: tx * size, y: (ty + 1) * size },
  ];
  const top = corners.map(corner => worldToScreen({ ...corner, z: tileSurfaceHeight(tx, ty, tile, corner.x, corner.y, size) }));
  if (tile.type === 'wall') {
    const base = tile.height * WORLD_Z_STEP;
    const bottom = corners.map(corner => worldToScreen({ ...corner, z: base }));
    for (const [a, b] of [[1, 2], [2, 3]] as const) {
      tracePolygon(c, [top[a]!, top[b]!, bottom[b]!, bottom[a]!]);
      c.fillStyle = a === 1 ? '#374151' : '#293241';
      c.fill();
    }
  }

  const sheet = ctx.tiles?.get(tile.type);
  const variants = sheet?.variants ?? [];
  const variant = ctx.tileVariant?.(tile, tx, ty, variants) ?? selectTileVariant(tx, ty, variants);
  const rect = sheet ? tileFrameRect(sheet, variant) : undefined;
  // 等距菱形的屏幕 Y 本来就逐角变化；只有世界表面非坡度时才可直接贴菱形图。
  const flatTop = tile.type !== 'slope' || !tile.slope;
  if (sheet && rect && flatTop) {
    const minX = Math.min(...top.map(point => point.x));
    const minY = Math.min(...top.map(point => point.y));
    const width = Math.max(...top.map(point => point.x)) - minX;
    const height = Math.max(...top.map(point => point.y)) - minY;
    c.drawImage(sheet.image, rect.sx, rect.sy, rect.width, rect.height, minX, minY, width, height);
  } else {
    tracePolygon(c, top);
    c.fillStyle = tile.type === 'wall' ? '#4b5563' : tile.type === 'water' ? '#1d4ed8' : tile.type === 'oneway' ? '#8b5cf6' : tile.type === 'slope' ? '#475569' : '#334155';
    c.fill();
  }
  tracePolygon(c, top);
  c.strokeStyle = 'rgba(255,255,255,.12)';
  c.stroke();
}

function paintDepth(item: { kind: 'tile'; tx: number; ty: number; tile: NonNullable<GameState['level']['tiles'][number]> } | { kind: 'entity'; entity: IsoEntity }, tileSize: number): number {
  if (item.kind === 'tile') return ((item.tx + item.ty + 1) * tileSize) * 100 + item.tile.height * WORLD_Z_STEP * 10;
  const entity = item.entity;
  return (entity.pos.x + entity.pos.y) * 100 + entity.pos.z * 10 + entity.depth.offset + entity.depth.layer * 0.001 + entity.zIndex * 0.00001;
}

function drawHealthBar(c: MinimalCanvasRenderingContext2D, entity: IsoEntity, x: number, y: number): void {
  if (!entity.combat || entity.type === 'projectile') return;
  const width = 40;
  c.fillStyle = '#111827';
  c.fillRect(x - width / 2, y - 28, width, 4);
  c.fillStyle = entity.combat.hp / entity.combat.maxHp > 0.3 ? '#22c55e' : '#ef4444';
  c.fillRect(x - width / 2, y - 28, width * Math.max(0, entity.combat.hp / entity.combat.maxHp), 4);
}

function drawProceduralEntity(c: MinimalCanvasRenderingContext2D, entity: IsoEntity, screen: Vec2): void {
  if (entity.type === 'loot' && entity.loot) {
    const color = lootRarityColor(entity.loot.rarity);
    c.save();
    c.globalAlpha = 0.22;
    c.fillStyle = color;
    c.fillRect(screen.x - 4, screen.y - 34, 8, 34);
    c.globalAlpha = 1;
    tracePolygon(c, [
      { x: screen.x, y: screen.y - 14 },
      { x: screen.x + 8, y: screen.y - 8 },
      { x: screen.x, y: screen.y - 2 },
      { x: screen.x - 8, y: screen.y - 8 },
    ]);
    c.fill();
    c.restore();
    return;
  }
  const body = entity.physics?.aabb;
  const width = body ? body.max.x - body.min.x : 20;
  const height = body ? body.max.z - body.min.z : 28;
  c.fillStyle = entity.type === 'player' ? '#38bdf8' : entity.type === 'enemy' ? '#fb7185' : entity.type === 'projectile' ? '#facc15' : '#94a3b8';
  c.fillRect(screen.x - width / 2, screen.y - height, width, height);
}

function drawEntity(ctx: RenderContext, entity: IsoEntity, time: number): void {
  const { ctx: c, canvas, sprites } = ctx;
  const hover = entity.type === 'loot' && entity.loot ? lootHoverOffset(time, entity.loot.phase) : 0;
  const screen = screenPosition({ ...entity, pos: { ...entity.pos, z: entity.pos.z + hover } }, canvas.width, canvas.height);
  const sheet = entity.spriteKey ? sprites.get(entity.spriteKey) : undefined;
  const rect = sheet ? spriteFrameRect(sheet, entity.anim.currentClip, entity.facing8, entity.anim.frame) : undefined;
  if (sheet && rect) {
    const scale = sheet.anchor ? 1 : 1;
    const anchor = sheet.anchor ?? { x: sheet.frameWidth / 2, y: sheet.frameHeight };
    const width = sheet.frameWidth * scale;
    const height = sheet.frameHeight * scale;
    const dx = screen.x - anchor.x * scale;
    const dy = screen.y - anchor.y * scale;
    c.save();
    if (!sheet.directions && entity.facing < 0) {
      c.translate(dx + width, dy);
      c.scale(-1, 1);
      c.drawImage(sheet.image, rect.sx, rect.sy, rect.width, rect.height, 0, 0, width, height);
    } else {
      c.drawImage(sheet.image, rect.sx, rect.sy, rect.width, rect.height, dx, dy, width, height);
    }
    c.restore();
  } else {
    drawProceduralEntity(c, entity, screen);
  }
  drawHealthBar(c, entity, screen.x, screen.y);
  if (ctx.debug && entity.physics) {
    const box = entity.physics.aabb;
    c.strokeStyle = entity.type === 'player' ? '#0ff' : '#f66';
    c.strokeRect(screen.x + box.min.x, screen.y + box.min.z, box.max.x - box.min.x, box.max.z - box.min.z);
  }
}

export function render(ctx: RenderContext, state: GameState): void {
  const { canvas, ctx: c } = ctx;
  const camera = ctx.camera ?? state.camera;
  c.clearRect(0, 0, canvas.width, canvas.height);
  drawBackground(ctx, state, camera);
  const shake = state.screenShakes[0]?.offset ?? { x: 0, y: 0 };
  c.save();
  c.translate(-camera.x + canvas.width / 2 + shake.x, -camera.y + canvas.height / 2 + shake.y);
  const paint: Array<{ key: number; order: number; draw: () => void }> = [];
  let order = 0;
  for (let ty = 0; ty < state.level.height; ty++) {
    for (let tx = 0; tx < state.level.width; tx++) {
      const tile = state.level.tiles[ty * state.level.width + tx];
      if (!tile || tile.type === 'empty') continue;
      const item = { kind: 'tile' as const, tx, ty, tile };
      paint.push({ key: paintDepth(item, state.level.tileSize), order: order++, draw: () => drawTile(ctx, state, tx, ty, tile) });
    }
  }
  for (const entity of state.entities.filter(item => item.active)) {
    const item = { kind: 'entity' as const, entity };
    paint.push({ key: paintDepth(item, state.level.tileSize), order: order++, draw: () => drawEntity(ctx, entity, state.time) });
  }
  paint.sort((a, b) => a.key - b.key || a.order - b.order);
  for (const item of paint) item.draw();
  c.restore();
  // W-204：光通道——世界层画完（相机 restore 之后）、HUD / 调试覆盖（ctx.debug 文字）之前。
  // 无光路径 beginLightPass 返回 null → 整段跳过，一个像素都不碰（与没有 lighting 时逐字节相同）。
  const lightPass = beginLightPass(ctx, canvas.width, canvas.height);
  if (lightPass !== null) applyLightPass(lightPass, canvas.width, canvas.height);
  if (ctx.debug) {
    c.fillStyle = '#fff';
    c.font = '12px monospace';
    c.fillText(`Dec. ${state.status} | t=${state.time} | entities=${state.entities.length}`, 10, 20);
    const player = state.entities.find(entity => entity.id === state.playerId);
    if (player) c.fillText(`pos ${player.pos.x.toFixed(1)},${player.pos.y.toFixed(1)},${player.pos.z.toFixed(1)} | hp ${player.combat?.hp ?? 0}`, 10, 36);
  }
}

export async function loadSpriteSheet(
  url: string,
  frameWidth: number,
  frameHeight: number,
  framesPerRow: number,
  animations: SpriteSheet['animations'],
  layout: Pick<SpriteSheet, 'directions' | 'anchor'> = {},
): Promise<SpriteSheet> {
  // W-177：加载内核换调 shared/minimal-dom 显式工厂（失败 reject 带 url 上下文，D-037 显式失败语义）。
  const image = await loadImageElement(url);
  return { image, frameWidth, frameHeight, framesPerRow, animations, ...layout };
}
