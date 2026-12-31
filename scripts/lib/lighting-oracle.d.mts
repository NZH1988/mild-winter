/**
 * `lighting-oracle.mjs` 的类型声明。oracle 是测试夹具：引擎源码不得 import 它。
 * 形状与引擎公开类型同形，但独立声明（不 import 任何引擎）。
 */
import type { DirectionFromVector, PrepareVector, ShadeVector } from './lighting-contract-vectors.mjs';
import type { PreparedLightingLike } from './lighting-contract-kit.mjs';

/** 数学意义上的「合法 directional」：已通过校验的字面量（oracle 不做校验；缺省值按契约补齐）。 */
export interface OracleLight {
  readonly direction: readonly [number, number, number];
  readonly color?: readonly [number, number, number];
  readonly intensity?: number;
}

/** 数学意义上的「合法 rig」：已通过校验的字面量（oracle 不做校验）。 */
export interface OracleRig {
  readonly ambient?: readonly [number, number, number];
  readonly directional?: OracleLight | null;
}

/** 量化的 BigInt 整数形式。 */
export interface BigFixed {
  readonly ambient: readonly [bigint, bigint, bigint];
  readonly directional: {
    readonly dirX: bigint;
    readonly dirY: bigint;
    readonly scale: readonly [bigint, bigint, bigint];
  } | null;
}

export interface VectorMismatch {
  readonly table: 'prepare' | 'directionFrom' | 'shade';
  readonly name: string;
  readonly expected: unknown;
  readonly actual: unknown;
  /** 仅 directionFrom 一组：偏离精确值多少个 ulp。 */
  readonly ulp?: number;
}

export interface VectorTables {
  readonly prepare: readonly PrepareVector[];
  readonly directionFrom: readonly DirectionFromVector[];
  readonly shade: readonly ShadeVector[];
}

export interface VectorVerdict {
  readonly schema: string;
  readonly tables: { readonly prepare: number; readonly directionFrom: number; readonly shade: number };
  /** 复算了多少条有效样例（错误样例不计）。 */
  readonly verified: number;
  readonly passed: number;
  readonly failed: readonly VectorMismatch[];
}

export declare const DIRECTION_ULP_TOLERANCE: 4;
export declare function rational(value: number): readonly [bigint, bigint];
export declare function bigIsqrt(n: bigint): bigint;
export declare function oracleQuantize(ambient: readonly [number, number, number], light: OracleLight | null): BigFixed;
export declare function oracleShade(
  prepared: PreparedLightingLike | BigFixed,
  width: number,
  height: number,
  x: number,
  y: number,
  rgba: readonly number[],
): [number, number, number, number];
export declare function oraclePrepare(rig: OracleRig | null | undefined): PreparedLightingLike | null;
export declare function referenceDirection(x: number, y: number, z?: number): readonly [number, number, number];
export declare function ulpDistance(a: number, b: number): number;
export declare function makeLcg(seed: number): () => number;
export declare function verifyVectors(tables?: VectorTables): VectorVerdict;
