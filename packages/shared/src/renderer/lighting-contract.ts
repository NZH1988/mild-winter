/**
 * 最小表现力契约 ·「第一束光」：一盏灯是什么、怎么校验、量化成什么整数（W-203 · 阶段十 S10-1）
 *
 * 能力面冻结为四项（W-202 §三）：环境光 ＋ 一个方向光 ＋ 受光/未受光 ＋ 开关；多一项都要回 W-202 重裁。
 * - **W-269（阶段十七 HB-07）起本文件是唯一实现，落在 `@mildwinter/shared/renderer`**；
 *   December / November 原 `renderer/lighting-contract.ts` 保留为等字节重导出壳，原 import 路径与公开导出名不破。
 *   改契约只改这一处；两引擎各自的像素算法（Dec 32 位字打包 / Nov LUT 整数递推）不在本文件。
 * - 本文件只到「整数形式」为止。**每像素着色通道不在这里**——两款引擎各自的 `render()` 实现
 *   必须逐条满足文档 §五 的规范公式与 `scripts/lib/lighting-contract-kit.mjs` 的黄金向量。
 * - 像素怎么读写也在这里定形（`LitSurface`）：两款引擎的公开画布接口都没有像素读写成员，
 *   由宿主经 `RenderContext.litSurface` 注入，渲染器不认识具体后端。
 * - 真值边界（`docs/00` §2.2 分界 A）：`LightRig` 是表现层输入，只从 `RenderContext` 进来，
 *   不进 state / snapshot / replay / 存档；关掉或删掉它，逻辑必须原样成立。
 * - 除 `directionFrom` 里算向量长度的那一次 `Math.sqrt` 外全程整数运算（`prepareLighting` 的 Q16 重新归一化用整数开方），不用任何超越函数。
 *
 * 用法与 API 参考：`docs/光照-第一束光.md`
 */

/** RGB 三元组：每通道 0..1 的有限数。在 sRGB 数值上直接做整数乘算，不转线性光——首版显式简化。 */
export type LightColor = readonly [number, number, number];

/** 一个方向光：从 `direction` 指向的那一侧照过来。 */
export interface DirectionalLight {
  /**
   * 单位向量：`|‖v‖ − 1| ≤ 0.001`，否则 `RangeError`。
   * 屏幕空间：x 向右、y 向下（例：`[1, -1, 0]` = 从右上照来）；z 留给 3D，2D 引擎只用 x/y。
   * 任意长度的方向请先用 `directionFrom(x, y)` 归一化。
   */
  readonly direction: readonly [number, number, number];
  /** 光色，每通道 0..1；缺省 `[1, 1, 1]`。 */
  readonly color?: LightColor;
  /** 强度 0..2；缺省 1。0 等于关掉方向光（只剩环境光）。 */
  readonly intensity?: number;
}

/** 一盏灯的完整描述：环境光 ＋（可选）一个方向光。字段都可省，省略即取各自的缺省值。 */
export interface LightRig {
  /** 环境光，每通道 0..1；缺省 `[1, 1, 1]`（不压暗）。 */
  readonly ambient?: LightColor;
  /** 缺省或 `null` ＝ 没有方向光。 */
  readonly directional?: DirectionalLight | null;
}

/** `prepareLighting` 的输出：全是非负整数或 Q16 定点数；渲染器的每像素通道只读它。 */
export interface PreparedLighting {
  /** 环境光系数，每通道 0..256（256 = 不压暗）。 */
  readonly ambient: readonly [number, number, number];
  /** `null` ＝ 没有方向光。 */
  readonly directional: PreparedDirectionalLight | null;
}

export interface PreparedDirectionalLight {
  /**
   * 2D 单位方向的 Q16 定点（65536 = 1），由 `direction` 的 x/y 投影重新归一化得到；
   * 屏幕空间 x 向右、y 向下。
   */
  readonly dirX: number;
  readonly dirY: number;
  /** `color × intensity`，每通道 0..512（256 = 原色强度）。 */
  readonly scale: readonly [number, number, number];
}

/**
 * 受光表面：光通道在「世界层画完、HUD 之前」读到并原位改写的整帧像素。
 * 两款引擎的公开画布接口都没有像素读写成员，所以由宿主经 `RenderContext.litSurface` 注入一个工厂，
 * 渲染器在光通道时点调用它，拿到**此刻**的像素：
 * - 软件画布（headless，E3 唯一认定路径）：`litSurface: () => ({ data: pixels, flush() {} })`；
 * - 浏览器 canvas：`() => { const image = ctx.getImageData(0, 0, w, h); return { data: image.data, flush: () => ctx.putImageData(image, 0, 0) }; }`。
 */
export interface LitSurface {
  /** RGBA8，行优先，长度必须等于 width × height × 4。 */
  readonly data: Uint8ClampedArray;
  /** 光通道写完后调用一次，把 `data` 写回画面；软件画布路径是空操作。 */
  flush(): void;
}

const COLOR_FIXED_SCALE = 256;
const DIRECTION_FIXED_SCALE = 1 << 24;
const UNIT_FIXED_SCALE = 1 << 16;
const DIRECTION_TOLERANCE = 1e-3;
// 与「|‖v‖ − 1| ≤ 1e-3」在实数域等价（两边非负，平方后比较），这样校验不用开方。
const NORM_SQUARE_MIN = (1 - DIRECTION_TOLERANCE) ** 2;
const NORM_SQUARE_MAX = (1 + DIRECTION_TOLERANCE) ** 2;
const NEUTRAL_COLOR: LightColor = [1, 1, 1];

function failType(message: string): never {
  throw new TypeError(`LightRig：${message}`);
}

function failRange(message: string, ...received: number[]): never {
  throw new RangeError(`LightRig：${message}，收到 ${received.map(String).join(', ')}`);
}

/** 报错时描述收到的值：对象/数组只说种类，其余原样转字符串。 */
function describeValue(value: unknown): string {
  if (typeof value === 'object' && value !== null) return Array.isArray(value) ? '数组' : '对象';
  return String(value);
}

function rejectUnknownKeys(record: Record<string, unknown>, path: string, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      failType(`${path ? `${path}.` : ''}${key} 不是契约字段（只认 ${allowed.join(' / ')}；拼错的字段不会被静默忽略）`);
    }
  }
}

function readFinite(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number') failType(`${path} 必须是数字，收到 ${describeValue(value)}`);
  if (!Number.isFinite(value)) failRange(`${path} 必须是有限数`, value);
  if (value < min || value > max) failRange(`${path} 必须在 ${min}..${max}`, value);
  return value;
}

function readTriple(value: unknown, path: string, min: number, max: number): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) failType(`${path} 必须是长度 3 的数组，收到 ${describeValue(value)}`);
  const first = readFinite(value[0], `${path}[0]`, min, max);
  const second = readFinite(value[1], `${path}[1]`, min, max);
  const third = readFinite(value[2], `${path}[2]`, min, max);
  return [first, second, third];
}

/** 向下取整到 scale 定点；顺手把 -0 归一成 0，输出才是规范的整数。 */
function toFixed(value: number, scale: number): number {
  const fixed = Math.floor(value * scale);
  return fixed === 0 ? 0 : fixed;
}

/** 四舍五入到远离零（0.5 向外）。 */
function roundAway(value: number): number {
  const rounded = Math.sign(value) * Math.floor(Math.abs(value) + 0.5);
  return rounded === 0 ? 0 : rounded;
}

/** 向下取整的整数除法（divisor > 0）：只用取余与减法，结果精确，不经过浮点除法。 */
function divFloor(value: number, divisor: number): number {
  return (value - (value % divisor)) / divisor;
}

/** 整数商 value / divisor 的四舍五入（0.5 远离零）；divisor > 0。 */
function divRoundAway(value: number, divisor: number): number {
  const rounded = divFloor(2 * Math.abs(value) + divisor, 2 * divisor);
  return value < 0 ? -rounded : rounded;
}

/** 整数开方（向下取整）：牛顿迭代，初值取不小于 √n 的最小 2 的幂；全程整数，不用 `Math.sqrt`。 */
function isqrt(value: number): number {
  let root = 1;
  while (root * root < value) root *= 2;
  for (;;) {
    const next = divFloor(root + divFloor(value, root), 2);
    if (next >= root) return root;
    root = next;
  }
}

/**
 * 把任意非零向量归一化成 `direction` 可直接使用的单位向量。
 * 例：`directionFrom(1, -1)` = 从右上照来（屏幕 y 向下）。z 缺省 0（2D 用）。
 * @throws {TypeError} x/y/z 不是数字
 * @throws {RangeError} 零向量，或分量不是有限数
 */
export function directionFrom(x: number, y: number, z = 0): readonly [number, number, number] {
  for (const component of [x, y, z]) {
    if (typeof component !== 'number') throw new TypeError(`directionFrom：x/y/z 必须是数字，收到 ${String(component)}`);
    if (!Number.isFinite(component)) throw new RangeError(`directionFrom：x/y/z 必须是有限数，收到 ${String(component)}`);
  }
  // 先除以最大分量再开方：极大/极小向量都不会上溢或下溢。
  const largest = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (largest === 0) throw new RangeError('directionFrom：零向量没有方向，至少给一个非零分量，收到 0, 0, 0');
  const nx = x / largest;
  const ny = y / largest;
  const nz = z / largest;
  const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return [nx / length, ny / length, nz / length];
}

/**
 * 校验并量化一盏灯：`RenderContext.lighting` → 渲染器每帧唯一要调用的入口。
 *
 * - `undefined` / `null` → 返回 `null`：**无光路径**，渲染器必须整段跳过光照（画面与不传时逐字节相同）。
 * - 其余 → 返回冻结的整数形式（`PreparedLighting`）。字段可省，省略即取缺省值。
 * - 失败关闭：类型不对抛 `TypeError`，数值越界 / 非有限 / 非单位方向抛 `RangeError`；
 *   **不会**静默回退成无光。未知字段同样抛 `TypeError`（拼错的字段不会被忽略）。
 *
 * @throws {TypeError} 不是对象、三元组长度不对、成员不是数字、缺 `direction`、含未知字段
 * @throws {RangeError} 数值不在合法范围、非有限、方向不是单位向量、2D 引擎下 x/y 全为 0
 */
export function prepareLighting(value: unknown): PreparedLighting | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) failType(`必须是 LightRig 对象或 null，收到 ${describeValue(value)}`);
  const rig = value as Record<string, unknown>;
  rejectUnknownKeys(rig, '', ['ambient', 'directional']);

  const ambient = readTriple(rig.ambient === undefined ? NEUTRAL_COLOR : rig.ambient, 'ambient', 0, 1);
  const ambientFixed: [number, number, number] = [
    toFixed(ambient[0], COLOR_FIXED_SCALE),
    toFixed(ambient[1], COLOR_FIXED_SCALE),
    toFixed(ambient[2], COLOR_FIXED_SCALE),
  ];

  let directional: PreparedDirectionalLight | null = null;
  const lightValue = rig.directional;
  if (lightValue !== undefined && lightValue !== null) {
    if (typeof lightValue !== 'object' || Array.isArray(lightValue)) failType(`directional 必须是 DirectionalLight 对象或 null，收到 ${describeValue(lightValue)}`);
    const light = lightValue as Record<string, unknown>;
    rejectUnknownKeys(light, 'directional', ['direction', 'color', 'intensity']);

    if (light.direction === undefined) failType('directional.direction 必填——一个方向光不能没有方向');
    const componentLimit = 1 + DIRECTION_TOLERANCE;
    const [dirX, dirY, dirZ] = readTriple(light.direction, 'directional.direction', -componentLimit, componentLimit);
    const normSquare = dirX * dirX + dirY * dirY + dirZ * dirZ;
    if (normSquare < NORM_SQUARE_MIN || normSquare > NORM_SQUARE_MAX) {
      failRange('directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y) 归一化', dirX, dirY, dirZ);
    }
    const color = readTriple(light.color === undefined ? NEUTRAL_COLOR : light.color, 'directional.color', 0, 1);
    const intensity = light.intensity === undefined ? 1 : readFinite(light.intensity, 'directional.intensity', 0, 2);

    // 2D 引擎：只取 x/y 投影并重新归一化（z 被忽略）。
    const projX = roundAway(dirX * DIRECTION_FIXED_SCALE);
    const projY = roundAway(dirY * DIRECTION_FIXED_SCALE);
    if (projX === 0 && projY === 0) {
      failRange('directional.direction 的 x/y 在 2D 引擎不能全为 0（至少一个分量绝对值 ≥ 2^-25）', dirX, dirY);
    }
    const length = isqrt(projX * projX + projY * projY);
    const scale: [number, number, number] = [
      toFixed(color[0] * intensity, COLOR_FIXED_SCALE),
      toFixed(color[1] * intensity, COLOR_FIXED_SCALE),
      toFixed(color[2] * intensity, COLOR_FIXED_SCALE),
    ];
    directional = Object.freeze({
      dirX: divRoundAway(projX * UNIT_FIXED_SCALE, length),
      dirY: divRoundAway(projY * UNIT_FIXED_SCALE, length),
      scale: Object.freeze(scale),
    });
  }

  return Object.freeze({ ambient: Object.freeze(ambientFixed), directional });
}

/**
 * 光通道拿到 `LitSurface` 后先过这一关：形状或尺寸与画布不符就抛错（失败关闭），不带着错位的像素继续画。
 * @throws {TypeError} 不是带 `data: Uint8ClampedArray` 与 `flush()` 的对象
 * @throws {RangeError} 像素长度 ≠ width × height × 4，或画布宽高不是正整数
 */
export function checkLitSurface(surface: LitSurface, width: number, height: number): LitSurface {
  if (typeof surface !== 'object' || surface === null || !(surface.data instanceof Uint8ClampedArray)) {
    throw new TypeError('LitSurface：必须提供 data（Uint8ClampedArray）');
  }
  if (typeof surface.flush !== 'function') throw new TypeError('LitSurface：必须提供 flush()');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`LitSurface：画布宽高必须是正整数，收到 ${String(width)}, ${String(height)}`);
  }
  const expected = width * height * 4;
  if (surface.data.length !== expected) {
    throw new RangeError(`LitSurface：像素长度必须是 ${expected}（width × height × 4），收到 ${String(surface.data.length)}`);
  }
  return surface;
}

/** 渲染器在光通道时点能拿到的两个键（December / November 的 `RenderContext` 都有）。 */
export interface LightPassContext {
  readonly lighting?: LightRig | null;
  readonly litSurface?: () => LitSurface;
}

/** 一次光通道的输入：量化后的灯 ＋ 校验过的受光表面。 */
export interface LightPass {
  readonly prepared: PreparedLighting;
  readonly surface: LitSurface;
}

/**
 * 光通道入口——渲染器在「世界层画完、HUD 之前」调用，两个引擎共用同一套开关与失败语义：
 * - 返回 `null`：无光路径，渲染器**必须整段跳过**（不做任何像素读写，画面与不传 lighting 时逐字节相同）；
 * - 返回 `LightPass`：按文档 §五 的规范公式原位改写 `surface.data`，写完调用一次 `surface.flush()`。
 *
 * @throws {TypeError} 要求了 `lighting`，但 `RenderContext` 没有 `litSurface`
 * @throws {TypeError} / `RangeError` 灯不合法（见 `prepareLighting`）或受光表面尺寸不符（见 `checkLitSurface`）
 */
export function beginLightPass(context: LightPassContext, width: number, height: number): LightPass | null {
  const prepared = prepareLighting(context.lighting);
  if (prepared === null) return null;
  if (typeof context.litSurface !== 'function') {
    throw new TypeError('LightPass：要求了 lighting，但 RenderContext 没有 litSurface——宿主须注入受光表面（见 docs/光照-第一束光.md §五）');
  }
  return { prepared, surface: checkLitSurface(context.litSurface(), width, height) };
}
