import type { Hitbox, IsoLevelConfig, IsoTile } from '../src/types';
import { PHYSICS_DT, vec3 } from '../src/types';
import { emptyInput } from '../src/input';
import type { InputFrame } from '../src/types';

export const dt = PHYSICS_DT;
export const input = (patch: Partial<InputFrame> = {}): InputFrame => ({ ...emptyInput(), ...patch });

export function floorTile(): IsoTile { return { type: 'floor', height: 0 }; }

export function testLevel(overrides: Partial<IsoLevelConfig> = {}): IsoLevelConfig {
  const width = overrides.width ?? 8;
  const height = overrides.height ?? 8;
  return {
    id: 1, name: 'test', width, height, tileSize: 64,
    tiles: Array.from({ length: width * height }, floorTile),
    spawnPoints: [{ id: 'player', type: 'player', pos: vec3(64, 64, 32) }],
    depthLayers: [{ depth: 0, parallax: 0, enabled: true }],
    ...overrides,
  };
}

export function hitbox(patch: Partial<Hitbox> = {}): Hitbox {
  return {
    id: 'test-hit', offset: vec3(20, 0, 16), size: vec3(28, 24, 32),
    damage: 10, knockback: vec3(100, 0, 50), hitPause: 0, hitStun: 5,
    guardStun: 3, flags: [], ...patch,
  };
}
