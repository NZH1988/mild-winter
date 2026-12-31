/**
 * January 错误码（W-148）。
 *
 * 把「错误身份」从「消息文本」里拆出来：测试断 `error.code`，不再把中文文案当契约。
 * 只给原本被存量用例当契约的那批 throw 加 code，消息文案一字未改。
 */
export type JanuaryErrorCode =
  | 'snapshot-invalid'
  | 'replay-version-unsupported'
  | 'provider-mismatch'
  | 'enso-version-unsupported'
  | 'format-unsupported'
  | 'prng-algorithm-unknown'
  | 'corrupt'
  | 'step-phase-misaligned';

/** `new Error(message)` + `code` 字段；Error 实例与栈行为不变。 */
export function januaryError(message: string, code: JanuaryErrorCode): Error {
  return Object.assign(new Error(message), { code });
}
