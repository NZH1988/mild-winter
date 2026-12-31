/**
 * shared/minimal-dom · 最小 DOM 契约（W-177 · D-037 裁准收窄版）。
 *
 * 【只收这一小角】三引擎逐字相同、真实重复的最小面：
 *   - `MinimalKeyboardEvent` / `MinimalGamepad`：三份成员一字不差（原样收拢，成员零增减）；
 *   - `MinimalLoadedImage` + `loadImageElement`：三份各写一遍的「new Image() → Promise」模式收成一个显式工厂。
 *
 * 【明确不裁（D-037 禁止项，本模块不得生长）】
 *   MinimalCanvas 三态统一（Dec 无 getContext／Nov 2D／Jan WebGL+DOM 事件是合法架构差异）、
 *   2D ctx 整面统一、SpriteSheet、纹理/WebGL 管线、引擎内 PRNG、相机/投影、任何渲染框架化。
 *
 * 【形态】叶子模块：不依赖 shared 其余模块、不依赖 enso/runtime/引擎；三引擎单向引用
 *   （与 shared/canonicalize 引用方向同形）。类型零运行时；工厂是可选工具——
 *   不引用本模块的消费者完全不受影响（D-037 §三：绕过无损）。
 *
 * 【L3 边界】渲染/输入数据不进 ENSO 快照或决策输入（00 §2.2 分界 A）；
 *   本模块只做「类型契约 + 可注入加载器」，不持真值、无隐式全局状态
 *   （W-228：构造注入走 `opts.factory` 参数，无包级可变状态、无全局 setter）。
 */

/**
 * 键盘事件最小形状（三引擎现值原样，成员零增减）。
 * 三引擎原文注释分别写明各自用途（Dec/Nov 只读 code 并 preventDefault；Jan 同）。
 */
export interface MinimalKeyboardEvent {
  code: string;
  preventDefault(): void;
}

/**
 * 手柄最小形状（三引擎现值原样，成员零增减）。
 * 只读 axes 与 buttons[i].pressed。
 */
export interface MinimalGamepad {
  axes: ArrayLike<number>;
  buttons: ArrayLike<{ pressed: boolean }>;
}

/**
 * 已加载图片（D-037 ②：`MinimalLoadedImage`）。
 * 形状 = 三引擎 `MinimalImageElement` 公约（width/height/onload/onerror/src）；
 * `crossOrigin` 为可选扩展位（Jan 的 WebGL 纹理加载需要；2D 路径不设）——
 * 结构兼容三引擎自家 `MinimalImageElement`（TS 结构类型，可赋值），引擎接口签名零改动。
 */
export interface MinimalLoadedImage {
  width: number;
  height: number;
  onload: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
  src: string;
  /** 可选：Jan 纹理路径用（'anonymous'）；属引擎内扩展位，不强制三引擎设置。 */
  crossOrigin?: string;
}

/**
 * drawImage 源的最小形状（供 `MinimalCanvas2DBase` 引用）。
 * 与三引擎 `MinimalCanvasImage` 公约一致：只需要 width/height。
 */
export interface MinimalCanvasImageSource {
  readonly width: number;
  readonly height: number;
}

/**
 * （可选件，D-037 ③）2D ctx 的 15 成员交集——**可选引用类型**：
 * 只作「画布后端实现者对齐清单」，三引擎自家 ctx 接口**不改**、不继承、不约束。
 * 成员与三引擎现值交集一致（W-176 §一.2 实测）：
 * save/restore/globalAlpha/fillStyle/strokeStyle/fillRect/strokeRect/clearRect/
 * beginPath/moveTo/lineTo/stroke/translate/scale/drawImage。
 * fillStyle/strokeStyle 放宽到 string | object（与 Dec 现值同口径：DOM 侧可能是
 * CanvasGradient/CanvasPattern，仓内 tsconfig lib 无 DOM，不引 DOM 类型）。
 */
export interface MinimalCanvas2DBase {
  save(): void;
  restore(): void;
  globalAlpha: number;
  fillStyle: string | object;
  strokeStyle: string | object;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  drawImage(
    image: MinimalCanvasImageSource,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}
