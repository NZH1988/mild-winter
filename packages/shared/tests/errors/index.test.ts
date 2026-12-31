/**
 * W-263 · 公共错误码表与映射 helper 测试（HB-09 地基）
 *
 * 重点：
 * - 公共码唯一、旧码映射值全部合法；
 * - **源码扫描**三家 `errors.ts` / providers / persistence reasons，确保没有漏归类的实际码
 *   （不是抄一遍常量自证）；
 * - 未知码/引擎专属码 → `undefined` 的固定契约；
 * - 创建/标注 helper 的 message 不改、name 不变、code 只读可枚举、canonicalCode 只读不可枚举；
 * - 不依赖 `instanceof`（普通对象/跨 realm 形状可判定）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ENGINE_SPECIFIC_ERROR_CODES,
  ENSO_NAMESPACED_ERROR_CODES,
  LEGACY_ENGINE_ERROR_CODE_TO_SHARED,
  SHARED_ERROR_CODES,
  SHARED_ERROR_CODE_LIST,
  annotateErrorWithCode,
  canonicalEngineErrorCode,
  canonicalErrorCode,
  createCodedError,
  errorCodeFamily,
  isCodedError,
  isSharedCodedError,
  isSharedErrorCode,
  type SharedErrorCode,
} from '../../src/errors/index.js';

const read = (url: URL): string => readFileSync(url, 'utf8');

/** 从 `errors.ts` 的联合类型里抓所有 kebab-case 字符串字面量。 */
function extractQuotedCodes(source: string): string[] {
  const out = new Set<string>();
  for (const match of source.matchAll(/'([a-z][a-z0-9-]*)'/g)) out.add(match[1]!);
  return [...out];
}

describe('W-263 · 公共码表', () => {
  it('码表值唯一、全部非空字符串、列表冻结', () => {
    const values = Object.values(SHARED_ERROR_CODES);
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) {
      expect(typeof value).toBe('string');
      expect(value.length).toBeGreaterThan(0);
    }
    expect(Object.isFrozen(SHARED_ERROR_CODE_LIST)).toBe(true);
    expect([...SHARED_ERROR_CODE_LIST].sort()).toEqual([...values].sort());
    expect(isSharedErrorCode('snapshot-invalid')).toBe(true);
    expect(isSharedErrorCode('not-a-code')).toBe(false);
    expect(isSharedErrorCode(42)).toBe(false);
  });

  it('旧码映射的每个值都在公共码表内；映射表冻结', () => {
    expect(Object.isFrozen(LEGACY_ENGINE_ERROR_CODE_TO_SHARED)).toBe(true);
    const shared = new Set<string>(SHARED_ERROR_CODE_LIST);
    for (const [legacy, canonical] of Object.entries(LEGACY_ENGINE_ERROR_CODE_TO_SHARED)) {
      expect(legacy.length, `旧码不能为空`).toBeGreaterThan(0);
      expect(shared.has(canonical), `${legacy} → ${canonical} 不在公共码表`).toBe(true);
    }
  });

  it('源码扫描：三家 errors.ts 的每个实际码都已被归类（旧码映射或引擎专属名单）', () => {
    const files = [
      new URL('../../../december/src/errors.ts', import.meta.url),
      new URL('../../../january/src/errors.ts', import.meta.url),
      new URL('../../../november/src/errors.ts', import.meta.url),
    ];
    const engineSpecific = new Set<string>(ENGINE_SPECIFIC_ERROR_CODES);
    const missing: string[] = [];
    let total = 0;
    for (const file of files) {
      for (const code of extractQuotedCodes(read(file))) {
        total += 1;
        if (!(code in LEGACY_ENGINE_ERROR_CODE_TO_SHARED) && !engineSpecific.has(code)) {
          missing.push(`${file.pathname.split('/').slice(-3).join('/')} => ${code}`);
        }
      }
    }
    expect(total).toBeGreaterThan(40); // 三份文件合计 49 码（Dec 19 + Jan 7 + Nov 23）
    expect(missing).toEqual([]);
  });

  it('源码扫描：persistence 的 result reason 全部有公共归类；provider 的 invalid-seed 已收录', () => {
    const persistence = read(new URL('../../src/persistence/index.ts', import.meta.url));
    const reasons = [...persistence.matchAll(/reason:\s*'([a-z-]+)'/g)].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) {
      expect(reason in LEGACY_ENGINE_ERROR_CODE_TO_SHARED, `persistence reason ${reason} 未归类`).toBe(true);
    }
    const providers = [
      new URL('../../../december/src/enso/provider.ts', import.meta.url),
      new URL('../../../january/src/enso/provider.ts', import.meta.url),
      new URL('../../../november/src/enso/provider.ts', import.meta.url),
    ];
    for (const provider of providers) {
      const source = read(provider);
      expect(source).toContain("readonly code = 'invalid-seed'");
      expect(canonicalEngineErrorCode('invalid-seed')).toBe('invalid-seed');
    }
  });

  it('旧码字符串原样保留：映射键就是旧码，不做重命名', () => {
    // 抽查三家的代表码（源代码里确实以这些字符串抛出）
    const samples: Array<[string, SharedErrorCode]> = [
      ['snapshot-version-mismatch', 'snapshot-version-mismatch'], // Dec
      ['snapshot-invalid', 'snapshot-invalid'], // Jan/Nov
      ['snapshot-checksum-mismatch', 'snapshot-checksum-mismatch'], // Nov
      ['replay-version-level-or-seed-mismatch', 'replay-level-or-seed-mismatch'], // Dec
      ['replay-input-checksum-mismatch', 'replay-checksum-mismatch'], // Dec/Nov
      ['replay-ai-input-count-mismatch', 'replay-sequence-mismatch'], // Nov
      ['step-phase-misaligned', 'step-phase-misaligned'],
      ['invalid-seed', 'invalid-seed'],
      ['serialize-failed', 'persistence-serialize-failed'],
      ['backend-write-failed', 'persistence-write-failed'],
      ['not-found', 'persistence-not-found'],
      ['version-mismatch', 'persistence-version-mismatch'],
    ];
    for (const [legacy, canonical] of samples) {
      expect(LEGACY_ENGINE_ERROR_CODE_TO_SHARED[legacy]).toBe(canonical);
      expect(canonicalEngineErrorCode(legacy)).toBe(canonical);
    }
  });

  it('未知码/引擎专属码：canonical 返回 undefined（不静默归默认码）', () => {
    expect(canonicalEngineErrorCode('mystery-code')).toBeUndefined();
    expect(canonicalEngineErrorCode('')).toBeUndefined();
    expect(canonicalEngineErrorCode(undefined)).toBeUndefined();
    expect(canonicalEngineErrorCode({})).toBeUndefined();
    for (const code of ENGINE_SPECIFIC_ERROR_CODES) {
      expect(canonicalEngineErrorCode(code), code).toBeUndefined();
      expect(errorCodeFamily(code), code).toBe('engine');
      expect(code in LEGACY_ENGINE_ERROR_CODE_TO_SHARED, `${code} 不应在公共映射里`).toBe(false);
    }
    for (const code of ENSO_NAMESPACED_ERROR_CODES) {
      expect(canonicalEngineErrorCode(code)).toBeUndefined();
      expect(errorCodeFamily(code)).toBe('protocol');
    }
  });

  it('family 分类：公共码按家族、未知为 unknown；可从 Error 对象读取', () => {
    expect(errorCodeFamily('snapshot-checksum-mismatch')).toBe('snapshot');
    expect(errorCodeFamily('replay-sequence-mismatch')).toBe('replay');
    expect(errorCodeFamily('persistence-not-found')).toBe('persistence');
    expect(errorCodeFamily('invalid-seed')).toBe('protocol');
    expect(errorCodeFamily('step-phase-misaligned')).toBe('engine');
    expect(errorCodeFamily('corrupt')).toBe('generic');
    expect(errorCodeFamily('mystery')).toBe('unknown');
    expect(errorCodeFamily(new Error('x'))).toBe('unknown');
    const err = Object.assign(new Error('x'), { code: 'replay-final-checksum-mismatch' });
    expect(canonicalEngineErrorCode(err)).toBe('replay-checksum-mismatch');
    expect(canonicalErrorCode(err)).toBe('replay-checksum-mismatch');
    expect(errorCodeFamily(err)).toBe('replay');
  });
});

describe('W-262 原单补正 · invalid-delta 入公共码表', () => {
  it('公共表含 INVALID_DELTA；canonical 自映射；family=engine', () => {
    expect(SHARED_ERROR_CODES.INVALID_DELTA).toBe('invalid-delta');
    expect(isSharedErrorCode('invalid-delta')).toBe(true);
    expect(SHARED_ERROR_CODE_LIST).toContain('invalid-delta');
    expect(LEGACY_ENGINE_ERROR_CODE_TO_SHARED['invalid-delta']).toBe('invalid-delta');
    expect(canonicalEngineErrorCode('invalid-delta')).toBe('invalid-delta');
    expect(canonicalErrorCode('invalid-delta')).toBe('invalid-delta');
    expect(errorCodeFamily('invalid-delta')).toBe('engine');
  });

  it('RangeError + annotateErrorWithCode(invalid-delta)：instanceof 成立、code/canonicalCode 只读、message 原样', () => {
    const message = 'deltaTime 必须是非负有限数';
    const err = annotateErrorWithCode(new RangeError(message), SHARED_ERROR_CODES.INVALID_DELTA);
    expect(err).toBeInstanceOf(RangeError);
    expect(err.message).toBe(message);
    expect(err.code).toBe('invalid-delta');
    expect(err.canonicalCode).toBe('invalid-delta');
    expect(isSharedCodedError(err)).toBe(true);
    expect(errorCodeFamily(err)).toBe('engine');
    expect(() => { (err as unknown as { code: string }).code = 'changed'; }).toThrow(TypeError);
    expect(() => { (err as unknown as { canonicalCode: string }).canonicalCode = 'changed'; }).toThrow(TypeError);
  });
});

describe('W-263 · createCodedError', () => {
  it('message 原样、name 保持 Error；code 只读可枚举；canonicalCode 只读不可枚举', () => {
    const message = 'Fixed-step phase misaligned: 先 step 后 update';
    const err = createCodedError(message, SHARED_ERROR_CODES.STEP_PHASE_MISALIGNED);
    expect(err.message).toBe(message);
    expect(err.name).toBe('Error');
    expect(err.code).toBe('step-phase-misaligned');
    expect(err.canonicalCode).toBe('step-phase-misaligned');
    expect(err.stack).toBeTruthy();

    const codeDesc = Object.getOwnPropertyDescriptor(err, 'code')!;
    expect(codeDesc.enumerable).toBe(true);
    expect(codeDesc.writable).toBe(false);
    expect(codeDesc.configurable).toBe(false);
    const canonDesc = Object.getOwnPropertyDescriptor(err, 'canonicalCode')!;
    expect(canonDesc.enumerable).toBe(false);
    expect(canonDesc.writable).toBe(false);
    expect(canonDesc.configurable).toBe(false);

    // 只读：严格模式下赋值抛 TypeError
    expect(() => { (err as unknown as { code: string }).code = 'changed'; }).toThrow(TypeError);
    expect(() => { (err as unknown as { canonicalCode: string }).canonicalCode = 'changed'; }).toThrow(TypeError);
    expect(err.code).toBe('step-phase-misaligned');
    expect(err.canonicalCode).toBe('step-phase-misaligned');
  });

  it('旧码创建：code 保留旧字符串，canonicalCode 归公共码（旧码不被改名）', () => {
    const err = createCodedError('replay checksum bad', 'replay-input-checksum-mismatch');
    expect(err.code).toBe('replay-input-checksum-mismatch');
    expect(err.canonicalCode).toBe('replay-checksum-mismatch');
    expect(isSharedCodedError(err)).toBe(true);
    expect(errorCodeFamily(err)).toBe('replay');
  });

  it('引擎专属码创建：保留命名空间、不附 canonicalCode', () => {
    const err = createCodedError('tile blocked', 'turn-blocked-tile-invalid');
    expect(err.code).toBe('turn-blocked-tile-invalid');
    expect('canonicalCode' in err).toBe(false);
    expect(errorCodeFamily(err)).toBe('engine');
    expect(isSharedCodedError(err)).toBe(false);
  });

  it('未知码创建：code 原样保留、无 canonicalCode、family=unknown（显式契约，不静默归类）', () => {
    const err = createCodedError('mystery', 'some-future-code');
    expect(err.code).toBe('some-future-code');
    expect('canonicalCode' in err).toBe(false);
    expect(errorCodeFamily(err)).toBe('unknown');
  });

  it('空/非字符串 code 或非字符串 message 抛 TypeError', () => {
    expect(() => createCodedError('x', '')).toThrow(TypeError);
    expect(() => createCodedError('x', 42 as unknown as string)).toThrow(TypeError);
    expect(() => createCodedError(42 as unknown as string, 'invalid-seed')).toThrow(TypeError);
  });

  it('cause 透传；JSON 只序列化可枚举 code（canonicalCode 不出现）', () => {
    const cause = new Error('root');
    const err = createCodedError('wrapped', 'invalid-seed', { cause });
    expect((err as Error & { cause?: unknown }).cause).toBe(cause);
    const json = JSON.stringify(err);
    expect(json).toContain('"code":"invalid-seed"');
    expect(json).not.toContain('canonicalCode');
  });
});

describe('W-263 · annotateErrorWithCode（给旧裸 Error 补码，不改 message）', () => {
  it('裸 Error：message/name/stack 不动，补 code 与 canonicalCode', () => {
    const err = new Error('原始中文文案不许改');
    const stack = err.stack;
    const returned = annotateErrorWithCode(err, 'snapshot-invalid');
    expect(returned).toBe(err);
    expect(err.message).toBe('原始中文文案不许改');
    expect(err.name).toBe('Error');
    expect(err.stack).toBe(stack);
    expect((err as { code?: string }).code).toBe('snapshot-invalid');
    expect((err as { canonicalCode?: string }).canonicalCode).toBe('snapshot-invalid');
    // code 可枚举、canonicalCode 不可枚举
    expect(Object.getOwnPropertyDescriptor(err, 'code')!.enumerable).toBe(true);
    expect(Object.getOwnPropertyDescriptor(err, 'canonicalCode')!.enumerable).toBe(false);
  });

  it('已有旧 code：不覆盖，只补 canonicalCode；重复标注幂等', () => {
    const err = Object.assign(new Error('x'), { code: 'replay-final-checksum-mismatch' });
    annotateErrorWithCode(err);
    expect(err.code).toBe('replay-final-checksum-mismatch');
    expect((err as { canonicalCode?: string }).canonicalCode).toBe('replay-checksum-mismatch');
    annotateErrorWithCode(err, 'replay-final-checksum-mismatch'); // 幂等
    expect((err as { canonicalCode?: string }).canonicalCode).toBe('replay-checksum-mismatch');
  });

  it('拒绝覆盖：已有 code 与传入不同 / 已有非字符串 code / 未提供 code 且错误无 code', () => {
    const err = Object.assign(new Error('x'), { code: 'snapshot-invalid' });
    expect(() => annotateErrorWithCode(err, 'replay-invalid')).toThrow(TypeError);
    expect((err as { code?: string }).code).toBe('snapshot-invalid');
    expect('canonicalCode' in err).toBe(false); // 拒绝时不产生半更新

    const bad = Object.assign(new Error('x'), { code: 42 });
    expect(() => annotateErrorWithCode(bad)).toThrow(TypeError);

    expect(() => annotateErrorWithCode(new Error('x'))).toThrow(TypeError);
  });

  it('已有 canonicalCode 与 code 映射不一致：拒绝且不改', () => {
    const err = Object.assign(new Error('x'), {
      code: 'snapshot-invalid',
      canonicalCode: 'replay-invalid',
    });
    expect(() => annotateErrorWithCode(err)).toThrow(TypeError);
    expect((err as { canonicalCode?: string }).canonicalCode).toBe('replay-invalid');
  });
});

describe('W-263 · 结构判定（不依赖 instanceof / 跨 realm）', () => {
  it('isCodedError / isSharedCodedError 对普通对象与"异 realm 形状"成立', () => {
    const plain = { code: 'snapshot-invalid', message: 'x' };
    expect(isCodedError(plain)).toBe(true);
    expect(isSharedCodedError(plain)).toBe(true);

    const legacy = { code: 'replay-input-checksum-mismatch' };
    expect(isSharedCodedError(legacy)).toBe(true);

    const engineSpecific = { code: 'turn-unit-occupied' };
    expect(isCodedError(engineSpecific)).toBe(true);
    expect(isSharedCodedError(engineSpecific)).toBe(false);

    const canonicalOnly = { message: 'x', canonicalCode: 'persistence-not-found' };
    expect(isSharedCodedError(canonicalOnly)).toBe(true);

    expect(isCodedError({ code: '' })).toBe(false);
    expect(isCodedError({ code: 7 })).toBe(false);
    expect(isCodedError(null)).toBe(false);
    expect(isSharedCodedError(new Error('x'))).toBe(false);
  });
});
