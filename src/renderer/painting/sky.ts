import type { Waterside, RGB } from './waterside.ts';
import type { createWater } from './water.ts';
import { read, layer, clamp, rng, stroke, smoothBand, sq, mod, TAU } from './art.ts';
const { sin, cos, exp, min, max, abs, PI } = Math;
export function createSky(env: Waterside, water: ReturnType<typeof createWater>) {
  const { lake, W, ctx, rand, state, colour, path, ellipse, scatterGlow, curve, nearby, atWind } =
    env;
  const { inWater, waterPath, nearShore, sea } = water;
  // The light rolls around a vertical spindle. Project a narrow cone through
  // the marine haze, shortening the visible shaft as it aims out toward us.
  const sweeps: number[] = [];
  function lightVolume(tint: RGB) {
    const c = layer(800, 171),
      pixels = c.createImageData(800, 171),
      d = pixels.data;
    const r = rng(2932);
    // Cross-section of a focused lantern through progressively denser mist.
    // Combining the scatter lobes in one sample avoids stacked alpha banding.
    for (let x = 0; x < 800; x++) {
      const u = x / 799,
        width = 6.9 + u * 50;
      for (let y = 0; y < 171; y++) {
        const k = 4 * (y * 800 + x),
          v = (y - 85) / width;
        const fall = sq(1 - u) * (0.87 - 0.26 * u);
        const inner = exp(-v * v * 2.39),
          outer = exp(-v * v * 0.96);
        const density = 0.27 * inner + 0.35 * outer + 0.38 * exp(-sq(v * v) * 9.4);
        const air = 0.98 + 0.026 * sin(x * 0.049 + y * 0.06) + 0.021 * cos(x * 0.015 - y * 0.13);
        d[k] = tint[0];
        d[k + 1] = tint[1];
        d[k + 2] = tint[2];
        d[k + 3] = 255 * fall * density * air * (0.954 + 0.092 * r());
      }
    }
    c.putImageData(pixels, 0, 0);
    return c.canvas;
  }
  const lightMists = lake ? [] : [lightVolume([255, 242, 188]), lightVolume([255, 207, 122])];
  function signal() {
    sweeps.push(state.time);
    if (sweeps.length > 3) sweeps.shift();
  }
  function beacon() {
    const x = 1267.7,
      y = 421.65;
    const hover = nearby(x, y + 35, 82),
      night = smoothBand(0.25, 0.97, state.dusk);
    let angle = 0.32 * state.time - 0.29,
      encore = 0;
    for (const start of sweeps) {
      const u = state.time - start;
      angle += TAU * smoothBand(0.03, 4.84, u);
      encore = max(encore, smoothBand(0, 0.19, u) * smoothBand(6, 4.47, u));
    }
    const power = clamp(0.97 * night + 0.19 * hover + encore);
    if (power < 0.001) return;
    const face = sin(angle),
      horizontal = cos(angle),
      toward = max(0, face);
    const flash = exp(-sq(horizontal / 0.246)) * toward;
    const strength = power * (0.83 + 0.28 * encore + 0.14 * hover + 0.095 * cos(angle * 2));
    const span = 0.145 + abs(horizontal) * 0.855;
    const len = (961 * span) / (1 - 0.18 * face),
      slope = 0.035 + 0.116 * face;
    const alpha = strength * (0.75 + 0.27 * face) * smoothBand(0.02, 0.31, abs(horizontal));
    ctx.save();
    ctx.translate(x, y);
    ctx.transform(
      ((horizontal > 0 ? -1 : 1) * len) / 800,
      (slope * len) / (span * 800),
      0,
      1.08 + (1 - span) * 0.36,
      0,
      0,
    );
    const energy = clamp(alpha * (0.485 + 0.45 * encore) * (0.92 + 0.26 * face));
    for (let k = 0; k < 2; k++) {
      ctx.globalAlpha = energy * (k ? state.dusk : 1 - state.dusk);
      ctx.drawImage(read(lightMists[k]), 0, -85);
    }
    ctx.restore();
    const glow = strength * (0.78 + 0.22 * toward + 0.92 * flash + 0.33 * encore);
    scatterGlow(ctx, x, y, 87 + 66 * flash, '255,174,71', glow * 0.52);
    scatterGlow(ctx, x, y, 42 + 21 * flash, '255,189,62', glow * 0.73);
    scatterGlow(ctx, x, y, 16 + 10 * flash, '255,243,170', glow * 0.99);
    scatterGlow(ctx, x, y, 46 + 76 * flash, '255,224,121', glow * 0.35, 0.055);
    ctx.save();
    ellipse(ctx, x - 2.6 * horizontal, y, 3.8 + flash * 2.7, 5.4, 0, '#fffae3', clamp(glow * 0.81));
    for (const [a, b] of [
      [1304, 539],
      [1319, 539],
      [1343, 538],
      [1357, 537],
      [1255, 509],
    ] as const) {
      scatterGlow(ctx, a, b, 13, '255,158,57', night * (0.29 + 0.09 * sin(state.time * 1.6 + a)));
      scatterGlow(ctx, a, b, 5, '255,219,111', night * 0.5, 1.42);
    }
    // The occulting rocks break the reflected light into short amber stripes.
    ctx.clip(waterPath);
    for (let i = 0; i < 58; i++) {
      const seed = i * 163.223,
        age = seed + state.time * 1.91;
      const v = i / 58,
        Y = 766 + v * 181;
      const X = 1266 - 104 * v + sin(seed * 2.49) * (37 + 112 * v) + sin(age) * 11;
      const k = sin(age * 0.82 + i * 0.16);
      ellipse(
        ctx,
        X,
        Y - sea.heave(X, Y) + k * 1.3,
        1.26 + (5 + v * 11) * (0.5 + 0.5 * k),
        0.62 + 0.52 * v,
        -0.061,
        '#ffd898',
        clamp((0.36 + 0.19 * k) * (0.13 + 0.89 * flash + 0.38 * encore) * strength * sq(1 - v)),
      );
    }
    ctx.restore();
  }
  const constellations = Array.from({ length: 111 }, () => ({
    x: rand(0, W),
    y: rand(-5, 392),
    r: rand(0.46, 1.53),
    phase: rand(0, TAU),
    w: rand(0.69, 2),
  }));
  const evening = Array.from({ length: 31 }, (_, i) => ({
    x: i % 2 ? rand(-12, 296) : rand(1072, 1549),
    a: rand(-21, 102),
    f: rand(0.41, 1.2),
    p: rand(0, TAU),
    r: rand(1, 2.52),
  }));
  function darkSky() {
    const n = smoothBand(0.38, 1, state.dusk);
    if (n < 0.002) return;
    ctx.save();
    const moonX = lake ? 292 : 164,
      moonY = lake ? 146 : 209;
    scatterGlow(ctx, moonX, moonY, 88, '255,203,151', 0.091 * n);
    for (const { x, y, r, phase, w } of constellations) {
      if (lake && ((x > 932 && y < 259) || (x > 1442 && y > 109) || (x < 125 && y > 295))) continue;
      const t = state.time * w + phase,
        glow = 0.22 + 0.64 * sq(0.5 + 0.5 * cos(t)) + 0.13 * cos(t * 1.78);
      const opacity = clamp(glow * n * smoothBand(392, 112, y));
      ellipse(ctx, x, y, 0.86 * r, 0.86 * r, 0, '#fff5dc', opacity);
      if (r > 1.3 && glow > 0.61)
        scatterGlow(ctx, x, y, 5.6, '255,235,195', opacity * (glow - 0.61) * 0.93);
    }
    const v = mod(state.time + 16.9, 27.47) / 1.52;
    if (v < 1) {
      const leap = Math.floor((state.time + 16.9) / 27.47);
      const X = 827 + 72 * sin(leap * 5.13) - 306 * v,
        Y = 42 + 23 * cos(leap * 3.71) + 153 * v;
      const a = sin(PI * v) ** 1.4 * n,
        g = ctx.createLinearGradient(X, Y, X + 130, Y - 65);
      g.addColorStop(0, '#fff3c8');
      g.addColorStop(0.29, '#ffe9bab0');
      g.addColorStop(1, '#dbedff00');
      ctx.globalAlpha = a * 0.73;
      stroke(ctx, X, Y, X + 130, Y - 65, 1.86, g);
      scatterGlow(ctx, X, Y, 7, '255,242,183', a);
    }
    ctx.restore();
  }
  function fireflies() {
    if (!lake || state.dusk < 0.34) return;
    ctx.save();
    for (const bug of evening) {
      const { x, a, p, r, f } = bug,
        t = state.time * f + p;
      const light =
        clamp((sin(t * 1.71) + 0.31 * cos(t * 3.1) + 0.27) * 0.73) *
        smoothBand(0.34, 0.96, state.dusk);
      if (light < 0.03) continue;
      const X = x + 19 * sin(0.8 * t) + 9 * sin(1.217 * t + p) + atWind(x, 844) * 9;
      const Y = curve(nearShore, x) - a - 17 + 13 * sin(0.63 * t + p) + 6 * cos(1.6 * t + 0.57 * p);
      scatterGlow(ctx, X, Y, 7.8 * r, '255,175,44', 0.58 * light);
      ellipse(ctx, X, Y, r, r * 0.86, 0.4, '#ffe88d', light * 0.96);
      if (inWater(X, Y)) ellipse(ctx, X, Y + 50 + r * 5, r * 2.8, 0.72, 0, '#ffcf6e', light * 0.16);
    }
    ctx.restore();
  }
  // Flapping shoulder, folding wrist and individual primaries. Project the
  // span after applying the bird's bank, yaw, and distance from the viewer.
  function bird(
    x: number,
    y: number,
    size: number,
    course: number,
    bank: number,
    beat: number,
    phase: number,
    dir: number,
    opacity: number,
    yaw: number,
  ) {
    const gull = !lake;
    const c = ctx;
    c.save();
    c.translate(x, y);
    c.scale(size * dir, size);
    c.rotate(course);
    const shade = lake ? colour([68, 73, 71], [44, 54, 76]) : colour([93, 110, 117], [58, 74, 96]);
    const back = lake
      ? colour([95, 99, 95], [93, 101, 128])
      : colour([205, 199, 179], [158, 151, 154]);
    const light = lake
      ? colour([139, 144, 135], [127, 132, 161])
      : colour([255, 251, 226], [246, 204, 174]);
    const ink = lake ? colour([46, 57, 62], [26, 36, 55]) : colour([59, 73, 78], [33, 43, 69]);
    const lift = beat * sin(phase),
      twist = cos(phase) * beat;
    function wing(side: number) {
      const front = side === 1;
      const shoulder = lift * 0.66 + (gull ? 0.375 : 0.34) + side * bank;
      const a = side * 14 * cos(shoulder),
        b = -14 * sin(shoulder);
      const primary = shoulder - 0.718 + twist * 0.57 - (lake ? 0.106 : 0.0),
        l = lake ? 19 : 21;
      const u = a + side * l * cos(primary),
        v = b - l * sin(primary);
      function project(f: number, s: number, h: number): [number, number] {
        return [cos(yaw) * f + sin(yaw) * s, h - 0.13 * (cos(yaw) * s - sin(yaw) * f)];
      }
      const elbow = project(3.2, a, b),
        tip = project(lake ? -12 : -5, u, v);
      const c1 = project(5.4, a * 0.59, b * 0.56),
        c2 = project(lake ? 1.7 : 4.7, a + (u - a) * 0.53, b + (v - b) * 0.45 - 1.42);
      const c3 = project(lake ? -4.5 : -2.3, a + (u - a) * 0.29, b + (v - b) * 0.31 + 2.94);
      const p = new Path2D();
      p.moveTo(2.7, -0.9);
      p.quadraticCurveTo(...c1, ...elbow);
      p.quadraticCurveTo(...c2, ...tip);
      p.quadraticCurveTo(...c3, ...project(-2.7, a, b + 2.36));
      p.lineTo(-3.2, 1.61);
      p.closePath();
      const g = c.createLinearGradient(0, 0, ...tip);
      g.addColorStop(0, front ? shade : back);
      g.addColorStop(0.52, lake ? shade : front ? back : light);
      g.addColorStop(0.82, gull ? shade : ink);
      g.addColorStop(1, ink);
      path(c, p, g, ink, gull ? 0.63 : 0.54);
      c.beginPath();
      c.moveTo(2, -0.91);
      c.quadraticCurveTo(...c1, ...elbow);
      c.quadraticCurveTo(...c2, ...tip);
      c.lineWidth = gull ? 0.93 : 0.54;
      c.strokeStyle = front ? back : light;
      c.stroke();
    }
    c.globalAlpha = opacity;
    wing(-1);
    path(c, lake ? 'M-4 -1L-14 -3L-10 0L-13 3L-4 1Z' : 'M-4 -1L-13 -2L-12 2.4L-3 1.5Z', ink);
    path(
      c,
      'M-9 .7Q-2 -3.1 3 -2C5.4 -4 7.7 -3.7 8.5 -1L6.8 .5Q3 4.1 -9 .7Z',
      gull ? light : shade,
      ink,
      0.52,
    );
    path(c, 'M-9 .7Q-2 2 6.8 .5Q1 4.5 -9 .7Z', shade);
    path(c, 'M6.7 -2.2L11 -.8L7 -.55Z', lake ? ink : '#ba813a');
    wing(1);
    c.restore();
  }
  let flights: {
    x: number;
    y: number;
    dir: number;
    z: number;
    offset: number;
    rise: number;
    p: number;
    start: number;
  }[] = [];
  function fly(x: number, y: number) {
    const sign = x < W * 0.5 ? 1 : -1;
    for (let j = 0; j < 5; j++) {
      const z = rand(0.55, 1.12);
      flights.push({
        x,
        y,
        dir: j === 3 ? -sign : sign,
        z,
        offset: rand(-41, 40),
        rise: rand(48, 162),
        p: rand(0, TAU),
        start: state.time + j * 0.096,
      });
    }
    if (flights.length > 22) flights.splice(0, flights.length - 22);
  }
  function flock() {
    const now = state.time - 1.4;
    const residents: [number, number, number, number, number][] = lake
      ? [
          [346, 335, 0.51, 1.2, 1],
          [293, 302, 0.39, 3.1, 1],
          [235, 368, 0.31, 1.8, 1],
          [1162, 363, 0.42, 4, -1],
          [1217, 342, 0.28, 2.8, -1],
        ]
      : [
          [931, 279, 0.97, 2.3, -1],
          [1052, 227, 0.74, 4.93, -1],
          [1111, 299, 0.52, 1.7, -1],
          [286, 372, 0.42, 1.1, 1],
          [244, 341, 0.32, 2.7, 1],
        ];
    for (const [cx, cy, s, p, dir] of residents) {
      const t = now * (lake ? 0.56 : 0.4);
      const x =
        mod(cx + dir * (now * (lake ? 23 : 14.5) + 17 * s * sin(t * 0.61 + p)) + 140, 1816) - 140;
      const y = cy + 14 * sin(0.91 * t + p) + 31 * sin(0.47 * t + 0.73 * p);
      const flap = smoothBand(0.06, 0.68, cos(0.93 * t + p)) * (lake ? 0.65 : 0.42);
      const bank = 0.35 * sin(0.74 * t + p) + 0.116 * cos(1.43 * t + p * 0.81);
      const clear = lake ? smoothBand(216, 321, y) * smoothBand(1537, 1418, x) : 1;
      bird(
        x,
        y,
        s,
        0.078 * sin(t + p),
        bank,
        flap,
        (lake ? 16.8 : 5.7) * state.time + p,
        dir,
        clear * (0.64 + 0.29 * s),
        1.056 + 0.364 * cos(t * 0.43 + p),
      );
    }
    flights = flights.filter(o => state.time - o.start < 10);
    for (const { x, y, dir, z, offset, rise, p, start } of flights) {
      const a = state.time - start;
      if (a < 0) continue;
      const t = 1 - exp(-a * 1.07);
      const X = x + dir * ((lake ? 132 : 92) * z * a + offset * t + 16 * sin(p + 1.93 * a) * t);
      const Y = y - (min(rise, y * 0.68 + 5) + 14 * sin(p + a * 2)) * t + 18 * sin(a * 1.3 + p) * t;
      const alpha = smoothBand(0, 0.26, a) * smoothBand(10, 6.6, a);
      const bank = 0.22 * cos(2.3 * a + p) + 0.36 * sin(0.73 * a + p);
      const flap = 0.16 + 0.64 * exp(-a * 0.73) + 0.25 * sin(2 * a + p);
      bird(
        X,
        Y,
        z * (0.67 + 0.26 * t) * (1 - 0.042 * a),
        -0.69 * (1 - t) + 0.115 * sin(p + 1.3 * a),
        bank,
        flap,
        a * (lake ? 17.8 : 7.7) + p,
        dir,
        0.98 * alpha,
        1.15 + 0.38 * cos(0.71 * a + p),
      );
    }
  }
  function skyPass() {
    darkSky();
    if (!lake) beacon();
    flock();
    fireflies();
  }

  return { signal, fly, skyPass };
}
