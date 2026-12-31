/**
 * 光照契约黄金向量（W-203 冻结件；**不要手改**）
 *
 * - 61 条校验/量化向量：rig 字面量 → PreparedLighting，或应当抛出的错误（类型＋原文）。
 * - 10 条 directionFrom 向量。
 * - 22 条每像素向量：PreparedLighting ＋ 画布尺寸 ＋ 像素 ＋ 输入 RGBA → 输出 RGBA。
 *
 * 期望值来源：有效样例由独立 BigInt 精确有理数 oracle 复算对平后冻结；错误样例冻结错误类型与原文。
 * 两款引擎的实现都必须逐条通过（scripts/lib/lighting-contract-kit.mjs 的 runXxxVectors）。
 * 重新生成与复核方法见 docs/光照-第一束光.md §七。
 */

export const VECTORS_SCHEMA = 'lighting-contract-vectors/1';

export const PREPARE_VECTORS = Object.freeze([
  {
    name: 'v-empty-rig-is-neutral',
    rig: {},
    expect: { ambient: [256, 256, 256], directional: null },
  },
  {
    name: 'v-ambient-only',
    rig: { ambient: [0.5, 0.25, 1] },
    expect: { ambient: [128, 64, 256], directional: null },
  },
  {
    name: 'v-ambient-floor',
    rig: { ambient: [0.999, 0.001, 0.5] },
    expect: { ambient: [255, 0, 128], directional: null },
  },
  {
    name: 'v-ambient-zero',
    rig: { ambient: [0, 0, 0] },
    expect: { ambient: [0, 0, 0], directional: null },
  },
  {
    name: 'v-ambient-negative-zero-normalised',
    rig: { ambient: [-0, 1, -0] },
    expect: { ambient: [0, 256, 0], directional: null },
  },
  {
    name: 'v-directional-null-with-ambient',
    rig: { ambient: [0.5, 0.5, 0.5], directional: null },
    expect: { ambient: [128, 128, 128], directional: null },
  },
  {
    name: 'v-directional-right-defaults',
    rig: {
      directional: { direction: [1, 0, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-directional-up',
    rig: {
      directional: { direction: [0, -1, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 0, dirY: -65536, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-directional-left-negative-zero-y',
    rig: {
      directional: { direction: [-1, -0, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: -65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-directional-diagonal',
    rig: {
      directional: { direction: [0.7071067811865475, -0.7071067811865475, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 46341, dirY: -46341, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-directional-z-tilt-uses-xy',
    rig: {
      directional: { direction: [0.6, 0, 0.8] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-directional-tilt-renormalises-xy',
    rig: {
      directional: { direction: [0.48, -0.64, 0.6] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 39322, dirY: -52429, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-intensity-two-color-half',
    rig: {
      directional: { direction: [1, 0, 0], color: [0.5, 0.25, 1], intensity: 2 },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 128, 512] },
    },
  },
  {
    name: 'v-intensity-zero',
    rig: {
      directional: { direction: [1, 0, 0], intensity: 0 },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [0, 0, 0] },
    },
  },
  {
    name: 'v-intensity-fraction-color-omitted',
    rig: {
      directional: { direction: [1, 0, 0], intensity: 0.5 },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [128, 128, 128] },
    },
  },
  {
    name: 'v-color-fraction',
    rig: {
      directional: { direction: [1, 0, 0], color: [0.3, 0.7, 0.9] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [76, 179, 230] },
    },
  },
  {
    name: 'v-color-times-intensity-single-rounding',
    rig: {
      directional: { direction: [1, 0, 0], color: [0.9, 0.1, 0.33], intensity: 0.7 },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [161, 17, 59] },
    },
  },
  {
    name: 'v-evening-light',
    rig: {
      ambient: [0.6, 0.6, 0.7],
      directional: { direction: [0.7071067811865475, -0.7071067811865475, 0], color: [1, 0.95, 0.8], intensity: 0.8 },
    },
    expect: {
      ambient: [153, 153, 179],
      directional: { dirX: 46341, dirY: -46341, scale: [204, 194, 163] },
    },
  },
  {
    name: 'v-direction-tolerance-lower-edge',
    rig: {
      directional: { direction: [0.999, 0, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-direction-tolerance-upper-edge',
    rig: {
      directional: { direction: [1.0009, 0, 0] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-tiny-positive-xy-still-2d',
    rig: {
      directional: { direction: [4e-8, 0, 1] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'v-tiny-negative-xy-still-2d',
    rig: {
      directional: { direction: [-4e-8, 0, 1] },
    },
    expect: {
      ambient: [256, 256, 256],
      directional: { dirX: -65536, dirY: 0, scale: [256, 256, 256] },
    },
  },
  {
    name: 'e-lighting-number',
    rig: 1,
    expect: { error: 'TypeError', message: 'LightRig：必须是 LightRig 对象或 null，收到 1' },
  },
  {
    name: 'e-lighting-string',
    rig: 'sunset',
    expect: { error: 'TypeError', message: 'LightRig：必须是 LightRig 对象或 null，收到 sunset' },
  },
  {
    name: 'e-lighting-boolean',
    rig: true,
    expect: { error: 'TypeError', message: 'LightRig：必须是 LightRig 对象或 null，收到 true' },
  },
  {
    name: 'e-lighting-array',
    rig: [],
    expect: { error: 'TypeError', message: 'LightRig：必须是 LightRig 对象或 null，收到 数组' },
  },
  {
    name: 'e-unknown-key-on-rig',
    rig: { ambent: [1, 1, 1] },
    expect: { error: 'TypeError', message: 'LightRig：ambent 不是契约字段（只认 ambient / directional；拼错的字段不会被静默忽略）' },
  },
  {
    name: 'e-unknown-key-on-directional',
    rig: {
      directional: { direction: [1, 0, 0], intensitiy: 1 },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.intensitiy 不是契约字段（只认 direction / color / intensity；拼错的字段不会被静默忽略）' },
  },
  {
    name: 'e-ambient-null',
    rig: { ambient: null },
    expect: { error: 'TypeError', message: 'LightRig：ambient 必须是长度 3 的数组，收到 null' },
  },
  {
    name: 'e-ambient-short',
    rig: { ambient: [1, 2] },
    expect: { error: 'TypeError', message: 'LightRig：ambient 必须是长度 3 的数组，收到 数组' },
  },
  {
    name: 'e-ambient-long',
    rig: { ambient: [1, 2, 3, 1] },
    expect: { error: 'TypeError', message: 'LightRig：ambient 必须是长度 3 的数组，收到 数组' },
  },
  {
    name: 'e-ambient-string',
    rig: { ambient: 'red' },
    expect: { error: 'TypeError', message: 'LightRig：ambient 必须是长度 3 的数组，收到 red' },
  },
  {
    name: 'e-ambient-member-string',
    rig: { ambient: [0, 'a', 0] },
    expect: { error: 'TypeError', message: 'LightRig：ambient[1] 必须是数字，收到 a' },
  },
  {
    name: 'e-ambient-member-null',
    rig: { ambient: [0, null, 0] },
    expect: { error: 'TypeError', message: 'LightRig：ambient[1] 必须是数字，收到 null' },
  },
  {
    name: 'e-ambient-nan',
    rig: { ambient: [0, NaN, 0] },
    expect: { error: 'RangeError', message: 'LightRig：ambient[1] 必须是有限数，收到 NaN' },
  },
  {
    name: 'e-ambient-infinity',
    rig: { ambient: [Infinity, 0, 0] },
    expect: { error: 'RangeError', message: 'LightRig：ambient[0] 必须是有限数，收到 Infinity' },
  },
  {
    name: 'e-ambient-negative',
    rig: { ambient: [-0.01, 0, 0] },
    expect: { error: 'RangeError', message: 'LightRig：ambient[0] 必须在 0..1，收到 -0.01' },
  },
  {
    name: 'e-ambient-over-one',
    rig: { ambient: [0, 1.0001, 0] },
    expect: { error: 'RangeError', message: 'LightRig：ambient[1] 必须在 0..1，收到 1.0001' },
  },
  {
    name: 'e-directional-number',
    rig: { directional: 1 },
    expect: { error: 'TypeError', message: 'LightRig：directional 必须是 DirectionalLight 对象或 null，收到 1' },
  },
  {
    name: 'e-directional-array',
    rig: { directional: [1, 0, 0] },
    expect: { error: 'TypeError', message: 'LightRig：directional 必须是 DirectionalLight 对象或 null，收到 数组' },
  },
  {
    name: 'e-direction-missing',
    rig: {
      directional: {},
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.direction 必填——一个方向光不能没有方向' },
  },
  {
    name: 'e-direction-string',
    rig: {
      directional: { direction: 'up' },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.direction 必须是长度 3 的数组，收到 up' },
  },
  {
    name: 'e-direction-short',
    rig: {
      directional: { direction: [1, 0] },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.direction 必须是长度 3 的数组，收到 数组' },
  },
  {
    name: 'e-direction-member-null',
    rig: {
      directional: { direction: [null, 1, 0] },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.direction[0] 必须是数字，收到 null' },
  },
  {
    name: 'e-direction-nan',
    rig: {
      directional: { direction: [NaN, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction[0] 必须是有限数，收到 NaN' },
  },
  {
    name: 'e-direction-infinity',
    rig: {
      directional: { direction: [Infinity, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction[0] 必须是有限数，收到 Infinity' },
  },
  {
    name: 'e-direction-component-too-large',
    rig: {
      directional: { direction: [2, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction[0] 必须在 -1.001..1.001，收到 2' },
  },
  {
    name: 'e-direction-zero-vector',
    rig: {
      directional: { direction: [0, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y) 归一化，收到 0, 0, 0' },
  },
  {
    name: 'e-direction-not-unit-half',
    rig: {
      directional: { direction: [0.5, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y) 归一化，收到 0.5, 0, 0' },
  },
  {
    name: 'e-direction-not-unit-too-long',
    rig: {
      directional: { direction: [1.0009, 1.0009, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y) 归一化，收到 1.0009, 1.0009, 0' },
  },
  {
    name: 'e-direction-under-tolerance',
    rig: {
      directional: { direction: [0.9989, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 必须是单位向量（|‖v‖−1| ≤ 0.001）；任意方向请先用 directionFrom(x, y) 归一化，收到 0.9989, 0, 0' },
  },
  {
    name: 'e-direction-over-tolerance',
    rig: {
      directional: { direction: [1.0011, 0, 0] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction[0] 必须在 -1.001..1.001，收到 1.0011' },
  },
  {
    name: 'e-direction-z-only-is-invalid-in-2d',
    rig: {
      directional: { direction: [0, 0, 1] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 的 x/y 在 2D 引擎不能全为 0（至少一个分量绝对值 ≥ 2^-25），收到 0, 0' },
  },
  {
    name: 'e-direction-xy-below-fixed-point',
    rig: {
      directional: { direction: [2e-8, 0, 1] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.direction 的 x/y 在 2D 引擎不能全为 0（至少一个分量绝对值 ≥ 2^-25），收到 2e-8, 0' },
  },
  {
    name: 'e-intensity-string',
    rig: {
      directional: { direction: [1, 0, 0], intensity: '1' },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.intensity 必须是数字，收到 1' },
  },
  {
    name: 'e-intensity-null',
    rig: {
      directional: { direction: [1, 0, 0], intensity: null },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.intensity 必须是数字，收到 null' },
  },
  {
    name: 'e-intensity-nan',
    rig: {
      directional: { direction: [1, 0, 0], intensity: NaN },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.intensity 必须是有限数，收到 NaN' },
  },
  {
    name: 'e-intensity-negative',
    rig: {
      directional: { direction: [1, 0, 0], intensity: -0.001 },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.intensity 必须在 0..2，收到 -0.001' },
  },
  {
    name: 'e-intensity-over-two',
    rig: {
      directional: { direction: [1, 0, 0], intensity: 2.001 },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.intensity 必须在 0..2，收到 2.001' },
  },
  {
    name: 'e-color-over-one',
    rig: {
      directional: { direction: [1, 0, 0], color: [0, 0, 2] },
    },
    expect: { error: 'RangeError', message: 'LightRig：directional.color[2] 必须在 0..1，收到 2' },
  },
  {
    name: 'e-color-null',
    rig: {
      directional: { direction: [1, 0, 0], color: null },
    },
    expect: { error: 'TypeError', message: 'LightRig：directional.color 必须是长度 3 的数组，收到 null' },
  },
]);

export const DIRECTION_FROM_VECTORS = Object.freeze([
  { name: 'd-from-one-minus-one', args: [1, -1], expect: [0.7071067811865475, -0.7071067811865475, 0] },
  { name: 'd-from-three-four', args: [3, 4], expect: [0.6, 0.8, 0] },
  { name: 'd-from-unit-x', args: [1, 0], expect: [1, 0, 0] },
  { name: 'd-from-with-z', args: [1, 2, 2], expect: [0.3333333333333333, 0.6666666666666666, 0.6666666666666666] },
  { name: 'd-from-huge', args: [1e+300, 1e+300, 0], expect: [0.7071067811865475, 0.7071067811865475, 0] },
  {
    name: 'd-from-zero-vector',
    args: [0, 0],
    expect: { error: 'RangeError', message: 'directionFrom：零向量没有方向，至少给一个非零分量，收到 0, 0, 0' },
  },
  {
    name: 'd-from-zero-vector-3d',
    args: [0, 0, 0],
    expect: { error: 'RangeError', message: 'directionFrom：零向量没有方向，至少给一个非零分量，收到 0, 0, 0' },
  },
  {
    name: 'd-from-nan',
    args: [NaN, 1],
    expect: { error: 'RangeError', message: 'directionFrom：x/y/z 必须是有限数，收到 NaN' },
  },
  {
    name: 'd-from-infinity',
    args: [Infinity, 0],
    expect: { error: 'RangeError', message: 'directionFrom：x/y/z 必须是有限数，收到 Infinity' },
  },
  {
    name: 'd-from-string',
    args: ['1', 1],
    expect: { error: 'TypeError', message: 'directionFrom：x/y/z 必须是数字，收到 1' },
  },
]);

export const SHADE_VECTORS = Object.freeze([
  {
    name: 's-no-direction-identity',
    width: 768,
    height: 480,
    prepared: { ambient: [256, 256, 256], directional: null },
    x: 0,
    y: 0,
    rgba: [255, 128, 7, 255],
    expect: [255, 128, 7, 255],
  },
  {
    name: 's-ambient-half-truncates',
    width: 768,
    height: 480,
    prepared: { ambient: [128, 128, 128], directional: null },
    x: 10,
    y: 10,
    rgba: [255, 128, 7, 255],
    expect: [127, 64, 3, 255],
  },
  {
    name: 's-ambient-channels-distinct',
    width: 768,
    height: 480,
    prepared: { ambient: [51, 102, 204], directional: null },
    x: 10,
    y: 10,
    rgba: [255, 255, 255, 255],
    expect: [50, 101, 203, 255],
  },
  {
    name: 's-alpha-zero-untouched',
    width: 768,
    height: 480,
    prepared: { ambient: [0, 0, 0], directional: null },
    x: 10,
    y: 10,
    rgba: [10, 20, 30, 0],
    expect: [10, 20, 30, 0],
  },
  {
    name: 's-tiny-ambient-floors-to-zero',
    width: 768,
    height: 480,
    prepared: { ambient: [1, 1, 1], directional: null },
    x: 0,
    y: 0,
    rgba: [3, 3, 3, 255],
    expect: [0, 0, 0, 255],
  },
  {
    name: 's-partial-alpha-preserved',
    width: 768,
    height: 480,
    prepared: { ambient: [128, 128, 128], directional: null },
    x: 0,
    y: 0,
    rgba: [200, 100, 50, 128],
    expect: [100, 50, 25, 128],
  },
  {
    name: 's-direction-right-dark-side',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 128, 128],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 192,
    y: 240,
    rgba: [200, 200, 200, 255],
    expect: [100, 100, 100, 255],
  },
  {
    name: 's-direction-right-centre',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 128, 128],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 384,
    y: 240,
    rgba: [200, 200, 200, 255],
    expect: [100, 100, 100, 255],
  },
  {
    name: 's-direction-right-one-past-centre',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 128, 128],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 385,
    y: 240,
    rgba: [255, 255, 255, 255],
    expect: [127, 127, 127, 255],
  },
  {
    name: 's-direction-right-mid',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 128, 128],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 480,
    y: 240,
    rgba: [255, 255, 255, 255],
    expect: [191, 191, 191, 255],
  },
  {
    name: 's-direction-right-bright-end',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 128, 128],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 767,
    y: 240,
    rgba: [200, 100, 50, 255],
    expect: [200, 100, 50, 255],
  },
  {
    name: 's-direction-right-scale-saturates-at-256',
    width: 768,
    height: 480,
    prepared: {
      ambient: [200, 200, 200],
      directional: { dirX: 65536, dirY: 0, scale: [512, 512, 512] },
    },
    x: 767,
    y: 240,
    rgba: [200, 100, 50, 255],
    expect: [200, 100, 50, 255],
  },
  {
    name: 's-direction-up-top-row',
    width: 768,
    height: 480,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 0, dirY: -65536, scale: [256, 256, 256] },
    },
    x: 384,
    y: 0,
    rgba: [255, 255, 255, 255],
    expect: [159, 159, 159, 255],
  },
  {
    name: 's-direction-up-bottom-row-clamps-to-zero',
    width: 768,
    height: 480,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 0, dirY: -65536, scale: [256, 256, 256] },
    },
    x: 384,
    y: 479,
    rgba: [255, 255, 255, 255],
    expect: [0, 0, 0, 255],
  },
  {
    name: 's-direction-down-never-saturates',
    width: 768,
    height: 480,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 0, dirY: 65536, scale: [256, 256, 256] },
    },
    x: 384,
    y: 479,
    rgba: [255, 255, 255, 255],
    expect: [158, 158, 158, 255],
  },
  {
    name: 's-diagonal-corner-saturates',
    width: 768,
    height: 480,
    prepared: {
      ambient: [64, 64, 64],
      directional: { dirX: 46341, dirY: 46341, scale: [256, 256, 256] },
    },
    x: 767,
    y: 479,
    rgba: [123, 45, 67, 255],
    expect: [123, 45, 67, 255],
  },
  {
    name: 's-diagonal-opposite-corner-zero',
    width: 768,
    height: 480,
    prepared: {
      ambient: [64, 64, 64],
      directional: { dirX: 46341, dirY: 46341, scale: [256, 256, 256] },
    },
    x: 0,
    y: 0,
    rgba: [123, 45, 67, 255],
    expect: [30, 11, 16, 255],
  },
  {
    name: 's-scale-coloured',
    width: 768,
    height: 480,
    prepared: {
      ambient: [128, 64, 0],
      directional: { dirX: 65536, dirY: 0, scale: [0, 128, 256] },
    },
    x: 576,
    y: 100,
    rgba: [255, 255, 255, 255],
    expect: [127, 127, 127, 255],
  },
  {
    name: 's-direction-fractional-far-pixel',
    width: 768,
    height: 480,
    prepared: {
      ambient: [100, 100, 100],
      directional: { dirX: 46341, dirY: -46341, scale: [200, 150, 100] },
    },
    x: 700,
    y: 60,
    rgba: [250, 200, 150, 255],
    expect: [250, 185, 111, 255],
  },
  {
    name: 's-odd-canvas-right-of-centre',
    width: 5,
    height: 3,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 3,
    y: 1,
    rgba: [255, 255, 255, 255],
    expect: [50, 50, 50, 255],
  },
  {
    name: 's-odd-canvas-left-of-centre',
    width: 5,
    height: 3,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 2,
    y: 1,
    rgba: [255, 255, 255, 255],
    expect: [0, 0, 0, 255],
  },
  {
    name: 's-one-by-one-canvas',
    width: 1,
    height: 1,
    prepared: {
      ambient: [0, 0, 0],
      directional: { dirX: 65536, dirY: 0, scale: [256, 256, 256] },
    },
    x: 0,
    y: 0,
    rgba: [255, 255, 255, 255],
    expect: [0, 0, 0, 255],
  },
]);
