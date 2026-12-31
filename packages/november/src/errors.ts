/**
 * November 错误码（W-148）。
 *
 * 把「错误身份」从「消息文本」里拆出来：测试断 `error.code`，不再把中文文案当契约。
 * 只给原本被存量用例当契约的那批 throw 加 code，消息文案一字未改。
 */
export type NovemberErrorCode =
  | 'snapshot-invalid'
  | 'snapshot-checksum-mismatch'
  | 'snapshot-rpg-stats-inconsistent'
  | 'snapshot-rpg-weapon-definition-inconsistent'
  | 'replay-version-unsupported'
  | 'replay-ai-input-count-mismatch'
  | 'replay-input-frame-noncontiguous'
  | 'replay-accumulator-invalid'
  | 'replay-trailing-hitpause-invalid'
  | 'replay-input-checksum-mismatch'
  | 'replay-final-checksum-mismatch'
  | 'replay-rpg-operation-checksum-mismatch'
  | 'provider-mismatch'
  | 'enso-version-unsupported'
  | 'format-unsupported'
  | 'prng-algorithm-unknown'
  | 'corrupt'
  | 'rpg-weapon-equipped'
  | 'rpg-snapshot-invalid'
  | 'weapon-definition-invalid'
  | 'fighting-target-player-only'
  | 'fighting-snapshot-checksum-mismatch'
  | 'fighting-replay-checksum-mismatch';

/** `new Error(message)` + `code` 字段；Error 实例与栈行为不变。 */
export function novemberError(message: string, code: NovemberErrorCode): Error {
  return Object.assign(new Error(message), { code });
}
