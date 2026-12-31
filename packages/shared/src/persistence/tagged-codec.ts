/**
 * tagged-codec —— Set/Map 的存档编码与还原（W-108，方案 B：tagged 编码）。
 *
 * 【为什么选 B（设计判断 1，理由按工单 §二写明）】
 * 引擎 state 里的 Set 是真实业务语义（2d-battle-engine types.ts:237-238
 * eventsFired / hitTargets——有序去重集合），迁移是既定路线：选 A（拒绝）
 * 等于要求每个消费方存档前手工 Set→Array、读档后 Array→Set，转换代码会在
 * 每个游戏重复——正是共享层要吸收的重复（03 §1.2 进栈四问）；而 §三·五
 * 「只增不改」补丁消除了 B 的兼容性缺点（tagged 只对 Set/Map 生效，普通
 * 数据保持原生 JSON 形状，W-106 已存数据不受影响）。B 的 fail-fast 能力
 * 不输 A：编码器遇到不可编码形态照样 serialize-failed（见下）。
 *
 * 【Map 键只接受 string（设计判断 2，对象键/数字键一律拒绝）】
 * JSON 键域只有字符串：数字键 1 与 '1' 在 Map 中是不同键，JSON 化后类型
 * 信息必然丢失——读回 get(1) 拿不到值，是静默变形（比失败更危险）。
 * tagged 化键可保留类型，但要递归处理「键本身又是 Set/Map」的套娃，复杂度
 * 不值且无消费方。拒绝给明确 reason 指导消费方转字符串键——失败可解释。
 *
 * 【编码格式与防冲突】
 *   Set  → { __mwtype: 'Set', values: [...] }
 *   Map  → { __mwtype: 'Map', entries: [[key, value], ...] }
 * 防用户数据冲突三道防线（工单 §七：新仓标签要防与用户数据冲突）：
 *   1. 键名带仓库命名空间前缀 __mwtype（mw = Mild Winter）；
 *   2. decode 只认结构完整形态：Object.keys 恰好两键 + 标签在白名单
 *      （'Set'/'Map'）+ 负载字段形状正确（values/entries 为数组）；
 *   3. 白名单外或形状不符一律按普通对象原样返回，不猜。
 * 已知限制（文档化）：用户恰造出「含 __mwtype:'Set' + values 数组 + 恰好
 * 两键」形态的普通对象会在 load 时被还原为 Set——误判条件已被收得极窄，
 * 真实冲突出现时再引入显式 escape 或版本化（挂起，不预建）。
 *
 * 【M3 迭代化（W-111~113）】encode/decode 原为递归实现——5000 层深嵌套
 * state 在小美复验时实测抛 `RangeError: Maximum call stack size exceeded`，
 * 击穿 save/load「返回 ok:false 而非抛异常」的契约（03 §4.4）。本版本把
 * 两个遍历全部改为显式栈迭代，自身栈消耗 O(1)：
 *   - encode：显式任务栈 + sink 写回 + **pending 计数器模拟递归的回溯
 *     seen**；容器义务回溯用 **finalize 完成任务**（容器分支先压 finalize
 *     到栈底、再压子项——LIFO 下子项全退栈后 finalize 才弹，弹出时
 *     settle 容器对父的义务，语义等价递归 finally；W-113 首版漏了它，
 *     DAG 第二次引用被误判循环，小浣熊审计抓出后补）；
 *   - decode：输入是 JSON.parse 产物，JSON 语法无法表示环（必然无环树），
 *     无需 seen；Set/Map 用 setAdd/mapSet sink 逐项填充，**插入序与
 *     递归版一致**（逆序入栈保 LIFO 先序）。
 * 深嵌套下「返回失败而非抛异常」的最后防线是 save 里对原生
 * JSON.stringify 的 catch（引擎原生递归无法迭代化，见 index.ts）。
 *
 * 【循环引用】encode 以回溯式 seen 防死循环：命中即 serialize-failed
 * （明确 reason），比「交由 stringify 抛 TypeError 再捕获」更可解释。
 */

/** 编码标签键：带仓库命名空间前缀，用户数据撞上属于极小概率（已知限制见文件头） */
export const TAG_KEY = '__mwtype';

type EncodeOk = { ok: true; encoded: unknown };
type EncodeFail = { ok: false; detail: string };
export type EncodeResult = EncodeOk | EncodeFail;

/**
 * 写回槽位：编码/解码树里「子值完成后塞进父容器」的统一抽象。
 * 四种形态覆盖：数组下标 / 对象属性 / Set.add / Map.set。
 */
type Sink =
  | { kind: 'arraySlot'; parent: unknown[]; index: number }
  | { kind: 'propSlot'; parent: Record<string, unknown>; key: string }
  | { kind: 'setAdd'; set: Set<unknown> }
  | { kind: 'mapSet'; map: Map<string, unknown>; key: string };

function writeSink(sink: Sink, value: unknown): void {
  switch (sink.kind) {
    case 'arraySlot':
      sink.parent[sink.index] = value;
      return;
    case 'propSlot':
      sink.parent[sink.key] = value;
      return;
    case 'setAdd':
      sink.set.add(value);
      return;
    case 'mapSet':
      sink.map.set(sink.key, value);
      return;
  }
}

/** 容器任务完成后携带的回溯凭据：子项全部完成时 seen.delete（模拟递归 finally） */
interface DoneRef {
  owner: object;
  pending: { n: number };
}

function settle(done: DoneRef | undefined, seen: Set<object>): void {
  if (done === undefined) return;
  done.pending.n -= 1;
  if (done.pending.n === 0) seen.delete(done.owner);
}

/**
 * 深度编码（M3 迭代版）：JSON 安全值原样；Set/Map → tagged；拒绝类 → ok:false。
 * detail 文案与路径格式与 W-108 递归版逐字一致（既有断言 detail.toContain 依赖）。
 */
export function encodeSaveValue(
  root: unknown,
  rootPath: string,
  seen: Set<object>,
): EncodeResult {
  type ValueTask = {
    kind: 'value';
    src: unknown;
    path: string;
    sink: Sink;
    done: DoneRef | undefined;
  };
  /** symbol 键检查任务：在本容器全部属性任务之后弹出（对齐递归版检查顺序） */
  type SymbolTask = {
    kind: 'symbolCheck';
    owner: object;
    path: string;
    done: DoneRef;
  };
  /**
   * 容器完成任务（W-113 修复，小浣熊修法）：容器分支先压它到栈底、再压子项，
   * LIFO 下子项全退栈后它才弹——弹出时 settle 容器对父的义务（task.done），
   * 语义等价递归版的 finally{seen.delete}。首版漏了它导致 DAG 第二次引用
   * 被误判循环（父 pending 永不归零、seen 永不回溯）。
   */
  type FinalizeTask = { kind: 'finalize'; done: DoneRef | undefined };
  type Task = ValueTask | SymbolTask | FinalizeTask;

  const holder: { v: unknown } = { v: null };
  const stack: Task[] = [
    {
      kind: 'value',
      src: root,
      path: rootPath,
      sink: { kind: 'propSlot', parent: holder, key: 'v' },
      done: undefined,
    },
  ];

  while (stack.length > 0) {
    const task = stack.pop()!;

    if (task.kind === 'finalize') {
      // 容器全部子项已退栈：settle 容器对父的义务（等价递归版 finally）
      settle(task.done, seen);
      continue;
    }

    if (task.kind === 'symbolCheck') {
      // 递归版在属性循环之后检查 symbol 键——属性任务全部弹出且无拒绝后才轮到它
      if (Object.getOwnPropertySymbols(task.owner).length > 0) {
        return fail(
          `${task.path} 含 symbol 键属性——JSON.stringify 会静默丢弃该属性（假成功），已拒绝`,
        );
      }
      settle(task.done, seen);
      continue;
    }

    const value = task.src;
    const path = task.path;

    // ── 拒绝类（§四表：无论编码与否都必须拦；文案与递归版逐字一致）──
    if (
      value === undefined ||
      typeof value === 'function' ||
      typeof value === 'symbol'
    ) {
      return fail(
        `${path} 为 undefined/function/symbol——JSON 会静默省略或变形为 null（假成功）`,
      );
    }
    if (typeof value === 'bigint') {
      return fail(
        `${path} 为 BigInt——JSON.stringify 会抛 TypeError，且 JSON 无法无损表示 BigInt（请显式转字符串或数字后存储）`,
      );
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return fail(
        `${path} 为 NaN/Infinity——JSON.stringify 会静默变形为 null（假成功）`,
      );
    }
    if (value instanceof Date) {
      return fail(
        `${path} 为 Date——JSON.stringify 会静默转为字符串（类型丢失，读回不等于原值，属更隐蔽的假成功）；如需存储请显式存 ISO 字符串`,
      );
    }
    if (value instanceof RegExp) {
      return fail(
        `${path} 为 RegExp——JSON.stringify 会静默变为空对象 {}（假成功）；请显式存 source/flags 字符串`,
      );
    }

    // ── 原始值直通 ──
    if (value === null || typeof value !== 'object') {
      writeSink(task.sink, value);
      settle(task.done, seen);
      continue;
    }

    // ── 循环引用（回溯式 seen：命中即 fail，残留随失败被调用方丢弃）──
    if (seen.has(value)) {
      return fail(`${path} 存在循环引用——无法 JSON 序列化，拒绝保存`);
    }
    seen.add(value);

    // ── Set → tagged（§三形态 1/3/4/5/7）──
    if (value instanceof Set) {
      const values: unknown[] = [];
      writeSink(task.sink, { [TAG_KEY]: 'Set', values });
      const pending = { n: value.size };
      if (pending.n === 0) {
        seen.delete(value); // 空 Set：无子项，立即回溯（对齐递归版 finally 时机）
        settle(task.done, seen); // 空容器对父的义务同时完成
        continue;
      }
      // finalize 先压（栈底）：子项全退栈后它才弹，settle 容器对父的义务
      stack.push({ kind: 'finalize', done: task.done });
      const items = [...value]; // Set 迭代序展开，逆序压栈保先序
      for (let i = items.length - 1; i >= 0; i--) {
        stack.push({
          kind: 'value',
          src: items[i]!,
          path: `${path}（Set 元素 [${i}]）`,
          sink: { kind: 'arraySlot', parent: values, index: i },
          done: { owner: value, pending },
        });
      }
      continue;
    }

    // ── Map → tagged（§三形态 2/6：非 string 键拒绝，见文件头设计判断 2）──
    if (value instanceof Map) {
      // 键预检全部通过才建壳（递归版遇首个非 string 键即整体失败——语义等价：
      // 失败与否是静态形状判定，与遍历顺序无关；detail 取首个非 string 键，一致）
      for (const [key] of value.entries()) {
        if (typeof key !== 'string') {
          return fail(
            `${path} 的 Map 键 ${String(key)} 非 string（${typeof key}）——JSON 键域只有字符串，非 string 键的类型信息序列化后必然丢失（读回 get(原键) 失效，静默变形），已拒绝；请改用字符串键`,
          );
        }
      }
      const entries: [string, unknown][] = [];
      writeSink(task.sink, { [TAG_KEY]: 'Map', entries });
      const pending = { n: value.size };
      if (pending.n === 0) {
        seen.delete(value);
        settle(task.done, seen); // 空容器对父的义务同时完成
        continue;
      }
      // finalize 先压（栈底）：子项全退栈后它才弹，settle 容器对父的义务
      stack.push({ kind: 'finalize', done: task.done });
      const pairs = [...value.entries()];
      for (let i = pairs.length - 1; i >= 0; i--) {
        const pair = pairs[i]!;
        const entrySlot: [string, unknown] = [pair[0]!, null];
        entries[i] = entrySlot;
        stack.push({
          kind: 'value',
          src: pair[1],
          path: `${path}（Map 值 key=${pair[0]}）`,
          sink: { kind: 'arraySlot', parent: entrySlot, index: 1 },
          done: { owner: value, pending },
        });
      }
      continue;
    }

    // ── 数组 → 逐元素编码（形状不变，§三形态 4）──
    if (Array.isArray(value)) {
      const out: unknown[] = new Array(value.length);
      writeSink(task.sink, out);
      const pending = { n: value.length };
      if (pending.n === 0) {
        seen.delete(value);
        settle(task.done, seen); // 空容器对父的义务同时完成
        continue;
      }
      // finalize 先压（栈底）：子项全退栈后它才弹，settle 容器对父的义务
      stack.push({ kind: 'finalize', done: task.done });
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push({
          kind: 'value',
          src: value[i],
          path: `${path}[${i}]`,
          sink: { kind: 'arraySlot', parent: out, index: i },
          done: { owner: value, pending },
        });
      }
      continue;
    }

    // ── 普通对象 → 逐属性编码（形状不变，§三·五：不加任何 __mwtype 包装）──
    const out: Record<string, unknown> = {};
    writeSink(task.sink, out);
    const pairs = Object.entries(value as Record<string, unknown>);
    // pending = 属性数 + symbol 检查（1）——全部完成才回溯自身 seen
    const pending = { n: pairs.length + 1 };
    // 压栈序（逆推弹出序）：finalize 栈底 → symbolCheck → 属性逆序；
    // 弹出序：属性（先序）→ symbolCheck → finalize，与递归版顺序逐层对齐
    stack.push({ kind: 'finalize', done: task.done });
    stack.push({
      kind: 'symbolCheck',
      owner: value,
      path,
      done: { owner: value, pending },
    });
    // symbol 键的属性 Object.entries 不可见，但 JSON.stringify 同样会静默丢弃
    // ——与 undefined 字段同级（假成功），顺手拦截（W-103 检测盲区自然延伸）。
    // symbolCheck 最先压入→在全部属性任务之后弹出（LIFO），对齐递归版顺序
    for (let i = pairs.length - 1; i >= 0; i--) {
      const pair = pairs[i]!;
      stack.push({
        kind: 'value',
        src: pair[1],
        path: `${path}.${k(pair[0]!)}`,
        sink: { kind: 'propSlot', parent: out, key: pair[0]! },
        done: { owner: value, pending },
      });
    }
  }

  return { ok: true, encoded: holder.v };
}

/**
 * 深度解码（M3 迭代版）：tagged → Set/Map；其余原样重建（白名单外/形状不符
 * 按普通对象，不猜）。输入是 JSON.parse 产物——JSON 语法无法表示环（必然
 * 无环树），无需 seen；显式栈重建，深嵌套不再栈溢出。Set/Map 插入序与
 * 递归版一致（逆序入栈保 LIFO 先序）。
 */
export function decodeSaveValue(root: unknown): unknown {
  const holder: { v: unknown } = { v: null };
  const stack: Array<{ src: unknown; sink: Sink }> = [
    { src: root, sink: { kind: 'propSlot', parent: holder, key: 'v' } },
  ];

  while (stack.length > 0) {
    const task = stack.pop()!;
    const value = task.src;

    if (value === null || typeof value !== 'object') {
      writeSink(task.sink, value);
      continue;
    }

    if (Array.isArray(value)) {
      const out: unknown[] = [];
      writeSink(task.sink, out);
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push({ src: value[i], sink: { kind: 'arraySlot', parent: out, index: i } });
      }
      continue;
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    // 窄条件防误判：恰好两键 + 标签白名单 + 形状正确（详见文件头「防冲突」）
    const tag =
      keys.length === 2 && keys.includes(TAG_KEY) ? record[TAG_KEY] : undefined;
    if (tag === 'Set' && keys.includes('values')) {
      const values = record.values;
      if (Array.isArray(values)) {
        const out = new Set<unknown>();
        writeSink(task.sink, out);
        for (let i = values.length - 1; i >= 0; i--) {
          stack.push({ src: values[i], sink: { kind: 'setAdd', set: out } });
        }
        continue;
      }
      writeSink(task.sink, value); // 形状不符 → 普通对象（用户数据不被破坏）
      continue;
    }
    if (tag === 'Map' && keys.includes('entries')) {
      const entries = record.entries;
      if (Array.isArray(entries) && entries.every((entry) => isEncodedEntry(entry))) {
        const out = new Map<string, unknown>();
        writeSink(task.sink, out);
        for (let i = entries.length - 1; i >= 0; i--) {
          const entry = entries[i] as [string, unknown];
          stack.push({
            src: entry[1],
            sink: { kind: 'mapSet', map: out, key: entry[0]! },
          });
        }
        continue;
      }
      writeSink(task.sink, value); // 形状不符 → 普通对象（不猜）
      continue;
    }

    // 普通对象：逐属性重建（键序保持）
    const out: Record<string, unknown> = {};
    writeSink(task.sink, out);
    const pairs = Object.entries(record);
    for (let i = pairs.length - 1; i >= 0; i--) {
      const pair = pairs[i]!;
      stack.push({
        src: pair[1],
        sink: { kind: 'propSlot', parent: out, key: pair[0]! },
      });
    }
  }

  return holder.v;
}

/** tagged 形态校验：entries 的每项必须是 [string, unknown] 二元数组 */
function isEncodedEntry(entry: unknown): entry is [string, unknown] {
  if (!Array.isArray(entry) || entry.length !== 2) return false;
  return typeof entry[0] === 'string';
}

/** 路径中对象键的可读化（点号访问形态） */
function k(key: string): string {
  return /^[A-Za-z0-9_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function fail(detail: string): EncodeFail {
  return { ok: false, detail };
}
