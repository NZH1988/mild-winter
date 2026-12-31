/**
 * W-278 · K-17 模块/懒加载顺序确定性测试用 fixture（纯测试层，不进生产 barrel）。
 *
 * 盘点结论（先盘点后写死）：
 *   - packages/shared/src 生产层存在 1 处模块级可变缓存 `create-audio.ts:34` 顶层
 *     `warned WeakMap`（按 `AudioSystem` 对象弱引用键、只影响失败播放 warning 去重、
 *     不参与 canonicalize/checksum/快照/回放产物），本轮 **scope-out**；`errors` 三只
 *     Set 为只读常量集合，`audio`／`pointer-input` 其余 Set/Map 确为实例私有，
 *     `canonicalize` 为纯函数。
 *   - 故本 fixture 用「模块级 Map 注册表」演示「缺 key 缓存」的顺序依赖 bug，
 *     仅用于证明本测试臂有牙，不为此造生产缓存、不修改生产源码。
 */
import { checksumOf, stableStringify } from '@mildwinter/shared/canonicalize';
import { SHARED_ERROR_CODES, canonicalEngineErrorCode } from '@mildwinter/shared/errors';

/** 白名单：本单写死的被测量对象（纯函数 + 只读常量集合）。 */
export const WHITELIST = Object.freeze({
  canonicalize: ['stableStringify', 'checksumOf'],
  errors: ['SHARED_ERROR_CODES', 'canonicalEngineErrorCode'],
});

/** 固定 seed 与固定目标输入（键乱序、嵌套数组、数值、unicode、null）。 */
export const FIXED_SEED = 20261227;
export const FIXED_INPUT = Object.freeze({
  seed: FIXED_SEED,
  z: [3, { b: 2, a: 1 }, null],
  a: '暖冬·确定性',
  m: { y: 0.5, x: [true, false, '✓'] },
});

/** 无关预热项（模拟「同进程先前加载/注册历史」）。 */
export const WARMUP_ITEMS = Object.freeze([
  { id: 'alpha', tag: '预热-A', noise: [1, 2, 3] },
  { id: 'beta', tag: '预热-B', noise: [4, 5, 6] },
]);

/** 测试 fixture 自己的模块级注册表（不是生产缓存）。 */
const fixtureRegistry = new Map<string, unknown>();

export function registerWarmup(item: { readonly id: string; readonly tag: string; readonly noise: readonly number[] }): void {
  fixtureRegistry.set(item.id, { ...item });
}

export function resetFixtureState(): void {
  fixtureRegistry.clear();
}

export function fixtureRegistrySize(): number {
  return fixtureRegistry.size;
}

/** S-3：暴露 fixture 内缺 key 缓存尺寸，供后继用例断言 afterEach 已复位。 */
export function buggyCacheSize(): number {
  return buggyCache.size;
}

/** 干净 target build：只依赖白名单纯函数 + 只读常量，不读也不写 fixtureRegistry。 */
export function buildTarget(input: unknown = FIXED_INPUT): string {
  const canonical = stableStringify(input);
  const hash = checksumOf(input);
  const code = canonicalEngineErrorCode('snapshot-invalid');
  const codeSetSize = Object.keys(SHARED_ERROR_CODES).length;
  return stableStringify({ canonical, hash, code, codeSetSize });
}

/**
 * 造红专用 fixture：故意用「缺参数 key 的模块级 Map 缓存」（只按 seed 缓存，
 * 漏掉预热历史/完整输入维度），演示同进程先前历史改变产物 → outA≠outB。
 * 只在测试 fixture 内，绝不在生产源码。
 */
const buggyCache = new Map<number, string>();
export function buildBuggyTarget(input: { readonly seed: number; readonly tag?: string }): string {
  const cached = buggyCache.get(input.seed);
  if (cached !== undefined) return cached;
  const out = stableStringify({ seed: input.seed, tag: input.tag ?? 'none' });
  buggyCache.set(input.seed, out);
  return out;
}

export function resetBuggyCache(): void {
  buggyCache.clear();
}
