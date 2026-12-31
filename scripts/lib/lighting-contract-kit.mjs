/**
 * 光照契约判定夹具（W-203 · 阶段十 S10-1；纯 Node，无依赖）
 *
 * 定位：**测试 / 取证工具**，不是引擎实现，也不是 shared 模块——production 代码不得 import 本文件
 * （与 `software-canvas.mjs` 同一条线：那是画布后端，这是判定器）。
 *
 * 四类「判定接口」（口径来源：W-202 §四 E3 双跑口径、§6.1 E1–E6 判据；小美过闸裁定 `2219a7d` 第 4 条 O-3）：
 *   1. 同参双跑   `sameBytes`   —— 两份产物逐字节比较 ＋ sha256（E3 ①）
 *   2. 真值不变   `sameFields`  —— 快照文本 / 校验和 / phase / 帧号逐键字节比较（E3 ②；O-2 同帧同 phase）
 *   3. 帧差       `diffFrames`  —— 变了几个像素、指定区域（HUD）是否一字节没变（E2 ①②）
 *   4. 替代判定   `samplingPoints` / `blockMeans` / `structuralDiff`
 *                                —— 浏览器 / GPU 面的结构 diff ＋ 固定采样点抽样（E3 豁免面；**不算 E3 通过**）
 * 外加黄金向量运行器：`runPrepareVectors` / `runDirectionFromVectors` / `runShadeVectors`。
 *
 * 约定：所有判定函数**只返回结论对象、不抛错**，由调用方（测试 / CLI）决定 fail 还是记录。
 * 文档：`docs/光照-第一束光.md` §七
 */

import { createHash } from 'node:crypto';
import { DIRECTION_FROM_VECTORS, PREPARE_VECTORS, SHADE_VECTORS } from './lighting-contract-vectors.mjs';

// 黄金向量随夹具一起出口，调用方只 import 这一个模块。
export { DIRECTION_FROM_VECTORS, PREPARE_VECTORS, SHADE_VECTORS } from './lighting-contract-vectors.mjs';

export const KIT_SCHEMA = 'lighting-contract-kit/1';
export const VECTORS_SCHEMA = 'lighting-contract-vectors/1';

/** 浏览器 / GPU 面替代判定的预登记阈值（W-202 §4.3：≥1000 固定采样点，≥99% 点每通道差 ≤2）。 */
export const STRUCTURAL_DIFF_CRITERIA = Object.freeze({ tolerance: 2, minSamples: 1000, minPassRatio: 0.99 });

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('需要二进制（Uint8Array / Uint8ClampedArray / ArrayBuffer）');
}

function isBinary(value) {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(toBytes(bytes)).digest('hex');
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** 键排序后的 JSON——只用于**证据行**；真值文本请调用方先用栈的 canonicalize 或引擎序列化归一。 */
export function stableStringify(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

/** 1. 同参双跑：两份产物逐字节比较。 */
export function sameBytes(a, b) {
  const bytesA = toBytes(a);
  const bytesB = toBytes(b);
  let equal = bytesA.byteLength === bytesB.byteLength;
  if (equal) {
    for (let i = 0; i < bytesA.byteLength; i += 1) {
      if (bytesA[i] !== bytesB[i]) { equal = false; break; }
    }
  }
  return { equal, shaA: sha256Hex(bytesA), shaB: sha256Hex(bytesB), lengthA: bytesA.byteLength, lengthB: bytesB.byteLength };
}

function describeField(value) {
  if (typeof value === 'string') return { sha: sha256Text(value), preview: value.length > 80 ? `${value.slice(0, 77)}...` : value };
  if (isBinary(value)) return { sha: sha256Hex(value), preview: `<${toBytes(value).byteLength} bytes>` };
  const text = value === undefined ? 'undefined' : String(stableStringify(value));
  return { sha: sha256Text(text), preview: text.length > 80 ? `${text.slice(0, 77)}...` : text };
}

/**
 * 2. 真值不变 / 同帧同语义：逐键比较两个记录。
 * - 字符串按 UTF-8 字节比（快照文本、校验和）；二进制按字节比；其余按 stableStringify 比。
 * - 缺省比较全部键的并集；`keys` 可指定子集（例：O-2 只比 seed / frame / phase）。
 */
export function sameFields(a, b, keys) {
  const recordA = a ?? {};
  const recordB = b ?? {};
  const names = keys ?? [...new Set([...Object.keys(recordA), ...Object.keys(recordB)])].sort();
  const differing = [];
  for (const key of names) {
    const valueA = recordA[key];
    const valueB = recordB[key];
    const equal = isBinary(valueA) && isBinary(valueB)
      ? sameBytes(valueA, valueB).equal
      : Object.is(valueA, valueB) || (typeof valueA === typeof valueB && deepEqual(valueA, valueB));
    if (!equal) {
      const left = describeField(valueA);
      const right = describeField(valueB);
      differing.push({ key, shaA: left.sha, shaB: right.sha, previewA: left.preview, previewB: right.preview });
    }
  }
  return { equal: differing.length === 0, keys: names, differing };
}

/** O-2：两次对照必须同一样例 / 同 seed / 同帧 / 同 phase。 */
export function sameFrameSemantics(a, b) {
  return sameFields(a, b, ['sample', 'seed', 'frame', 'phase']);
}

function clip(rect, width, height) {
  const x = Math.max(0, Math.min(width, Math.trunc(rect.x)));
  const y = Math.max(0, Math.min(height, Math.trunc(rect.y)));
  const right = Math.max(x, Math.min(width, Math.trunc(rect.x + rect.width)));
  const bottom = Math.max(y, Math.min(height, Math.trunc(rect.y + rect.height)));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * 3. 帧差：两帧 RGBA8 缓冲逐像素比较。
 * `regions`：`{ hud: { x, y, width, height }, ... }`，每个区域单独统计变了几个像素——
 * 「未受光区域一字节没变」就用 `result.regions.hud.changed === 0` 判。
 */
export function diffFrames(a, b, width, height, regions = {}) {
  const frameA = toBytes(a);
  const frameB = toBytes(b);
  if (frameA.byteLength !== width * height * 4 || frameB.byteLength !== width * height * 4) {
    throw new RangeError(`帧长度应为 ${width * height * 4} 字节，收到 ${frameA.byteLength} / ${frameB.byteLength}`);
  }
  let changed = 0;
  const counts = Object.entries(regions).map(([name, rect]) => ({ name, rect: clip(rect, width, height), changed: 0 }));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      if (frameA[offset] === frameB[offset] && frameA[offset + 1] === frameB[offset + 1]
        && frameA[offset + 2] === frameB[offset + 2] && frameA[offset + 3] === frameB[offset + 3]) continue;
      changed += 1;
      for (const region of counts) {
        if (x >= region.rect.x && y >= region.rect.y && x < region.rect.x + region.rect.width && y < region.rect.y + region.rect.height) region.changed += 1;
      }
    }
  }
  const total = width * height;
  return {
    width,
    height,
    total,
    changed,
    unchanged: total - changed,
    changedRatio: total === 0 ? 0 : changed / total,
    regions: Object.fromEntries(counts.map((region) => [region.name, { ...region.rect, changed: region.changed, total: region.rect.width * region.rect.height }])),
  };
}

/**
 * 4a. 固定采样点表（O-3）：只由画布尺寸与区块大小决定，确定性、可复算，不用随机数。
 * 规则：先取每个 block×block 区块的中心像素（行优先）；不足 `minCount` 个时，按固定偏移序
 * （左上 1/4、右上、左下、右下）逐块补点，直到 ≥ minCount。返回值带整张表的 sha256（逐行 `x,y\n`）。
 */
export function samplingPoints(width, height, blockSize = 16, minCount = STRUCTURAL_DIFF_CRITERIA.minSamples) {
  const columns = Math.ceil(width / blockSize);
  const rows = Math.ceil(height / blockSize);
  const half = Math.floor(blockSize / 2);
  const quarter = Math.floor(blockSize / 4);
  const points = [];
  const push = (bx, by, dx, dy) => {
    points.push({ x: Math.min(bx * blockSize + dx, width - 1), y: Math.min(by * blockSize + dy, height - 1) });
  };
  for (const [dx, dy] of [[half, half], [quarter, quarter], [blockSize - 1 - quarter, quarter], [quarter, blockSize - 1 - quarter], [blockSize - 1 - quarter, blockSize - 1 - quarter]]) {
    for (let by = 0; by < rows; by += 1) for (let bx = 0; bx < columns; bx += 1) push(bx, by, dx, dy);
    if (points.length >= minCount) break;
  }
  const text = `${points.map((point) => `${point.x},${point.y}`).join('\n')}\n`;
  return { width, height, blockSize, count: points.length, points, sha256: sha256Text(text) };
}

/** 4b. 16×16 区块均色：对区块内全部像素的存储通道值取算术平均，保留 3 位小数；边缘不足一块按实际像素数。 */
export function blockMeans(frame, width, height, blockSize = 16) {
  const bytes = toBytes(frame);
  const columns = Math.ceil(width / blockSize);
  const rows = Math.ceil(height / blockSize);
  const means = [];
  for (let by = 0; by < rows; by += 1) {
    const line = [];
    for (let bx = 0; bx < columns; bx += 1) {
      const sum = [0, 0, 0, 0];
      let count = 0;
      for (let y = by * blockSize; y < Math.min(height, (by + 1) * blockSize); y += 1) {
        for (let x = bx * blockSize; x < Math.min(width, (bx + 1) * blockSize); x += 1) {
          const offset = (y * width + x) * 4;
          sum[0] += bytes[offset]; sum[1] += bytes[offset + 1]; sum[2] += bytes[offset + 2]; sum[3] += bytes[offset + 3];
          count += 1;
        }
      }
      line.push(sum.map((total) => Number((total / count).toFixed(3))));
    }
    means.push(line);
  }
  return { width, height, blockSize, columns, rows, means };
}

function colorSet(frame, width, height) {
  const colors = new Set();
  let opaque = 0;
  for (let offset = 0; offset < width * height * 4; offset += 4) {
    if (frame[offset + 3] === 0) continue;
    opaque += 1;
    colors.add(`${frame[offset]},${frame[offset + 1]},${frame[offset + 2]},${frame[offset + 3]}`);
  }
  return { opaque, colors };
}

/**
 * 4c. 浏览器 / GPU 面的替代判定：同一输入在两个环境各渲染一次，比较
 *  ① 结构：不透明像素数、颜色集合基数、区块均色最大差（只出数，无预登记阈值）；
 *  ② 抽样：固定采样点表上，每通道差 ≤ tolerance 的点占比 ≥ minPassRatio 且点数 ≥ minSamples（预登记阈值，决定 `pass`）。
 * **结果只作参考，不算 E3 通过**（E3 只认 headless 软件路径逐字节一致）。
 */
export function structuralDiff(a, b, width, height, options = {}) {
  const blockSize = options.blockSize ?? 16;
  const { tolerance, minSamples, minPassRatio } = { ...STRUCTURAL_DIFF_CRITERIA, ...options };
  const frameA = toBytes(a);
  const frameB = toBytes(b);
  const table = samplingPoints(width, height, blockSize, minSamples);
  let samplePass = 0;
  let sampleMaxDelta = 0;
  for (const { x, y } of table.points) {
    const offset = (y * width + x) * 4;
    let maxDelta = 0;
    for (let channel = 0; channel < 4; channel += 1) maxDelta = Math.max(maxDelta, Math.abs(frameA[offset + channel] - frameB[offset + channel]));
    sampleMaxDelta = Math.max(sampleMaxDelta, maxDelta);
    if (maxDelta <= tolerance) samplePass += 1;
  }
  const setA = colorSet(frameA, width, height);
  const setB = colorSet(frameB, width, height);
  const meansA = blockMeans(frameA, width, height, blockSize);
  const meansB = blockMeans(frameB, width, height, blockSize);
  let blockMeanMaxDelta = 0;
  for (let by = 0; by < meansA.rows; by += 1) {
    for (let bx = 0; bx < meansA.columns; bx += 1) {
      for (let channel = 0; channel < 4; channel += 1) {
        blockMeanMaxDelta = Math.max(blockMeanMaxDelta, Math.abs(meansA.means[by][bx][channel] - meansB.means[by][bx][channel]));
      }
    }
  }
  const samplePassRatio = table.count === 0 ? 0 : samplePass / table.count;
  return {
    width,
    height,
    opaqueA: setA.opaque,
    opaqueB: setB.opaque,
    opaqueEqual: setA.opaque === setB.opaque,
    colorSetA: setA.colors.size,
    colorSetB: setB.colors.size,
    colorSetEqual: setA.colors.size === setB.colors.size && [...setA.colors].every((color) => setB.colors.has(color)),
    blockCount: meansA.columns * meansA.rows,
    blockMeanMaxDelta: Number(blockMeanMaxDelta.toFixed(3)),
    sampled: table.count,
    samplePass,
    samplePassRatio: Number(samplePassRatio.toFixed(4)),
    sampleMaxDelta,
    pointsSha256: table.sha256,
    criteria: { tolerance, minSamples, minPassRatio },
    pass: table.count >= minSamples && samplePassRatio >= minPassRatio,
  };
}

/* ───────────────── 黄金向量运行器 ───────────────── */

function capture(fn) {
  try {
    return { value: fn() };
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return { error: { error: error.constructor.name, message: error.message } };
    throw error;
  }
}

function runVectors(vectors, run) {
  const failed = [];
  for (const vector of vectors) {
    const problem = run(vector);
    if (problem) failed.push({ name: vector.name, ...problem });
  }
  return { schema: VECTORS_SCHEMA, total: vectors.length, passed: vectors.length - failed.length, failed };
}

/** `prepareLighting(value)` 逐条过校验/量化向量：返回值必须等于期望，或抛出同类型同原文的错误。 */
export function runPrepareVectors(prepareLighting) {
  return runVectors(PREPARE_VECTORS, (vector) => {
    const actual = capture(() => prepareLighting(vector.rig));
    if ('error' in vector.expect) {
      if (!('error' in actual)) return { kind: 'expected-throw', expected: vector.expect, actual };
      if (actual.error.error !== vector.expect.error || actual.error.message !== vector.expect.message) return { kind: 'wrong-error', expected: vector.expect, actual: actual.error };
      return null;
    }
    if ('error' in actual) return { kind: 'unexpected-throw', expected: vector.expect, actual: actual.error };
    if (!deepEqual(actual.value, vector.expect)) return { kind: 'wrong-value', expected: vector.expect, actual: actual.value };
    return null;
  });
}

/** `directionFrom(x, y, z?)` 逐条过向量。 */
export function runDirectionFromVectors(directionFrom) {
  return runVectors(DIRECTION_FROM_VECTORS, (vector) => {
    const actual = capture(() => directionFrom(...vector.args));
    if ('error' in vector.expect) {
      if (!('error' in actual)) return { kind: 'expected-throw', expected: vector.expect, actual };
      if (actual.error.error !== vector.expect.error || actual.error.message !== vector.expect.message) return { kind: 'wrong-error', expected: vector.expect, actual: actual.error };
      return null;
    }
    if ('error' in actual) return { kind: 'unexpected-throw', expected: vector.expect, actual: actual.error };
    if (!deepEqual(actual.value, vector.expect)) return { kind: 'wrong-value', expected: vector.expect, actual: actual.value };
    return null;
  });
}

/**
 * `shadePixel(prepared, width, height, x, y, rgba) → rgba` 逐条过每像素向量。
 * `shadePixel` 由调用方提供（引擎的每像素通道，或测试替身）；本夹具**不含**任何着色实现。
 */
export function runShadeVectors(shadePixel) {
  return runVectors(SHADE_VECTORS, (vector) => {
    const actual = capture(() => shadePixel(vector.prepared, vector.width, vector.height, vector.x, vector.y, vector.rgba));
    if ('error' in actual) return { kind: 'unexpected-throw', expected: vector.expect, actual: actual.error };
    if (!deepEqual([...actual.value], vector.expect)) return { kind: 'wrong-value', expected: vector.expect, actual: actual.value };
    return null;
  });
}
