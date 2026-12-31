/** 黄金向量（冻结件）的类型。`PreparedLightingLike` 见 `lighting-contract-kit.d.mts`。 */
import type { PreparedLightingLike } from './lighting-contract-kit.mjs';

export interface ExpectedError {
  readonly error: 'TypeError' | 'RangeError';
  readonly message: string;
}

export interface PrepareVector {
  readonly name: string;
  readonly rig: unknown;
  readonly expect: PreparedLightingLike | ExpectedError;
}

export interface DirectionFromVector {
  readonly name: string;
  readonly args: readonly [number, number] | readonly [number, number, number];
  readonly expect: readonly [number, number, number] | ExpectedError;
}

export interface ShadeVector {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly prepared: PreparedLightingLike;
  readonly x: number;
  readonly y: number;
  readonly rgba: readonly [number, number, number, number];
  readonly expect: readonly [number, number, number, number];
}

export const VECTORS_SCHEMA: 'lighting-contract-vectors/1';
export const PREPARE_VECTORS: readonly PrepareVector[];
export const DIRECTION_FROM_VECTORS: readonly DirectionFromVector[];
export const SHADE_VECTORS: readonly ShadeVector[];
