/**
 * 最小软件 Canvas2D + PNG 编码（W-160 占位场景出图用，纯 Node，无新依赖）
 *
 * 实现 December 与 November 公开 `MinimalCanvasRenderingContext2D` 中渲染器会用到的
 * 2D 成员（含 `setTransform`/`lineWidth`/`imageSmoothingEnabled`）；它是**画布后端**，
 * 不是渲染器替身——画面由真实 `render(ctx, state)` / `engine.render(canvas)` 画出来。
 * 只支持轴对齐变换；两个引擎的公开渲染器都不使用旋转。
 */

import { deflateSync } from 'node:zlib';

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const gray = clampByte(l * 255);
    return { r: gray, g: gray, b: gray };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t0) => {
    let t = t0;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: clampByte(channel(hue + 1 / 3) * 255),
    g: clampByte(channel(hue) * 255),
    b: clampByte(channel(hue - 1 / 3) * 255),
  };
}

function parseColor(input) {
  if (typeof input !== 'string') return { r: 0, g: 0, b: 0, a: 1 };
  const text = input.trim().toLowerCase();
  if (text.startsWith('#')) {
    const hex = text.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
  }
  const fn = text.match(/^(rgba?|hsla?)\(([^)]+)\)$/);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    const num = (value, fallback = 0) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const alpha = parts[3] !== undefined ? Math.max(0, Math.min(1, num(parts[3], 1))) : 1;
    if (fn[1].startsWith('rgb')) {
      return { r: clampByte(num(parts[0])), g: clampByte(num(parts[1])), b: clampByte(num(parts[2])), a: alpha };
    }
    const { r, g, b } = hslToRgb(num(parts[0]), num(parts[1]) / 100, num(parts[2]) / 100);
    return { r, g, b, a: alpha };
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

export function createSoftwareCanvas(width, height) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const canvas = { width, height };

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    font: '12px monospace',
    globalAlpha: 1,
    lineWidth: 1,
    imageSmoothingEnabled: false,
    _transform: { a: 1, d: 1, e: 0, f: 0 },
    _stack: [],
    _path: [],
    _subpath: null,

    save() {
      this._stack.push({
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        font: this.font,
        globalAlpha: this.globalAlpha,
        lineWidth: this.lineWidth,
        imageSmoothingEnabled: this.imageSmoothingEnabled,
        transform: { ...this._transform },
      });
    },
    restore() {
      const saved = this._stack.pop();
      if (!saved) return;
      this.fillStyle = saved.fillStyle;
      this.strokeStyle = saved.strokeStyle;
      this.font = saved.font;
      this.globalAlpha = saved.globalAlpha;
      this.lineWidth = saved.lineWidth;
      this.imageSmoothingEnabled = saved.imageSmoothingEnabled;
      this._transform = saved.transform;
    },
    /**
     * Canvas2D `setTransform`：只支持轴对齐（a/d/e/f），b/c 保留但不参与栅格化——
     * December/November 公开渲染器都不用旋转；November 的 `render` 开头会 resetTransform。
     */
    setTransform(a, b, c, d, e, f) {
      this._transform = { a: a ?? 1, b: b ?? 0, c: c ?? 0, d: d ?? 1, e: e ?? 0, f: f ?? 0 };
    },
    translate(x, y) {
      this._transform.e += this._transform.a * x;
      this._transform.f += this._transform.d * y;
    },
    scale(x, y) {
      this._transform.a *= x;
      this._transform.d *= y;
    },
    clearRect(x, y, w, h) {
      const rect = deviceRect(this._transform, x, y, w, h);
      for (let py = rect.y0; py <= rect.y1; py += 1) {
        for (let px = rect.x0; px <= rect.x1; px += 1) {
          if (px < 0 || py < 0 || px >= width || py >= height) continue;
          const offset = (py * width + px) * 4;
          pixels[offset] = 0;
          pixels[offset + 1] = 0;
          pixels[offset + 2] = 0;
          pixels[offset + 3] = 0;
        }
      }
    },
    fillRect(x, y, w, h) {
      const color = parseColor(this.fillStyle);
      const rect = deviceRect(this._transform, x, y, w, h);
      const alpha = this.globalAlpha;
      for (let py = rect.y0; py <= rect.y1; py += 1) {
        for (let px = rect.x0; px <= rect.x1; px += 1) blendPixel(pixels, width, height, px, py, color, alpha);
      }
    },
    strokeRect(x, y, w, h) {
      const color = parseColor(this.strokeStyle);
      const rect = deviceRect(this._transform, x, y, w, h);
      drawLine(pixels, width, height, rect.x0, rect.y0, rect.x1, rect.y0, color, this.globalAlpha);
      drawLine(pixels, width, height, rect.x1, rect.y0, rect.x1, rect.y1, color, this.globalAlpha);
      drawLine(pixels, width, height, rect.x1, rect.y1, rect.x0, rect.y1, color, this.globalAlpha);
      drawLine(pixels, width, height, rect.x0, rect.y1, rect.x0, rect.y0, color, this.globalAlpha);
    },
    beginPath() {
      this._path = [];
      this._subpath = null;
    },
    moveTo(x, y) {
      this._subpath = { points: [{ x, y }], closed: false };
      this._path.push(this._subpath);
    },
    lineTo(x, y) {
      if (!this._subpath) {
        this._subpath = { points: [{ x, y }], closed: false };
        this._path.push(this._subpath);
        return;
      }
      this._subpath.points.push({ x, y });
    },
    closePath() {
      if (this._subpath) this._subpath.closed = true;
    },
    fill() {
      const color = parseColor(this.fillStyle);
      for (const subpath of this._path) fillPolygon(pixels, width, height, this._transform, subpath.points, color, this.globalAlpha);
    },
    stroke() {
      const color = parseColor(this.strokeStyle);
      for (const subpath of this._path) {
        const points = subpath.points;
        if (points.length < 2) continue;
        for (let i = 0; i < points.length - 1; i += 1) {
          const a = toDevice(this._transform, points[i]);
          const b = toDevice(this._transform, points[i + 1]);
          drawLine(pixels, width, height, a.x, a.y, b.x, b.y, color, this.globalAlpha);
        }
        if (subpath.closed) {
          const a = toDevice(this._transform, points[points.length - 1]);
          const b = toDevice(this._transform, points[0]);
          drawLine(pixels, width, height, a.x, a.y, b.x, b.y, color, this.globalAlpha);
        }
      }
    },
    fillText() { /* headless 出图不栅格化文字（HUD 占位条仍可见） */ },
    drawImage() { /* 占位场景无图集资源；需要贴图时由真实渲染路径使用浏览器 canvas */ },
  };

  return { canvas, ctx, pixels };
}

function toDevice(transform, point) {
  return { x: point.x * transform.a + transform.e, y: point.y * transform.d + transform.f };
}

function deviceRect(transform, x, y, w, h) {
  const p0 = toDevice(transform, { x, y });
  const p1 = toDevice(transform, { x: x + w, y: y + h });
  return {
    x0: Math.max(0, Math.floor(Math.min(p0.x, p1.x))),
    x1: Math.min(Math.ceil(Math.max(p0.x, p1.x)) - 1, Math.ceil(Math.max(p0.x, p1.x))),
    y0: Math.max(0, Math.floor(Math.min(p0.y, p1.y))),
    y1: Math.min(Math.ceil(Math.max(p0.y, p1.y)) - 1, Math.ceil(Math.max(p0.y, p1.y))),
  };
}

function blendPixel(pixels, width, height, x, y, color, alpha) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const sourceAlpha = color.a * alpha;
  if (sourceAlpha <= 0) return;
  const offset = (y * width + x) * 4;
  const destAlpha = pixels[offset + 3] / 255;
  const outAlpha = sourceAlpha + destAlpha * (1 - sourceAlpha);
  const mix = (src, dst) => (src * sourceAlpha + dst * destAlpha * (1 - sourceAlpha)) / outAlpha;
  pixels[offset] = clampByte(mix(color.r, pixels[offset]));
  pixels[offset + 1] = clampByte(mix(color.g, pixels[offset + 1]));
  pixels[offset + 2] = clampByte(mix(color.b, pixels[offset + 2]));
  pixels[offset + 3] = clampByte(outAlpha * 255);
}

function fillPolygon(pixels, width, height, transform, points, color, alpha) {
  if (points.length < 3) return;
  const device = points.map(point => toDevice(transform, point));
  const minY = Math.min(...device.map(point => point.y));
  const maxY = Math.max(...device.map(point => point.y));
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(height - 1, Math.ceil(maxY));
  for (let y = yStart; y <= yEnd; y += 1) {
    const sampleY = y + 0.5;
    const crossings = [];
    for (let i = 0; i < device.length; i += 1) {
      const first = device[i];
      const second = device[(i + 1) % device.length];
      if ((first.y <= sampleY && second.y > sampleY) || (second.y <= sampleY && first.y > sampleY)) {
        const t = (sampleY - first.y) / (second.y - first.y);
        crossings.push(first.x + t * (second.x - first.x));
      }
    }
    crossings.sort((left, right) => left - right);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const x0 = Math.max(0, Math.ceil(crossings[i] - 0.5));
      const x1 = Math.min(width - 1, Math.floor(crossings[i + 1] - 0.5));
      for (let x = x0; x <= x1; x += 1) blendPixel(pixels, width, height, x, y, color, alpha);
    }
  }
}

function drawLine(pixels, width, height, x0, y0, x1, y1, color, alpha) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    blendPixel(pixels, width, height, Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), color, alpha);
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

/** RGBA 像素缓冲 → PNG（8-bit RGBA，确定性输出）。 */
export function encodePng(pixels, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
