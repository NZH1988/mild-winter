declare module '*/software-canvas.mjs' {
  export function createSoftwareCanvas(width: number, height: number): {
    canvas: { width: number; height: number };
    ctx: any;
    pixels: Uint8ClampedArray;
  };
  export function encodePng(pixels: Uint8ClampedArray, width: number, height: number): Buffer;
}
