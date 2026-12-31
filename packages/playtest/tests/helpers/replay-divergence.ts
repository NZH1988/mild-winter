/**
 * W-274 · 阶段十八 Wave A · K-13 · 回放首分歧字段定位与外部相机解耦（dev-only 测试辅助）
 *
 * 【定位】
 * - 仅位于 `packages/playtest/tests/helpers/`，不进任何生产 `src/index.ts`、不进 package exports，
 *   生产代码不得 import；报告类型只属本工具内 TS 类型，不写入 `06` 协议。
 * - 引擎解耦：不 import 任何引擎/provider，不读取 `EnsoReplay` 对象，不修改 replay 输入或引擎真值。
 *   调用方把「同 seed＋同 EnsoReplay 重放」得到的状态序列/采样器注入本模块；本模块只做纯读诊断。
 * - 只读：只读调用采样器、读取状态值，不写回基线/候选对象；采样器/适配器由调用方保证纯读。
 *   状态须为可稳定序列化的回放快照（JSON-like，不含循环引用），便于 `shared/canonicalize` 处理。
 *
 * 【算法与硬边界】
 * 1. tick 编号：0..tickCount-1；tick 0 为初始快照，tick k 为执行第 k 步后的状态。
 * 2. 快速哈希只筛 tick：`sampleEvery > 1` 时只对粗网格（0, sampleEvery, ..., 末 tick）算哈希，
 *    锁定第一个可疑网格作为精扫上界；**锁定后仍从 tick 0 逐 tick 线性精确比较到该上界**，
 *    因为网格点相等不能证明网格间没有短暂分歧（避免漏掉 137 这类非网格首分歧）。
 *    无任何可疑网格时逐 tick 线性扫全序列。
 * 3. 哈希碰撞策略：哈希相等在粗筛中只表示「暂不锁定上界」，绝不当最终相等结论；
 *    逐 tick 精确 diff 始终从 tick 0 扫到首个哈希不同的网格作为上界（无上界则扫全序列）。
 *    因此哈希碰撞（假阴性）最多扩大精扫范围，不会漏报首分歧；哈希不同（假阳性）在
 *    epsilon===0 时只作上界信号，精扫上界内无差则继续精确扫剩余区间。最终首分歧
 *    与字段永远由逐 tick 精确 diff 定论。
 * 4. 字段 diff：默认 `epsilon = 0`（精确值比较），基于 `@mildwinter/shared/canonicalize`
 *    的 `stableStringify` 做稳定序列化相等判断与逐字段深比较；仅当显式传 `epsilon > 0`
 *    才对数值叶子使用 `Math.abs(old - new) <= epsilon` 容差。默认 0 会捕获 1e-6 扰动。
 * 5. 超时/预算保护：每次采样前后检查墙钟截止 `timeoutMs`（默认 5000ms，可用注入的 `now`
 *    测试），并用 `maxSamples`（默认 10_000_000 次采样调用）防坏采样器/超大序列。
 *    注意同步单次 `sample()` 内部的死循环无法被 JS 抢占；保护点在采样调用前后。
 * 6. 边界：无 tick（tickCount=0）返回 identical:true、firstDivergentTick:null、fields:[]、
 *    comparedTicks:[]；首 tick/末 tick 分歧照常精确返回；重复/网格边界 tick 在 comparedTicks 去重升序。
 * 7. 外部相机：`observeWithExternalCamera` 只把冻结克隆后的相机参数作为观察/抓帧入参传给适配器，
 *    不把相机写入快照/仿真状态；headless 环境由适配器返回观察帧即可，不强求 GPU 截图。
 */

import { checksumOf, stableStringify } from '@mildwinter/shared/canonicalize';

/** 可注入的状态采样器：返回某 tick 的状态快照；必须纯读且同 tick 可重复。 */
export type ReplayStateSampler<TState = unknown> = (tick: number) => TState;

/** 回放状态源：tickCount 个 tick（0..tickCount-1）＋按 tick 取状态的采样器。 */
export interface ReplayStateSource<TState = unknown> {
  readonly tickCount: number;
  readonly sample: ReplayStateSampler<TState>;
}

/** 诊断输入：采样器源或直接给合成/重放状态序列（数组长度即 tickCount）。 */
export type ReplayDivergenceInput<TState = unknown> =
  | ReplayStateSource<TState>
  | readonly TState[];

/** 单字段分歧：路径如 `state.entities[0].vel.x`，old/new 为该字段两侧原值。 */
export interface ReplayDivergenceField {
  readonly path: string;
  readonly old: unknown;
  readonly new: unknown;
}

/**
 * 首分歧诊断报告（仅工具内类型）。
 * - identical：所有 tick 精确一致（在给定 epsilon 下无字段差）时为 true。
 * - firstDivergentTick：首个存在字段差的 tick；identical 为 true 时严格为 null。
 * - fields：仅首个分歧 tick 的字段差列表；一致时为空数组。
 * - comparedTicks：实际采样比较过的 tick 序号，**升序、去重**（含粗筛网格 tick 与精扫 tick）。
 *   `comparedTicks.length` 为比较过的不同 tick 数，不是采样调用次数。
 * - sampleEvery / epsilon：本次实际生效参数（便于审计复算）。
 * - mode：sampleEvery=1 为 `exact-linear`；sampleEvery>1 为 `hash-screen-then-linear`。
 */
export interface ReplayDivergenceReport {
  readonly identical: boolean;
  readonly firstDivergentTick: number | null;
  readonly fields: readonly ReplayDivergenceField[];
  readonly comparedTicks: readonly number[];
  readonly sampleEvery: number;
  readonly epsilon: number;
  readonly mode: 'exact-linear' | 'hash-screen-then-linear';
}

export interface ReplayDivergenceOptions {
  /** 粗筛网格间隔，默认 10；安全整数 >=1。 */
  readonly sampleEvery?: number;
  /** 数值字段容差，默认 0（精确比较）；有限数 >=0。 */
  readonly epsilon?: number;
  /** 字段路径根名，默认 `state`。 */
  readonly rootPath?: string;
  /** 墙钟超时毫秒，默认 5000；有限数 >0。 */
  readonly timeoutMs?: number;
  /** 最大采样调用次数，默认 10_000_000；正整数。 */
  readonly maxSamples?: number;
  /** 快速哈希函数，默认 shared/canonicalize 的 checksumOf（32 位 FNV-1a）；测试可注入碰撞哈希。 */
  readonly hash?: (state: unknown) => number;
  /** 时钟函数，默认 Date.now；测试可注入假时钟验证超时保护。 */
  readonly now?: () => number;
}

export interface ReplayFieldDiffOptions {
  /** 数值字段容差，默认 0（精确比较）；有限数 >=0。 */
  readonly epsilon?: number;
  /** 字段路径根名，默认 `state`。 */
  readonly rootPath?: string;
}

/** 外部相机位置/朝向向量（仅观察参数）。 */
export interface ExternalCameraVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 外部相机参数：只作观察/抓帧入参，绝不进入仿真快照/checksum。 */
export interface ExternalCameraParams {
  readonly position: ExternalCameraVec3;
  readonly target: ExternalCameraVec3;
  readonly up?: ExternalCameraVec3;
  readonly fov: number;
  /** 可选观察标签，便于测试/日志区分相机，不参与仿真。 */
  readonly frameTag?: string;
}

/** 抓帧/观察适配入口：state 只读，camera 为冻结克隆；适配器不得写 state。 */
export interface ExternalCameraCaptureAdapter<TState, TFrame> {
  capture(state: TState, camera: Readonly<ExternalCameraParams>): TFrame;
}

export const DEFAULT_SAMPLE_EVERY = 10;
export const DEFAULT_EPSILON = 0;
export const DEFAULT_ROOT_PATH = 'state';
export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_MAX_SAMPLES = 10_000_000;

/** 墙钟超时；code 仅工具内诊断用，不涉及生产公共错误码表。 */
export class ReplayDivergenceTimeoutError extends Error {
  readonly code = 'replay-divergence-timeout' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ReplayDivergenceTimeoutError';
  }
}

/** 采样预算耗尽；code 仅工具内诊断用。 */
export class ReplayDivergenceSampleLimitError extends Error {
  readonly code = 'replay-divergence-sample-limit' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ReplayDivergenceSampleLimitError';
  }
}

function assertNonNegativeSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} 必须是 >=0 的安全整数，收到 ${String(value)}`);
  }
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} 必须是 >=1 的安全整数，收到 ${String(value)}`);
  }
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} 必须是 >=0 的有限数，收到 ${String(value)}`);
  }
}

function assertFinitePositive(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} 必须是 >0 的有限数，收到 ${String(value)}`);
  }
}

/** 数组状态序列 → 状态源（数组下标即 tick）。 */
export function createSequenceSource<TState>(states: readonly TState[]): ReplayStateSource<TState> {
  return {
    tickCount: states.length,
    sample: (tick: number): TState => states[tick] as TState,
  };
}

/** 采样器 + tick 总数 → 状态源（用于包装真实重放采样）。 */
export function createSamplerSource<TState>(
  tickCount: number,
  sample: ReplayStateSampler<TState>,
): ReplayStateSource<TState> {
  assertNonNegativeSafeInteger(tickCount, 'tickCount');
  if (typeof sample !== 'function') {
    throw new TypeError('sample 必须是函数');
  }
  return { tickCount, sample };
}

function normalizeSource<TState>(
  input: ReplayDivergenceInput<TState>,
  label: string,
): ReplayStateSource<TState> {
  if (Array.isArray(input)) {
    return createSequenceSource(input as readonly TState[]);
  }
  const source = input as ReplayStateSource<TState> | null | undefined;
  if (source === null || typeof source !== 'object' || typeof source.sample !== 'function') {
    throw new TypeError(`${label} 必须是状态采样器源或状态序列数组`);
  }
  assertNonNegativeSafeInteger(source.tickCount, `${label}.tickCount`);
  return source;
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function appendObjectKey(basePath: string, key: string): string {
  if (IDENTIFIER_KEY.test(key)) return `${basePath}.${key}`;
  return `${basePath}[${JSON.stringify(key)}]`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function numbersWithinEpsilon(a: number, b: number, epsilon: number): boolean {
  if (Object.is(a, b)) return true;
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= epsilon;
}

function diffFieldsInternal(
  baseline: unknown,
  candidate: unknown,
  path: string,
  epsilon: number,
  out: ReplayDivergenceField[],
): void {
  // 先用 shared/canonicalize 的稳定序列化做精确相等判断（-0 与 0 按 canonical 语义视为同值）。
  if (stableStringify(baseline) === stableStringify(candidate)) return;

  if (typeof baseline === 'number' && typeof candidate === 'number') {
    if (epsilon > 0 && numbersWithinEpsilon(baseline, candidate, epsilon)) return;
    out.push({ path, old: baseline, new: candidate });
    return;
  }

  if (Array.isArray(baseline) && Array.isArray(candidate)) {
    const maxLength = Math.max(baseline.length, candidate.length);
    for (let index = 0; index < maxLength; index += 1) {
      const hasBaseline = index < baseline.length;
      const hasCandidate = index < candidate.length;
      const itemPath = `${path}[${index}]`;
      if (!hasBaseline) {
        out.push({ path: itemPath, old: undefined, new: candidate[index] });
      } else if (!hasCandidate) {
        out.push({ path: itemPath, old: baseline[index], new: undefined });
      } else {
        diffFieldsInternal(baseline[index], candidate[index], itemPath, epsilon, out);
      }
    }
    return;
  }

  if (isPlainRecord(baseline) && isPlainRecord(candidate)) {
    const keys = Array.from(new Set([...Object.keys(baseline), ...Object.keys(candidate)])).sort();
    for (const key of keys) {
      const hasBaseline = Object.prototype.hasOwnProperty.call(baseline, key);
      const hasCandidate = Object.prototype.hasOwnProperty.call(candidate, key);
      const keyPath = appendObjectKey(path, key);
      if (!hasBaseline) {
        out.push({ path: keyPath, old: undefined, new: candidate[key] });
      } else if (!hasCandidate) {
        out.push({ path: keyPath, old: baseline[key], new: undefined });
      } else {
        diffFieldsInternal(baseline[key], candidate[key], keyPath, epsilon, out);
      }
    }
    return;
  }

  out.push({ path, old: baseline, new: candidate });
}

/**
 * 逐字段深比较两个状态快照；返回有序字段差列表（无差为空）。
 * 默认 epsilon=0；只有显式 epsilon>0 时才容忍数值叶子的小差值。
 */
export function diffReplayFields(
  baseline: unknown,
  candidate: unknown,
  options: ReplayFieldDiffOptions = {},
): ReplayDivergenceField[] {
  const epsilon = options.epsilon ?? DEFAULT_EPSILON;
  const rootPath = options.rootPath ?? DEFAULT_ROOT_PATH;
  assertFiniteNonNegative(epsilon, 'epsilon');
  if (typeof rootPath !== 'string' || rootPath.length === 0) {
    throw new RangeError('rootPath 必须是非空字符串');
  }
  const fields: ReplayDivergenceField[] = [];
  diffFieldsInternal(baseline, candidate, rootPath, epsilon, fields);
  return fields;
}

/** 粗筛网格：0, sampleEvery, ... 及末 tick；升序去重（末 tick 恰为网格倍数时不重复）。 */
function buildGridTicks(totalTicks: number, sampleEvery: number): number[] {
  if (totalTicks === 0) return [];
  const lastTick = totalTicks - 1;
  const ticks: number[] = [];
  for (let tick = 0; tick <= lastTick; tick += sampleEvery) {
    ticks.push(tick);
    if (tick > lastTick - sampleEvery) break;
  }
  if (ticks[ticks.length - 1] !== lastTick) ticks.push(lastTick);
  return ticks;
}

/**
 * 诊断同 seed/同回放的两条状态序列，定位首个分歧 tick 并输出该 tick 的字段 old/new。
 * 纯函数式执行：无模块级可变状态，不修改入参/状态对象；每次调用独立预算与 comparedTicks。
 */
export function locateReplayDivergence<TState>(
  baselineInput: ReplayDivergenceInput<TState>,
  candidateInput: ReplayDivergenceInput<TState>,
  options: ReplayDivergenceOptions = {},
): ReplayDivergenceReport {
  const sampleEvery = options.sampleEvery ?? DEFAULT_SAMPLE_EVERY;
  const epsilon = options.epsilon ?? DEFAULT_EPSILON;
  const rootPath = options.rootPath ?? DEFAULT_ROOT_PATH;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxSamples = options.maxSamples ?? DEFAULT_MAX_SAMPLES;
  const hashFn = options.hash ?? checksumOf;
  const now = options.now ?? ((): number => Date.now());

  assertPositiveSafeInteger(sampleEvery, 'sampleEvery');
  assertFiniteNonNegative(epsilon, 'epsilon');
  if (typeof rootPath !== 'string' || rootPath.length === 0) {
    throw new RangeError('rootPath 必须是非空字符串');
  }
  assertFinitePositive(timeoutMs, 'timeoutMs');
  assertPositiveSafeInteger(maxSamples, 'maxSamples');
  if (typeof hashFn !== 'function') throw new TypeError('hash 必须是函数');
  if (typeof now !== 'function') throw new TypeError('now 必须是函数');

  const baseline = normalizeSource(baselineInput, 'baseline');
  const candidate = normalizeSource(candidateInput, 'candidate');
  const totalTicks = baseline.tickCount;
  if (candidate.tickCount !== totalTicks) {
    throw new RangeError(
      `baseline/candidate 的 tickCount 必须一致：baseline=${totalTicks}，candidate=${candidate.tickCount}`,
    );
  }

  const mode: ReplayDivergenceReport['mode'] =
    sampleEvery === 1 ? 'exact-linear' : 'hash-screen-then-linear';

  if (totalTicks === 0) {
    return {
      identical: true,
      firstDivergentTick: null,
      fields: [],
      comparedTicks: [],
      sampleEvery,
      epsilon,
      mode,
    };
  }

  const diffOptions: ReplayFieldDiffOptions = { epsilon, rootPath };
  const startedAt = now();
  let sampleCount = 0;
  const compared = new Set<number>();

  const checkTimeout = (): void => {
    const elapsed = now() - startedAt;
    if (elapsed > timeoutMs) {
      throw new ReplayDivergenceTimeoutError(
        `回放分歧诊断超时：已耗时 ${String(elapsed)}ms > ${String(timeoutMs)}ms（采样调用 ${sampleCount} 次）`,
      );
    }
  };

  const readSample = (source: ReplayStateSource<TState>, tick: number): TState => {
    if (sampleCount >= maxSamples) {
      throw new ReplayDivergenceSampleLimitError(
        `回放分歧诊断采样预算耗尽：maxSamples=${String(maxSamples)}（已比较 ${compared.size} 个 tick）`,
      );
    }
    checkTimeout();
    const value = source.sample(tick);
    sampleCount += 1;
    checkTimeout();
    return value;
  };

  const readPair = (tick: number): readonly [TState, TState] => {
    const baselineState = readSample(baseline, tick);
    const candidateState = readSample(candidate, tick);
    compared.add(tick);
    return [baselineState, candidateState];
  };

  const exactFieldsAtTick = (tick: number): ReplayDivergenceField[] => {
    const [baselineState, candidateState] = readPair(tick);
    return diffReplayFields(baselineState, candidateState, diffOptions);
  };

  const scanExactRange = (
    fromTick: number,
    toTick: number,
  ): { readonly tick: number; readonly fields: ReplayDivergenceField[] } | null => {
    for (let tick = fromTick; tick <= toTick; tick += 1) {
      const fields = exactFieldsAtTick(tick);
      if (fields.length > 0) return { tick, fields };
    }
    return null;
  };

  let divergence: { readonly tick: number; readonly fields: ReplayDivergenceField[] } | null = null;
  const lastTick = totalTicks - 1;

  if (sampleEvery === 1) {
    divergence = scanExactRange(0, lastTick);
  } else {
    // 阶段一：快速哈希只筛 tick，找第一个可疑网格作为精扫上界。
    let coarseEndTick = lastTick;
    for (const gridTick of buildGridTicks(totalTicks, sampleEvery)) {
      const [baselineState, candidateState] = readPair(gridTick);
      const hashEqual = hashFn(baselineState) === hashFn(candidateState);
      // 哈希相等只表示粗筛不锁定上界（碰撞/假阴性由从 0 开始的逐 tick 精扫兜底）；
      // 哈希不同且 epsilon>0 时，先精确 diff 排除「容差内数值差」的假阳性上界。
      const equalAtGrid = hashEqual
        || (epsilon > 0 && diffReplayFields(baselineState, candidateState, diffOptions).length === 0);
      if (!equalAtGrid) {
        coarseEndTick = gridTick;
        break;
      }
    }

    // 阶段二：从 tick 0 逐 tick 线性精确重扫到可疑网格（覆盖网格间短暂分歧与哈希碰撞）。
    divergence = scanExactRange(0, coarseEndTick);
    if (divergence === null && coarseEndTick < lastTick) {
      // 自定义 hash 假阳性时，精扫上界内无差则继续精扫剩余区间，保证不漏真分歧。
      divergence = scanExactRange(coarseEndTick + 1, lastTick);
    }
  }

  return {
    identical: divergence === null,
    firstDivergentTick: divergence === null ? null : divergence.tick,
    fields: divergence === null ? [] : divergence.fields,
    comparedTicks: Array.from(compared).sort((a, b) => a - b),
    sampleEvery,
    epsilon,
    mode,
  };
}

function assertFiniteVec3(value: ExternalCameraVec3 | undefined, label: string): void {
  if (
    value === null ||
    typeof value !== 'object' ||
    typeof value.x !== 'number' ||
    typeof value.y !== 'number' ||
    typeof value.z !== 'number' ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y) ||
    !Number.isFinite(value.z)
  ) {
    throw new RangeError(`${label} 必须是含有限 x/y/z 的向量`);
  }
}

function freezeCameraCopy(camera: ExternalCameraParams): Readonly<ExternalCameraParams> {
  if (camera === null || typeof camera !== 'object') {
    throw new TypeError('camera 必须是外部相机参数对象');
  }
  assertFiniteVec3(camera.position, 'camera.position');
  assertFiniteVec3(camera.target, 'camera.target');
  if (camera.up !== undefined) assertFiniteVec3(camera.up, 'camera.up');
  assertFinitePositive(camera.fov, 'camera.fov');
  if (camera.frameTag !== undefined && typeof camera.frameTag !== 'string') {
    throw new TypeError('camera.frameTag 提供时必须是字符串');
  }
  const position = Object.freeze({ x: camera.position.x, y: camera.position.y, z: camera.position.z });
  const target = Object.freeze({ x: camera.target.x, y: camera.target.y, z: camera.target.z });
  const up = camera.up === undefined
    ? undefined
    : Object.freeze({ x: camera.up.x, y: camera.up.y, z: camera.up.z });
  const frozen: ExternalCameraParams = {
    position,
    target,
    fov: camera.fov,
    ...(up !== undefined ? { up } : {}),
    ...(camera.frameTag !== undefined ? { frameTag: camera.frameTag } : {}),
  };
  return Object.freeze(frozen);
}

/**
 * 外部相机观察/抓帧适配入口（headless 可用适配器返回纯观察对象，不强求 GPU 截图）。
 * - 相机参数先校验+克隆+深冻结再交给适配器，原 camera 对象不被修改；
 * - state 原样作为只读观察输入传给适配器，不写入/不混入相机参数；仿真快照/checksum 不变。
 * - 适配器契约：只读 state，返回自己的观察帧；不得修改 state/相机。
 */
export function observeWithExternalCamera<TState, TFrame>(
  state: TState,
  camera: ExternalCameraParams,
  adapter: ExternalCameraCaptureAdapter<TState, TFrame>,
): TFrame {
  if (adapter === null || typeof adapter !== 'object' || typeof adapter.capture !== 'function') {
    throw new TypeError('adapter 必须提供 capture(state, camera) 方法');
  }
  const frozenCamera = freezeCameraCopy(camera);
  return adapter.capture(state, frozenCamera);
}