import type { Waterside, RGB } from './waterside.ts';
import type { createWater } from './water.ts';
import {
  read,
  dot,
  layer,
  clamp,
  rng,
  stroke,
  smoothBand,
  spring,
  sq,
  type Ink,
  type Fill,
} from './art.ts';
const { sin } = Math;

type Sample = (x: number, y: number) => number;

export function boatMotion(
  lake: boolean,
  homeX: number,
  homeY: number,
  size: number,
  phase: number,
) {
  const heave = spring(6);
  const roll = spring(4.5);
  return (time: number, seconds: number, swell: Sample, atWind: Sample) => {
    const t = time * 0.36 + phase;
    const x = homeX + (lake ? 19 : 31) * sin(0.24 * t) + (lake ? 2 : 6) * sin(t * 0.72);
    const y = homeY + (lake ? 3 : 6) * sin(t * 0.48 + 1.8);
    // Average each half of the waterline so a single wavelet cannot kick
    // the mast sideways. The hull responds more slowly in roll than in heave.
    const m = swell(x, y);
    const l = (swell(x - 44 * size, y) + swell(x - 22 * size, y)) / 2;
    const r = (swell(x + 44 * size, y) + swell(x + 22 * size, y)) / 2;
    const wind = atWind(x, y - 98 * size);
    const height = heave(y - 0.36 * m - 0.32 * (l + r) + 0.4 * size * sin(t * 4), seconds);
    const heel = (l - r) / (size * 164) + 0.014 * sin(2.8 * t) + wind * 0.054;
    const angle = roll(0.082 * Math.tanh(heel / 0.082), seconds);
    return { x, y: height, angle, wind: clamp(0.27 + wind * 0.81, -0.44, 1.08) };
  };
}

export function createBoats(env: Waterside, water: ReturnType<typeof createWater>) {
  const { lake, ctx, state, colour, path, ellipse, scatterGlow, nearby, atWind } = env;
  const { windClock, blow } = env.wind;
  const { waterPath, sea } = water;
  // All dimensions here are in the local frame of the little cabin sloop.
  // Hull, cloth and rigging share the same center of buoyancy. The surface
  // below samples this rendering again, once per reflected wave front.
  const fleet: Boat[] = [];
  type Boat = ReturnType<typeof sloop>;
  function sloop(x: number, y: number, size: number, phase: number, direction: number) {
    const res = size < 0.4 ? 0.8 : size < 0.7 ? 1.2 : 1.75;
    const paint = layer(Math.round(210 * res), Math.round(220 * res));
    const marks: [number, number, number, number][] = [];
    const boat = {
      x,
      y,
      size,
      phase,
      direction,
      angle: 0,
      motion: boatMotion(lake, x, y, size, phase),
      glow: spring(10),
      wind: 0,
      lit: -100,
      lantern: 0,
      paint,
      res,
      marks,
    };
    const random = rng(3653);
    for (let i = 0; i < (size < 0.4 ? 18 : size < 0.7 ? 57 : 121); i++)
      boat.marks.push([random(), random() ** 0.63, random() - 0.5, random()]);
    return boat;
  }
  if (lake) fleet.push(sloop(979, 811, 0.91, 0, 1));
  else fleet.push(sloop(511, 626, 0.305, 3.8, -1), sloop(671, 718, 0.562, 0.5, 1));
  function sailAt(x: number, y: number) {
    for (let i = fleet.length - 1; i >= 0; i--) {
      const b = read(fleet[i]),
        s = b.size;
      if (sq((x - b.x) / (s * 61 + 23)) + sq((y - b.y + 59 * s) / (s * 85 + 23)) < 1.12) return b;
    }
    return null;
  }
  function lightSail(b: Boat) {
    b.lit = state.time;
    blow(b.x - 35, b.y - 82 * b.size, 0.5);
  }
  function setting(b: Boat, seconds: number) {
    const { size } = b;
    const pose = b.motion(state.time, seconds, sea.swell, atWind);
    b.x = pose.x;
    b.y = pose.y;
    b.angle = pose.angle;
    b.wind = pose.wind;
    const f = state.time - b.lit;
    b.lantern = b.glow(
      clamp(
        0.14 * state.dusk +
          0.92 * nearby(b.x, b.y - 52 * size, size * 93 + 39) +
          smoothBand(0, 0.27, f) * smoothBand(7, 4.4, f),
      ),
      seconds,
    );
  }
  function paintSails(c: Ink, b: Boat, jib: boolean) {
    const full = jib && lake;
    const strain = b.wind * 0.69 + 0.22 * sin(state.time * 1.52 + b.phase);
    const slack = sin(1.04 * state.time + 2.6 * b.phase) + 0.43 * sin(2.62 * state.time);
    const ix = jib ? -11 : -5,
      iy = jib ? -116 : -143;
    const w = jib ? -46 : 56,
      dh = jib ? 90 : 111;
    const belly = (jib ? 10 : 17) + strain * 4.2;
    // Slices of a loose curved sail. Cloth is pinned to head, tack and clew.
    function loft(u: number, v: number): [number, number] {
      const reach = 4 * v * (1 - v);
      const mid = u * (1 - u) * 4;
      const foot = (jib ? -4 : 4) * mid * v * v;
      const leech = u * reach;
      const relief = belly * mid * v * (1.15 - 0.52 * v);
      const z = 4 * v * u + relief * (1 + 0.1 * sin(state.time * 0.78 + u * 2 + v * 1.34));
      const x =
        ix + v * ((jib ? -4 : 0) + w * u) + (jib ? 0.75 : 1) * (4.3 + strain) * leech - 0.19 * z;
      const y =
        iy +
        dh * v +
        (jib ? 6 : -4) * u * v +
        foot +
        0.094 * z +
        leech * (slack * 0.78 + 0.32 * sin(u + v * 13 - state.time * 2.7));
      return [x, y];
    }
    const palette: [RGB, RGB][] = full
      ? [
          [
            [242, 162, 100],
            [211, 111, 75],
          ],
          [
            [255, 213, 147],
            [249, 165, 94],
          ],
          [
            [241, 168, 104],
            [206, 107, 69],
          ],
          [
            [197, 104, 72],
            [133, 74, 70],
          ],
        ]
      : [
          [
            [245, 214, 155],
            [239, 154, 103],
          ],
          [
            [255, 248, 213],
            [255, 210, 157],
          ],
          [
            [253, 238, 202],
            [221, 176, 139],
          ],
          [
            [195, 161, 119],
            [134, 112, 123],
          ],
        ];
    const lace = colour([255, 251, 215], [255, 218, 168]),
      shadow = colour([132, 92, 60], [104, 67, 68]);
    function fillStrip(v0: number, v1: number) {
      const p = new Path2D();
      p.moveTo(...loft(0, v0));
      for (let n = 1; n <= 10; n++) p.lineTo(...loft(n * 0.1, v0));
      for (let n = 10; n >= 0; n--) p.lineTo(...loft(n * 0.1, v1));
      p.closePath();
      const g = c.createLinearGradient(...loft(0, v1), ...loft(1, v1));
      const bend = clamp(
        0.31 + 0.063 * sin(v0 * 5 + state.time * 0.76) + strain * 0.076,
        0.14,
        0.56,
      );
      for (const [idx, at] of [0, bend, 0.71, 1].entries())
        g.addColorStop(at, colour(...read(palette[idx])));
      c.fillStyle = g;
      c.fill(p);
      return p;
    }
    fillStrip(0.003, 1);
    for (let k = 1; k <= 8; k++) {
      const v = k / 8;
      c.globalAlpha = k % 3 === 0 ? 0.12 : 0.23;
      const p = fillStrip(v - 0.125, v);
      c.fillStyle = k % 2 ? shadow : lace;
      c.globalAlpha = k % 2 ? 0.052 : 0.073;
      c.fill(p);
      for (let n = 0; n < 2; n++) {
        c.beginPath();
        for (let j = 0; j <= 10; j++) {
          const [x, y] = loft(j * 0.1, v);
          c.lineTo(x, y + n * 0.66);
        }
        c.strokeStyle = n ? lace : shadow;
        c.globalAlpha = n ? 0.28 : 0.25;
        c.lineWidth = n ? 0.57 : 0.64;
        c.stroke();
      }
    }
    for (const [u, v, t, q] of b.marks) {
      const [x, y] = loft(u, v);
      c.globalAlpha = 0.044 + 0.078 * q;
      const long = q > 0.59;
      dot(
        c,
        x,
        y,
        long ? 0.65 + 0.58 * v : 0.48,
        long ? 1.67 + q * 2 : 0.54,
        t * 0.33 - (x - ix) / (y - iy + 0.1),
        t > -0.06 ? lace : shadow,
      );
    }
    for (let n = 0; n < 3; n++) {
      c.beginPath();
      for (let j = 0; j <= 20; j++) c.lineTo(...loft(n === 2 ? 0.94 : n, j * 0.05));
      c.strokeStyle = n === 2 ? shadow : lace;
      c.globalAlpha = n === 2 ? 0.19 : 0.62;
      c.lineWidth = n === 0 ? 1.23 : 0.82;
      c.stroke();
    }
    c.globalAlpha = 1;
  }
  function drawBoat(b: Boat) {
    const c = b.paint,
      d = b.direction,
      lantern = b.lantern;
    c.setTransform(b.res, 0, 0, b.res, 105 * b.res, 201 * b.res);
    c.clearRect(-105, -201, 210, 220);
    c.scale(d, 1);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const wood = colour([123, 74, 42], [103, 60, 45]),
      rail = colour([252, 210, 140], [245, 170, 103]);
    const iron = colour([53, 58, 56], [24, 32, 49]),
      canvasWhite = colour([254, 237, 192], [233, 186, 149]);
    const dark = colour([34, 55, 61], [15, 26, 47]),
      saddle = colour([188, 106, 65], [131, 69, 55]);
    function line(x: number, y: number, a: number, z: number, w: number, color: Fill) {
      stroke(c, x, y, a, z, w, color);
    }
    // Aft stay, forestay and mast. Some rigging falls behind the sails.
    c.globalAlpha = 0.69;
    line(-8, -153, 57, -12, 0.74, iron);
    line(-8, -148, -68, -18, 0.92, wood);
    line(-8, -117, -64, -18, 0.77, wood);
    c.globalAlpha = 1;
    path(c, 'M-10 -14L-9 -158L-7.5 -158L-6.1 -13Z', wood);
    line(-9.2, -154, -9.6, -17, 0.94, rail);
    line(-8, -110, -8, -101, 1.24, iron);
    line(-18, -87, 4, -86, 1.42, wood);
    // A short forked pennant, stitched to its moving halyard.
    const flutter = windClock() + b.phase;
    // Both boats share a prevailing wind, even on opposite tacks.
    const flag = (t: number, off: number): [number, number] => [
      -8 + d * (26 + 2.4 * sin(flutter * 2.9) + 3 * b.wind) * t,
      -157 +
        off * (1 - 0.46 * t) +
        t * (2 - 3.1 * b.wind + 1.9 * sin(6.7 * flutter - 6.3 * t) + sin(flutter * 4.9 - t * 8.15)),
    ];
    const p = new Path2D();
    p.moveTo(...flag(0, 0));
    for (let j = 1; j <= 16; j++) p.lineTo(...flag(j / 16, 0));
    p.lineTo(...flag(0.73, 3.47));
    for (let j = 16; j >= 0; j--) p.lineTo(...flag(j / 16, 7.5));
    p.closePath();
    path(c, p, colour([185, 66, 40], [211, 84, 54]), '#ffcd8b', 0.47);
    paintSails(c, b, false);
    paintSails(c, b, true);
    line(-8, -30, 52, -34, 2, wood);
    line(-8, -30, 52, -34, 0.78, rail);
    line(-8, -32, 45, -11, 0.68, wood);
    line(52, -34, 43, -13, 0.88, wood);
    line(-8, -67, -28, -14, 0.63, wood);
    line(-8, -67, 22, -11, 0.66, wood);
    line(-8, -119, -14, -13, 0.74, iron);
    line(-7, -56, -6, -16, 1.4, rail);
    // Deckhouse, portholes, brass fittings and the varnished sheer.
    path(c, 'M-56 -17Q-5 -14 58 -15L53 -8L-49 -9Z', wood);
    path(c, 'M-34 -12L-27 -20L-9 -21L-4 -26L19 -25L29 -12Z', canvasWhite, wood, 0.75);
    path(c, 'M-9 -22L15 -22L20 -15L-11 -15Z', saddle);
    path(c, 'M-7 -26Q4 -29 21 -26L24 -24L-7 -24Z', rail, wood, 0.76);
    for (const x of [-21, -13, -4, 4, 12]) {
      const y = x < -10 ? -17 : -19;
      dot(c, x, y, 2.4, 2.05, 0, wood);
      dot(c, x, y, 1.95, 1.48, 0, iron);
      if (state.dusk + lantern > 0.15) {
        c.globalAlpha = clamp(0.8 * state.dusk + lantern);
        dot(c, x, y, 1.45, 1.1, 0, '#ffb060');
        c.globalAlpha = 1;
      }
    }
    line(-70, -18, -49, -16, 1.26, wood);
    line(48, -23, 48, -10, 1.26, wood);
    line(-58, -27, -57, -16, 1.18, iron);
    line(-58, -26, -30, -16, 0.69, iron);
    line(-58, -17, -50, -25, 1.4, rail);
    line(-50, -25, -49, -17, 1.1, iron);
    path(
      c,
      'M-64 -19C-28 -13 11 -10 59 -16L56 -8L50 -5Q47 0 42 1L-43 1Q-55 -2 -64 -19Z',
      dark,
      iron,
      0.67,
    );
    path(c, 'M-63 -18Q-1 -9 58 -15L56 -12Q-12 -7 -61 -16Z', rail);
    path(c, 'M-57 -13Q-9 -5 54 -10L51 -7Q-8 -3 -55 -9Z', colour([64, 98, 94], [44, 56, 72]));
    path(c, 'M-47 -4Q-7 -1 49 -5L46 -2Q-8 2 -43 -1Z', saddle);
    line(-64, -19, -41, -16, 1.65, canvasWhite);
    path(c, 'M21 -14C19 -23 27 -21 29 -15S27 -6 22 -10Z', saddle, rail, 1.1);
    dot(c, 25, -14, 2.3, 3, 0.18, iron);
    const lx = 43,
      ly = -27;
    line(lx, -29, lx, -15, 1.43, iron);
    line(lx, -28, 48, -20, 0.85, wood);
    const flame = 0.18 + 0.55 * state.dusk + lantern;
    scatterGlow(c, lx, ly, 12 + lantern * 22, '255,140,44', flame * 0.84);
    scatterGlow(c, lx, ly, 6 + lantern * 6, '255,214,105', flame);
    dot(c, lx, ly, 1.8 + 0.79 * lantern, 2.55, 0, flame > 0.56 ? '#ffface' : '#f6c074');
    dot(c, lx, ly - 3.1, 2.5, 0.87, 0, iron);
    if (lantern > 0.01) scatterGlow(c, 12, -56, 49, '255,188,77', lantern * 0.68);
  }
  function reflection(b: Boat) {
    const { size: s, x, y, phase, lantern } = b;
    const width = 210 * s,
      depth = lake ? 0.75 : 0.63;
    const swing = state.time * (lake ? 1.73 : 2.1) + phase;
    const dark = colour([32, 65, 57], [9, 27, 42]),
      spark = colour([255, 244, 206], [224, 183, 161]);
    ctx.save();
    ctx.clip(waterPath);
    ctx.translate(x, y);
    ctx.rotate(b.angle);
    ctx.translate(-x, -y);
    // Broken reflection of the real boat and lantern. The hull itself is
    // anchored to the same phase of the wave as the foremost reflected strip.
    const dyStep = lake ? 2 : s < 0.4 ? 6 : 3;
    const level = sea.swell(x, y);
    for (let k = 0; k < 166; k += dyStep) {
      const f = k / 166,
        dy = k * s * depth,
        yy = y + dy;
      const h = sea.swell(x, yy) - level;
      const ripple =
        sin(k * 0.54 + swing + 0.67 * sin(k * 0.11 - swing)) +
        sin(k * 0.93 - swing * 0.73) +
        0.5 * sin(k * 0.26 + swing * 1.45);
      const fine = 0.51 + 0.49 * sin(k * 1.972 + swing * 1.2);
      const off =
        smoothBand(0, 24, k) *
        (ripple * (1.6 + f * 8) + 1.4 * h + 1.35 * sin(2.07 * k)) *
        s *
        (lake ? 1 : 1.3);
      const src = b.res * (199.5 - k + ripple * f * 6);
      ctx.globalAlpha = clamp(
        (lake ? 0.57 : 0.449) * (1 - 0.66 * f) * (0.47 + 0.58 * fine + 0.16 * ripple),
      );
      ctx.drawImage(
        b.paint.canvas,
        0,
        src,
        b.paint.canvas.width,
        b.res * (dyStep + 0.3),
        x - width * 0.5 + off,
        yy,
        width,
        dyStep * s * depth + 0.42,
      );
    }
    ellipse(ctx, x, y + 1.87 * s, 68 * s, 3.5 * s, -0.024, dark, 0.31);
    ellipse(ctx, x - 1, y + 1 * s, 54 * s, 2.25 * s, 0, dark, 0.55);
    const flare = state.dusk * 0.34 + lantern;
    for (let i = 0; i < 46; i++) {
      const p = sin(i * 4.6 + swing),
        a = sin(i * 0.67 - 1.6 * swing);
      const f = i / 46,
        sign = i % 2 ? 1 : -1;
      const xx = x + s * (sign * (39 + 29 * f + 10 * p) + 5 * a + 4),
        yy = y + s * (f * f * 15 + 2 * p + 2);
      ellipse(
        ctx,
        xx,
        yy,
        s * (2.5 + 5 * (0.56 + 0.42 * a)),
        s * (0.58 + (0.47 + 0.33 * p) * 0.56),
        0.03 * sign,
        spark,
        (1 - f) * (0.24 + 0.38 * sq(p)),
      );
      if (i < 21 && flare > 0.05) {
        const u = x + b.direction * 43 * s + s * (p * (3 + i * 0.42) + 6 * a);
        ellipse(
          ctx,
          u,
          y + s * (5 + i * 2.5) + p * 0.74,
          (3 + 1.9 * a) * s,
          s * (1 + 0.33 * p),
          0.01,
          '#ffbe62',
          clamp(flare * (1 - i / 21) * (0.63 + 0.3 * p)),
        );
      }
    }
    if (flare > 0.1)
      scatterGlow(
        ctx,
        x + b.direction * 43 * s,
        y + 14 * s,
        12 * s,
        '255,175,63',
        0.44 * flare,
        2.9,
      );
    ctx.restore();
  }
  function boatsPass(seconds: number) {
    for (const b of fleet) {
      setting(b, seconds);
      drawBoat(b);
      reflection(b);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle);
      ctx.drawImage(b.paint.canvas, -105 * b.size, -201 * b.size, 210 * b.size, 220 * b.size);
      ctx.restore();
    }
  }

  return { fleet, boatsPass, sailAt, lightSail };
}
