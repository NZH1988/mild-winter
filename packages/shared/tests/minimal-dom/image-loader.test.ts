/**
 * W-177 · minimal-dom 加载工厂单测（成功 / 失败带 url / headless 诚实失败）。
 * W-228（N-3）· 构造注入改 `opts.factory` 参数注入，包级全局 setter 已移除：
 *   - 旧用例「注入替换：可整体替换且可还原（afterEach reset 后再次注入仍生效）」**已删**
 *     （那两个包级全局导出已不存在，无「还原」可言），拆成下面两条参数注入用例；
 *   - 旧 afterEach 的「还原工厂」调用已删，改为清理本文件临时挂到
 *     `globalThis.Image` 的浏览器环境模拟（仅本文件自造，不改产品代码）。
 *
 * 只测工厂行为；类型契约是零运行时（由 tsc 全量把关）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { loadImageElement } from '../../src/minimal-dom/image-loader.js';
import type { MinimalLoadedImage } from '../../src/minimal-dom/types.js';

function fakeImage(): MinimalLoadedImage & { fireLoad(): void; fireError(): void } {
  // 注意：不 spread —— loadImageElement 会直接在返回对象上设 onload/onerror，
  // 必须用同一引用加触发方法，否则闭包里永远是旧值（三条超时的教训）。
  const img = {
    width: 8,
    height: 4,
    onload: null,
    onerror: null,
    src: '',
  } as MinimalLoadedImage & { fireLoad(): void; fireError(): void };
  img.fireLoad = () => img.onload?.();
  img.fireError = () => img.onerror?.(new Error('net'));
  return img;
}

afterEach(() => {
  // W-228：无全局 setter 可 reset；这里只清掉「默认路径」用例临时挂的浏览器 Image。
  delete (globalThis as unknown as { Image?: unknown }).Image;
});

describe('W-177 · minimal-dom loadImageElement', () => {
  it('成功：opts.factory 注入的构造器被使用，src 与 crossOrigin 按参数设置', async () => {
    const img = fakeImage();
    const p = loadImageElement('assets/x.png', { crossOrigin: 'anonymous', factory: () => img });
    expect(img.src).toBe('assets/x.png');
    expect(img.crossOrigin).toBe('anonymous');
    img.fireLoad();
    await expect(p).resolves.toBe(img);
  });

  it('失败：reject 带 url 上下文（显式失败语义）', async () => {
    const img = fakeImage();
    const p = loadImageElement('assets/broken.png', { factory: () => img });
    img.fireError();
    await expect(p).rejects.toThrow('assets/broken.png');
  });

  it('headless 诚实失败：真实调用 loadImageElement（不传 factory），默认工厂在无 Image 环境同步抛 ReferenceError（能证伪）', () => {
    // 本测试进程是 node 环境（vitest environment: node），globalThis.Image 不存在；
    // **真实调用** loadImageElement：factory() 在 Promise 构造前同步执行，
    // 默认实现 `new Image()` 同步抛 ReferenceError（W-115/W-118 诚实失败口径）。
    // 证伪口径（W-177 O-1 返修）：若实现塞了假工厂/假图片，本用例得到的是 pending promise
    // 而非同步抛错——toThrow 断言失败。不塞假实现、不 mock、不改产品代码。
    expect(() => loadImageElement('assets/headless-probe.png')).toThrow(ReferenceError);
  });

  it('默认路径仍可用：浏览器环境（globalThis.Image 存在）下不传 factory 也能加载并 resolve', async () => {
    // 只在本用例内临时模拟浏览器全局 Image（用完即删），验证「缺省走默认工厂」这条路径仍活着；
    // 产品代码本身不塞假实现（上一条 headless 用例即为证伪对照）。
    const g = globalThis as unknown as { Image?: unknown };
    let created: (MinimalLoadedImage & { fireLoad(): void }) | null = null;
    g.Image = class {
      width = 1;
      height = 1;
      onload: (() => void) | null = null;
      onerror: ((event?: unknown) => void) | null = null;
      src = '';
      crossOrigin?: string;
      constructor() {
        created = this as unknown as MinimalLoadedImage & { fireLoad(): void };
        created.fireLoad = () => created?.onload?.();
      }
    };

    const p = loadImageElement('assets/default.png');
    const img = created as unknown as MinimalLoadedImage & { fireLoad(): void };
    expect(img.src).toBe('assets/default.png');
    img.fireLoad();
    await expect(p).resolves.toBe(img);
  });

  it('反例断言：不同 opts.factory 的交错调用互不串（各自 resolve 自己的元素）', async () => {
    // 若实现仍保存「当前实现」再复用（包级全局 setter 时代的形态），
    // 第二次调用会用后一个 factory，第一个 promise 会 resolve 错元素或永不 settle——
    // 本用例即那种实现的证伪点：pa 必须 resolve a、pb 必须 resolve b，src 互不串。
    const a = fakeImage();
    const b = fakeImage();
    const pa = loadImageElement('a.png', { factory: () => a });
    const pb = loadImageElement('b.png', { factory: () => b });

    expect(a.src).toBe('a.png');
    expect(b.src).toBe('b.png');

    b.fireLoad();
    a.fireLoad();

    await expect(pa).resolves.toBe(a);
    await expect(pb).resolves.toBe(b);
  });
});
