/**
 * January 3D 最小表现力契约 ·「同一束光」· 阶段十一 S11-1（W-210）
 *
 * 依据：W-209 冻结表/评估报告 §四（阶段十 LightRig 语义 → January 3D 映射）；
 * W-209 过闸裁定 46bbeef（dir-only 延续、不进 shared、G1 三栏照准）。
 *
 * 范围（本单只做契约/类型/校验/参考数学，不铺渲染实现）：
 * - 本文件只定义「一盏灯是什么、怎么校验、3D 参考数学如何算 q」，不修改
 *   `WebGL3DRenderer` 的渲染热路径；真实 GLSL 接光与 uniforms 归 W-211。
 * - 不进 `@mildwinter/shared`（未批）；不 import December/November 2D 契约文件。
 * - `lighting` 是表现层输入：不进 state / snapshot / replay / 存档，不改 ENSO/物理/真值。
 * - dir-only 延续阶段十：ambient 满白 [1,1,1] 时单给方向光无效（q=min(1,1+…)≡1）；
 *   要看见方向明暗必须把 ambient 降至 <1 留余量；`{}` 中性灯 q=1 逐字节回基线。
 * - 3D 无 `litSurface`/flush，无 2D 屏幕 Q16 量化；3D 方向用完整 x/y/z 单位向量，
 *   零向量检查含 z（与 2D x/y-only 不同）；像素量化/精度由 W-211 以冻结环境 GLSL 实测为准。
 *
 * 公开说明与可运行示例：`docs/光照-3D-最小表现协议.md`
 */

/** RGB 三元组：每通道 0..1 的有限数。3D 首版沿用 sRGB 数值直接乘算（与 2D 同一显式简化）。 */
export type LightColor = readonly [number, number, number];

/** 一个 3D 方向光：从 `direction` 指向的那一侧照过来。 */
export interface DirectionalLight {
  /**
   * 三维单位向量：`|‖v‖ − 1| ≤ 0.001`，x/y/z 全参与；x/y/z 不能全为 0；否则 `RangeError`。
   * 任意非零方向请先在声明期/CLI 解析期用 `directionFrom(x, y, z)` 归一化；
   * **渲染热路径不得调用 `directionFrom`**。
   */
  readonly direction: readonly [number, number, number];
  /** 光色，每通道 0..1；缺省 `[1, 1, 1]`。 */
  readonly color?: LightColor;
  /** 强度 0..2；缺省 1；0 等于关掉方向光（只剩环境光）。 */
  readonly intensity?: number;
}

/**
 * 可选半球环境光（W-250 · B7，纯表现层）：按法线的世界 Y 分量在天顶色与地面色之间线性混合，
 * 给背光墙面/侧面加一层方向性渐变，不改变已有的均匀环境光与方向光语义。
 *
 * 缺省强度 1；`intensity: 0` 与「不启用本项」**数学等价**（混合色 × 0 ≡ 0）。
 */
export interface HemisphereLight {
  /** 天顶色（法线朝 +Y），每通道 0..1；缺省 `[1, 1, 1]`。 */
  readonly sky?: LightColor;
  /** 地面色（法线朝 -Y），每通道 0..1；缺省 `[0, 0, 0]`。 */
  readonly ground?: LightColor;
  /** 强度 0..2；缺省 1；0 ＝ 不产生任何效果（与不启用等价）。 */
  readonly intensity?: number;
}

/** 一盏灯的完整描述：环境光 ＋（可选）一个方向光 ＋（可选）半球光。字段可省，省略取各自缺省值。 */
export interface LightRig {
  /** 环境光，每通道 0..1；缺省 `[1, 1, 1]`（满白＝不压暗；单给方向光无效）。 */
  readonly ambient?: LightColor;
  /** 缺省或 `null` ＝ 没有方向光。 */
  readonly directional?: DirectionalLight | null;
  /**
   * 可选半球环境光（W-250 新增）：缺省/`null` ＝ **不启用**，渲染结果与加入本字段之前**逐字节相同**。
   * 纯表现层，不进 GameState / ENSO snapshot / replay / checksum。
   */
  readonly hemisphere?: HemisphereLight | null;
}

/**
 * 渲染开关（W-211 接入入口用；本单只冻结类型，不改渲染器）：
 * `options.lighting` 缺省/`undefined`/`null` = 无光路径，逐字节回改前基线；
 * `{}` = 中性灯（q=1）逐字节等于基线；不进入 RenderFrame/GameState/Level/存档/replay。
 */
export interface RenderOptions {
  readonly lighting?: LightRig | null;
}

export const JANUARY_3D_RIG_CONTRACT_VERSION = 'january-3d-lighting/1';

/** W-210 冻结的 3D rig uniform 名（W-211 GLSL 必须使用，不得重命名）。 */
export const JANUARY_3D_RIG_UNIFORMS = Object.freeze({
  enabled: 'uRigEnabled',
  ambient: 'uRigAmbient',
  direction: 'uRigDirection',
  color: 'uRigColor',
} as const);

/**
 * W-250 新增：半球环境光的 uniform 名。
 *
 * 与 W-210 冻结的四个名**并列但不混入**——既有四个名与既有断言保持原样；
 * 关闭时 `uHemiEnabled = 0`，GLSL 整段跳过，旧路径像素不变。
 */
export const JANUARY_3D_HEMISPHERE_UNIFORMS = Object.freeze({
  enabled: 'uHemiEnabled',
  sky: 'uHemiSky',
  ground: 'uHemiGround',
} as const);

/** `prepareLighting3D` 的输出：纯 JS 浮点数（无 2D Q16 定点）；W-211 直接传 uniform。 */
export interface PreparedDirectionalLight3D {
  /** 通过单位向量校验的原始三维方向（|‖v‖−1|≤0.001）；GLSL/参考数学对其归一化。 */
  readonly direction: readonly [number, number, number];
  /** `color × intensity`，每通道 0..2（0 = 关掉方向光）。 */
  readonly color: readonly [number, number, number];
}

export interface PreparedHemisphereLight3D {
  /** 天顶色 × intensity，每通道 0..2。 */
  readonly sky: readonly [number, number, number];
  /** 地面色 × intensity，每通道 0..2。 */
  readonly ground: readonly [number, number, number];
}

export interface PreparedLighting3D {
  /** 环境光系数，每通道 0..1（保留输入值，不乘 0.65 等旧常量）。 */
  readonly ambient: readonly [number, number, number];
  /** `null` ＝ 没有方向光。 */
  readonly directional: PreparedDirectionalLight3D | null;
  /**
   * 半球光；**不启用时该键不出现**（条件展开，保证旧输出对象形状与 W-210/W-211 逐字段一致）。
   * 需要判断是否启用请用 `lighting.hemisphere ?? null`。
   */
  readonly hemisphere?: PreparedHemisphereLight3D | null;
}

const NEUTRAL_COLOR: LightColor = [1, 1, 1];
const DARKEST_COLOR: LightColor = [0, 0, 0];
const DIRECTION_TOLERANCE = 1e-3;
// 与「|‖v‖ − 1| ≤ 1e-3」在实数域等价（两边非负，平方后比较），校验不用开方。
const NORM_SQUARE_MIN = (1 - DIRECTION_TOLERANCE) ** 2;
const NORM_SQUARE_MAX = (1 + DIRECTION_TOLERANCE) ** 2;
const DIRECTION_COMPONENT_LIMIT = 1 + DIRECTION_TOLERANCE;

function failType(message: string): never {
  throw new TypeError(`LightRig：${message}`);
}

function failRange(message: string, ...received: number[]): never {
  throw new RangeError(`LightRig：${message}，收到 ${received.map(String).join(', ')}`);
}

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

function canonicalZero(value: number): number {
  return value === 0 ? 0 : value;
}

function readFinite(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number') failType(`${path} 必须是数字，收到 ${describeValue(value)}`);
  if (!Number.isFinite(value)) failRange(`${path} 必须是有限数`, value);
  if (value < min || value > max) failRange(`${path} 必须在 ${min}..${max}`, value);
  return canonicalZero(value);
}

function readTriple(value: unknown, path: string, min: number, max: number): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) failType(`${path} 必须是长度 3 的数组，收到 ${describeValue(value)}`);
  const first = readFinite(value[0], `${path}[0]`, min, max);
  const second = readFinite(value[1], `${path}[1]`, min, max);
  const third = readFinite(value[2], `${path}[2]`, min, max);
  return [first, second, third];
}

/**
 * 把任意非零 3D 向量归一化成 `direction` 可直接使用的单位向量。
 * 只允许在声明期/CLI 解析期调用；**渲染热路径不得调用**。
 * @throws {TypeError} x/y/z 不是数字
 * @throws {RangeError} 分量不是有限数，或零向量（x/y/z 全为 0）
 */
export function directionFrom(x: number, y: number, z: number): readonly [number, number, number] {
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
  return [
    canonicalZero(nx / length),
    canonicalZero(ny / length),
    canonicalZero(nz / length),
  ];
}

/**
 * 校验并准备一盏 3D 灯：`options.lighting` → W-211 uniform 值的唯一入口。
 *
 * - `undefined` / `null` → 返回 `null`：无光路径，渲染器必须整段跳过 rig 分支
 *   （画面与不传 lighting 时逐字节相同）。
 * - 其余 → 返回冻结的 `PreparedLighting3D`；字段可省，省略取缺省值。
 * - 失败关闭：类型错 `TypeError`，数值错 `RangeError`（含 NaN/Inf、越界、非单位、零向量）；
 *   不会静默回退成无光；未知字段同样 `TypeError`（拼错的字段不会被忽略）。
 *
 * 校验顺序：顶层对象/未知键 → ambient → directional 类型/未知键 → direction（必填→三元组→零向量→单位）
 * → color → intensity → hemisphere 类型/未知键 → sky → ground → intensity。
 *
 * @throws {TypeError} 非对象、未知字段、ambient/color 为 null、三元组长度≠3、成员非数字、缺 direction、intensity 非数字
 * @throws {RangeError} 数值非有限/越界、方向非单位向量、方向 x/y/z 全零
 */
export function prepareLighting3D(value: unknown): PreparedLighting3D | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) failType(`必须是 LightRig 对象或 null，收到 ${describeValue(value)}`);
  const rig = value as Record<string, unknown>;
  rejectUnknownKeys(rig, '', ['ambient', 'directional', 'hemisphere']);

  const ambient = readTriple(rig.ambient === undefined ? NEUTRAL_COLOR : rig.ambient, 'ambient', 0, 1);
  const ambientPrepared: [number, number, number] = [ambient[0], ambient[1], ambient[2]];

  let directional: PreparedDirectionalLight3D | null = null;
  const lightValue = rig.directional;
  if (lightValue !== undefined && lightValue !== null) {
    if (typeof lightValue !== 'object' || Array.isArray(lightValue)) {
      failType(`directional 必须是 DirectionalLight 对象或 null，收到 ${describeValue(lightValue)}`);
    }
    const light = lightValue as Record<string, unknown>;
    rejectUnknownKeys(light, 'directional', ['direction', 'color', 'intensity']);

    if (light.direction === undefined) failType('directional.direction 必填——一个方向光不能没有方向');
    const [dirX, dirY, dirZ] = readTriple(
      light.direction,
      'directional.direction',
      -DIRECTION_COMPONENT_LIMIT,
      DIRECTION_COMPONENT_LIMIT,
    );
    if (dirX === 0 && dirY === 0 && dirZ === 0) {
      failRange('directional.direction 是零向量（x/y/z 不能全为 0）；任意方向请先用 directionFrom(x, y, z) 归一化', dirX, dirY, dirZ);
    }
    const normSquare = dirX * dirX + dirY * dirY + dirZ * dirZ;
    if (normSquare < NORM_SQUARE_MIN || normSquare > NORM_SQUARE_MAX) {
      failRange(
        'directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y, z) 归一化',
        dirX,
        dirY,
        dirZ,
      );
    }

    const color = readTriple(light.color === undefined ? NEUTRAL_COLOR : light.color, 'directional.color', 0, 1);
    const intensity = light.intensity === undefined ? 1 : readFinite(light.intensity, 'directional.intensity', 0, 2);
    directional = Object.freeze({
      direction: Object.freeze([dirX, dirY, dirZ] as const),
      color: Object.freeze([
        canonicalZero(color[0] * intensity),
        canonicalZero(color[1] * intensity),
        canonicalZero(color[2] * intensity),
      ] as const),
    });
  }

  let hemisphere: PreparedHemisphereLight3D | null = null;
  const hemiValue = rig.hemisphere;
  if (hemiValue !== undefined && hemiValue !== null) {
    if (typeof hemiValue !== 'object' || Array.isArray(hemiValue)) {
      failType(`hemisphere 必须是 HemisphereLight 对象或 null，收到 ${describeValue(hemiValue)}`);
    }
    const hemi = hemiValue as Record<string, unknown>;
    rejectUnknownKeys(hemi, 'hemisphere', ['sky', 'ground', 'intensity']);
    const sky = readTriple(hemi.sky === undefined ? NEUTRAL_COLOR : hemi.sky, 'hemisphere.sky', 0, 1);
    const ground = readTriple(hemi.ground === undefined ? DARKEST_COLOR : hemi.ground, 'hemisphere.ground', 0, 1);
    const hemiIntensity = hemi.intensity === undefined ? 1 : readFinite(hemi.intensity, 'hemisphere.intensity', 0, 2);
    hemisphere = Object.freeze({
      sky: Object.freeze([
        canonicalZero(sky[0] * hemiIntensity),
        canonicalZero(sky[1] * hemiIntensity),
        canonicalZero(sky[2] * hemiIntensity),
      ] as const),
      ground: Object.freeze([
        canonicalZero(ground[0] * hemiIntensity),
        canonicalZero(ground[1] * hemiIntensity),
        canonicalZero(ground[2] * hemiIntensity),
      ] as const),
    });
  }

  return Object.freeze({
    ambient: Object.freeze(ambientPrepared),
    directional,
    // 条件展开：不启用时不出现该键，保持与 W-210/W-211 冻结输出逐字段一致
    ...(hemisphere === null ? {} : { hemisphere }),
  });
}

/**
 * 3D rig 参考数学（与冻结公式同式，供黄金向量/离线复算与 W-211 开发自检用）：
 *
 *   rigDiffuse = max(dot(normalize(N), normalize(L)), 0)
 *   hemiMix    = dot(normalize(N), +Y) × 0.5 + 0.5        // 朝上 1、朝下 0
 *   hemi       = ground + (sky − ground) × hemiMix          // 均已乘 intensity；未启用时 hemi = 0
 *   q = min(vec3(1), ambient + directional.color × intensity × rigDiffuse + hemi)
 *   unlit 或 PreparedLighting3D 为 null → q = [1, 1, 1]
 *
 * 渲染热路径仍以 GLSL shader 为准（W-211）；本函数不读 uniform、不做动画/相机。
 * 完整着色顺序：`color = (base.rgb * light) * q + emissive.rgb`，fog 在 q 之后；emissive 不被 q 压暗。
 *
 * @throws {TypeError} normal 不是长度 3 的有限数数组
 * @throws {RangeError} normal 为零向量，或 prepared directional.direction 为零向量
 */
export function evaluateRigFactor(
  normal: readonly [number, number, number],
  lighting: PreparedLighting3D | null,
  unlit = false,
): readonly [number, number, number] {
  if (!Array.isArray(normal) || normal.length !== 3
    || normal.some(component => typeof component !== 'number' || !Number.isFinite(component))) {
    throw new TypeError('evaluateRigFactor：normal 必须是长度 3 的有限数数组');
  }
  const [nx, ny, nz] = normal;
  const normalLength = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (normalLength === 0) throw new RangeError('evaluateRigFactor：normal 不能是零向量');

  if (lighting === null || unlit) {
    return Object.freeze([1, 1, 1] as const);
  }

  const ambient = lighting.ambient;
  const directional = lighting.directional;
  const hemisphere = lighting.hemisphere ?? null;
  let diffuse = 0;
  if (directional !== null) {
    const [lx, ly, lz] = directional.direction;
    const directionLength = Math.sqrt(lx * lx + ly * ly + lz * lz);
    if (directionLength === 0) throw new RangeError('evaluateRigFactor：prepared lighting.directional.direction 不能是零向量');
    const dot = (nx * lx + ny * ly + nz * lz) / (normalLength * directionLength);
    diffuse = Math.max(dot, 0);
  }

  // 半球混合因子：法线朝上（+Y）为 1，朝下为 0；未启用时恒 0，加法项 ≡ 0（与旧式数学等价）
  const hemiMix = hemisphere === null ? 0 : (ny / normalLength) * 0.5 + 0.5;
  const q = [0, 1, 2].map((index) => {
    const ambientTerm = ambient[index]!;
    const directionalTerm = directional === null ? 0 : directional.color[index]! * diffuse;
    const hemiTerm = hemisphere === null
      ? 0
      : hemisphere.ground[index]! + (hemisphere.sky[index]! - hemisphere.ground[index]!) * hemiMix;
    return canonicalZero(Math.min(1, ambientTerm + directionalTerm + hemiTerm));
  });
  return Object.freeze([q[0]!, q[1]!, q[2]!] as const);
}
