import { clamp, mix, read, TAU } from './art.ts';

const { cos, sin, sqrt, min, max } = Math;

// Sum dispersive wave trains on a perspective grid. The curvature of the
// wave, as well as its elevation, determines the crest, face and back light.
export function waveMesh(lake: boolean, horizon: number, w: number, h: number, step: number) {
  const dx = lake ? 6 : 5,
    dy = 2,
    cols = Math.ceil(w / dx) + 2,
    rows = Math.ceil(h / dy) + 14;
  const bands: [number, number, number, number][] = lake
    ? [
        [114, 0.57, 1.42, 0.36],
        [77, -0.32, 0.93, 2.1],
        [56, 0.21, 0.76, 0.35],
        [37, -0.75, 0.61, 1.8],
        [29, 0.18, 0.5, 2.3],
        [21, 0.48, 0.41, 0.83],
        [14, -0.26, 0.33, 1.26],
        [10, 0.28, 0.2, 2.59],
        [7, -0.34, 0.12, 3.8],
      ]
    : [
        [156, 0.47, 5.1, 1.07],
        [122, -0.2, 3.7, 3.26],
        [91, 0.63, 3.22, 0.58],
        [72, 0.32, 2.96, 2.3],
        [52, -0.41, 1.79, 4.7],
        [34, 0.68, 1.13, 3.1],
        [22, 0.12, 0.87, 1.35],
        [13, -0.42, 0.53, 2.1],
        [9, 0.37, 0.31, 1.49],
      ];
  const count = bands.length,
    K = rows * cols,
    terms = new Float32Array(K * 2 * count);
  const omega: number[] = [],
    intensity: number[] = [],
    ct = new Float32Array(count),
    st = ct.slice();
  const rise = new Float32Array(K),
    normal = new Float32Array(K),
    slope = new Float32Array(K);
  const sx = new Float32Array(cols * h),
    sy = sx.slice(),
    crest = sx.slice();
  for (let b = 0; b < count; b++) {
    const [length, dir, height, off] = read(bands[b]);
    const k = TAU / length;
    omega.push(sqrt(k * (lake ? 9.8 : 18.3)));
    intensity.push(k * (0.92 + 0.19 * cos(dir)));
    for (let row = 0; row < rows; row++) {
      const s = ((row - 5) * dy * step + 154) / (lake ? 456 : 442);
      for (let col = 0; col < cols; col++) {
        const x = ((col * dx * step - 768) * 0.36) / s;
        const z = -(lake ? 456 : 442) / s;
        const azimuth = dir + 0.055 * sin(z * 0.014 + 0.004 * x + b);
        const phase =
          k * (sin(dir) * x + cos(dir) * z) +
          off +
          0.79 * sin(0.012 * x + b * 5 + 0.009 * z) +
          0.27 * sin(((x * 0.077 + z * 0.057) * (b + 1)) / 7) +
          0.52 * cos(azimuth * 8 + z * 0.014);
        const a =
          height *
          clamp(
            0.65 +
              0.32 * sin(b * 1.8 + x * 0.013 + z * 0.011) +
              0.22 * cos(0.007 * x - 0.016 * z + b),
            0.36,
            1.08,
          );
        const j = 2 * ((row * cols + col) * count + b);
        terms[j] = a * sin(phase);
        terms[j + 1] = a * cos(phase);
      }
    }
  }
  function update(time: number) {
    for (let i = 0; i < count; i++) {
      const p = time * read(omega[i]);
      ct[i] = cos(p);
      st[i] = sin(p);
    }
    for (let j = 0, k = 0; j < K; j++) {
      let height = 0,
        s = 0,
        sharp = 0;
      for (let b = 0; b < count; b++) {
        const a = read(terms[k++]),
          q = read(terms[k++]),
          c = read(ct[b]),
          t = read(st[b]);
        height += a * c - q * t;
        s += (q * c + a * t) * read(intensity[b]);
        sharp += (a * c - q * t) * read(intensity[b]);
      }
      rise[j] = height;
      normal[j] = s;
      slope[j] = sharp;
    }
    // Rasterize the elevated grid from back to front. No painted wave is moved.
    for (let x = 0; x < cols; x++) {
      let prev = -15,
        last = 0;
      for (let j = 0; j < rows; j++) {
        const ix = j * cols + x,
          z = (j - 5) * dy,
          r = (z * step + 154) / (lake ? 456 : 442);
        const screen = z - (read(rise[ix]) * r) / step;
        const cap = min(h, Math.ceil(screen));
        const behind = j === 0 ? ix : ix - cols;
        const inv = 1 / max(0.04, screen - prev);
        for (let y = last; y < cap; y++) {
          const a = clamp((y - prev) * inv),
            p = y * cols + x;
          sx[p] = mix(read(normal[behind]), read(normal[ix]), a);
          sy[p] = mix(read(slope[behind]), read(slope[ix]), a);
          crest[p] = mix(read(rise[behind]), read(rise[ix]), a) * r;
        }
        last = max(last, cap);
        prev = screen;
      }
    }
  }
  function sample(field: Float32Array, x: number, row: number) {
    const col = clamp(x / (dx * step), 0, cols - 2);
    const i = (row | 0) * cols + (col | 0);
    const u = col - (col | 0);
    return mix(
      mix(read(field[i]), read(field[i + 1]), u),
      mix(read(field[i + cols]), read(field[i + cols + 1]), u),
      row - (row | 0),
    );
  }
  function heave(x: number, y: number) {
    return sample(crest, x, clamp((y - horizon) / step, 0, h - 2));
  }
  // A passing crest can hide the surface behind it. Float the hull on the
  // continuous world grid, not the topmost visible pixel of the breaker.
  function swell(x: number, y: number) {
    const depth = y - horizon;
    const scale = (depth + 154) / (lake ? 456 : 442);
    return sample(rise, x, clamp(5 + depth / (step * dy), 0, rows - 2)) * scale;
  }
  return { cols, dx, update, sx, sy, heave, swell };
}
