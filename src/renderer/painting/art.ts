export type Scene = 'lake' | 'coast' | 'meadow';
export interface Art {
  scene: Scene;
  ctx: OffscreenCanvasRenderingContext2D;
  dayImg: ImageBitmap;
  nightImg: ImageBitmap;
}
export interface Brush {
  x: number;
  y: number;
  vx: number;
}
export interface Painting {
  draw(seconds: number, dusk: 0 | 1): void;
  move(point: Brush | null): void;
  tap(x: number, y: number): void;
}
export type Ink = OffscreenCanvasRenderingContext2D;
export type Fill = string | CanvasGradient;
export function need<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Painting resource unavailable');
  return value;
}
export function read<T>(value: T | undefined): T {
  if (value === undefined) throw new RangeError('Outside the painting grid');
  return value;
}
export function context(canvas: OffscreenCanvas) {
  return need(canvas.getContext('2d'));
}
const { min, max } = Math;
export const TAU = 2 * Math.PI;
export const clamp = (v: number, l = 0, h = 1) => max(l, min(h, v));
export const mix = (a: number, b: number, f: number) => a + (b - a) * f;
// Exact critically damped response for a constant target over one frame.
// Pausing, missing a frame or changing the display rate cannot add energy.
export function spring(frequency: number, value?: number) {
  let velocity = 0;
  return (target: number, seconds: number) => {
    value ??= target;
    const offset = value - target;
    const slope = velocity + frequency * offset;
    const decay = Math.exp(-frequency * seconds);
    velocity = (velocity - frequency * slope * seconds) * decay;
    value = target + (offset + seconds * slope) * decay;
    return value;
  };
}
export function rng(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
export function layer(w: number, h: number) {
  return context(new OffscreenCanvas(w, h));
}
// Keep one-time pigment sampling on the CPU. The output and animated layers
// still use accelerated contexts and never have to change their storage mode.
export function extract(img: ImageBitmap, x: number, y: number, w: number, h: number) {
  const c = need(new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }));
  c.drawImage(img, -x, -y);
  return c.getImageData(0, 0, w, h).data;
}
export function dot(
  c: Ink,
  x: number,
  y: number,
  rx: number,
  ry: number,
  angle: number,
  color: Fill,
) {
  c.fillStyle = color;
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, TAU);
  c.fill();
}
export function stroke(c: Ink, x: number, y: number, a: number, b: number, w: number, color: Fill) {
  c.strokeStyle = color;
  c.lineWidth = w;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(a, b);
  c.stroke();
}

const smooth = (t: number) => {
  t = clamp(t);
  return t * t * (3 - 2 * t);
};
export const smoothBand = (a: number, b: number, t: number) => smooth((t - a) / (b - a));
export const sq = (n: number) => n * n;
export const mod = (n: number, d: number) => ((n % d) + d) % d;
