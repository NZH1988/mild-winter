/**
 * January · ENSO 适配器（W-121）
 *
 * 这是 January 对外的 **AI 入口**。旧 `aigame.ts` 透传契约仍在（回放/存档与旧测试在用），
 * AI 侧新代码一律走本适配器：`docs/01-ENSO协议规范.md` 的五个方法 + 非协议面的控制状态簿记。
 *
 * 分层：
 *   projection.ts —— 语义投影（六规则在此实现，是唯一读引擎内部结构的地方）
 *   provider.ts   —— 协议接线（describe / snapshot / actions / act / reset）
 *
 * 三颗雷的判断（全量透出 / hitPause 投数值 / 3D 瞄准射线正名且不整块投相机）见 provider.ts 文件头。
 */

export {
  JanProjectionError,
  asRecord,
  readBoolean,
  readNumber,
  readOptionalNumber,
  readOptionalPoint3,
  readPoint3,
  readString,
  readUnitPoint3,
  remainingFrames,
  roundGameUnit,
  sortById,
  sortedFramesRecord,
  type JanPoint3,
} from './projection.js';

export {
  JAN_ENSO_ACTION_KINDS,
  JanuaryEnsoProvider,
  EnsoInvalidSeedError,
  createJanuaryEnsoProvider,
  type JanEnsoActionKind,
  type JanuaryEnsoOptions,
} from './provider.js';
