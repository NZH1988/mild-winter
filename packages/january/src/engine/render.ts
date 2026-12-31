import type { GameEngine } from './core.js';
import type { RenderFrame } from '../types.js';
import { add3 } from '../types.js';
import { buildRenderFrame } from '../renderer/index.js';
import { cloneFidelity } from '../prng.js';

export function createEngineRenderFrame(engine: GameEngine): RenderFrame {
  const frame = buildRenderFrame(engine.state);
  frame.events = cloneFidelity(engine.lastFrameEvents);
  const shake = engine.state.screenShakes.reduce((sum, item) => add3(sum, item.offset), { x: 0, y: 0, z: 0 });
  frame.camera.position = add3(frame.camera.position, shake);
  frame.camera.target = add3(frame.camera.target, shake);
  return frame;
}
