/**
 * ENSO 回放信封 `EnsoReplay` —— W-153（依据 W-144 评估 `78b34cb` / 小浣熊审计 `629de5e` / D-030 `78b4f3f`）
 *
 * 【是什么（乙·外壳）】
 * 协议层定义统一回放信封：`meta` / `clock` / `seed` / `payload` +
 * 信封层完整性 `integrityChecksum?` / `integrity?`。三引擎既有 `ReplayData` **原样**装进
 * `payload`（零改动收编），协议层只保证「这包东西没被改过」。
 *
 * 【承诺口径（不动：弱为基线、强为方向）】
 * - 弱承诺（基线）：可复现（相同 seed / 输入 → 相同结果）；信封完整性只保「打包后没被改」。
 * - 强承诺（方向，信封**不**承诺）：
 *   - **不保「起始状态当时真实」**：payload 的 initialSnapshot 由生成者提供，若它是假的，
 *     信封的 `integrityChecksum` 仍会通过（它只证明「打完包之后没被改」）；
 *   - **不保「生成者没撒谎」**：信封是被动防篡改，不是主动防伪造。
 *
 * 【覆盖范围（D-030 一：盖整封）】
 * `integrityChecksum` 覆盖整封信封：`meta` + `clock` + `seed` + `payload`，
 * 仅 `integrityChecksum` / `integrity` 两键自身除外。
 * 算法复用 `@mildwinter/shared/canonicalize`（`checksumOf` / `attachReplayIntegrity` /
 * `verifyReplayIntegrity`），本文件**不另写算法**。
 * 默认写、显式 opt-out（必须给理由，D-028 三·一）；内层 payload 的 W-143 两字段
 * **原样保留、不搬家**（两层不互替）。
 *
 * 【三态（有则校、无则跳，沿用 W-143）】
 * `verified` 有校验值且匹配；`opted-out` 显式放弃且留理由；`legacy` 两键皆无（旧回放）。
 * 新格式漏写 / 版本不认识 / opt-out 无理由 → 抛错（shared `ReplayIntegrityShapeError`）。
 *
 * 【与 06 号《回放与存档格式》v1.0 §2.2 ReplayFile 的字段映射（一个格式、两处视图，不许两套真源）】
 * 本表与 06 v1.0 §2.2 同步（W-158 收口 / O-1）；映射变更必须两处同步，只改一处视为漂移。
 * | EnsoReplay（信封 · 装载/传输视图） | ReplayFile（06 §二 · 持久化视图） | 关系 |
 * |---|---|---|
 * | `meta` | `meta: ReplayMeta` | 同名同义；06 另含可选 `producedBy`（审计扩展，D-032 采 A），信封视图当前不承载 |
 * | `clock` | `clock: ClockDeclaration` | 同名同义（model / mapping.kind:'identical'；tickRate? 可选） |
 * | `seed` | `seed` | 同名同义 |
 * | `payload` | `initialSnapshot` + `actions` + `decisionLog?` + `checks` | 内容对应、不拆包：payload 是实现自有的回放体（如三引擎 `ReplayData` 原样），其中所含四部分与左列字段对应，不按字段名逐一对表 |
 * | `integrityChecksum` / `integrity` | —— | 信封独有（W-143/D-028）：只证明「打包后没被改过」，不证明「起始状态真实」；持久化视图不重复定义 |
 * 协议快照分支采用标准四键载荷（`EnsoProtocolReplayPayload`：`initialSnapshot?` / `actions` / `decisionLog?` / `checks` 四键本身直接作为 `EnsoReplay.payload`，不再嵌套 `meta`/`clock`/`seed`），与 `06:138` 两处同步。
 *
 * 【边界（D-030 四/五）】
 * 不改三引擎 `ReplayData` 字段形状；不碰三引擎 `replay()` / `stopRecording` 入口；
 * 不给 `EnsoProvider` 加方法（五方法不变）；不改 06 号文档。
 */

import {
  attachReplayIntegrity,
  attachReplayIntegrityOptOut,
  verifyReplayIntegrity,
  type ReplayIntegrityFields,
  type ReplayIntegrityStatus,
} from '@mildwinter/shared/canonicalize';

/** 版本三元组 + providerId（06 §三 / 01 §4.1 `describe().id`）。 */
export interface EnsoReplayMeta {
  readonly replayFormatVersion: number;
  readonly ensoVersion: string;
  readonly prngAlgorithmVersion: string;
  /** 产生本回放的 Provider 标识，对齐 01 §4.1 `describe().id`；不符拒绝重演（06 §六）。 */
  readonly providerId: string;
}

/** 时钟声明（06 §四）：两种 frame 不得混用；`mapping` 只认 `identical`。 */
export interface EnsoReplayClock {
  readonly model: 'runtime-tick' | 'enso-logical';
  /** `model='runtime-tick'` 时用；提供时须为正有限数。 */
  readonly tickRate?: number;
  readonly mapping: { readonly kind: 'identical' };
}

/** 包装前的信封四字段（不含完整性两键）。 */
export interface EnsoReplayFrame {
  readonly meta: EnsoReplayMeta;
  readonly clock: EnsoReplayClock;
  readonly seed: unknown;
  readonly payload: unknown;
}

/**
 * ENSO 回放信封 —— 协议层定义的统一回放格式。
 *
 * 三引擎的 `ReplayData` 成为 `payload` 的实现细节，外部只见信封。
 * 承诺边界见文件头（只保「包没被改过」，不保「起始状态真实 / 生成者没撒谎」）。
 */
export interface EnsoReplay extends EnsoReplayFrame, ReplayIntegrityFields {}

/** 形状不合法（字段缺失/类型不对/时钟声明非法）。与「被篡改」分开：那是 shared 的 ReplayIntegrityMismatchError。 */
export class EnsoReplayShapeError extends Error {
  constructor(detail: string) {
    super(`EnsoReplay 形状不合法：${detail}`);
    this.name = 'EnsoReplayShapeError';
  }
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new EnsoReplayShapeError(`${path} 应为对象，收到 ${value === null ? 'null' : typeof value}`);
  }
  return value as Record<string, unknown>;
}

function assertEnsoReplayShape(replay: unknown): Record<string, unknown> {
  const record = asRecord(replay, 'replay');

  const meta = asRecord(record['meta'], 'replay.meta');
  if (typeof meta['replayFormatVersion'] !== 'number' || !Number.isFinite(meta['replayFormatVersion'])) {
    throw new EnsoReplayShapeError(`meta.replayFormatVersion 应为有限数，收到 ${String(meta['replayFormatVersion'])}`);
  }
  for (const key of ['ensoVersion', 'prngAlgorithmVersion', 'providerId'] as const) {
    if (typeof meta[key] !== 'string' || meta[key].length === 0) {
      throw new EnsoReplayShapeError(`meta.${key} 应为非空字符串，收到 ${String(meta[key])}`);
    }
  }

  const clock = asRecord(record['clock'], 'replay.clock');
  const model = clock['model'];
  if (model !== 'runtime-tick' && model !== 'enso-logical') {
    throw new EnsoReplayShapeError(`clock.model 应为 'runtime-tick' | 'enso-logical'，收到 ${String(model)}`);
  }
  const mapping = asRecord(clock['mapping'], 'replay.clock.mapping');
  if (mapping['kind'] !== 'identical') {
    throw new EnsoReplayShapeError(`clock.mapping.kind 只认 'identical'，收到 ${String(mapping['kind'])}`);
  }
  const tickRate = clock['tickRate'];
  if (tickRate !== undefined && (typeof tickRate !== 'number' || !Number.isFinite(tickRate) || tickRate <= 0)) {
    throw new EnsoReplayShapeError(`clock.tickRate 提供时应为正有限数，收到 ${String(tickRate)}`);
  }

  if (!('seed' in record)) throw new EnsoReplayShapeError('缺少 seed（受管随机源初始种子）');
  if (!('payload' in record)) throw new EnsoReplayShapeError('缺少 payload（引擎私有回放数据）');

  return record;
}

/**
 * 包装信封：校验四字段形态后附加信封层完整性两字段。
 *
 * - **默认写** `integrityChecksum` + `integrity`（D-028 三·一；D-030 一）；
 * - 显式 opt-out：传 `options.optOutReason`（非空理由），走 shared 的 `attachReplayIntegrityOptOut`；
 * - 覆盖范围 = 整封信封（除两键自身），算法复用 shared，不另写；
 * - `payload` 原样放入（浅拷贝外层，不改 payload 内容与其中 W-143 两字段）。
 */
export interface WrapEnsoReplayOptions {
  /** 显式 opt-out 理由；不提供 = 默认写校验值。空白理由会被 shared 拒绝（ReplayIntegrityShapeError）。 */
  readonly optOutReason?: string;
}

export function wrapEnsoReplay(frame: EnsoReplayFrame, options: WrapEnsoReplayOptions = {}): EnsoReplay {
  assertEnsoReplayShape(frame);
  if (options.optOutReason !== undefined) {
    return attachReplayIntegrityOptOut(frame, options.optOutReason) as EnsoReplay;
  }
  return attachReplayIntegrity(frame) as EnsoReplay;
}

/**
 * 校验信封：先验形态，再验完整性（**有则校、无则跳**——沿用 W-143 三态）。
 *
 * @returns `'verified'` | `'opted-out'` | `'legacy'`
 * @throws EnsoReplayShapeError 形态不合法（缺字段/类型不对/时钟声明非法）
 * @throws ReplayIntegrityShapeError 新格式漏写/版本不认识/opt-out 无理由
 * @throws ReplayIntegrityMismatchError 被覆盖字段（meta / clock / seed / payload 任一）被改
 */
export function validateEnsoReplay(replay: unknown): ReplayIntegrityStatus {
  const record = assertEnsoReplayShape(replay);
  return verifyReplayIntegrity(record);
}

/** 解包结果：信封四字段 + 完整性三态。 */
export interface UnwrappedEnsoReplay {
  readonly meta: EnsoReplayMeta;
  readonly clock: EnsoReplayClock;
  readonly seed: unknown;
  readonly payload: unknown;
  readonly integrityStatus: ReplayIntegrityStatus;
}

/**
 * 解包信封：校验通过后返回 `meta` / `clock` / `seed` / `payload` 与完整性三态。
 * 不合法或被改 → 抛（同 `validateEnsoReplay`）；`payload` 不解读、原样返回。
 */
export function unwrapEnsoReplay(replay: unknown): UnwrappedEnsoReplay {
  const integrityStatus = validateEnsoReplay(replay);
  const record = replay as EnsoReplay;
  return {
    meta: record.meta,
    clock: record.clock,
    seed: record.seed,
    payload: record.payload,
    integrityStatus,
  };
}
