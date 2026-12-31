/**
 * persistence 模块导出面与工厂（W-103）。
 *
 * 【key 契约】`mw.persistence.<namespace>.<slot>`
 *   - namespace 字符集 [A-Za-z0-9_-]（不含分隔符 `.`），slot 字符集 [A-Za-z0-9._-]；
 *   - 前缀带结尾分隔符，`ns=a` 的前缀不会匹配 `ns=ab` 的 key（无跨命名空间混叠）。
 *
 * 【信封契约】save 序列化为 `{"version": <正整数>, "data": <snapshot>}`
 *   - 字段顺序固定（version 在前），同一数据产出逐字节一致，便于审计核对；
 *   - 版本号放**外层信封**（设计判断：版本是模块级元数据，读档先验版本再解数据；
 *     埋进数据内部则校验依赖数据自身形状，坏档时无从判断——见自检报告 §二）。
 *
 * 【失败边界（三种 reason 的划法，设计判断）】
 *   - not-found        ：后端无该 key（从未存过）；
 *   - corrupt          ：原文存在但 JSON 解析失败，**或**解析成功但信封形状非法
 *                        （非对象 / version 缺失或非整数 / data 字段缺失）；
 *   - version-mismatch ：信封形状合法、version 为整数但不等于当前版本。
 *   规则：版本号可读且错误 → version-mismatch；连信封都读不成 → corrupt。
 *
 * 【失败语义】构造参数与 slot 非法一律抛 RangeError（不静默）；
 *   load 失败一律返回 LoadResult 失败分支（不抛错、不给默认值）。
 *
 * 【save 侧假成功防护（P0-1，工单 §六·五 断言 9/10，2026-12-10 审计后补）】
 *   JSON.stringify 会静默省略值为 undefined/function/symbol 的字段（对象）或
 *   变形数组元素（→null），产出「字符串但丢字段」的信封——typeof 守卫拦不住，
 *   后果是 save 假成功 → 写入一条永远读不回的档。三重防护：
 *   ① snapshot === undefined 显式拒绝（快速失败）；
 *   ② 深扫 JSON 不安全值（undefined/function/symbol/非有限数字），命中即拒绝；
 *   ③ 序列化后 JSON.parse 回读校验信封 version/data 键都在（兜底其他被省略字段）。
 */

import type {
  LoadResult,
  Persistence,
  PersistenceBackend,
  PersistenceOptions,
  SaveResult,
} from './types';

export type {
  Persistence,
  PersistenceBackend,
  PersistenceOptions,
  LoadResult,
  SaveResult,
} from './types';
import { decodeSaveValue, encodeSaveValue } from './tagged-codec';
export { MemoryBackend } from './memory-backend';
export { LocalStorageBackend } from './storage-backend';

/**
 * 深值编解码器门面（W-116 接线）。
 *
 * 【为什么需要它】本模块的 `save`/`load` 已经把编解码包在信封里了，但**宿主自己的存档信封**
 * （如 December 的 `DecemberCampaignSave`：`{ engine, engineVersion, metadata, snapshot }`）
 * 需要的是「值 ⇄ JSON 安全值」这一步，而不是整个 persistence 实例。
 * `encodeSaveValue` 的三参数签名（rootPath / seen）是树的实现细节，不该由宿主自己造。
 *
 * 【失败语义】`encode` 失败直接抛错——调用方要的是一个值，不是 `EncodeResult`；
 * 拒绝理由（undefined / BigInt / NaN / Date / RegExp / 循环引用 / Map 非字符串键）
 * 原样进 `Error.message`，可 `toThrow(/文案/)` 断言。
 */
export const saveValueCodec = {
  encode(root: unknown): unknown {
    const result = encodeSaveValue(root, '$', new Set<object>());
    if (!result.ok) throw new Error(result.detail);
    return result.encoded;
  },
  decode(value: unknown): unknown {
    return decodeSaveValue(value);
  },
};

const KEY_PREFIX = 'mw.persistence.';
const NAMESPACE_PATTERN = /^[A-Za-z0-9_-]+$/;
const SLOT_PATTERN = /^[A-Za-z0-9._-]+$/;

function keyOf(namespace: string, slot: string): string {
  return `${KEY_PREFIX}${namespace}.${slot}`;
}

/** slot 非法一律抛错（写路径与读路径同规则，避免静默把非法 slot 当 not-found） */
function assertSlot(slot: string): void {
  if (typeof slot !== 'string' || !SLOT_PATTERN.test(slot)) {
    throw new RangeError(
      `slot 必须匹配 [A-Za-z0-9._-]+，收到 ${String(slot)}`,
    );
  }
}

/** 后端形状校验：缺任一方法即拒绝构造（防传入残缺对象后中途才炸） */
function assertBackend(backend: PersistenceBackend): void {
  if (
    backend === null ||
    typeof backend !== 'object' ||
    typeof backend.get !== 'function' ||
    typeof backend.set !== 'function' ||
    typeof backend.remove !== 'function' ||
    typeof backend.keys !== 'function'
  ) {
    throw new RangeError(
      'createPersistence: backend 必须实现 PersistenceBackend（get/set/remove/keys）',
    );
  }
}

/**
 * 深扫 JSON 不安全值：undefined / function / symbol（会被静默省略）与
 * 非有限数字 NaN/±Infinity（会被静默变形为 null）——都是写路径「假成功」的源。
 * W-108 扩展（§四表）：+ Date（静默变字符串丢类型，更隐蔽的假成功）、
 * + RegExp（静默变 {}）、+ BigInt（stringify 抛 TypeError）——三者在检测层
 * 拦住给明确 reason，不依赖 stringify 的报错文案。
 * Set/Map 不在拒绝列表：W-108 选方案 B，由 tagged-codec.ts 编码保留语义。
 * 返回首个不安全值的类型描述与路径（如 data.items[2].hp）；无则返回 null。
 * seen 集合防循环引用死递归——循环留给 JSON.stringify 抛错（detail 可解释）。
 */
interface UnsafeHit {
  /** 类型描述（进 detail，保证断言 8 的「reason 明确」） */
  kind: string;
  path: string;
}
/**
 * 【M3 迭代化】显式栈替代递归：深嵌套（5000+ 层）不再栈溢出。
 * 语义与递归版逐字一致：先序首个命中（子节点逆序入栈保 LIFO 先序）、
 * 路径格式不变（data.a / data[0]）、seen 非回溯（DAG 重复引用只扫一次——
 * 同一对象子树两次扫描结果必然相同，首查未命中则再查也不会命中）。
 * seen 防循环引用死循环——循环引用交由 JSON.stringify 抛错（save 已 catch）。
 */
function findUnsafeJsonPath(
  root: unknown,
  rootPath: string,
  seen: Set<object>,
): UnsafeHit | null {
  const stack: Array<{ value: unknown; path: string }> = [
    { value: root, path: rootPath },
  ];
  while (stack.length > 0) {
    const task = stack.pop()!;
    const value = task.value;
    const path = task.path;
    if (
      value === undefined ||
      typeof value === 'function' ||
      typeof value === 'symbol'
    ) {
      return { kind: 'undefined/function/symbol（stringify 会静默省略或变形为 null）', path };
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return { kind: 'NaN/Infinity（stringify 会静默变形为 null）', path };
    }
    // W-108 §四：Date/RegExp/BigInt 拒绝类（Set/Map 走 tagged 编码，不在此拦）
    if (value instanceof Date) {
      return { kind: 'Date（stringify 静默转字符串丢类型，读回不等于原值，属更隐蔽的假成功）', path };
    }
    if (value instanceof RegExp) {
      return { kind: 'RegExp（stringify 静默变空对象 {}）', path };
    }
    if (typeof value === 'bigint') {
      return { kind: 'BigInt（stringify 抛 TypeError，JSON 无法无损表示）', path };
    }
    if (typeof value !== 'object' || value === null) continue;
    if (seen.has(value)) continue; // 循环引用：交由 stringify 报错（save 已 catch）
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push({ value: value[i], path: `${path}[${i}]` });
      }
    } else {
      const entries = Object.entries(value as Record<string, unknown>);
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry === undefined) continue; // noUncheckedIndexedAccess 守卫
        stack.push({ value: entry[1], path: `${path}.${entry[0]}` });
      }
    }
  }
  return null;
}

export function createPersistence(options: PersistenceOptions): Persistence {
  if (
    typeof options.namespace !== 'string' ||
    !NAMESPACE_PATTERN.test(options.namespace)
  ) {
    throw new RangeError(
      `createPersistence: namespace 必须匹配 [A-Za-z0-9_-]+，收到 ${String(options.namespace)}`,
    );
  }
  if (!Number.isInteger(options.version) || options.version <= 0) {
    throw new RangeError(
      `createPersistence: version 必须是正整数，收到 ${String(options.version)}`,
    );
  }
  assertBackend(options.backend);

  const backend = options.backend;
  const version = options.version;
  const prefix = `${KEY_PREFIX}${options.namespace}.`;
  const errorText = (e: unknown): string =>
    e instanceof Error ? e.message : String(e);

  return {
    save(slot: string, snapshot: unknown): SaveResult {
      assertSlot(slot);
      // P0-1 防护①：顶层 undefined 显式拒绝（快速失败）——
      // JSON.stringify(undefined) 返回 undefined 非字符串，但仅此守卫防不住字段省略，故还有②③
      if (snapshot === undefined) {
        return {
          ok: false,
          reason: 'serialize-failed',
          detail: `slot=${slot} snapshot 顶层 undefined——JSON 无法表示，拒绝保存（假成功防护，工单 §六·五断言 9）`,
        };
      }
      // P0-1 防护②：深扫不安全值（断言 10）——
      // JSON.stringify({data:{a:undefined}}) 产出 '{"version":N,"data":{}}' 仍是字符串，
      // a 字段被静默省略 → 假成功写档。命中即拒绝，detail 带路径可定位
      const unsafeHit = findUnsafeJsonPath(snapshot, 'data', new Set<object>());
      if (unsafeHit !== null) {
        return {
          ok: false,
          reason: 'serialize-failed',
          detail: `slot=${slot} ${unsafeHit.path} 为 JSON 不安全值：${unsafeHit.kind}——已拒绝（W-103 §六·五断言 10 / W-108 §四）`,
        };
      }
      // W-108：Set/Map → tagged 编码（方案 B，设计判断理由见 tagged-codec.ts 头）。
      // 编码器单遍迭代（M3 迭代化）顺带补检测：Set/Map 内部的不安全值 findUnsafeJsonPath
      // 深入不到（它不遍历 Set/Map 成员），此处二次拦截双保险；
      // Map 非 string 键 / 循环引用也在此层给出明确 reason。
      const encoded = encodeSaveValue(snapshot, 'data', new Set<object>());
      if (!encoded.ok) {
        return {
          ok: false,
          reason: 'serialize-failed',
          detail: `slot=${slot} ${encoded.detail}——已拒绝（W-108 序列化正确性）`,
        };
      }
      let raw: string;
      try {
        raw = JSON.stringify({ version, data: encoded.encoded });
      } catch (e) {
        // 兕底：常规拒绝类已全部被上方检测层/编码层拦住；此处能到的
        // 主要是引擎原生递归的栈上限（M3：JSON.stringify 本身无法迭代化，
        // 深嵌套在此炸 RangeError——catch 保证它转为契约内失败而非抛异常），
        // 以及其他极端形态的意外 TypeError
        const depthHint =
          e instanceof RangeError
            ? '（疑似 state 嵌套深度超过引擎 JSON.stringify 栈上限——M3：实现层已迭代化，此失败为契约内返回而非抛异常）'
            : '';
        return {
          ok: false,
          reason: 'serialize-failed',
          detail: `slot=${slot} 序列化失败：${errorText(e)}${depthHint}`,
        };
      }
      // P0-1 防护③：序列化回读校验信封结构完整（兜底「其他被省略字段」——小美裁定两条都做）
      try {
        const reparsed = JSON.parse(raw) as unknown;
        if (
          typeof reparsed !== 'object' ||
          reparsed === null ||
          !('version' in reparsed) ||
          !('data' in reparsed)
        ) {
          return {
            ok: false,
            reason: 'serialize-failed',
            detail: `slot=${slot} 序列化回读校验失败：信封缺 version/data 键（字段被 JSON 省略），已拒绝`,
          };
        }
      } catch (e) {
        return {
          ok: false,
          reason: 'serialize-failed',
          detail: `slot=${slot} 序列化回读失败：${errorText(e)}`,
        };
      }
      try {
        backend.set(keyOf(options.namespace, slot), raw);
      } catch (e) {
        return {
          ok: false,
          reason: 'backend-write-failed',
          detail: `slot=${slot} 后端写入失败：${errorText(e)}`,
        };
      }
      return { ok: true, slot };
    },

    load(slot: string): LoadResult {
      assertSlot(slot);
      const key = keyOf(options.namespace, slot);
      const raw = backend.get(key);
      if (raw === null) {
        return {
          ok: false,
          reason: 'not-found',
          detail: `slot=${slot} 从未存过（key=${key}）——可开新档`,
        };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch (e) {
        return {
          ok: false,
          reason: 'corrupt',
          detail: `slot=${slot} JSON 解析失败：${errorText(e)}——数据存在但已损坏，必须提示用户，不得静默覆盖`,
        };
      }
      if (typeof parsed !== 'object' || parsed === null) {
        return {
          ok: false,
          reason: 'corrupt',
          detail: `slot=${slot} 信封非对象（typeof=${typeof parsed}）`,
        };
      }
      const envelope = parsed as { version?: unknown; data?: unknown };
      if (
        !('version' in envelope) ||
        typeof envelope.version !== 'number' ||
        !Number.isInteger(envelope.version)
      ) {
        return {
          ok: false,
          reason: 'corrupt',
          detail: `slot=${slot} 信封 version 字段缺失或非整数——信封损坏`,
        };
      }
      if (envelope.version !== version) {
        return {
          ok: false,
          reason: 'version-mismatch',
          detail: `slot=${slot} 存档版本 ${envelope.version}，当前版本 ${version}——迁移能力未实现，不猜测兼容`,
        };
      }
      if (!('data' in envelope)) {
        return {
          ok: false,
          reason: 'corrupt',
          detail: `slot=${slot} 信封缺 data 字段——信封损坏`,
        };
      }
      // W-108：tagged 编码还原（Set/Map → 实例，其余恒等）——只增不改：
      // 无 tagged 标记的普通数据经 decodeSaveValue 后深相等（旧存档兼容）
      return { ok: true, data: decodeSaveValue(envelope.data) };
    },

    list(): string[] {
      // 只列本命名空间：按前缀过滤 + 剥前缀 + 排序（确定性输出，便于测试与审计）
      return backend
        .keys()
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .sort();
    },

    remove(slot: string): void {
      assertSlot(slot);
      // 幂等：后端对不存在的 key 为 no-op（03 §4.4 未规定 remove 报错语义；
      // remove 后 load 必须 not-found——断言 8，由后端 no-op 保证）
      backend.remove(keyOf(options.namespace, slot));
    },
  };
}
