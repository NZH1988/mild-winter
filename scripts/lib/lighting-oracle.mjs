/**
 * 光照契约的独立 oracle（W-203 夹具）：BigInt 精确有理数参考实现，只供测试与复核。
 *
 * 为什么要有它：黄金向量（lighting-contract-vectors.mjs）冻结的期望值，必须能被「引擎实现之外」的
 * 第二个来源复算，否则就是实现自己给自己出答案。oracle 按《光照-第一束光.md》§四 / §五 的规范文本
 * 写成，算法与引擎实现不同源（精确分数 vs Number 整数运算＋牛顿整数开方）；两者逐项相等才算对平。
 *
 * 三件事：
 *   1. verifyVectors()：复算向量表里每一条有效样例（命令行：node scripts/lib/lighting-oracle.mjs）；
 *   2. 引擎测试里的确定性扫描：随机 rig 的量化结果、随机方向的归一化结果与 oracle 逐项对平；
 *   3. referenceDirection(x, y, z)：x / ‖v‖ 的高精度参考值，用来按 ulp 判定 directionFrom 的误差。
 *
 * 边界：oracle 只做数学，不做校验——非法输入抛什么错、原文是什么，是契约文本，由错误向量冻结。
 * 它不是着色实现，引擎源码不得 import 本文件。
 */

import { pathToFileURL } from 'node:url';
import { DIRECTION_FROM_VECTORS, PREPARE_VECTORS, SHADE_VECTORS, VECTORS_SCHEMA } from './lighting-contract-vectors.mjs';

const NEUTRAL = [1, 1, 1];

/**
 * directionFrom 的输出允许偏离精确方向多少个 ulp。
 * 实现是「按最大分量缩放 → 一次 Math.sqrt → 相除」，三步各有一次舍入；确定性扫描 3.8 万组最坏 3 ulp
 * （约 6.7e-16 相对误差，远低于 Q24 量化台阶 6e-8），容差取 4。
 */
export const DIRECTION_ULP_TOLERANCE = 4;

/**
 * 有限 double → 精确分数 [num, den]（v = num/den，den > 0）。
 * 规格化数 = 尾数 × 2^(exponent − 1075)：exponent ≤ 1075 时分母是 2 的幂，更大的数则把 2 的幂并进分子。
 */
export function rational(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = (BigInt(view.getUint32(0)) << 32n) | BigInt(view.getUint32(4));
  const sign = (bits >> 63n) === 1n ? -1n : 1n;
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  if (exponent === 0) return [sign * fraction, 1n << 1074n];
  const significand = sign * ((1n << 52n) | fraction);
  const shift = BigInt(1075 - exponent);
  return shift >= 0n ? [significand, 1n << shift] : [significand << -shift, 1n];
}

/** BigInt 整数开方（向下取整）。 */
export function bigIsqrt(n) {
  if (n < 2n) return n;
  let guess = 1n << (BigInt(n.toString(2).length) / 2n + 1n);
  for (;;) {
    const next = (guess + n / guess) / 2n;
    if (next >= guess) return guess;
    guess = next;
  }
}

/** BigInt 向下取整除法（b > 0）。 */
const floorDiv = (a, b) => (a - (a % b)) / b;

/** 精确 floor(value × scale)。 */
function exactFloorTimes(value, scale) {
  const [num, den] = rational(value);
  return floorDiv(num * BigInt(scale), den);
}

/** 精确「四舍五入、0.5 远离零」：带符号的 floor(|value×scale| + 0.5)。 */
function exactRoundAwayTimes(value, scale) {
  const [num, den] = rational(value);
  const magnitude = num < 0n ? -num : num;
  const rounded = exactRoundDiv(magnitude * BigInt(scale), den);
  return num < 0n ? -rounded : rounded;
}

/** round(num/den)，0.5 远离零；den > 0。 */
function exactRoundDiv(num, den) {
  const magnitude = num < 0n ? -num : num;
  const rounded = floorDiv(2n * magnitude + den, 2n * den);
  return num < 0n ? -rounded : rounded;
}

/**
 * §四 量化（输入视为已通过校验）：
 * ambient → floor(v·256)；scale → floor((color·intensity)·256)，其中 color·intensity 是一次双精度乘法；
 * direction.x/y → round(v·2^24) → 整数开方归一 → round(X·65536 / L)。结果为 BigInt 整数形式。
 */
export function oracleQuantize(ambient, light) {
  const ambientFixed = ambient.map((v) => exactFloorTimes(v, 256));
  if (!light) return { ambient: ambientFixed, directional: null };
  const projX = exactRoundAwayTimes(light.direction[0], 2 ** 24);
  const projY = exactRoundAwayTimes(light.direction[1], 2 ** 24);
  if (projX === 0n && projY === 0n) throw new RangeError('oracleQuantize：direction 的 x/y 在定点后全为 0（2D 引擎不受理）');
  const length = bigIsqrt(projX * projX + projY * projY);
  return {
    ambient: ambientFixed,
    directional: {
      dirX: exactRoundDiv(projX * 65536n, length),
      dirY: exactRoundDiv(projY * 65536n, length),
      scale: light.color.map((c) => exactFloorTimes(c * light.intensity, 256)),
    },
  };
}

/**
 * §五 每像素着色（prepared 全为整数，Number 或 BigInt 均可）。
 * u = s ≤ 0 ? 0 : min(65536, floor(s / W))，s = dirX·(2x−W) + dirY·(2y−H)
 * q = min(256, ambient + floor(scale·u / 65536))；out = floor(in·q / 256)；alpha 不动；alpha = 0 的像素不动。
 */
export function oracleShade(prepared, width, height, x, y, rgba) {
  const [r, g, b, a] = rgba.map((channel) => BigInt(channel));
  if (a === 0n) return [Number(r), Number(g), Number(b), Number(a)];
  let u = 0n;
  const light = prepared.directional;
  if (light) {
    const s = BigInt(light.dirX) * BigInt(2 * x - width) + BigInt(light.dirY) * BigInt(2 * y - height);
    if (s > 0n) {
      u = s / BigInt(width);
      if (u > 65536n) u = 65536n;
    }
  }
  const out = [r, g, b].map((channel, index) => {
    const gain = light ? (BigInt(light.scale[index]) * u) / 65536n : 0n;
    let q = BigInt(prepared.ambient[index]) + gain;
    if (q > 256n) q = 256n;
    return Number((channel * q) / 256n);
  });
  return [...out, Number(a)];
}

/** BigInt 结果 → 普通数字对象（这些量级下 Number 转换无损）。 */
const toPlain = (value) => JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? Number(item) : item)));

/** 与引擎 prepareLighting 同形的入口：只受理**合法** rig（缺省值按契约补齐）。 */
export function oraclePrepare(rig) {
  if (rig == null) return null;
  const light = rig.directional ?? null;
  return toPlain(
    oracleQuantize(
      rig.ambient ?? NEUTRAL,
      light ? { direction: light.direction, color: light.color ?? NEUTRAL, intensity: light.intensity ?? 1 } : null,
    ),
  );
}

/**
 * 精确分数 num/den（den > 0）→ double：定点商自适应到 ≥ 96 位有效数字，误差远小于半个 ulp；
 * 真值超出 double 范围时如实下溢为 0。两次乘 2 的幂，避免中间量上溢 / 下溢。
 */
function bigDivToNumber(num, den) {
  if (num === 0n) return 0;
  const sign = num < 0n ? -1n : 1n;
  const n = num < 0n ? -num : num;
  for (let bits = 128n; ; bits *= 2n) {
    const q = (n << bits) / den;
    if (q >= 1n << 96n) {
      // value = (q >> m) · 2^(m − bits)，m 让尾数保留 96 位
      const m = BigInt(q.toString(2).length - 96);
      const exponent = Number(m - bits);
      return Math.sign(Number(sign)) * Number(q >> m) * 2 ** Math.max(exponent, -1000) * 2 ** Math.min(exponent + 1000, 0);
    }
  }
}

/**
 * x / ‖(x, y, z)‖ 的参考值：分量 = n·sqrt(D·N) / (d·N)，其中 ‖v‖² = N / D（精确分数），
 * sqrt(D·N) 取 160 位定点。与输入量级无关（1e300、5e-324 都适用），误差远小于 1 ulp。
 * 用来判定 directionFrom 的输出是否「就是」精确方向（容差见 DIRECTION_ULP_TOLERANCE）。
 */
export function referenceDirection(x, y, z = 0) {
  const [nx, dx] = rational(x);
  const [ny, dy] = rational(y);
  const [nz, dz] = rational(z);
  const D = dx * dx * dy * dy * dz * dz;
  const N = nx * nx * dy * dy * dz * dz + ny * ny * dx * dx * dz * dz + nz * nz * dx * dx * dy * dy;
  if (N === 0n) throw new RangeError('referenceDirection：零向量没有方向');
  const PRECISION = 160n;
  const rootFixed = bigIsqrt((D * N) << (2n * PRECISION));
  const component = (n, d) => bigDivToNumber(n * rootFixed, (d * N) << PRECISION);
  return [component(nx, dx), component(ny, dy), component(nz, dz)];
}

const float64 = new Float64Array(1);
const uint32 = new Uint32Array(float64.buffer);

/** 两个 double 在 IEEE 数轴上相隔多少个可表示数（0 与 -0 相隔 1）。 */
export function ulpDistance(a, b) {
  const ordered = (value) => {
    float64[0] = value;
    const bits = (BigInt(uint32[1]) << 32n) | BigInt(uint32[0]);
    return (bits >> 63n) === 1n ? (1n << 64n) - 1n - bits : bits + (1n << 63n);
  };
  const gap = ordered(a) - ordered(b);
  return Number(gap < 0n ? -gap : gap);
}

/** 确定性伪随机（LCG，固定种子；不用 Math.random）。 */
export function makeLcg(seed) {
  let state = BigInt(seed) & 0xffffffffn;
  return () => {
    state = (state * 1103515245n + 12345n) & 0x7fffffffn;
    return Number(state);
  };
}

/** 期望值是否为「应当抛错」——错误样例是契约文本，不归数学复算。 */
const isError = (expect) => expect !== null && typeof expect === 'object' && !Array.isArray(expect) && 'error' in expect;

/** 比较用的规范串（-0 与 0 视为不同）。 */
const canonical = (value) => JSON.stringify(value, (_key, item) => (typeof item === 'number' && Object.is(item, -0) ? '-0' : item));

/**
 * 复算黄金向量表里的全部有效样例：期望值 ≠ oracle 的结果即记 failed。
 * 错误样例（应当抛错的那些）不在复算范围内，它们由引擎测试逐条冻结。
 * `tables` 可注入，只为让测试能证明「向量表被手改一个数，这里立刻报出来」。
 */
export function verifyVectors(tables = { prepare: PREPARE_VECTORS, directionFrom: DIRECTION_FROM_VECTORS, shade: SHADE_VECTORS }) {
  const failed = [];
  const counts = { prepare: 0, directionFrom: 0, shade: 0 };
  for (const vector of tables.prepare) {
    if (isError(vector.expect)) continue;
    counts.prepare += 1;
    const actual = oraclePrepare(vector.rig);
    if (canonical(actual) !== canonical(vector.expect)) failed.push({ table: 'prepare', name: vector.name, expected: vector.expect, actual });
  }
  for (const vector of tables.directionFrom) {
    if (isError(vector.expect)) continue;
    counts.directionFrom += 1;
    const actual = referenceDirection(...vector.args);
    const ulp = Math.max(...actual.map((value, index) => ulpDistance(value, vector.expect[index])));
    if (ulp > DIRECTION_ULP_TOLERANCE) failed.push({ table: 'directionFrom', name: vector.name, expected: vector.expect, actual, ulp });
  }
  for (const vector of tables.shade) {
    counts.shade += 1;
    const actual = oracleShade(vector.prepared, vector.width, vector.height, vector.x, vector.y, vector.rgba);
    if (canonical(actual) !== canonical(vector.expect)) failed.push({ table: 'shade', name: vector.name, expected: vector.expect, actual });
  }
  const verified = counts.prepare + counts.directionFrom + counts.shade;
  return { schema: VECTORS_SCHEMA, tables: counts, verified, passed: verified - failed.length, failed };
}

const entry = process.argv[1];
if (entry !== undefined && pathToFileURL(entry).href.toLowerCase() === import.meta.url.toLowerCase()) {
  const verdict = verifyVectors();
  const { prepare, directionFrom, shade } = verdict.tables;
  console.log(`光照黄金向量 × BigInt oracle：量化 ${prepare} ＋ directionFrom ${directionFrom} ＋ 每像素 ${shade} ＝ ${verdict.verified} 条有效样例，对平 ${verdict.passed} 条`);
  for (const item of verdict.failed) console.log(`  ✗ ${item.table}/${item.name}${item.ulp === undefined ? '' : `（偏离 ${item.ulp} ulp）`}`);
  process.exitCode = verdict.failed.length === 0 ? 0 : 1;
}
