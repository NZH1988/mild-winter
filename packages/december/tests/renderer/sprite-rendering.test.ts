import { describe, expect, it } from 'vitest';
import { GameEngine, createInitialState } from '../../src/engine/core';
import { quantizeFacing8, render, selectTileVariant, spriteFrameRect, tileFrameRect, type RenderContext, type SpriteSheet, type TileSpriteSheet } from '../../src/renderer';
import { vec3, worldToScreen, type IsoTile, type MinimalCanvas, type MinimalCanvasRenderingContext2D, type MinimalImageElement } from '../../src/types';
import { testLevel } from '../fixtures';

type DrawCall = unknown[];

function recordingContext(sprites = new Map<string, SpriteSheet>(), tiles?: Map<string, TileSpriteSheet>) {
  const draws: DrawCall[] = [];
  const fills: string[] = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', font: '', globalAlpha: 1,
    clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() { fills.push(String(this.fillStyle)); }, stroke() {}, strokeRect() {}, fillText() {},
    fillRect() { fills.push(String(this.fillStyle)); }, translate() {}, scale() {},
    drawImage(...args: DrawCall) { draws.push(args); },
  };
  const canvas = { width: 640, height: 480 } as unknown as MinimalCanvas;
  const context: RenderContext = { canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D, sprites, ...(tiles ? { tiles } : {}) };
  return { context, draws, fills };
}

function image(width = 512, height = 512): MinimalImageElement {
  return { width, height } as unknown as MinimalImageElement;
}

function scene(tiles?: IsoTile[]) {
  return createInitialState(testLevel({
    width: 2, height: 2,
    tiles: tiles ?? Array.from({ length: 4 }, () => ({ type: 'floor' as const, height: 0 })),
    spawnPoints: [{ id: 'p', type: 'player', pos: vec3(32, 32, 32) }],
  }));
}

function unitSheet(): SpriteSheet {
  return {
    image: image(), frameWidth: 128, frameHeight: 128, framesPerRow: 4,
    directions: ['south', 'east', 'north', 'west'], anchor: { x: 64, y: 112 },
    animations: {
      idle: { row: 0, frames: 4, framesPerRow: 4, fps: 4, loop: true },
      attack: { row: 0, frames: 4, framesPerRow: 4, fps: 10, loop: false },
    },
  };
}

describe('December 显式精灵与等距图块通道', () => {
  it('facing8 按世界主轴量化为四向， diagonal 方向不会溢出', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(quantizeFacing8)).toEqual([
      'north', 'east', 'east', 'south', 'south', 'west', 'west', 'north',
    ]);
    expect(quantizeFacing8(-1)).toBe('north');
  });

  it('图块变体可显式选择，drawImage 菱形外框与 worldToScreen 四角完全对齐', () => {
    const state = scene();
    const terrain: TileSpriteSheet = {
      image: image(256, 64), frameWidth: 64, frameHeight: 32, framesPerRow: 4,
      variants: ['grass', 'mud', 'road', 'ridge'],
    };
    const { context, draws } = recordingContext(new Map(), new Map([['floor', terrain]]));
    context.tileVariant = (_tile, tx, ty, variants) => variants[(tx + ty) % variants.length]!;
    render(context, state);
    expect(state.level.tileSize).toBe(64);
    expect(draws).toHaveLength(4);
    const size = state.level.tileSize;
    const corners = [
      worldToScreen({ x: 0, y: 0, z: 32 }), worldToScreen({ x: size, y: 0, z: 32 }),
      worldToScreen({ x: size, y: size, z: 32 }), worldToScreen({ x: 0, y: size, z: 32 }),
    ];
    const minX = Math.min(...corners.map(point => point.x));
    const minY = Math.min(...corners.map(point => point.y));
    const maxX = Math.max(...corners.map(point => point.x));
    const maxY = Math.max(...corners.map(point => point.y));
    expect(draws[0]).toEqual([terrain.image, 0, 0, 64, 32, minX, minY, maxX - minX, maxY - minY]);
    expect(tileFrameRect(terrain, 'road')).toMatchObject({ sx: 128, sy: 0, width: 64, height: 32 });
    expect(selectTileVariant(1, 0, terrain.variants)).toBe('ridge');
  });

  it('变体缺失或动画缺失时回退程序化地形/实体，不产生半张图', () => {
    const state = scene();
    const terrain: TileSpriteSheet = { image: image(), frameWidth: 64, frameHeight: 32, framesPerRow: 4, variants: ['grass'] };
    const missingAnimation = unitSheet();
    missingAnimation.animations = {};
    const player = state.entities[0]!;
    player.spriteKey = 'player';
    const { context, draws, fills } = recordingContext(new Map([['player', missingAnimation]]), new Map([['floor', terrain]]));
    context.tileVariant = () => 'missing';
    render(context, state);
    expect(draws).toHaveLength(0);
    expect(fills).toContain('#334155');
    expect(fills).toContain('#38bdf8');
  });

  it('单位按 facing8 选择方向行，并以帧表锚点底边中心贴图', () => {
    const state = scene();
    const sheet = unitSheet();
    const player = state.entities[0]!;
    player.spriteKey = 'player';
    player.facing8 = 6;
    player.anim.currentClip = 'attack';
    player.anim.frame = 2;
    const { context, draws } = recordingContext(new Map([['player', sheet]]));
    render(context, state);
    const screen = worldToScreen(player.pos);
    expect(draws).toEqual([[sheet.image, 256, 384, 128, 128, screen.x - 64, screen.y - 112, 128, 128]]);
    expect(spriteFrameRect(sheet, 'attack', 6, 99)?.row).toBe(3);
    expect(spriteFrameRect(sheet, 'unknown', 6)?.row).toBe(3);
  });

  it('旧图集无 directions 时保留 animation.row 与 facing 翻转兼容行为', () => {
    const legacy = unitSheet();
    delete legacy.directions;
    legacy.animations.idle!.row = 2;
    expect(spriteFrameRect(legacy, 'idle', 0)?.row).toBe(2);
    const state = scene();
    state.entities[0]!.spriteKey = 'legacy';
    state.entities[0]!.facing = -1;
    const { context, draws } = recordingContext(new Map([['legacy', legacy]]));
    render(context, state);
    expect(draws[0]?.slice(1, 5)).toEqual([0, 256, 128, 128]);
    expect(draws[0]?.slice(5)).toEqual([0, 0, 128, 128]);
  });

  it('贴图渲染不写入实体、快照或实时校验和', () => {
    const engine = new GameEngine(testLevel({ width: 2, height: 2 }), 42);
    const player = engine.state.entities[0]!;
    player.spriteKey = 'player';
    player.facing8 = 4;
    const snapshot = engine.createSnapshot();
    const checksum = engine.computeChecksum();
    const entities = structuredClone(engine.state.entities);
    const terrain: TileSpriteSheet = { image: image(), frameWidth: 64, frameHeight: 32, framesPerRow: 4, variants: ['grass'] };
    const { context, draws } = recordingContext(new Map([['player', unitSheet()]]), new Map([['floor', terrain]]));
    render(context, engine.state);
    render(context, engine.state);
    expect(draws.length).toBeGreaterThan(0);
    expect(engine.state.entities).toEqual(entities);
    expect(engine.createSnapshot()).toEqual(snapshot);
    expect(engine.computeChecksum()).toBe(checksum);
  });
});
