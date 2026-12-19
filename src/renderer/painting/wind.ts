import { createFoliage } from './foliage.ts';
import { read, extract, clamp, mix, rng, smoothBand, TAU, type Art, type Brush } from './art.ts';
const { sin, cos, hypot, exp, min, max, abs, sqrt } = Math;
export function createWind(
  { ctx, dayImg, nightImg, scene }: Art,
  state: { time: number; dusk: number },
) {
  const foliage = createFoliage(ctx);
  const lake = scene === 'lake',
    isMeadow = scene === 'meadow';
  // Horizontal and vertical components of wind and the corresponding damped stem response.
  // The grid is in landscape space. Projected waves bunch up on the distant ridge.
  let gusts: { x: number; y: number; power: number; start: number }[] = [],
    brush: Brush | null = null;
  const windRate = 0.65,
    gustSpeed = 485;
  const windClock = () => state.time * windRate;
  function passingWave(x: number, y: number, v: number): [number, number] {
    let push = 0,
      lift = 0;
    for (const g of gusts) {
      const age = state.time - g.start,
        dx = x - g.x,
        dy = y - g.y;
      const wide = g.x < 0;
      const dist = wide
        ? dx + 0.47 * (v + 76) + 32 * sin(y * 0.021 + x * 0.002)
        : sqrt(dx * dx + dy * dy * 1.9);
      const p = (dist - age * gustSpeed) / (wide ? 206 : 150);
      if (p > 3.1 || p < -5) continue;
      const env = clamp(age * 3.8) * clamp(6.1 - age) * (wide ? 1 : 1 / (1 + dist * 0.0018));
      const amp = g.power * env * (exp(-p * p * 1.28) - 0.24 * exp(-(p + 1.75) * (p + 1.75) * 1.6));
      push += amp * (wide ? 0.85 : 0.41 + (0.83 * dx) / (dist + 34));
      lift += amp * (wide ? 0.29 : (1.28 * dy) / (dist + 51));
    }
    return [push, lift];
  }
  const NX = isMeadow ? 68 : 54,
    NY = isMeadow ? 30 : 22,
    N = NX * NY;
  const bend = new Float32Array(N),
    speed = new Float32Array(N),
    roll = new Float32Array(N),
    speedZ = new Float32Array(N);

  const airflow = new Float32Array(N * 4);
  const cells: {
    x: number;
    y: number;
    v: number;
    a: number;
    b: number;
    c: number;
    d: number;
    stiff: number;
    jitter: number;
  }[] = [];
  for (let j = 0; j < NY; j++) {
    const y = 476 + (j * 690) / (NY - 1);
    for (let i = 0; i < NX; i++) {
      const x = -90 + (i * 1716) / (NX - 1);
      // Slope falls to the lake. Use a longer wind path for foreshortened terrain.
      const v = y - 770 + 0.17 * (x - 720) * clamp((1030 - y) / 240);
      const a = x * 0.0102 + v * 0.013 + sin(x * 0.0056 - v * 0.0103) * 0.65;
      const b = x * 0.0187 - v * 0.018 + sin(v * 0.02 + x * 0.011) * 0.8;
      const c = x * 0.033 + v * 0.027 + sin(x * 0.013 - v * 0.02);
      const d = x * 0.004 + v * 0.014 + cos(x * 0.008) * 0.35;
      cells.push({
        x,
        y,
        v,
        a,
        b,
        c,
        d,
        stiff: clamp((y - 545) / 445),
        jitter: sin(x * 0.006 + v * 0.016),
      });
    }
  }
  function springStep(dt: number) {
    if (gusts.length) gusts = gusts.filter(g => state.time - g.start < 6.2);
    const t = windClock();
    for (let i = 0; i < N; i++) {
      const { x, y, v, a, b, c, d, stiff, jitter } = read(cells[i]);
      const broad = sin(a - t * 2.08 + 0.52 * sin(0.83 * t + d)),
        swirl = sin(b - t * 3.46),
        ripple = sin(c - t * 5.49);
      const surge = sin(d - t * 1.14);
      let u =
        0.074 +
        0.205 * broad +
        0.083 * swirl +
        0.029 * ripple +
        0.108 * surge +
        0.069 * max(0, broad + 0.4 * swirl) ** 2;
      let w =
        0.21 * cos(a - t * 2.08) +
        0.082 * sin(b - 3.1 * t) +
        0.037 * cos(4.5 * t - c) +
        0.055 * jitter;
      if (gusts.length) {
        const [push, lift] = passingWave(x, y, v);
        u += push;
        w += lift;
      }
      if (brush) {
        const dx = x - brush.x,
          dy = y - brush.y - 22,
          r2 = dx * dx + dy * dy;
        if (r2 < 48000) {
          const strength = 0.78 * exp(-r2 / 7350);
          u += strength * (dx * 0.031 + 0.00068 * brush.vx);
          w += strength * dy * 0.024;
        }
      }
      const omega = 11.4 - stiff * 4.8;
      speed[i] =
        read(speed[i]) + dt * ((u - read(bend[i])) * omega * omega - read(speed[i]) * 1.18 * omega);
      speedZ[i] =
        read(speedZ[i]) +
        dt * ((w - read(roll[i])) * omega * omega - read(speedZ[i]) * 1.35 * omega);
      bend[i] = read(bend[i]) + read(speed[i]) * dt;
      roll[i] = read(roll[i]) + read(speedZ[i]) * dt;
      if (isMeadow) {
        airflow[i * 4] = read(bend[i]);
        airflow[i * 4 + 1] = read(roll[i]);
        airflow[i * 4 + 2] = read(speed[i]);
        airflow[i * 4 + 3] = u;
      }
    }
    stepTrees(dt);
  }
  // Woody limbs are jointed spines with a separate flex and torsion mode.
  // Wind is taken from the slope at the foot of each tree. The roots never move.
  const grove: ReturnType<typeof limb>[] = [],
    treeViews: { draw(): void }[] = [];
  function limb(
    path: [number, number, number?][],
    airX: number,
    airY: number,
    gain: number,
    freq: number,
    phase: number,
    isPine: boolean,
  ) {
    const knots = path.map(([x, y, z = 0]) => ({
      x,
      y,
      z,
      px: x,
      py: y,
      pz: z,
      angle: 0,
      pitch: 0,
      dx: 0,
      dy: 0,
      dz: 0,
      load: 0,
    }));
    const x = clamp(Math.round(((airX + 90) * (NX - 1)) / 1716), 0, NX - 1);
    const y = clamp(Math.round(((airY - 476) * (NY - 1)) / 690), 0, NY - 1);
    const l = {
      knots,
      air: x + y * NX,
      gain,
      freq,
      phase,
      isPine,
      lean: 0,
      velocity: 0,
      turn: 0,
      angular: 0,
    };
    for (let i = 1; i < knots.length; i++) {
      const p = read(knots[i - 1]),
        q = read(knots[i]);
      q.dx = q.x - p.x;
      q.dy = q.y - p.y;
      q.dz = q.z - p.z;
      q.load = (i / (knots.length - 1)) ** 1.25;
    }
    return l;
  }
  const firs: [number, number, number, number][] = [
    [16, 389, 561, 28],
    [55, 361, 551, 41],
    [94, 448, 571, 26],
    [148, 480, 588, 26],
    [185, 534, 592, 13],
    [211, 544, 601, 12],
    [1329, 505, 586, 17],
    [1384, 482, 570, 21],
    [1425, 432, 557, 27],
    [1460, 381, 554, 44],
    [1502, 430, 549, 24],
    [1528, 446, 543, 16],
  ];
  if (lake) {
    grove.push(
      limb(
        [
          [1477, 125],
          [1420, 87, 9],
          [1370, 92, 16],
          [1299, 70, 21],
          [1255, 85, 11],
          [1200, 127, -2],
          [1145, 146, -7],
          [1080, 141, 1],
          [1020, 150, 8],
          [982, 138, 15],
        ],
        1219,
        744,
        0.122,
        3.8,
        0.29,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [1441, 88],
          [1385, 37, 8],
          [1328, 51, 13],
          [1278, 61, 18],
          [1211, 52, 16],
          [1145, 46, 9],
          [1083, 35, 3],
        ],
        1205,
        728,
        0.125,
        3.62,
        0.76,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [1475, 151],
          [1432, 144, 6],
          [1388, 166, 10],
          [1340, 177, 6],
          [1284, 193, 5],
          [1221, 210, 1],
        ],
        1320,
        781,
        0.164,
        4.12,
        3.24,
        true,
      ),
    );
    for (let j = 0; j < firs.length; j++) {
      const [x, y, base] = read(firs[j]);
      const points = Array.from({ length: 7 }, (_, k): [number, number, number] => [
        x + sin(k * 1.72 + j) * 0.87,
        mix(base, y, k / 6),
        2 * sin(k * 0.84 + j),
      ]);
      grove.push(
        limb(points, x, base + 58, 0.144 + 0.01 * cos(j), 3.12 + (j % 4) * 0.24, j * 0.49, false),
      );
    }
  }
  if (isMeadow) {
    grove.push(
      limb(
        [
          [91, 10],
          [141, 16, 6],
          [186, 31, 11],
          [220, 64, 16],
          [249, 78, 8],
          [265, 110, 3],
          [293, 124, -4],
          [339, 119, -8],
          [381, 132, -2],
          [412, 148, 4],
          [452, 148, 11],
        ],
        258,
        769,
        0.173,
        3.8,
        0.16,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [16, 57],
          [49, 45, 5],
          [77, 32, 12],
          [113, 38, 5],
        ],
        51,
        733,
        0.225,
        4.2,
        1.3,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [19, 106],
          [58, 105, -4],
          [95, 107, -8],
          [126, 119, -6],
          [163, 114, 2],
          [185, 108, 5],
        ],
        121,
        791,
        0.224,
        4.1,
        0.88,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [1, 213],
          [36, 210, 6],
          [68, 211, 12],
          [104, 220, 17],
          [137, 221, 10],
          [172, 224, 6],
          [203, 220, 14],
        ],
        95,
        841,
        0.22,
        4.55,
        3,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [4, 254],
          [36, 247, -2],
          [71, 240, 6],
          [115, 239, 9],
        ],
        74,
        869,
        0.25,
        5.1,
        4.4,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [6, 321],
          [29, 322, 3],
          [60, 332, 5],
          [84, 333, 0],
        ],
        43,
        895,
        0.273,
        4.7,
        5.3,
        true,
      ),
    );
    grove.push(
      limb(
        [
          [1257, 579],
          [1256, 552, 0],
          [1255, 527, 1],
          [1255, 501, 2],
          [1256, 477, 1],
          [1257, 452, 2],
        ],
        1257,
        598,
        0.317,
        3.25,
        0.25,
        false,
      ),
    );
    grove.push(
      limb(
        [
          [1288, 574],
          [1288, 551, -1],
          [1288, 524, 1],
          [1288, 499, 4],
          [1288, 475, 3],
          [1288, 453, 1],
          [1289, 431, 0],
        ],
        1289,
        584,
        0.313,
        2.87,
        0.98,
        false,
      ),
    );
    grove.push(
      limb(
        [
          [1318, 568],
          [1317, 550, 1],
          [1317, 528, 0],
          [1318, 504, 1],
          [1318, 482, 1],
        ],
        1317,
        579,
        0.295,
        3.58,
        2.43,
        false,
      ),
    );
  }
  function stepTrees(dt: number) {
    const t = windClock();
    for (const l of grove) {
      const u = read(bend[l.air]),
        v = read(roll[l.air]),
        phase = t * 1.42 + l.phase;
      const wind = u + 0.32 * v + 0.09 * sin(phase) + 0.043 * sin(phase * 1.69);
      const target = 0.57 * Math.tanh(wind * 1.72),
        twist = 0.26 * Math.tanh((v + u * 0.36) * 2.1);
      const f = l.freq;
      l.velocity += dt * ((target - l.lean) * f * f - l.velocity * 1.35 * f);
      l.lean += l.velocity * dt;
      l.angular += dt * ((twist - l.turn) * f * f * 1.62 - l.angular * 1.71 * f);
      l.turn += l.angular * dt;
    }
  }
  function poseTrees() {
    const t = windClock();
    for (const l of grove) {
      for (let i = 1; i < l.knots.length; i++) {
        const k = read(l.knots[i]),
          p = read(l.knots[i - 1]);
        const flex =
          l.lean - 0.088 * l.velocity * k.load + 0.017 * sin(2.4 * t + l.phase - 1.6 * k.load);
        const a = (k.angle =
          l.gain * k.load * flex * (isMeadow ? (l.isPine ? -0.82 : 0.74) : l.isPine ? 0.8 : 0.76));
        const pitch = (k.pitch = l.gain * k.load * l.turn);
        const c = cos(a),
          s = sin(a),
          z = cos(pitch),
          w = sin(pitch);
        const dx = k.dx * c - k.dy * s,
          dy = k.dy * c + k.dx * s;
        k.px = p.px + dx * z - k.dz * w;
        k.py = p.py + dy;
        k.pz = p.pz + dx * w + k.dz * z;
      }
    }
  }
  function pinePart(x: number, y: number) {
    if (isMeadow) {
      if (y < 182 && x > min(211, 62 + y * 1.59)) return 0;
      if (y < 18 + 0.21 * x && x < 97) return 1;
      if (y < 144 || (y < 160 && x > 94)) return 2;
      if (y < 216 + max(0, x - 61) * 0.151 + 2 * sin(x * 0.21) || (y < 259 && x > 126)) return 3;
      if (y < 274) return 4;
      return 5;
    }

    if (x > 1199 && y > 147 - (x - 1200) * 0.145) return 2;
    if (y < 68 - (x - 1150) * 0.058 && x > 1040) return 1;
    return 0;
  }
  function firPart(x: number, y: number) {
    if (isMeadow) return x < 1271 ? 6 : x < 1306 ? 7 : 8;
    let id = -1,
      dist = 100;
    for (let j = 0; j < firs.length; j++) {
      const [cx, top, bottom, r] = read(firs[j]);
      if (y < top - 3 || y > bottom + 4) continue;
      const dx = abs(x - cx),
        width = r * clamp(((y - top) / (bottom - top)) * 1.44, 0.075, 1) + 2.4;
      if (dx < width && dx / width < dist) {
        dist = dx / width;
        id = j + 3;
      }
    }
    return id;
  }
  function vegetationView(x0: number, y0: number, w: number, h: number, pine: boolean) {
    const day = extract(dayImg, x0, y0, w, h),
      night = extract(nightImg, x0, y0, w, h);
    const count = w * h,
      mask = new Uint8Array(count),
      weight = new Float32Array(count);
    // Cache the nearest trunk per column and reuse each pixel's branch hit
    // in the anchoring pass.
    const trunks =
      lake && !pine
        ? Array.from({ length: w }, (_, x) =>
            firs.reduce((a, b) => (abs(b[0] - x0 - x) < abs(a[0] - x0 - x) ? b : a)),
          )
        : [];
    const hits = new Int16Array(trunks.length * h);
    const random = rng(pine ? 877912 : 25863);
    type Limb = ReturnType<typeof limb>;
    interface Sprig {
      a: Limb['knots'][number];
      b: Limb['knots'][number];
      l: Limb;
      f: number;
      baseX: number;
      baseY: number;
      baseZ: number;
      phase: number;
      level: number;
      depth: number;
      pts: number[];
    }
    const trees = new Map<number, Sprig>();
    // Rebuild needles, branch wood and cypress sprays from pigment samples.
    // Each sprig is rooted in the nearest segment and has its own depth and compliance.
    function cluster(t: number, x: number, y: number) {
      const l = read(grove[t]),
        nodes = l.knots;
      const key = t * 65536 + ((y / 8) | 0) * 256 + ((x / 8) | 0);
      const cached = trees.get(key);
      if (cached) return cached;
      let nearest = Infinity,
        joint = 1,
        f = 0;
      for (let i = 1; i < nodes.length; i++) {
        const a = read(nodes[i - 1]),
          b = read(nodes[i]);
        const s = clamp(((x - a.x) * b.dx + (y - a.y) * b.dy) / (b.dx * b.dx + b.dy * b.dy));
        const score = (a.x + b.dx * s - x) ** 2 + (a.y + b.dy * s - y) ** 2;
        if (score < nearest) {
          nearest = score;
          joint = i;
          f = s;
        }
      }
      const a = read(nodes[joint - 1]),
        b = read(nodes[joint]);
      const baseX = mix(a.x, b.x, f),
        baseY = mix(a.y, b.y, f),
        baseZ = mix(a.z, b.z, f);
      const sprig: Sprig = {
        a,
        b,
        f,
        l,
        baseX,
        baseY,
        baseZ,
        phase: random() * TAU,
        level: (joint - 1 + f) / (nodes.length - 1),
        depth: (random() - 0.5) * (pine ? 12 : 5),
        pts: [],
      };
      trees.set(key, sprig);
      return sprig;
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x0 + x,
          Y = y0 + y,
          p = y * w + x,
          k = 4 * p;
        const r = read(day[k]),
          g = read(day[k + 1]),
          b = read(day[k + 2]),
          blue = read(night[k + 2]);
        const t = pine ? pinePart(X, Y) : firPart(X, Y);
        if (hits.length) hits[p] = t;
        if (t < 0) continue;
        let coverage;
        if (isMeadow) {
          if (pine) {
            if (Y >= 354 || (Y > 275 && X < 12 && Y > 311) || X > 474) continue;
            coverage = clamp(max((229 - r) / 75, (210 - g) / 76, (177 - b) / 59));
          } else {
            const [cx, top, bottom, radius] = read(
              (
                [
                  [1256, 452, 566, 16],
                  [1288, 431, 563, 18],
                  [1317, 481, 558, 11.8],
                ] as const
              )[t - 6],
            );
            const height = Y - top;
            if (
              height < -1 ||
              Y > bottom ||
              abs(X - cx) > min(radius, 2.65 + height * (t === 8 ? 0.244 : 0.216))
            )
              continue;
            if (X < 1243 && Y > 539 && r - g > 10) continue;
            coverage = max(clamp((176 - b) / 63), clamp((121 - blue) / 63));
            if (Y > 544 && r - g > 11 && blue > 63) continue;
          }
        } else if (pine) {
          if (Y >= 234 || X < 958 || X > 1495) continue;
          coverage = clamp(max((212 - r) / 73, (192 - g) / 76, (159 - b) / 55));
        } else {
          const [cx, top, bottom, radius] = read(firs[t - 3]);
          const cone = clamp(1 - abs(X - cx) / (radius * 0.7));
          coverage = max(
            clamp((147 - b) / 57) * clamp((132 - blue) / 52),
            clamp((99 - blue) / 49) * cone,
          );
          if (Y > top + (bottom - top) * 0.59)
            coverage = max(coverage, clamp((122 - b) / 48) * 0.79);
        }
        if (coverage < 0.035) continue;
        const leaf = cluster(t, X, Y);
        const green = clamp((g - r + 21) / 46),
          depth = leaf.depth + (random() - 0.5) * 4 + 2.7 * green;
        const jx = X + (random() - 0.5) * 0.49,
          jy = Y + (random() - 0.5) * 0.49;
        leaf.pts.push(
          jx - leaf.baseX,
          jy - leaf.baseY,
          depth,
          p,
          coverage * (0.88 + 0.24 * random()),
          green,
        );
        mask[p] = 1;
        weight[p] = coverage;
      }
    // Carry the stationary sky or mountains through gaps that open between branches.
    // Only the pigment directly behind the new geometry needs a back surface.
    // Extend a few pixels beyond each silhouette so no stationary antialias fringe remains.
    const margin = new Uint8Array(count);
    const border = pine ? 3 : 4;
    for (let y = 0; y < h; y++) {
      // Extend whole runs of neighboring needles once, with the same margin
      // as expanding every individual pixel.
      let x = 0;
      while (x < w) {
        while (x < w && !mask[x + y * w]) x++;
        if (x === w) break;
        const start = x;
        while (x < w && mask[x + y * w]) x++;
        for (let j = max(0, y - border); j <= min(h - 1, y + border); j++) {
          margin.fill(1, j * w + max(0, start - border), j * w + min(w, x + border));
        }
      }
    }
    const bg = (source: Uint8ClampedArray) => {
      const out = source.slice();
      for (let y = 0; y < h; y++) {
        let x = 0;
        while (x < w) {
          if (!margin[x + y * w]) {
            x++;
            continue;
          }
          const start = x;
          while (x < w && read(margin[x + y * w])) x++;
          const stop = x,
            a = y * w + max(0, start - 1),
            b = y * w + min(w - 1, stop);
          for (let i = start; i < stop; i++) {
            const fraction =
              start < 3 ? 1 : stop >= w - 2 ? 0 : (i - start + 1) / (stop - start + 1);
            const p = y * w + i,
              noise = (random() - 0.5) * 3.1;
            for (let q = 0; q < 3; q++) {
              const left = read(source[4 * a + q]),
                right = read(source[4 * b + q]);
              const pigment = mix(left, right, fraction) + noise;
              out[4 * p + q] = pigment;
            }
          }
        }
      }
      // Match the broad washes of color in the sky between the needle clusters.
      if (pine) {
        const rows = out.slice();
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const p = x + y * w;
            if (!margin[p]) continue;
            let r = 0,
              g = 0,
              b = 0,
              sum = 0;
            for (let j = -5; j <= 5; j++) {
              const at = 4 * (x + clamp(y + j, 0, h - 1) * w),
                k = 6 - abs(j);
              r += k * read(rows[at]);
              g += k * read(rows[at + 1]);
              b += k * read(rows[at + 2]);
              sum += k;
            }
            const noise = (random() - 0.5) * 3;
            out[4 * p] = r / sum + noise;
            out[4 * p + 1] = g / sum + noise;
            out[4 * p + 2] = b / sum + noise;
          }
      }
      return out;
    };
    const bright = bg(day),
      dim = bg(night),
      paint = new Uint8ClampedArray(count * 4);
    const station = new Float32Array(count),
      stationary = new Float32Array(count);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x0 + x,
          Y = y0 + y;
        if (isMeadow) {
          if (pine) {
            stationary[y * w + x] = max(
              clamp((25 - X) / 22),
              clamp((Y - 345) / 8),
              clamp((5 - Y) / 5),
            );
            station[y * w + x] = max(
              read(stationary[y * w + x]),
              clamp((73 - hypot(X - 78, 1.52 * (Y - 30))) / 35),
            );
          } else {
            const base = X < 1271 ? 550 : X < 1306 ? 548 : 541;
            station[y * w + x] = stationary[y * w + x] = clamp((Y - base) / 9);
          }
        } else if (pine) {
          stationary[y * w + x] = max(
            clamp((X - 1417) / 53),
            clamp((Y - 226) / 8),
            clamp((5 - Y) / 5),
          );
          station[y * w + x] = max(
            read(stationary[y * w + x]),
            clamp((66 - hypot(X - 1291, 1.9 * (Y - 63))) / 44),
          );
        } else {
          const part = read(hits[y * w + x]);
          const [, top, bottom] = part >= 3 ? read(firs[part - 3]) : read(trunks[x]);
          station[y * w + x] = stationary[y * w + x] = max(
            smoothBand(0.67, 0.87, (Y - top) / (bottom - top)),
            clamp((3 - min(x, w - x)) / 3),
          );
        }
      }
    const sprigs = Array.from(trees.values());
    const canopy = foliage(
      x0,
      y0,
      w,
      h,
      sprigs.map(s => s.pts),
      { fixed: station, edge: stationary },
    );
    // The packed mesh now owns the samples. Keep only the joint metadata.
    for (const sprig of sprigs) sprig.pts.length = 0;
    trees.clear();
    let lastLight = -1;
    function draw() {
      const original = state.dusk ? night : day;
      const back = state.dusk ? dim : bright;
      if (lastLight !== state.dusk) {
        for (let p = 0; p < count; p++) {
          if (!mask[p]) continue;
          const k = 4 * p;
          const contrast = min(0.75, 1 / max(0.15, read(weight[p])) - 1);
          for (let j = k; j < k + 3; j++) {
            const raw = read(original[j]);
            paint[j] = clamp(raw + (raw - read(back[j])) * contrast, 0, 255);
          }
        }
        lastLight = state.dusk;
      }
      let index = 0;
      const t = windClock();
      for (const sprig of sprigs) {
        const { a, b, f, l, baseX, baseY, baseZ, level } = sprig;
        const stem = mix(a.angle, b.angle, f),
          roll = mix(a.pitch, b.pitch, f);
        const flicker =
          sin(t * 3.2 + sprig.phase) * 0.015 + sin(t * 1.58 + level * 3 + l.phase) * 0.016;
        const sway = (0.48 + level * 0.52) * (l.lean * 0.074 + flicker);
        const yaw = roll + 0.78 * sway;
        const ca = cos(stem),
          sa = sin(stem),
          cy = cos(yaw),
          sy = sin(yaw);
        const ax = mix(a.px, b.px, f) - x0,
          ay = mix(a.py, b.py, f) - y0,
          az = mix(a.pz, b.pz, f) - baseZ;
        const tip = isMeadow ? (pine ? -0.78 : 0.75) : pine ? 0.6 * sway : 0.58 * sway;
        const glint = 1 + (0.09 * l.turn + 0.022 * sin(2.8 * t + sprig.phase)) * level;
        canopy.poses.set(
          [
            ca * cy,
            -sa * cy,
            -sy,
            ax,
            sa + 0.17 * ca * sy,
            ca - 0.17 * sa * sy,
            0.17 * (cy - 1),
            ay + 0.22 * az,
            baseX - x0,
            baseY - y0,
            tip,
            glint,
          ],
          index,
        );
        index += 12;
      }
      canopy.draw({ base: back, colors: paint, original });
    }
    return { draw };
  }
  function initTrees() {
    if (isMeadow) {
      treeViews.push(
        vegetationView(0, 0, 489, 368, true),
        vegetationView(1220, 411, 128, 169, false),
      );
      return;
    }
    if (!lake) return;
    treeViews.push(
      vegetationView(930, 0, 606, 254, true),
      vegetationView(0, 342, 241, 266, false),
      vegetationView(1294, 365, 242, 242, false),
    );
  }
  function treesPass() {
    poseTrees();
    for (const t of treeViews) t.draw();
  }

  function blow(x: number, y: number, power: number) {
    gusts.push({ x, y, power, start: state.time });
    if (gusts.length > 4) gusts.shift();
  }
  function move(p: Brush | null) {
    brush = p;
  }
  return {
    NX,
    NY,
    bend,
    roll,
    speed,
    airflow,
    windClock,
    springStep,
    treesPass,
    initTrees,
    blow,
    move,
    gustSpeed,
    foliage,
    hasGust: () => gusts.length > 0,
  };
}
