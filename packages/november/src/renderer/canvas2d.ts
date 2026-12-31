/** Canvas 2D 渲染器 */

import type { Entity, PhysicsBody, AnimState, CameraState, LevelConfig, Vec2, AABB, DepthLayerConfig, MinimalCanvas, MinimalImageElement, MinimalCanvasRenderingContext2D } from '../types';
import { getWorldHitboxes, getWorldHurtboxes } from '../animation/anim-tick';
import { ANIM_PRESETS } from '../animation/frame-data';
import type { CharacterAnimTable } from '../animation/frame-data';
import { getShakeOffset } from '../combat/hit-pause';
import { drawSpriteFrame, parseSpriteFrameTable } from './sprite-frame-table';
import type { SpriteFrameTable } from './sprite-frame-table';
import { loadImageElement } from '@mildwinter/shared/minimal-dom';
import { beginLightPass } from './lighting-contract';
import type { LightRig, LitSurface } from './lighting-contract';
import { applyLightPass } from './light-pass';

/**
 * W-177：图片加载内核已换调 `@mildwinter/shared/minimal-dom` 显式工厂（D-037 ②）——
 * 构造注入可整体替换；headless 下无 Image 时诚实失败（W-118 口径不变）。
 */

const ANIMS: CharacterAnimTable = ANIM_PRESETS;

export interface RenderContext {
  canvas: MinimalCanvas;
  ctx: MinimalCanvasRenderingContext2D;
  camera: CameraState;
  frame: number;
  shakeOffset: { x: number; y: number };
  timeScale: number;
  debug: boolean;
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
   * 经 `GameEngine.render(canvas, options?)` 走引擎路径时：`options.lighting` / `options.litSurface`
   * 原样透传到这里（W-205，W-202 §3.6）；不传 options 与 W-205 之前逐字节相同。
   */
  litSurface?: () => LitSurface;
}

export interface SpriteSheet {
  image: MinimalImageElement;
  frameWidth: number;
  frameHeight: number;
  cols: number;
  rows: number;
  animations: Record<string, { row: number; frames: number; loop: boolean }>;
}

export interface SpriteFrameBinding {
  table: SpriteFrameTable;
  image: MinimalImageElement;
  frameMaps?: Record<string, readonly number[]>;
}

/** 简单精灵渲染器（无外部依赖） */
export class Canvas2DRenderer {
  private ctx: MinimalCanvasRenderingContext2D;
  private canvas: MinimalCanvas;
  private sprites: Map<string, SpriteSheet> = new Map();
  private frameTables: Map<string, SpriteFrameBinding> = new Map();
  private images: Map<string, MinimalImageElement> = new Map();
  private debug = false;
  
  constructor(canvas: MinimalCanvas) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context not available');
    this.ctx = ctx;
    
    // 禁用图像平滑（像素风）
    this.ctx.imageSmoothingEnabled = false;
  }
  
  /** 加载精灵表 */
  async loadSpriteSheet(name: string, url: string, frameWidth: number, frameHeight: number, animations: SpriteSheet['animations']): Promise<void> {
    const img = await this.loadImage(url);
    this.sprites.set(name, {
      image: img,
      frameWidth,
      frameHeight,
      cols: Math.floor(img.width / frameWidth),
      rows: Math.floor(img.height / frameHeight),
      animations,
    });
  }
  
  /** 注册已解析的 November JSON 帧表；不会写入实体或模拟快照。 */
  registerSpriteFrameTable(name: string, table: SpriteFrameTable, image: MinimalImageElement, frameMaps: Record<string, readonly number[]> = {}): void {
    this.frameTables.set(name, { table, image, frameMaps });
  }

  /** 校验 JSON 后注册帧表。 */
  loadSpriteFrameTable(name: string, value: unknown, image: MinimalImageElement, aliases: Record<string, string> = {}, frameMaps: Record<string, readonly number[]> = {}): void {
    this.registerSpriteFrameTable(name, parseSpriteFrameTable(value, aliases), image, frameMaps);
  }

  /** 加载单张图片（W-177：内核换调 shared/minimal-dom 工厂；缓存逻辑留在引擎侧不变） */
  async loadImage(url: string): Promise<MinimalImageElement> {
    if (this.images.has(url)) return this.images.get(url)!;

    const img = await loadImageElement(url);
    this.images.set(url, img);
    return img;
  }
  
  /** 设置调试模式 */
  setDebug(enabled: boolean) { this.debug = enabled; }
  
  /** 主渲染函数（支持伪 3D 深度层增补集） */
  render(context: RenderContext, entities: Map<string, Entity>, level: LevelConfig): void {
    const { ctx, camera, shakeOffset, timeScale } = context;
    const { width, height } = this.canvas;
    
    // 清屏
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    
    // 相机变换 + 震动
    const camX = camera.pos.x + shakeOffset.x;
    const camY = camera.pos.y + shakeOffset.y;
    const scale = camera.zoom;
    
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-camX, -camY);
    
    // 1. 深度层渲染（伪 3D 增补集：按 depth 从小到大 = 背景 -> 前景）
    if (level.depthLayers && level.depthLayers.length > 0) {
      this.renderDepthLayers(ctx, level.depthLayers, camX, camY, scale);
    }
    
    // 2. 兼容旧版视差层（无 depthLayers 时回退）
    else if (level.parallaxLayers && level.parallaxLayers.length > 0) {
      this.renderParallax(ctx, level.parallaxLayers, camX, camY, scale);
    }
    
    // 3. 静态碰撞体（调试/美术）
    if (this.debug) this.renderStaticColliders(ctx, level.staticColliders);
    
    // 4. 实体渲染（按 depth.layer 优先，再 zIndex）
    const sortedEntities = Array.from(entities.values())
      .filter(e => e.active)
      .sort((a, b) => {
        const da = a.depth?.layer ?? 0;
        const db = b.depth?.layer ?? 0;
        if (da !== db) return da - db;
        return a.zIndex - b.zIndex;
      });
    
    for (const entity of sortedEntities) {
      this.renderEntity(ctx, entity, camera);
    }
    
    // 5. 触发器/平台（调试）
    if (this.debug) {
      this.renderPlatforms(ctx, level.platforms);
      this.renderTriggers(ctx, level.triggers);
    }
    
    ctx.restore();

    // W-205：光通道——世界层已画完、HUD/UI 之前；无光路径（缺省/null）整段跳过，一个像素不碰。
    const lightPass = beginLightPass(context, width, height);
    if (lightPass !== null) {
      // W-269 HB-07：flush 归属已统一到 `applyLightPass` 内部（恰好一次）；调用方不再手动 flush。
      applyLightPass(lightPass, width, height);
    }

    // 6. UI 层（不受相机影响、不受光）
    this.renderUI(ctx, entities, level);
  }
  
  /** 渲染深度层（伪 3D 增补集） */
  private renderDepthLayers(ctx: MinimalCanvasRenderingContext2D, layers: DepthLayerConfig[], camX: number, camY: number, scale: number): void {
    for (const layer of layers) {
      if (!layer.enabled || !layer.image) continue;
      if (!this.images.has(layer.image)) continue;
      const img = this.images.get(layer.image)!;
      
      ctx.save();
      ctx.globalAlpha = layer.opacity ?? 1;
      
      // 视差插值：相机位置 * parallax + 层偏移
      const parallaxX = camX * layer.parallax + (layer.offset?.x ?? 0);
      const parallaxY = camY * layer.parallax + (layer.offset?.y ?? 0);
      
      // 平铺绘制
      const tileW = img.width;
      const tileH = img.height;
      const startX = Math.floor((parallaxX) / tileW) * tileW;
      const startY = Math.floor((parallaxY) / tileH) * tileH;
      
      for (let x = startX - tileW; x < ctx.canvas.width / scale + tileW; x += tileW) {
        for (let y = startY - tileH; y < ctx.canvas.height / scale + tileH; y += tileH) {
          ctx.drawImage(img, x, y);
        }
      }
      ctx.restore();
    }
  }
  
  /** 渲染视差背景（兼容旧版） */
  private renderParallax(ctx: MinimalCanvasRenderingContext2D, layers: any[], camX: number, camY: number, scale: number): void {
    for (const layer of layers) {
      if (!this.images.has(layer.image)) continue;
      const img = this.images.get(layer.image)!;
      
      ctx.save();
      ctx.globalAlpha = layer.opacity ?? 1;
      
      const parallaxX = camX * layer.speed;
      const parallaxY = camY * layer.speed;
      
      // 平铺绘制
      const tileW = img.width;
      const tileH = img.height;
      const startX = Math.floor((parallaxX - layer.offset.x) / tileW) * tileW;
      const startY = Math.floor((parallaxY - layer.offset.y) / tileH) * tileH;
      
      for (let x = startX - tileW; x < ctx.canvas.width / scale + tileW; x += tileW) {
        for (let y = startY - tileH; y < ctx.canvas.height / scale + tileH; y += tileH) {
          ctx.drawImage(img, x, y);
        }
      }
      ctx.restore();
    }
  }
  
  /** 渲染单个实体（支持伪 3D 深度偏移插值） */
  private renderEntity(ctx: MinimalCanvasRenderingContext2D, entity: Entity, camera: CameraState): void {
    const { physics, anim, combat } = entity;
    const pos = physics.pos;
    const facingValue = entity.facing;
    const facing = Number.isFinite(facingValue) && facingValue !== 0 ? facingValue : (physics.vel.x >= 0 ? 1 : -1);
    
    // 伪 3D：层内垂直偏移插值（跳跃/落地过渡）
    let depthOffsetY = 0;
    if (entity.depth) {
      const t = entity.depth.transitionFrames > 0 
        ? 1 - entity.depth.transitionFrames / 10 // 10 帧过渡
        : 0;
      const fromLayer = entity.depth.targetLayer ?? entity.depth.layer;
      const toLayer = entity.depth.layer;
      depthOffsetY = (toLayer - fromLayer) * 20 * t; // 每层 20px 垂直间距
    }
    
    ctx.save();
    ctx.translate(pos.x, pos.y + depthOffsetY);
    ctx.scale(facing, 1); // 翻转朝向
    
    // 1. 精灵渲染（JSON 帧表优先，旧 SpriteSheet 契约保持兼容）
    if (entity.data.sprite) {
      const spriteName = entity.data.sprite as string;
      const binding = this.frameTables.get(spriteName);
      if (binding) {
        const frameMap = binding.frameMaps?.[anim.current];
        const drawn = drawSpriteFrame({
          ctx, image: binding.image, table: binding.table,
          state: anim.current, simulationFrame: anim.frameIndex,
          x: 0, y: 0, facing: 1,
          // W-118：exactOptionalPropertyTypes 下不写 undefined 值，缺省即缺键。
          ...(frameMap !== undefined ? { frameMap } : {}),
        }).drawn;
        if (!drawn) this.renderDebugBody(ctx, physics);
      } else {
        this.renderSprite(ctx, spriteName, anim);
        if (!this.sprites.has(spriteName)) this.renderDebugBody(ctx, physics);
      }
    } else {
      // 兜底：绘制碰撞盒
      this.renderDebugBody(ctx, physics);
    }
    
    // 2. 攻击盒/受击盒（调试）
    if (this.debug && anim) {
      this.renderHitboxes(ctx, entity, facing);
      this.renderHurtboxes(ctx, entity, facing);
    }
    
    // 3. 血条/状态（敌人/玩家）
    if (combat && entity.type !== 'prop') {
      this.renderHealthBar(ctx, combat);
    }
    
    // 4. 无敌闪烁
    if (combat && combat.invincFrames > 0) {
      // W-131：无敌闪烁相位改用实体动画的逻辑帧号（anim.frameIndex 随模拟推进）。
      // 暂停即停、快进跟随、回放可复现；60fps 下每帧约 16.7ms，0.333/帧 ≈ 原 0.02/ms 的视觉频率。
      ctx.globalAlpha = 0.5 + Math.sin(anim.frameIndex * 0.333) * 0.5;
    }
    
    ctx.restore();
  }
  
  /** 渲染精灵 */
  private renderSprite(ctx: MinimalCanvasRenderingContext2D, spriteName: string, anim: AnimState): void {
    const sheet = this.sprites.get(spriteName);
    if (!sheet) return;
    
    const animData = sheet.animations[anim.current];
    if (!animData) return;
    
    const frameIdx = Math.min(anim.frameIndex, animData.frames - 1);
    const col = frameIdx % sheet.cols;
    const row = animData.row + Math.floor(frameIdx / sheet.cols);
    
    const sx = col * sheet.frameWidth;
    const sy = row * sheet.frameHeight;
    const sw = sheet.frameWidth;
    const sh = sheet.frameHeight;
    
    // 居中绘制
    ctx.drawImage(
      sheet.image,
      sx, sy, sw, sh,
      -sw / 2, -sh / 2, sw, sh
    );
  }
  
  /** 渲染血条 */
  private renderHealthBar(ctx: MinimalCanvasRenderingContext2D, combat: any): void {
    const ratio = combat.hp / Math.max(1, combat.maxHp);
    const barW = 40, barH = 4;
    const x = -barW / 2, y = -40;
    
    ctx.fillStyle = '#333';
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = ratio > 0.5 ? '#4caf50' : ratio > 0.25 ? '#ff9800' : '#f44336';
    ctx.fillRect(x, y, barW * ratio, barH);
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, barW, barH);
  }
  
  /** 调试：渲染物理体 */
  private renderDebugBody(ctx: MinimalCanvasRenderingContext2D, body: any): void {
    const aabb = {
      min: { x: body.pos.x + body.aabb.min.x, y: body.pos.y + body.aabb.min.y },
      max: { x: body.pos.x + body.aabb.max.x, y: body.pos.y + body.aabb.max.y },
    };
    ctx.strokeStyle = body.grounded ? '#4caf50' : '#f44336';
    ctx.lineWidth = 2;
    ctx.strokeRect(aabb.min.x, aabb.min.y, aabb.max.x - aabb.min.x, aabb.max.y - aabb.min.y);
    
    // 速度向量
    ctx.beginPath();
    ctx.moveTo(body.pos.x, body.pos.y);
    ctx.lineTo(body.pos.x + body.vel.x * 0.1, body.pos.y + body.vel.y * 0.1);
    ctx.strokeStyle = '#2196f3';
    ctx.stroke();
  }
  
  /** 调试：攻击盒 —— 从 ANIM_PRESETS 当前帧取 hitboxes 画世界坐标 AABB */
  private renderHitboxes(ctx: MinimalCanvasRenderingContext2D, entity: Entity, facing: number): void {
    const animData = ANIMS[entity.anim.current];
    if (!animData) return;
    const frameIdx = Math.min(entity.anim.frameIndex, animData.frames.length - 1);
    const frameData = animData.frames[frameIdx];
    if (!frameData) return;

    const worldHitboxes = getWorldHitboxes(entity.physics.pos, facing, frameData.hitboxes);
    ctx.strokeStyle = '#ff0000';
    ctx.lineWidth = 1;
    for (const hb of worldHitboxes) {
      ctx.strokeRect(hb.aabb.min.x, hb.aabb.min.y, hb.aabb.max.x - hb.aabb.min.x, hb.aabb.max.y - hb.aabb.min.y);
    }
  }

  /** 调试：受击盒 —— 从 ANIM_PRESETS 当前帧取 hurtboxes 画世界坐标 AABB */
  private renderHurtboxes(ctx: MinimalCanvasRenderingContext2D, entity: Entity, facing: number): void {
    const animData = ANIMS[entity.anim.current];
    if (!animData) return;
    const frameIdx = Math.min(entity.anim.frameIndex, animData.frames.length - 1);
    const frameData = animData.frames[frameIdx];
    if (!frameData) return;

    const worldHurtboxes = getWorldHurtboxes(entity.physics.pos, facing, frameData.hurtboxes);
    ctx.strokeStyle = '#00ff00';
    ctx.lineWidth = 1;
    for (const hb of worldHurtboxes) {
      if (hb.invulnerable) ctx.strokeStyle = '#00ffff';
      else ctx.strokeStyle = '#00ff00';
      ctx.strokeRect(hb.aabb.min.x, hb.aabb.min.y, hb.aabb.max.x - hb.aabb.min.x, hb.aabb.max.y - hb.aabb.min.y);
    }
  }
  
  /** 调试：静态碰撞体 */
  private renderStaticColliders(ctx: MinimalCanvasRenderingContext2D, colliders: any[]): void {
    ctx.strokeStyle = '#888';
    ctx.lineWidth = 1;
    for (const c of colliders) {
      ctx.strokeRect(c.aabb.min.x, c.aabb.min.y, c.aabb.max.x - c.aabb.min.x, c.aabb.max.y - c.aabb.min.y);
      if (c.oneWay) {
        ctx.fillStyle = 'rgba(255,255,0,0.3)';
        ctx.fillRect(c.aabb.min.x, c.aabb.min.y, c.aabb.max.x - c.aabb.min.x, 2);
      }
    }
  }
  
  /** 调试：平台 */
  private renderPlatforms(ctx: MinimalCanvasRenderingContext2D, platforms: any[]): void {
    ctx.strokeStyle = '#00ffff';
    ctx.lineWidth = 1;
    for (const p of platforms) {
      ctx.strokeRect(p.aabb.min.x, p.aabb.min.y, p.aabb.max.x - p.aabb.min.x, p.aabb.max.y - p.aabb.min.y);
      // 路径预览
      ctx.beginPath();
      ctx.moveTo(p.aabb.min.x, p.aabb.min.y);
      for (const pt of p.path) ctx.lineTo(pt.x, pt.y);
      ctx.strokeStyle = 'rgba(0,255,255,0.3)';
      ctx.stroke();
    }
  }
  
  /** 调试：触发器 */
  private renderTriggers(ctx: MinimalCanvasRenderingContext2D, triggers: any[]): void {
    ctx.fillStyle = 'rgba(255,0,255,0.2)';
    ctx.strokeStyle = '#ff00ff';
    ctx.lineWidth = 1;
    for (const t of triggers) {
      ctx.fillRect(t.aabb.min.x, t.aabb.min.y, t.aabb.max.x - t.aabb.min.x, t.aabb.max.y - t.aabb.min.y);
      ctx.strokeRect(t.aabb.min.x, t.aabb.min.y, t.aabb.max.x - t.aabb.min.x, t.aabb.max.y - t.aabb.min.y);
    }
  }
  
  /** UI 层渲染（血条、计分、调试信息） */
  private renderUI(ctx: MinimalCanvasRenderingContext2D, entities: Map<string, Entity>, level: any): void {
    // 这里可以绘制全局 UI：分数、时间、小地图等
  }
}

/** 创建渲染器工厂 */
export function createRenderer(canvas: MinimalCanvas): Canvas2DRenderer {
  return new Canvas2DRenderer(canvas);
}