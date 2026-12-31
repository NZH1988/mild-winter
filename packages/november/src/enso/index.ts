/**
 * November · ENSO 适配器（W-119）
 *
 * 这是 November 对外的 **AI 入口**。旧 `aigame.ts` 透传契约仍在（回放/存档/AI 契约测试在用），
 * 但 AI 侧新代码一律走本适配器：`docs/01-ENSO协议规范.md` 的五个方法。
 *
 * 分层：
 *   projection.ts —— 语义投影（六规则在此实现，是唯一读引擎内部结构的地方）
 *   provider.ts   —— 协议接线（describe / snapshot / actions / act / reset）
 *
 * 三颗专属雷的设计判断（全量透出 / hitPause 投剩余帧 / special 统一名）见 provider.ts 文件头。
 */

export {
  NovProjectionError,
  asRecord,
  readBoolean,
  readNumber,
  readOptionalNumber,
  readOptionalPoint,
  readOptionalString,
  readPoint,
  readString,
  remainingFrames,
  roundGameUnit,
  sortById,
  sortedFramesRecord,
  type NovPoint,
} from './projection.js';

export {
  NOVEMSO_ACTION_KINDS,
  NovemberEnsoProvider,
  EnsoInvalidSeedError,
  createNovemberEnsoProvider,
  type NovEnsoActionKind,
  type NovemberEnsoOptions,
} from './provider.js';
