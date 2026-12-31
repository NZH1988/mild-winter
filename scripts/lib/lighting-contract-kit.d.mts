/**
 * `lighting-contract-kit.mjs` 的类型声明。
 * `PreparedLightingLike` 与引擎公开类型 `PreparedLighting`（`@mildwinter/december` / `@mildwinter/november`）同形；
 * 这里独立声明，是为了让夹具不 import 任何引擎。
 */

export type Bytes = Uint8Array | Uint8ClampedArray | ArrayBuffer | DataView;

/** 逐键比较用的记录：真值（snapshot / checksum / phase / frame）或对照证据（sample / seed / frame / phase）。 */
export type FieldsRecord = Readonly<Record<string, unknown>> | null | undefined;

export interface ByteVerdict {
  readonly equal: boolean;
  readonly shaA: string;
  readonly shaB: string;
  readonly lengthA: number;
  readonly lengthB: number;
}

export interface FieldDifference {
  readonly key: string;
  readonly shaA: string;
  readonly shaB: string;
  readonly previewA: string;
  readonly previewB: string;
}

export interface FieldsVerdict {
  readonly equal: boolean;
  readonly keys: readonly string[];
  readonly differing: readonly FieldDifference[];
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RegionVerdict extends Rect {
  readonly changed: number;
  readonly total: number;
}

export interface FrameDiffVerdict {
  readonly width: number;
  readonly height: number;
  readonly total: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly changedRatio: number;
  readonly regions: Readonly<Record<string, RegionVerdict>>;
}

export interface SamplingTable {
  readonly width: number;
  readonly height: number;
  readonly blockSize: number;
  readonly count: number;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  /** 逐行 `x,y\n` 的 sha256；同尺寸同区块必同值。 */
  readonly sha256: string;
}

export interface BlockMeans {
  readonly width: number;
  readonly height: number;
  readonly blockSize: number;
  readonly columns: number;
  readonly rows: number;
  /** means[行][列] = [r, g, b, a]。 */
  readonly means: readonly (readonly (readonly number[])[])[];
}

export interface StructuralDiffOptions {
  readonly blockSize?: number;
  readonly tolerance?: number;
  readonly minSamples?: number;
  readonly minPassRatio?: number;
}

export interface StructuralDiffVerdict {
  readonly width: number;
  readonly height: number;
  readonly opaqueA: number;
  readonly opaqueB: number;
  readonly opaqueEqual: boolean;
  readonly colorSetA: number;
  readonly colorSetB: number;
  readonly colorSetEqual: boolean;
  readonly blockCount: number;
  readonly blockMeanMaxDelta: number;
  readonly sampled: number;
  readonly samplePass: number;
  readonly samplePassRatio: number;
  readonly sampleMaxDelta: number;
  readonly pointsSha256: string;
  readonly criteria: { readonly tolerance: number; readonly minSamples: number; readonly minPassRatio: number };
  /** 只代表预登记的抽样阈值；**不算 E3 通过**。 */
  readonly pass: boolean;
}

export interface PreparedLightingLike {
  readonly ambient: readonly [number, number, number];
  readonly directional: {
    readonly dirX: number;
    readonly dirY: number;
    readonly scale: readonly [number, number, number];
  } | null;
}

/** 调用方提供的每像素通道：`(prepared, width, height, x, y, rgba) → rgba`。夹具本身不含任何着色实现。 */
export type ShadePixel = (
  prepared: PreparedLightingLike,
  width: number,
  height: number,
  x: number,
  y: number,
  rgba: readonly number[],
) => readonly number[];

export type PrepareLighting = (value: unknown) => PreparedLightingLike | null;
export type DirectionFrom = (x: number, y: number, z?: number) => readonly [number, number, number];

export interface VectorFailure {
  readonly name: string;
  readonly kind: 'expected-throw' | 'unexpected-throw' | 'wrong-error' | 'wrong-value';
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface VectorRun {
  readonly schema: string;
  readonly total: number;
  readonly passed: number;
  readonly failed: readonly VectorFailure[];
}

export const KIT_SCHEMA: 'lighting-contract-kit/1';
export const VECTORS_SCHEMA: 'lighting-contract-vectors/1';
export const STRUCTURAL_DIFF_CRITERIA: {
  readonly tolerance: 2;
  readonly minSamples: 1000;
  readonly minPassRatio: 0.99;
};

export { DIRECTION_FROM_VECTORS, PREPARE_VECTORS, SHADE_VECTORS } from './lighting-contract-vectors.mjs';
export type { DirectionFromVector, ExpectedError, PrepareVector, ShadeVector } from './lighting-contract-vectors.mjs';

export declare function sha256Hex(bytes: Bytes): string;
export declare function sha256Text(text: string): string;
export declare function stableStringify(value: unknown): string;
export declare function sameBytes(a: Bytes, b: Bytes): ByteVerdict;
export declare function sameFields(a: FieldsRecord, b: FieldsRecord, keys?: readonly string[]): FieldsVerdict;
export declare function sameFrameSemantics(a: FieldsRecord, b: FieldsRecord): FieldsVerdict;
export declare function diffFrames(a: Bytes, b: Bytes, width: number, height: number, regions?: Readonly<Record<string, Rect>>): FrameDiffVerdict;
export declare function samplingPoints(width: number, height: number, blockSize?: number, minCount?: number): SamplingTable;
export declare function blockMeans(frame: Bytes, width: number, height: number, blockSize?: number): BlockMeans;
export declare function structuralDiff(a: Bytes, b: Bytes, width: number, height: number, options?: StructuralDiffOptions): StructuralDiffVerdict;
export declare function runPrepareVectors(prepareLighting: PrepareLighting): VectorRun;
export declare function runDirectionFromVectors(directionFrom: DirectionFrom): VectorRun;
export declare function runShadeVectors(shadePixel: ShadePixel): VectorRun;
