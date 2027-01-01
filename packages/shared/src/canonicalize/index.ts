/**
 * 共享层 · 确定性归一化（W-136 · D-026 三）。
 *
 * 【为什么存在】合并前有**四套**各自为政的「状态→稳定字符串」实现：
 *   1. `stableStringify`  january/src/prng.ts        非有限数→`'null'`、undefined→`'null'`、**滤掉 undefined 键**、Set/Map→`{}`
 *   2. `canonicalize`     november/src/engine/core.ts 显式标记 ✅、Set/Map 标记 ✅、保留 undefined 键
 *   3. `canonicalize`     december/src/engine/core.ts 显式标记 ✅、**无 Set/Map 分支**（塌成 `{}` 丢数据）
 *   4. `stableSerialize`  december/src/engine/turn-battle.ts 非有限数→`'null'`、undefined→`'null'`
 *
 * 1 与 4 对坏值**结构性失明**（Infinity / NaN / undefined / null 全部塌成同一串）；
 * 3 虽能区分坏值，却对容器失明。更难看的是 3 与 4 **同在 december 包内**——
 * 即时制指纹与回合制指纹对坏值行为不同。
 *
 * 【方向】以 November 的**显式标记**语义为准（D-026 三，不需再讨论）：
 * 塌缩到 `'null'` 会把「指纹对坏值瞎」制度化（D-026 四：乙永不采）。
 *
 * 【bigint】四套里只有 January 处理（`${value}n`），其余三套走到 `JSON.stringify` 会**抛异常**。
 * 工单 §三 写「两者都有处理」与实核不符；这里按同一显式标记原则补齐：`['bigint', String(value)]`。
 *
 * 【本模块不做】不判定「哪些字段该进指纹」（D-026 §五 显式声明，另议）；
 * 不做快照出口门禁（那是 W-134 guardProvider 的职责）。本模块只管「给定值→稳定字符串」。
 */

/**
 * 归一化：把任意 JS 值映射为**可安全 JSON 序列化**且**坏值可区分**的结构。
 *
 * 返回值是 JS 值（非字符串），调用方通常再 `JSON.stringify` 一次——这与 November / December core
 * 原有的 `checksumOf = FNV(JSON.stringify(canonicalize(v)))` 形状一致。
 *
 * | 输入 | 输出 |
 * |---|---|
 * | `undefined` | `['undefined']` |
 * | `Infinity` / `-Infinity` / `NaN` | `['number', 'Infinity' / '-Infinity' / 'NaN']` |
 * | `bigint` | `['bigint', '<十进制>']` |
 * | `Set` | `['set', [...按归一化后 JSON 文本升序]]` |
 * | `Map` | `['map', [[k,v]...按 k 的 JSON 文本升序]]` |
 * | `Array` | 逐元素归一化 |
 * | 普通对象 | 键升序，**保留 undefined 键**（区分「键存在但值为 undefined」与「键不存在」） |
 * | 其余（null / 有限数 / 字符串 / 布尔） | 原样返回 |
 *
 * 【保留 undefined 键】与 W-126-A（D-025 采甲）一致：`canonicalize` 区分「键存在但为 undefined」
 * 与「键不存在」；脏键在**构造点**治（`mergeInputs` 出口剔除），不在指纹口径里悄悄抹平。
 * 合并前 January 会 filter 掉 undefined 键——那是本单要废弃的旧口径。
 *
 * 【-0】有限数原样返回，`JSON.stringify(-0)` 得 `"0"`；January 旧实现显式 `Object.is(v,-0) ? 0 : v`，
 * 两者结果相同，合并后不变。
 */
export function canonicalize(value: unknown): unknown {
  if (value === undefined) return ['undefined'];
  if (typeof value === 'number' && !Number.isFinite(value)) return ['number', String(value)];
  if (typeof value === 'bigint') return ['bigint', String(value)];
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Set) {
    // 比较器沿用 November 原实现（只返回 -1 / 1，不返回 0）；Array.prototype.sort 本身稳定。
    return ['set', Array.from(value, canonicalize).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)];
  }
  if (value instanceof Map) {
    const entries = Array.from(value, ([key, item]) => [canonicalize(key), canonicalize(item)]);
    entries.sort((a, b) => JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1);
    return ['map', entries];
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/**
 * 归一化后的稳定字符串（= `JSON.stringify(canonicalize(value))`）。
 *
 * 供原先返回字符串的两处（January `stableStringify`、December 回合制 `stableSerialize`）直接替换，
 * 指纹算法（FNV-1a over 文本）不变。
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * FNV-1a 32 位指纹（= 合并前四套一致的 `0x811c9dc5` 起始 + `0x01000193` 乘子）。
 *
 * 合并前四套的哈希循环**逐字相同**，分歧只在归一化那一层；本函数把这一层也收成一份。
 */
export function checksumOf(value: unknown): number {
  const serialized = stableStringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i++) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// W-143/D-028：回放完整性（回放文件的完整性校验值 + 三态判定）。
// 放在 canonicalize 子路径下：shared 的子路径清单是 W-110 锁定的契约（五个），不为本单新增第六个。
export {
  REPLAY_INTEGRITY_ALGORITHM,
  REPLAY_INTEGRITY_FORMAT_VERSION,
  ReplayIntegrityMismatchError,
  ReplayIntegrityShapeError,
  attachReplayIntegrity,
  attachReplayIntegrityOptOut,
  computeReplayIntegrity,
  replayIntegrityPayload,
  verifyReplayIntegrity,
} from './replay-integrity.js';
export type {
  ReplayIntegrityAlgorithm,
  ReplayIntegrityFields,
  ReplayIntegrityMeta,
  ReplayIntegrityStatus,
} from './replay-integrity.js';

// W-264（阶段十七 HB-02）：Campaign 快照/信封外层完整性，复用上方 replay-integrity 基础设施；
// 挂在既有 canonicalize 子路径，不新增 shared 子路径，也不拉宽 persistence 的静态闭包（W-106 断言 6）。
export {
  CAMPAIGN_INTEGRITY_ALGORITHM,
  CAMPAIGN_INTEGRITY_FORMAT_VERSION,
  CAMPAIGN_INTEGRITY_KEYS,
  attachCampaignIntegrity,
  campaignIntegrityPayload,
  computeCampaignIntegrity,
  stripCampaignIntegrity,
  verifyCampaignIntegrity,
} from './campaign-integrity.js';
export type {
  CampaignIntegrityAlgorithm,
  CampaignIntegrityFields,
  CampaignIntegrityMeta,
  CampaignIntegrityStatus,
} from './campaign-integrity.js';

// W-267（阶段十七 HB-06）：Campaign 存档信封工厂——默认 codec + 引擎无关封装；
// 复用上方 W-264 campaign-integrity，不造第二套外层完整性，不新增 shared 子路径。
export { createCampaignEnvelope } from './campaign-envelope.js';
export type {
  CampaignEnvelope,
  CampaignEnvelopeOptions,
  CampaignValueCodec,
} from './campaign-envelope.js';