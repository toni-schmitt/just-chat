import { clamp, dot, mix, read, smoothBand, spring, stroke, type Brush, type Ink } from './art.ts';
import type { Host } from './plants.ts';

const { sin, cos } = Math;

// Successive Bézier arcs share a tangent. Both ends come to rest on a flower.
const route = [
  [0, 0, 0, 0, 52, 94, 103, 99],
  [103, 99, 154, 104, 221, 55, 246, 122],
  [246, 122, 271, 189, 166, 198, 117, 153],
  [117, 153, 68, 108, -15, 151, -38, 91],
  [-38, 91, -61, 31, 0, 0, 0, 0],
] as const;

export function butterflyFlight(root: Host, phase: number, size: number) {
  const side = root.x > 750 ? -1 : 1;
  const avoid = spring(7, 0);
  const turn = spring(8);
  const duration = side > 0 ? 13 : 11.6;

  return (time: number, seconds: number, brush: Brush | null) => {
    const age = (time + phase) % (duration + 5.5);
    const air = smoothBand(0, 1.4, age) * smoothBand(duration, duration - 1.4, age);
    const u = clamp(age / duration) * route.length;
    const i = Math.min(route.length - 1, Math.floor(u));
    const [x0, y0, x1, y1, x2, y2, x3, y3] = read(route[i]);
    const t = u - i;
    const v = 1 - t;
    const x = v * v * v * x0 + 3 * v * t * (v * x1 + t * x2) + t * t * t * x3;
    const y = v * v * v * y0 + 3 * v * t * (v * y1 + t * y2) + t * t * t * y3;
    const dx = v * v * (x1 - x0) + 2 * v * t * (x2 - x1) + t * t * (x3 - x2);
    const dy = v * v * (y1 - y0) + 2 * v * t * (y2 - y1) + t * t * (y3 - y2);
    // Follow the moving tip only on takeoff and landing. A gust can bend
    // the stem quite far while the insect is already across the meadow.
    const px = mix(root.tipX, root.x, air) + side * size * x;
    const py = mix(root.tipY, root.homeY, air) - root.r * 0.6 - size * y;
    const proximity = brush ? smoothBand(165, 16, Math.hypot(px - brush.x, py - brush.y)) : 0;
    const lift = avoid(40 * proximity, seconds);
    const heading = Math.atan2(side * dx, 32 + 0.34 * dy);
    const theta = turn(mix(root.tilt * 0.65, heading, air), seconds);
    const beat = time * 21 + phase + 1.45 * sin(time * 2.2 + phase);
    const glide = smoothBand(0.52, 1, sin(time * 2.4 + phase)) * smoothBand(28, -12, dy);
    const flap = mix(
      0.81 + 0.22 * sin(2.4 * time + phase),
      mix(0.76 + 0.55 * sin(beat), 0.4, glide),
      air,
    );
    const bob = 5 * sin(4.5 * time + phase) + 2 * cos(6.7 * time) - 0.8 * cos(beat);
    return { x: px, y: py + (bob - lift) * air, theta, flap, scale: size * (1 - 0.00094 * y) };
  };
}

export function butterfly(root: Host, phase: number, hue: string, size: number) {
  const flight = butterflyFlight(root, phase, size);
  return (ctx: Ink, time: number, seconds: number, brush: Brush | null) => {
    const { x, y, theta, flap, scale } = flight(time, seconds, brush);
    if (ctx.globalAlpha === 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(theta);
    ctx.scale(scale, scale);
    // Project the wings as they fold upwards. Bank into turns so the
    // nearer wing stays visible as the far one turns edge-on.
    for (const wing of [-1, 1]) {
      const pitch = flap + wing * 0.17 * sin(theta);
      ctx.save();
      ctx.transform(wing * cos(pitch), -0.22 * sin(pitch), 0, 1, 0, 0);
      ctx.fillStyle = '#563a25';
      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.bezierCurveTo(5, -9, 16, -14, 19, -12);
      ctx.bezierCurveTo(20, -3, 15, 2, 9, 3);
      ctx.bezierCurveTo(13, 10, 5, 14, 1, 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = hue;
      ctx.beginPath();
      ctx.moveTo(1, -2);
      ctx.quadraticCurveTo(10, -10, 16, -10);
      ctx.quadraticCurveTo(15, 1, 3, 2);
      ctx.closePath();
      ctx.fill();
      dot(ctx, 5, 5, 3.8, 4.6, -0.46, hue);
      stroke(ctx, 3, -1, 13, -5, 0.64, '#754426');
      stroke(ctx, 2, 1, 9, 0, 0.54, '#8e5539');
      for (const [a, b] of [
        [17, -10],
        [17, -7],
        [15, -4],
        [8, 6],
      ] as const)
        dot(ctx, a, b, 0.85, 0.85, 0, '#ffe9ac');
      ctx.restore();
    }
    dot(ctx, 0, 1, 1.35, 6.8, 0, '#442d22');
    dot(ctx, 0, -5, 1.65, 1.9, 0, '#30211b');
    stroke(ctx, 0, -6, 3, -10, 0.6, '#392820');
    stroke(ctx, 0, -6, -3, -10, 0.6, '#392820');
    ctx.restore();
  };
}
