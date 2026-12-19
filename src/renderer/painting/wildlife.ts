import type { Waterside } from './waterside.ts';
import type { createWater } from './water.ts';
import type { createShore } from './shore.ts';
import type { createBoats } from './boats.ts';
import { read, dot, clamp, smoothBand, sq, mod, TAU, type Ink, type Fill } from './art.ts';
const { sin, cos, hypot, min, max, abs, sqrt, PI } = Math;
export function createWildlife(
  env: Waterside,
  water: ReturnType<typeof createWater>,
  shore: ReturnType<typeof createShore>,
  boats: ReturnType<typeof createBoats>,
) {
  const { lake, W, H, horizon, ctx, rand, state, colour, path, ellipse, atWind } = env;
  const { inWater, waterPath, wetMask, herbTop, sea } = water;
  const { inReeds } = shore;
  const { fleet } = boats;
  // Vertebral centerline with constant arc length. Power from the caudal
  // peduncle straightens the body on launch, then draws the flukes under it
  // before reentry. Profiles, fins, markings and the jaw share the same frame.
  const markings = Array.from({ length: 74 }, (): [number, number, number] => [
    rand(-44, 28),
    rand(-0.86, 0.59),
    rand(0.36, 1.31),
  ]);
  function swimmer(c: Ink, phase: number) {
    const t = phase * PI,
      flex = 0.0027 + (lake ? 0.00347 : 0.00551) * sin(t) + 0.00074 * sin(4 * t);
    const whip =
      (lake ? 5.56 : 9.4) * sin((lake ? 7.4 : 3.58) * t + 0.3) * (0.72 + 0.28 * cos(t * 2));
    function point(x: number, y: number): [number, number] {
      const u = clamp((-x - 13) / 65);
      const a = flex * x - 0.0142 * whip * u * u;
      const h = whip * u * u * u;
      return [sin(flex * x) / flex - sin(a) * y, (1 - cos(flex * x)) / flex + cos(a) * y + h];
    }
    function outline(
      edges: [number, number, ...number[]][],
      fill: Fill | null,
      line: Fill | null = null,
      width = 0.84,
    ) {
      const p = new Path2D();
      p.moveTo(...point(read(edges[0])[0], read(edges[0])[1]));
      for (let i = 1; i < edges.length; i++) {
        const [x, y, a, b, u, v] = read(edges[i]),
          A = point(x, y);
        if (u != null && a != null && b != null && v != null)
          p.bezierCurveTo(...A, ...point(a, b), ...point(u, v));
        else if (a != null && b != null) p.quadraticCurveTo(...A, ...point(a, b));
        else p.lineTo(...A);
      }
      path(c, p, fill, line, width);
      return p;
    }
    function wash(top: number, bottom: number, pairs: [number, string][]) {
      const g = c.createLinearGradient(0, top, 0, bottom);
      for (const [k, col] of pairs) g.addColorStop(k, col);
      return g;
    }
    const dark = colour([27, 53, 64], [11, 28, 43]),
      stroke = colour([30, 56, 68], [17, 28, 41]);
    const white = colour([255, 241, 199], [255, 205, 163]),
      pale = colour([235, 233, 206], [183, 181, 173]);
    const flank = colour([92, 139, 145], [70, 100, 124]);
    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    if (!lake) {
      const light = colour([149, 174, 175], [106, 137, 159]);
      const blue = colour([56, 94, 115], [36, 57, 84]);
      const back = colour([35, 62, 81], [22, 36, 64]);
      const skin = wash(-20, 17, [
        [0, light],
        [0.13, blue],
        [0.4, back],
        [0.75, flank],
        [1, pale],
      ]);
      // The farther pectoral fin and fluke remain behind the peduncle.
      outline(
        [
          [-55, -2],
          [-66, -5, -80, -6, -93, -0.7],
          [-86, 2, -76, 4, -68, 7],
          [-62, 7, -54, 5],
          [-55, -2],
        ],
        blue,
        dark,
        0.72,
      );
      outline(
        [
          [23, 9],
          [21, 16, 19, 24, 7, 31],
          [15, 32, 28, 20, 30, 10],
        ],
        back,
        dark,
        0.77,
      );
      // Swept dorsal fin.
      outline(
        [
          [-30, -12],
          [-17, -16, -11, -18, -21, -32],
          [-8, -34, 1, -17, 9, -16],
        ],
        wash(-35, -8, [
          [0, flank],
          [0.36, blue],
          [1, back],
        ]),
        stroke,
        0.91,
      );
      outline(
        [
          [-20, -32],
          [-12, -33, -3, -18, 6, -16],
        ],
        null,
        light,
        1.17,
      );
      // Smooth back into a rounded melon and a distinct rostrum.
      const body = outline(
        [
          [-69, -1],
          [-59, -6, -48, -8, -37, -11],
          [-12, -21, 10, -22, 27, -16],
          [39, -13, 49, -13, 56, -5],
          [59, -3, 58, -1, 62, -1],
          [69, -1, 76, -2, 76, 1.6],
          [75, 5, 65, 6, 56, 7],
          [44, 11, 45, 11, 35, 13],
          [15, 21, -4, 18, -22, 12],
          [-39, 6, -49, 3, -61, 4],
          [-68, 4, -69, -1],
        ],
        skin,
        stroke,
        1,
      );
      c.save();
      c.clip(body);
      const jaw = wash(0, 19, [
        [0, flank],
        [0.43, pale],
        [0.82, white],
        [1, light],
      ]);
      outline(
        [
          [-59, 3],
          [-25, -4, -10, 11, 9, 10],
          [27, 9, 32, 11, 43, 4],
          [50, 1, 55, 5, 60, 3],
          [67, 3, 73, 4, 80, 0.4],
          [83, 8, 19, 26, -32, 23],
          [-59, 3],
        ],
        jaw,
      );
      c.globalAlpha = 0.46;
      outline(
        [
          [-47, -6],
          [-20, -14, 8, -11, 19, -7],
          [28, -4, 39, -4, 45, 0],
          [32, -2, 29, 2, 20, 1],
          [-3, -7, -13, 1, -37, -2],
        ],
        flank,
      );
      c.globalAlpha = 0.94;
      outline(
        [
          [-51, -7],
          [-20, -17, 3, -24, 31, -14],
          [43, -12, 53, -9, 55, -6],
        ],
        null,
        light,
        2.4,
      );
      outline(
        [
          [-22, -15],
          [-7, -20, 4, -19, 18, -18],
        ],
        null,
        white,
        1.32,
      );
      outline(
        [
          [34, -13],
          [45, -11, 51, -8, 55, -6],
        ],
        null,
        white,
        1.2,
      );
      for (let i = 0; i < 42; i++) {
        const [x, y, r] = read(markings[i]);
        c.globalAlpha = 0.093;
        dot(c, ...point(x + 8, y * 10 - 3), r * 1.62, r * 0.58, 0.07, light);
      }
      c.restore();
      outline(
        [
          [-60, -1],
          [-60, 4, -69, 16, -86, 17],
          [-79, 9, -73, -4, -59, -2],
        ],
        wash(7, 32, [
          [0, blue],
          [0.4, back],
          [1, flank],
        ]),
        dark,
        0.91,
      );
      outline(
        [
          [-82, 15],
          [-74, 6, -72, 0, -61, -1],
        ],
        null,
        light,
        0.87,
      );
      // Near pectoral fin rotates down slightly at the apex.
      const down = 3.8 * sin(t);
      outline(
        [
          [25, 6],
          [24, 12, 10, 26 + down, -9, 25 + down],
          [-0.7, 20 + down, 3, 5, 13, 5],
          [16, 5, 20, 4, 25, 6],
        ],
        wash(5, 30, [
          [0, flank],
          [0.23, blue],
          [0.91, back],
          [1, flank],
        ]),
        back,
        0.63,
      );
      outline(
        [
          [23, 8],
          [17, 17, 10, 24 + down, -6, 25 + down],
        ],
        null,
        light,
        0.75,
      );
      outline(
        [
          [51, 3],
          [59, 2, 65, 5, 74, 2],
        ],
        null,
        dark,
        0.87,
      );
      outline(
        [
          [62, -0.13],
          [70, -0.47, 73, -0.84, 75, 1],
        ],
        null,
        white,
        0.78,
      );
      dot(c, ...point(46, -1.2), 2.95, 1.59, 0.01, blue);
      dot(c, ...point(46.4, -1.17), 1.48, 1.33, 0, dark);
      dot(c, ...point(46.84, -1.71), 0.52, 0.46, 0, white);
    } else {
      const back = colour([55, 70, 53], [34, 49, 60]),
        bronze = colour([157, 126, 69], [124, 90, 68]),
        rose = colour([198, 118, 86], [179, 100, 79]);
      const gold = colour([224, 178, 94], [231, 154, 81]),
        olive = colour([117, 134, 85], [80, 91, 92]);
      const fin = wash(-16, 20, [
        [0, back],
        [0.36, bronze],
        [0.85, rose],
        [1, gold],
      ]);
      outline(
        [
          [-16, -12],
          [-18, -20, -22, -22, -23, -24],
          [-11, -26, -5, -23, 1, -13],
        ],
        fin,
        back,
      );
      outline(
        [
          [-39, -8],
          [-44, -15, -38, -14, -34, -10],
        ],
        bronze,
        back,
      );
      outline(
        [
          [-40, 6],
          [-31, 18, -21, 20],
          [-22, 10, -29, 6],
        ],
        fin,
        dark,
      );
      outline(
        [
          [-46, -4],
          [-55, -6, -60, -12, -72, -13],
          [-69, -3, -62, 0, -72, 15],
          [-63, 15, -52, 8, -43, 6],
        ],
        fin,
        back,
      );
      for (let k = 0; k < 8; k++)
        outline(
          [
            [-48, 1],
            [-60, k * 2 - 6, -69 + 4 * sin((PI * k) / 7), k * 3.47 - 11],
          ],
          null,
          bronze,
          0.86,
        );
      const skin = wash(-14, 18, [
        [0, back],
        [0.17, olive],
        [0.34, bronze],
        [0.46, gold],
        [0.58, rose],
        [0.73, bronze],
        [0.92, white],
        [1, flank],
      ]);
      const body = outline(
        [
          [-54, -4],
          [-36, -6, -24, -17, -1, -16],
          [26, -16, 34, -10, 47, -5],
          [51, -4, 56, -4, 58, -1],
          [50, 1, 45, 4],
          [53, 3, 56, 2, 55, 5],
          [47, 7, 39, 12, 25, 14],
          [7, 19, -18, 15, -30, 10],
          [-40, 6, -45, 6, -54, 5],
          [-54, -4],
        ],
        skin,
        dark,
      );
      c.save();
      c.clip(body);
      outline(
        [
          [-51, 2],
          [-21, 1, -6, 7, 23, 4],
          [26, 7, 34, 11, 52, 5],
          [29, 20, -7, 26, -36, 10],
        ],
        wash(6, 17, [
          [0, bronze],
          [0.53, pale],
          [1, white],
        ]),
      );
      outline(
        [
          [-52, -3],
          [-17, -13, 2, -20, 29, -11],
        ],
        null,
        white,
        1.74,
      );
      outline(
        [
          [-36, -3],
          [-6, -8, 9, -6, 24, -6],
        ],
        null,
        gold,
        1.29,
      );
      for (const [x, y, r] of markings) {
        const h = y * 14;
        c.globalAlpha = 0.6 + 0.21 * sin(x * 0.13);
        if (h > 0 && r > 0.88) dot(c, ...point(x, h), r + 0.67, r + 0.54, 0, pale);
        dot(c, ...point(x, h), r, r * 0.83, 0.2, h > 0 && r > 0.88 ? '#ac4f2e' : back);
      }
      c.restore();
      outline(
        [
          [28, -9],
          [38, -1, 32, 8, 27, 10],
        ],
        null,
        back,
        1.47,
      );
      outline(
        [
          [29, -6],
          [34, -3, 31, 5, 25, 8],
        ],
        null,
        gold,
        1.26,
      );
      outline(
        [
          [25, 6],
          [15, 10, 10, 21, 5, 21],
          [14, 25, 24, 14, 25, 6],
        ],
        fin,
        dark,
        0.79,
      );
      outline(
        [
          [-11, 14],
          [-14, 20, -22, 21],
          [-15, 23, -7, 19, -5, 15],
        ],
        rose,
        dark,
        0.87,
      );
      dot(c, ...point(41, -4), 3.49, 3.54, 0.07, gold);
      dot(c, ...point(41.3, -4.04), 2.68, 2.64, 0.07, dark);
      dot(c, ...point(42.21, -4.68), 0.85, 0.85, 0, white);
      outline(
        [
          [42, 2],
          [49, 2, 57, -1],
        ],
        null,
        back,
        1,
      );
    }
    c.restore();
  }

  // For taps near the bank, pick the closest open arc with both endpoints
  // in the water. Prefer a pass that doesn't cover the boat or leave the bay.
  let swimmers: (NonNullable<ReturnType<typeof pool>> & {
      duration: number;
      start: number;
      seed: number;
    })[] = [],
    rings: { x: number; y: number; size: number; start: number; wake: boolean; p: number }[] = [],
    lastDrop: { x: number; y: number; at: number } | null = null;
  // The shore mask stores Manhattan distance to the closest dry pixel. Use
  // that bound to check the entire waterline, including narrow rocky spurs.
  function openChannel(cx: number, y: number, halfSpan: number, size: number) {
    const row = ((y | 0) - horizon) * W;
    const shoreGap = Math.ceil(6 + 9 * size);
    const left = Math.floor(cx - halfSpan - 7 * size),
      right = Math.ceil(cx + halfSpan + 7 * size);
    if (left < 0 || right >= W) return false;
    for (let x = left; x <= right;) {
      const clearance = read(wetMask[row + x]) - shoreGap;
      if (clearance < 0) return false;
      x += clearance + 1;
    }
    return true;
  }
  function pool(x: number, y: number, miniature = 1) {
    const scale =
      clamp(0.44 + (0.78 * (y - horizon)) / (H - horizon), 0.52, 1.08) *
      (lake ? 0.731 : 0.966) *
      miniature;
    let bestScore = Infinity,
      best = null;
    for (const factor of [1, 0.75, 0.53]) {
      const size = scale * factor,
        L = (lake ? 131 : 154) * size,
        base = (lake ? 92 : 114) * size;
      for (const z of [0, 48, -48, 107, -107, 175, -175]) {
        const Y = clamp(y + z, horizon + 42, H - 41);
        for (const dx of [0, 1, -1, 2, -2, 3, -3]) {
          const center = clamp(x + dx * L * 0.65, L + 20, W - L - 20);

          let score = hypot(center - x, (Y - y) * 1.24) + (1 - factor) * 344;
          if (score >= bestScore || !inWater(center, Y)) continue;
          let ok = true;
          for (let i = -4; i <= 4; i++) {
            const a = clamp(center + i * L * 0.25, 0, W - 1) | 0;
            if (!inWater(a, Y - 5) || !inWater(a, Y + 14)) {
              ok = false;
              break;
            }
            if (Y > read(herbTop[a]) - 5) score += 25;
          }
          if (!ok || !openChannel(center, Y, L, size)) continue;
          for (const b of fleet) {
            const u = clamp((b.x - center) / L, -1, 1);
            if (abs(b.x - center) > L + 32 + 57 * b.size) continue;
            const Y1 = Y - (1 - u * u) * base;
            if (Y1 + 28 * size > b.y - 146 * b.size && Y1 - 40 * size < b.y + 27) score += 239;
          }
          if (score < bestScore) {
            bestScore = score;
            best = {
              x: center,
              y: Y,
              L,
              size,
              base,
              dir: x > center + 6 ? -1 : x < center - 6 ? 1 : center < 765 ? 1 : -1,
            };
          }
        }
      }
    }
    return best;
  }
  function disturb(x: number, y: number, size: number, start = state.time, wake = false) {
    rings.push({ x, y, size, start, wake, p: rand(0, TAU) });
    if (rings.length > 32) rings.shift();
  }
  function jump(x: number, y: number) {
    disturb(x, y, 0.49);
    const arc = pool(x, y);
    if (!arc) return;
    const { size, L, dir } = arc;
    const duration = (lake ? 1.18 : 1.55) * (0.64 + 0.36 * sqrt(size)),
      start = state.time + 0.166 * duration + 0.034;
    swimmers.push({ ...arc, duration, start, seed: rand(0, TAU) });
    if (swimmers.length > 4) swimmers.shift();
    disturb(arc.x - L * dir, arc.y, size * 0.92, start - 0.129 * duration, true);
    disturb(arc.x + L * dir, arc.y, size * 1.14, start + 0.861 * duration, true);
  }
  function ripple(
    x: number,
    y: number,
    r: number,
    alpha: number,
    aspect: number,
    phase: number,
    wake: boolean,
  ) {
    if (alpha < 0.006 || r < 0.4) return;
    const dark = colour([39, 86, 86], [15, 26, 54]);
    const glint = colour([255, 245, 219], [203, 221, 238]);
    const n = lake ? 61 : 84;
    const step = TAU / n;
    const P = phase + state.time * 1.1;
    ctx.beginPath();
    for (let side = 0; side < 2; side++) {
      ctx.beginPath();
      const size = clamp(0.51 + r * 0.011, 0.6, 1.85);
      for (let i = 0; i <= n; i++) {
        const a = i * step + phase;
        const X = x + r * cos(a) * (1 + 0.012 * sin(a * 7 + P));
        const Y =
          y +
          r * aspect * sin(a) +
          (0.38 * sin(7 * a + P) + 0.23 * sin(19 * a - P)) * size +
          (lake ? 0.19 : 0.51) * (sea.heave(x, y) - sea.heave(X, y + r * aspect * sin(a))) +
          side * size;
        if (sin(a * 4 + phase) * 0.31 + sin(11 * a + phase) * 0.25 + cos(6 * a - P) * 0.3 < -0.43)
          ctx.moveTo(X, Y);
        else ctx.lineTo(X, Y);
      }
      ctx.globalAlpha = clamp(alpha * (side ? 0.87 : 0.65));
      ctx.strokeStyle = side ? glint : dark;
      ctx.lineWidth = (wake ? 1.46 : 1.17) * size * (side ? 1 : 1.61);
      ctx.stroke();
    }
  }
  function drawRings() {
    if (
      state.pointer &&
      inWater(state.pointer.x, state.pointer.y) &&
      !inReeds(state.pointer.x, state.pointer.y) &&
      (!lastDrop ||
        (state.time - lastDrop.at > 0.205 &&
          hypot(state.pointer.x - lastDrop.x, state.pointer.y - lastDrop.y) > 26))
    ) {
      lastDrop = { x: state.pointer.x, y: state.pointer.y, at: state.time };
      disturb(state.pointer.x, state.pointer.y, 0.315);
    }
    rings = rings.filter(r => state.time - r.start < 4.96);
    ctx.save();
    ctx.clip(waterPath);
    ctx.lineCap = 'round';
    function wave(x: number, y: number, size: number, age: number, p: number, wake: boolean) {
      const maxAge = wake ? 4.7 : 3.64;
      if (age < 0 || age > maxAge) return;
      const depth = clamp((y - horizon) / (H - horizon));
      const A = 0.112 + depth * 0.153;
      for (let j = 0; j < (wake ? 4 : 3); j++) {
        const f = (age - j * 0.204) / maxAge;
        if (f < 0 || f > 1) continue;
        const r = (0.36 + 1.6 * size) * (5 + 153 * f - 49 * f * f);
        const alpha =
          (0.94 - 0.12 * j) * (0.49 + 0.52 * size) * sq(1 - f) * smoothBand(0, 0.076, f);
        ripple(x, y, r, alpha, A, p + j * 0.6, wake);
      }
    }
    for (const r of rings) wave(r.x, r.y, r.size, state.time - r.start, r.p, r.wake);
    if (lake) {
      for (const [x, y, t, p] of [
        [635, 822, 10.8, 1.36],
        [446, 697, 16.75, 8.2],
        [1170, 742, 14.2, 2.4],
        [763, 921, 18.3, 14.21],
        [548, 758, 16.31, 6.42],
      ] as const) {
        const f = mod(state.time + p, t);
        wave(x + 23 * sin(Math.floor((state.time + p) / t) * 2.17), y, 0.41, f, p, false);
      }
    }
    ctx.restore();
  }
  // Ballistic drops from a single patch of foam. Staggered start times keep
  // the rim of the splash ahead of its falling droplets.
  const drops = Array.from({ length: 112 }, () => ({
    u: rand(-1, 1),
    v: rand(0, 1),
    w: rand(-1, 1),
    p: rand(0, 1),
    r: rand(0.46, 2.29),
  }));
  function spray(
    x: number,
    y: number,
    size: number,
    t: number,
    sign: number,
    energy: number,
    seed: number,
    rock = false,
  ) {
    if (t < 0 || t > 1.55 || size < 0.02) return;
    const water = colour([221, 244, 233], [139, 182, 205]),
      cream = colour([255, 252, 226], [243, 221, 199]),
      cool = colour([155, 206, 201], [105, 153, 181]);
    const wind = atWind(x, y);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    const height = rock ? 1.05 : energy;
    const fade = (1 - smoothBand(0.58, 1.42, t)) * smoothBand(0, 0.083, t);
    for (let i = 0; i < drops.length; i++) {
      const { u, v, w, p, r } = read(drops[i]),
        a = t - p * 0.181;
      if (a < 0) continue;
      const lateral = u * (rock ? 51 : 31) * (1 + a * 0.78);
      const vx = sign * (rock ? -13 : 12) + w * 62 + 14 * u + wind * 17;
      const vy = (21 + (rock ? 135 : 152) * v ** 1.61) * height;
      const gravity = rock ? 157 : 172;
      const z = a * (vy - gravity * a);
      const X = lateral + vx * a,
        Y = -max(0, z) + p * 3.6 + u * 2.7;
      const speedY = 2 * a * gravity - vy;
      const glint = sin(seed + i * 11.04);
      const base = (0.42 + 0.4 * p + 0.17 * glint) * fade;
      if (z > 0.01) {
        const thin = clamp(1.7 / Math.sqrt(z + 1), 0.31, 1),
          f = r * (0.48 + 0.38 * thin);
        ellipse(
          ctx,
          X,
          Y,
          f,
          abs(speedY) * 0.008 + f * 1.52,
          -Math.atan2(vx, speedY),
          glint > 0.3 ? cream : water,
          base * (rock ? 0.79 : 1),
        );
        if (z < 16 && v > 0.36)
          ellipse(ctx, X * 0.92, Y * 0.67, r * 1.67, r * 2.9, -u * 0.48, cool, 0.46 * base * thin);
      } else if (z > -72 || t < 1.17) {
        ellipse(
          ctx,
          lateral + vx * min(a, 0.5),
          p * (4 + t * 8) + u * 4 + sin(i + 5 * t) * 1.7,
          r * (2.14 + a * 3.2),
          r * (0.73 + 0.54 * p),
          0.1 * w,
          glint > 0.36 ? cream : water,
          base * 0.67,
        );
      }
    }
    ctx.restore();
  }
  function shoreBreak() {
    if (lake) return;
    // Each point is the seaward end of one of the painted spurs.
    for (const [x, y, s, period, p] of [
      [225, 586, 0.254, 9.3, 5.1],
      [106, 595, 0.32, 11.3, 2],
      [933, 675, 0.401, 10.6, 9.6],
      [991, 682, 0.49, 9.1, 0.76],
      [1097, 704, 0.56, 7.37, 5.2],
      [1183, 759, 0.58, 9.4, 6.7],
      [1273, 764, 0.47, 8.4, 3.8],
      [1360, 782, 0.65, 9.3, 8.1],
      [1440, 783, 0.55, 13.2, 4.7],
    ] as const) {
      const phase = mod(state.time + p, period);
      const age = phase < period - 1 ? phase : phase - period;
      if (age < -0.95 || age > 3.37) continue;
      const amt = 1 + 0.22 * sin(Math.floor((state.time + p + 0.97) / period) * 1.83 + x);
      const size = s * amt;
      const now = clamp(age, 0, 3.2);
      ctx.save();
      ctx.clip(waterPath);
      const visibility = smoothBand(-1, 0, age) * smoothBand(3.37, 0.37, age);
      for (let j = 0; j < 68; j++) {
        const { u, v, w, r } = read(drops[j]);
        const X = x + size * (112 * u - 22 + age * 18);
        const Y =
          y +
          size * (w * 13 + 2.6 * sin(state.time * 3 + u * 5) + 6 + now * 11 + min(0, age) * -31) -
          sea.heave(X, y) * 0.39;
        ellipse(
          ctx,
          X,
          Y,
          r * size * (6 + 4.3 * now),
          size * (0.84 + 2.2 * v),
          u * 0.05,
          state.dusk > 0.52 ? '#bdcede' : '#fff9e2',
          clamp(visibility * (0.16 + 0.38 * v)),
        );
      }
      ctx.restore();
      spray(x, y, size, age, 1, 1, p, true);
    }
  }
  function wildlifePass() {
    shoreBreak();
    swimmers = swimmers.filter(b => state.time - b.start < b.duration + 1.48);
    for (const b of swimmers) {
      const { x, y, L, size, dir, base, start, duration, seed } = b;
      const age = state.time - start,
        f = age / duration;
      const X = x + dir * L * (2 * f - 1),
        rise = 4 * base * f * (1 - f);
      const z = sea.heave(X, y) * 0.52;
      const Y = y - rise - z;
      const angle = Math.atan(((2 * base) / L) * (2 * f - 1));
      if (f > -0.17 && f < 1.19) {
        ctx.save();
        ctx.clip(waterPath);
        const shadow = colour([31, 68, 60], [10, 27, 46]);
        const alpha =
          (0.3 - 0.137 * clamp(rise / base)) *
          smoothBand(-0.17, -0.05, f) *
          smoothBand(1.19, 1.08, f);
        for (let j = 0; j < 9; j++) {
          const t = j / 9;
          ellipse(
            ctx,
            X + 5 * sin(seed + j * 1.63 + state.time * 3),
            y + (t - 0.48) * 17 * size - z,
            (23 + 32 * sin(t * PI)) * size,
            size * 1.96,
            0.008,
            shadow,
            alpha * (0.54 + 0.23 * sin(j * 1.84)),
          );
        }
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(-20, -20);
        ctx.lineTo(W + 20, -20);
        for (let j = 20; j >= -20; j--) {
          const edgeX = X + j * 10;
          ctx.lineTo(
            edgeX,
            y + 0.78 + 0.85 * sin(edgeX * 0.222 + state.time * 5) - 0.52 * sea.heave(edgeX, y),
          );
        }
        ctx.lineTo(-20, -20);
        ctx.closePath();
        ctx.clip();
        ctx.translate(X, Y);
        ctx.scale(size * dir, size);
        ctx.rotate(angle);
        swimmer(ctx, clamp(f));
        ctx.restore();
      }
      spray(
        x - L * dir,
        y - sea.heave(x - L * dir, y) * 0.52,
        size,
        age + 0.154 * duration,
        dir,
        0.93,
        seed,
      );
      spray(
        x + L * dir,
        y - sea.heave(x + L * dir, y) * 0.52,
        size * 1.1,
        age - 0.827 * duration,
        dir,
        1.18,
        seed + 3.1,
      );
    }
  }

  return { jump, drawRings, wildlifePass };
}
