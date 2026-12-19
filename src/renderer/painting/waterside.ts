import { createWind } from './wind.ts';
import {
  read,
  dot,
  extract,
  clamp,
  mix,
  rng,
  sq,
  type Art,
  type Brush,
  type Ink,
  type Fill,
} from './art.ts';
const { exp } = Math;
export type RGB = [number, number, number];
export function waterside(art: Art) {
  const { ctx, dayImg, nightImg } = art;
  const lake = art.scene === 'lake';

  const R = rng(5292),
    rand = (lo: number, hi: number) => mix(lo, hi, R());
  const state: { time: number; dusk: number; pointer: Brush | null } = {
    time: 0,
    dusk: 0,
    pointer: null,
  };
  const wind = createWind(art, state);
  const { NX, NY, bend } = wind;
  const W = 1536,
    H = 1024,
    horizon = lake ? 610 : 556;
  function colour(a: RGB, b: RGB, f = state.dusk) {
    return 'rgb(' + [0, 1, 2].map(j => Math.round(mix(read(a[j]), read(b[j]), f))).join(',') + ')';
  }
  function path(
    c: Ink,
    d: string | Path2D,
    fill: Fill | null,
    edge: Fill | null = null,
    width = 0.6,
  ) {
    const p = typeof d === 'string' ? new Path2D(d) : d;
    if (fill) {
      c.fillStyle = fill;
      c.fill(p);
    }
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = width;
      c.stroke(p);
    }
    return p;
  }
  function ellipse(
    c: Ink,
    x: number,
    y: number,
    rx: number,
    ry: number,
    angle: number,
    fill: Fill,
    opacity = 1,
  ) {
    c.globalAlpha = opacity;
    dot(c, x, y, rx, ry, angle, fill);
  }
  function scatterGlow(
    c: Ink,
    x: number,
    y: number,
    r: number,
    color: string,
    alpha: number,
    aspect = 1,
  ) {
    if (alpha < 0.001) return;
    c.save();
    c.translate(x, y);
    c.scale(1, aspect);
    c.globalAlpha = clamp(alpha);
    const grad = c.createRadialGradient(0, 0, 0, 0, 0, r);
    grad.addColorStop(0, 'rgba(' + color + ',1)');
    grad.addColorStop(0.21, 'rgba(' + color + ',.54)');
    grad.addColorStop(0.52, 'rgba(' + color + ',.16)');
    grad.addColorStop(1, 'rgba(' + color + ',0)');
    c.fillStyle = grad;
    c.fillRect(-r, -r, r * 2, r * 2);
    c.restore();
  }
  function curve(points: number[][], x: number, k = 1) {
    let a = read(points[0]);
    if (x < read(a[0])) return read(a[k]);
    for (let i = 1; i < points.length; i++) {
      const b = read(points[i]);
      if (x <= read(b[0]))
        return mix(read(a[k]), read(b[k]), (x - read(a[0])) / (read(b[0]) - read(a[0])));
      a = b;
    }
    return read(a[k]);
  }
  function nearby(x: number, y: number, r: number) {
    const { pointer } = state;
    return pointer ? exp(-(sq(pointer.x - x) + sq(pointer.y - y)) / (r * r)) : 0;
  }
  function atWind(x: number, y: number, arr = bend) {
    const u = clamp(((x + 90) * (NX - 1)) / 1716, 0, NX - 1.00001);
    const v = clamp(((y - 476) * (NY - 1)) / 690, 0, NY - 1.00001);
    const i = u | 0,
      j = v | 0,
      k = j * NX + i;
    return mix(
      mix(read(arr[k]), read(arr[k + 1]), u - i),
      mix(read(arr[k + NX]), read(arr[k + NX + 1]), u - i),
      v - j,
    );
  }
  return {
    lake,
    W,
    H,
    horizon,
    ctx,
    dayImg,
    nightImg,
    rand,
    state,
    colour,
    path,
    ellipse,
    scatterGlow,
    curve,
    extract,
    nearby,
    atWind,
    wind,
  };
}
export type Waterside = ReturnType<typeof waterside>;
