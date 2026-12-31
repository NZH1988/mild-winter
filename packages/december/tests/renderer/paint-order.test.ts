import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../src/engine/core';
import { render, type RenderContext } from '../../src/renderer';
import { vec3, type IsoTile, type MinimalCanvas, type MinimalCanvasRenderingContext2D } from '../../src/types';
import { testLevel } from '../fixtures';

function recordingContext(): { context: RenderContext; operations: string[]; translations: number[] } {
  const operations: string[] = [];
  const translations: number[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    globalAlpha: 1,
    clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() { operations.push(`fill:${String(this.fillStyle)}`); },
    stroke() {}, strokeRect() {}, fillText() {}, drawImage() {},
    fillRect() { operations.push(`rect:${String(this.fillStyle)}`); },
    translate(x: number) { translations.push(x); },
  };
  const canvas = { width: 640, height: 480 } as unknown as MinimalCanvas;
  return { context: { canvas, ctx: ctx as unknown as MinimalCanvasRenderingContext2D, sprites: new Map() }, operations, translations };
}

function scene() {
  const tiles: IsoTile[] = Array.from({ length: 4 }, () => ({ type: 'floor', height: 0 }));
  tiles[2] = { type: 'wall', height: 1 };
  return createInitialState(testLevel({ width: 2, height: 2, tiles, spawnPoints: [
    { id: 'p', type: 'player', pos: vec3(32, 32, 32) },
    { id: 'e', type: 'enemy', pos: vec3(96, 96, 32) },
  ] }));
}

describe('统一画家排序', () => {
  it('墙后的实体先画、墙前实体后画', () => {
    const state = scene();
    const { context, operations } = recordingContext();
    render(context, state);
    const wall = operations.indexOf('fill:#4b5563');
    const player = operations.indexOf('rect:#38bdf8');
    const enemy = operations.indexOf('rect:#fb7185');
    expect(wall).toBeGreaterThan(-1);
    expect(player).toBeGreaterThan(-1);
    expect(enemy).toBeGreaterThan(-1);
    expect(player).toBeLessThan(wall);
    expect(wall).toBeLessThan(enemy);
  });

  it('同位置实体按 zIndex 排序而非数组顺序', () => {
    const state = scene();
    state.entities[0]!.pos = vec3(64, 64, 32);
    state.entities[1]!.pos = vec3(64, 64, 32);
    state.entities[0]!.zIndex = 10;
    state.entities[1]!.zIndex = 0;
    const { context, operations } = recordingContext();
    render(context, state);
    expect(operations.filter(operation => operation === 'rect:#38bdf8' || operation === 'rect:#fb7185')).toEqual(['rect:#fb7185', 'rect:#38bdf8']);
  });

  it('相机只平移一次', () => {
    const { context, translations } = recordingContext();
    render(context, scene());
    expect(translations).toHaveLength(1);
  });
});
