/**
 * W-111~113 · M3 深度嵌套 state 栈溢出——工单 §M3 验收四条 + 同类递归入口全覆盖。
 *
 * 复验背景（小美实测）：5000 层链 state → save 抛 RangeError 击穿 ok:false 契约。
 * 修复（M3 选方案 B 迭代化 + 原生调用兜底）：findUnsafeJsonPath / encodeSaveValue /
 * decodeSaveValue 三处自写递归全部改显式栈迭代；JSON.stringify 原生递归无法
 * 迭代化，由 save 既有 catch 转为契约内 serialize-failed。
 *
 * 【W-123 环境依赖修正（灵犀 Hy4-Flash）】原断言 1 把「此环境 stringify 5000 层会抛」
 * 写成 ok=false 不变量，跨环境必红；真契约是「save 不抛异常击穿调用栈」（环境无关）。
 * 断言 1 只守 not.toThrow；拒绝路径证据改挂确定性环构造（断言 9，detail 锚按源码实际
 * 行为锚「循环引用」——环走编码层命中，非 stringify 兜底）。施工方零实测，实测归审计方。
 *
 * 本文件只承载断言文本与构造说明；除本单按大王 21:44 令获准的自检跑批外，
 * 审计方独立复跑。造红构造与预期现象见《M3-自检报告-Loomy-20261211.md》。
 *
 * 【入口覆盖清单（工单「同类递归入口各补一条」）】
 *   save 公共面（深扫+encode+stringify 全链）……断言 1
 *   load 公共面（parse+decode 全链）………………断言 2
 *   深度 100 正常成功（验收 2，防一刀切）………断言 3
 *   codec 功能锚（100 层 Set/Map 混合往返）……断言 4
 *   findUnsafeJsonPath 深扫入口（深嵌套下命中拒绝类）…断言 5
 *   encodeSaveValue 单元级（5000 层 Set 树不炸）………断言 6
 *   decodeSaveValue 单元级（5000 层 tagged 树不炸）……断言 7
 *   DAG 共享引用不误判环…………………………………断言 8
 *   环构造拒绝路径（环境无关 detail 锚）…………………断言 9
 */

import { describe, expect, it } from 'vitest';
import { createPersistence, MemoryBackend } from '../../src/persistence';
import {
  TAG_KEY,
  decodeSaveValue,
  encodeSaveValue,
} from '../../src/persistence/tagged-codec';

/** 链式深嵌套构造：depth 层 {child: …} 包住内核 {leaf: 1}（循环构造，无递归） */
function makeDeep(depth: number): { child?: unknown; leaf?: number } {
  let deep: { child?: unknown; leaf?: number } = { leaf: 1 };
  for (let i = 0; i < depth; i++) deep = { child: deep };
  return deep;
}

/** 迭代下钻链：沿 child 走 depth 层，返回抵达节点（不用递归——测试自身不能重演被测问题） */
function walkChain(data: unknown, depth: number): unknown {
  let cur = data;
  for (let i = 0; i < depth; i++) {
    if (cur === null || typeof cur !== 'object') return cur;
    cur = (cur as { child?: unknown }).child;
  }
  return cur;
}

/** 迭代下钻 Set 嵌套：沿唯一元素走 depth 层（decode 后 Set 迭代首元素） */
function walkSet(set: Set<unknown>, depth: number): unknown {
  let cur: unknown = set;
  for (let i = 0; i < depth; i++) {
    if (!(cur instanceof Set)) return cur;
    cur = cur.values().next().value;
  }
  return cur;
}

describe('W-113 · M3 深度嵌套栈溢出修复', () => {
  it('断言 1 · 深度 5000 save：不抛异常击穿调用栈（M3 真契约，环境无关；工单验收 1）', () => {
    const persistence = createPersistence({
      namespace: 'depth',
      version: 1,
      backend: new MemoryBackend(),
    });
    const deep = makeDeep(5000);

    // M3 真契约是「save 不抛异常击穿调用栈」——环境无关。
    // JSON.stringify 5000 层是否抛 RangeError 是 V8 实现细节，不是语言规范：
    // 抛 → save 走 catch 返回契约内 serialize-failed；不抛 → save 真成功返回 ok:true。
    // 两者都不该写死（W-123 §二·1）；拒绝路径证据改由断言 9 的环构造承载。
    expect(() => {
      persistence.save('deep5000', deep);
    }).not.toThrow();
  });

  it('断言 2 · 深度 5000 load（合法 raw 注入）：不抛异常，迭代解码真还原到链尾（load 入口）', () => {
    // Node 24 实测：JSON.parse 5000 层不抛——因此 load 全链（parse + decode 迭代版）
    // 可以真成功，不是靠 corrupt 兜底；这条比「返回 ok:false」更强
    const backend = new MemoryBackend();
    // raw 按 03 §4.4 信封契约包装（version 先验，data 才是链体）——裸链注入会被
    // load 正确判为 version-mismatch（契约工作正常的另一证据，不在这里测）
    const chain = '{"child":'.repeat(5000) + '1' + '}'.repeat(5000);
    const raw = `{"version":1,"data":${chain}}`;
    backend.set('mw.persistence.depth.deep5000raw', raw);
    const persistence = createPersistence({
      namespace: 'depth',
      version: 1,
      backend,
    });

    let result: ReturnType<typeof persistence.load>;
    expect(() => {
      result = persistence.load('deep5000raw');
    }).not.toThrow();

    expect(result!.ok).toBe(true);
    if (result!.ok) {
      // 链体是 5000 层 {child:…} 包着标量叶子 1（拼串构造），走满 5000 层直达叶子
      const tail = walkChain(result!.data, 5000);
      expect(tail).toBe(1);
    }
  });

  it('断言 3 · 深度 100 往返正常成功（工单验收 2：不得一刀切拒绝正常深度）', () => {
    const persistence = createPersistence({
      namespace: 'depth',
      version: 1,
      backend: new MemoryBackend(),
    });
    const deep = makeDeep(100);

    const saved = persistence.save('deep100', deep);
    expect(saved.ok).toBe(true);

    const loaded = persistence.load('deep100');
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      // 深相等逐层核对（ vitest toEqual 对 100 层嵌套可行；链尾内核必为 {leaf:1} ）
      expect(walkChain(loaded.data, 100)).toEqual({ leaf: 1 });
    }
  });

  it('断言 4 · 深度 100 + 尾部 Set/Map 混合往返（codec 功能锚：迭代化不破坏 W-108 语义）', () => {
    const persistence = createPersistence({
      namespace: 'depth',
      version: 1,
      backend: new MemoryBackend(),
    });
    const deep = makeDeep(100);
    const withCollections = {
      child: deep,
      tags: new Set(['a', 'b', new Set([1, 2])]),
      meta: new Map<string, unknown>([
        ['nested', new Map([['inner', 42]])],
        ['list', [1, new Set(['x'])]],
      ]),
    };

    const saved = persistence.save('deep100mix', withCollections);
    expect(saved.ok).toBe(true);

    const loaded = persistence.load('deep100mix');
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      const data = loaded.data as {
        child: unknown;
        tags: Set<unknown>;
        meta: Map<string, unknown>;
      };
      expect(walkChain(data.child, 100)).toEqual({ leaf: 1 });
      // Set 保序还原（插入序 = 迭代序）
      const tags = [...data.tags];
      expect(tags[0]).toBe('a');
      expect(tags[1]).toBe('b');
      expect(tags[2]).toEqual(new Set([1, 2]));
      // Map 保序还原 + 嵌套容器
      expect(data.meta.get('nested')).toEqual(new Map([['inner', 42]]));
      expect(data.meta.get('list')).toEqual([1, new Set(['x'])]);
    }
  });

  it('断言 5 · 深度 5000 尾挂 undefined：深扫迭代版在深嵌套下仍命中拒绝类（findUnsafeJsonPath 入口）', () => {
    const persistence = createPersistence({
      namespace: 'depth',
      version: 1,
      backend: new MemoryBackend(),
    });
    // 链尾内核换 undefined：深扫应命中它并给带路径的明确 detail——
    // 若深扫未迭代化，这里会在命中前先栈溢出（RangeError 击穿）
    let deep: { child?: unknown; leaf?: unknown } = { leaf: undefined };
    for (let i = 0; i < 5000; i++) deep = { child: deep };

    let result: ReturnType<typeof persistence.save>;
    expect(() => {
      result = persistence.save('deep5000undef', deep);
    }).not.toThrow();

    expect(result!.ok).toBe(false);
    if (!result!.ok) {
      expect(result!.reason).toBe('serialize-failed');
      // 命中的是检测层（undefined 拒绝类 + 路径），不是 stringify 栈溢出兜底
      expect(result!.detail).toContain('undefined');
      expect(result!.detail).toContain('data.child');
    }
  });

  it('断言 6 · encodeSaveValue 单元级：5000 层 Set 嵌套树不炸，编码树结构正确（encode 入口）', () => {
    // 5000 层 Set 嵌套：若 encode 未迭代化，这里必抛 RangeError——
    // 直接单元级调用，把「encode 自身无栈溢出」与公共面兜底行为分开证明
    let nested: unknown = 1;
    for (let i = 0; i < 5000; i++) nested = new Set([nested]);

    let result: ReturnType<typeof encodeSaveValue>;
    expect(() => {
      result = encodeSaveValue(nested, 'data', new Set<object>());
    }).not.toThrow();

    expect(result!.ok).toBe(true);
    if (result!.ok) {
      // 迭代下钻编码树：每层 {__mwtype:'Set', values:[下层]}，共 5000 层，叶子 1
      let cur = result!.encoded as { [TAG_KEY]: string; values: unknown[] };
      for (let i = 0; i < 5000; i++) {
        expect(cur[TAG_KEY]).toBe('Set');
        expect(cur.values.length).toBe(1);
        cur = cur.values[0] as typeof cur;
      }
      expect(cur).toBe(1);
    }
  });

  it('断言 7 · decodeSaveValue 单元级：5000 层 tagged 树不炸，还原 Set 嵌套正确（decode 入口）', () => {
    // 编码树手工构造（与断言 6 产出同构）：证明 decode 迭代版自身无栈溢出
    let encoded: unknown = 1;
    for (let i = 0; i < 5000; i++) encoded = { [TAG_KEY]: 'Set', values: [encoded] };

    let decoded: unknown;
    expect(() => {
      decoded = decodeSaveValue(encoded);
    }).not.toThrow();

    expect(decoded instanceof Set).toBe(true);
    // 沿 Set 唯一元素下钻 5000 层到叶子 1（插入序保持：每层恰一元素）
    const tail = walkSet(decoded as Set<unknown>, 5000);
    expect(tail).toBe(1);
  });

  it('断言 8 · DAG 共享引用：save({a:shared,b:shared}) 不误判循环，ok:true 往返（W-113 审计发现项）', () => {
    // 小浣熊审计抓出的首版 bug：合法 DAG（跨路径重复≠环）被误判循环引用。
    // 修复后：shared 在两处各自编码为独立副本（JSON 语义必然展开，
    // 03 §4.4 不承诺引用保真），load 还原为值相等的独立容器。
    const persistence = createPersistence({
      namespace: 'dag',
      version: 1,
      backend: new MemoryBackend(),
    });
    const shared = new Set(['x', 'y']);
    const dag = { a: shared, b: shared, inner: { ref: shared } };

    let saved: ReturnType<typeof persistence.save>;
    expect(() => {
      saved = persistence.save('dag1', dag);
    }).not.toThrow();
    expect(saved!.ok).toBe(true); // 首版此处返回 serialize-failed「循环引用」

    const loaded = persistence.load('dag1');
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      const data = loaded.data as {
        a: Set<string>;
        b: Set<string>;
        inner: { ref: Set<string> };
      };
      expect(data.a).toEqual(new Set(['x', 'y']));
      expect(data.b).toEqual(new Set(['x', 'y']));
      expect(data.inner.ref).toEqual(new Set(['x', 'y']));
    }
  });

  it('断言 9 · 环构造拒绝路径：ok=false / reason=serialize-failed / detail 含循环引用（环境无关；工单 §二·2·3）', () => {
    const persistence = createPersistence({
      namespace: 'cyclic',
      version: 1,
      backend: new MemoryBackend(),
    });
    // 环是确定性构造，跨环境行为一致：深扫 findUnsafeJsonPath 对环 seen.has→continue
    // 放行（persistence/index.ts:139），编码层 encodeSaveValue 命中环返回失败
    // （tagged-codec.ts:202，detail 含「循环引用」），save 归一为 serialize-failed。
    // 整条路径不碰 stringify 栈上限——是「拒绝路径」的环境无关证据（W-123 §二·3）。
    const cyclic: any = { leaf: 1 };
    cyclic.self = cyclic;
    const r = persistence.save('cyclic', cyclic);

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('serialize-failed');
      // detail 锚按源码实际行为：环走编码层，文案为「…存在循环引用——无法 JSON 序列化，拒绝保存」。
      // 工单 §二·2 假设的「序列化失败」只在 JSON.stringify catch 兜底路径出现（深嵌套
      // RangeError），环不走那条——按救场令「按源码实际行为写才是对的断言」锚「循环引用」。
      expect(r.detail).toContain('循环引用');
    }

    // 失败不得留下半成品（从断言 1 移来，挂在确定性失败上，环境无关）：该 slot 仍 not-found
    const reloaded = persistence.load('cyclic');
    expect(reloaded.ok).toBe(false);
    if (!reloaded.ok) expect(reloaded.reason).toBe('not-found');
  });
});
