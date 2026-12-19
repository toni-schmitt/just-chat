import { waveMesh } from './waves.ts';
import type { Waterside } from './waterside.ts';
import { read, layer, clamp, mix, rng, smoothBand, sq, mod, TAU } from './art.ts';
const { sin, cos, exp, min, max, abs, PI } = Math;
export function createWater(env: Waterside) {
  const { lake, W, H, horizon, ctx, dayImg, nightImg, state, curve, extract, atWind } = env;
  const { hasGust } = env.wind;
  // The shore is measured in the original 1536 x 1024 painting. The ocean
  // contour doubles back several times to leave water between the rocky spurs.
  const shoreTop: [number, number][] = lake
    ? [
        [0, 621],
        [138, 618],
        [225, 617],
        [275, 612],
        [510, 612],
        [722, 613],
        [920, 611],
        [1092, 612],
        [1138, 615],
        [1225, 618],
        [1306, 619],
        [1380, 623],
        [1469, 622],
        [1536, 626],
      ]
    : [
        [0, 601],
        [62, 599],
        [90, 600],
        [112, 594],
        [151, 593],
        [168, 589],
        [196, 588],
        [229, 587],
        [275, 583],
        [242, 579],
        [202, 567],
        [186, 572],
        [161, 567],
        [146, 557],
        [1127, 557],
        [1194, 557],
        [1158, 566],
        [1097, 591],
        [1078, 621],
        [1043, 633],
        [1013, 627],
        [990, 636],
        [978, 655],
        [955, 665],
        [940, 656],
        [918, 663],
        [902, 676],
        [961, 674],
        [985, 680],
        [1027, 682],
        [1094, 680],
        [1072, 698],
        [1102, 700],
        [1119, 708],
        [1205, 706],
        [1240, 708],
        [1234, 715],
        [1205, 719],
        [1195, 743],
        [1178, 742],
        [1153, 759],
        [1201, 758],
        [1220, 764],
        [1283, 760],
        [1327, 764],
        [1306, 775],
        [1360, 778],
        [1393, 785],
        [1459, 782],
        [1481, 791],
        [1536, 791],
      ];
  const nearShore: [number, number][] = lake
    ? [
        [0, 820],
        [32, 830],
        [79, 847],
        [117, 873],
        [152, 893],
        [193, 895],
        [232, 885],
        [259, 883],
        [304, 901],
        [344, 930],
        [410, 936],
        [483, 953],
        [558, 971],
        [633, 1001],
        [690, 1029],
        [823, 1034],
        [904, 1003],
        [990, 982],
        [1088, 967],
        [1158, 955],
        [1187, 921],
        [1216, 896],
        [1249, 885],
        [1313, 885],
        [1359, 900],
        [1400, 894],
        [1461, 864],
        [1508, 847],
        [1536, 844],
      ]
    : [
        [0, 817],
        [45, 832],
        [89, 851],
        [124, 876],
        [179, 894],
        [221, 907],
        [253, 914],
        [316, 921],
        [356, 922],
        [401, 935],
        [437, 955],
        [460, 965],
        [505, 966],
        [543, 968],
        [594, 997],
        [664, 1026],
        [743, 1040],
        [1033, 1034],
        [1074, 985],
        [1108, 971],
        [1154, 966],
        [1194, 937],
        [1225, 929],
        [1266, 925],
        [1305, 914],
        [1341, 908],
        [1375, 888],
        [1413, 867],
        [1453, 858],
        [1510, 845],
        [1536, 840],
      ];
  const nearY = Float32Array.from({ length: W }, (_, i) => curve(nearShore, i));
  const waterPath = new Path2D();
  for (const [x, y] of [...shoreTop, ...nearShore.slice().reverse()]) waterPath.lineTo(x, y);
  waterPath.closePath();
  const wetMask = new Uint8Array(W * (H - horizon));
  function inWater(x: number, y: number) {
    if (x < 0 || x >= W || y < horizon || y >= H) return false;
    return read(wetMask[(Math.floor(y) - horizon) * W + (x | 0)]) > 0;
  }
  function makeMask() {
    // Keep the original path rasterization. Even one changed shoreline pixel
    // shifts the seeded grain along the entire surface.
    const c = layer(W, H - horizon);
    c.translate(0, -horizon);
    c.fill(waterPath);
    const px = c.getImageData(0, 0, W, H - horizon).data;
    for (let i = 0; i < wetMask.length; i++) wetMask[i] = read(px[i * 4 + 3]) > 100 ? 255 : 0;
    // Inland distance keeps hard features still while the water approaches them.
    for (let i = W; i < wetMask.length; i++)
      if (wetMask[i])
        wetMask[i] = min(
          read(wetMask[i]),
          read(wetMask[i - W]) + 1,
          i % W ? read(wetMask[i - 1]) + 1 : 255,
        );
    for (let i = wetMask.length - W - 1; i >= 0; i--)
      if (wetMask[i])
        wetMask[i] = min(
          read(wetMask[i]),
          read(wetMask[i + W]) + 1,
          i % W < W - 1 ? read(wetMask[i + 1]) + 1 : 255,
        );
  }
  // The canopy line sits a few brush widths above all of the fine leaves.
  // It separates the illumination of the water from the stems in the foreground.
  const plantEdge: [number, number][] = lake
    ? [
        [0, 690],
        [65, 690],
        [113, 706],
        [169, 727],
        [191, 747],
        [254, 758],
        [267, 791],
        [291, 799],
        [313, 857],
        [350, 939],
        [438, 1024],
        [970, 1035],
        [1040, 923],
        [1064, 872],
        [1111, 845],
        [1170, 818],
        [1200, 808],
        [1240, 779],
        [1306, 760],
        [1360, 728],
        [1421, 717],
        [1490, 706],
        [1536, 728],
      ]
    : [
        [0, 699],
        [109, 698],
        [153, 715],
        [203, 729],
        [240, 756],
        [273, 768],
        [300, 808],
        [343, 816],
        [385, 837],
        [442, 870],
        [463, 874],
        [527, 901],
        [568, 913],
        [615, 937],
        [675, 971],
        [742, 997],
        [779, 1038],
        [1031, 1039],
        [1080, 941],
        [1135, 913],
        [1208, 902],
        [1263, 881],
        [1288, 867],
        [1335, 867],
        [1365, 799],
        [1422, 786],
        [1501, 793],
        [1536, 795],
      ];
  const herbTop = Float32Array.from({ length: W }, (_, i) => curve(plantEdge, i));
  function aPatch(x: number, y: number) {
    return y > read(herbTop[x]);
  }
  // Reconstruct a smooth bed of water color where the plants occlude the surface.
  // A coarser wet grid propagates the colors from nearby open lake or sea.
  function bedLight(source: Uint8ClampedArray) {
    const gw = 194,
      gh = 62,
      K = gw * gh;
    let a = new Float32Array(K * 4),
      b = a.slice();
    for (let y = 0; y < H - horizon; y++)
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!wetMask[p] || aPatch(x, y + horizon)) continue;
        const j = ((y >> 3) * gw + (x >> 3)) * 4,
          k = p * 4;
        a[j] = read(a[j]) + read(source[k]);
        a[j + 1] = read(a[j + 1]) + read(source[k + 1]);
        a[j + 2] = read(a[j + 2]) + read(source[k + 2]);
        a[j + 3] = read(a[j + 3]) + 1;
      }
    for (let j = 0; j < a.length; j += 4) {
      const n = read(a[j + 3]);
      if (!n) continue;
      for (let c = 0; c < 3; c++) a[j + c] = read(a[j + c]) / n;
      a[j + 3] = n > 24 ? 2 : 1;
    }
    for (let pass = 0; pass < 72; pass++) {
      b.set(a);
      for (let i = 0; i < K; i++) {
        const k = i * 4;
        if (read(a[k + 3]) > 1) continue;
        let w = read(a[k + 3]) ? 0.75 : 0,
          r = read(a[k]) * w,
          g = read(a[k + 1]) * w,
          bl = read(a[k + 2]) * w;
        for (let p = 0; p < 4; p++) {
          const j = k + (p === 0 ? -4 : p === 1 ? 4 : p === 2 ? -4 * gw : 4 * gw);
          if ((a[j + 3] ?? 0) <= 0 || (p === 0 && i % gw === 0) || (p === 1 && i % gw === gw - 1))
            continue;
          const fac = p < 2 ? 1 : 0.49;
          r += fac * read(a[j]);
          g += fac * read(a[j + 1]);
          bl += fac * read(a[j + 2]);
          w += fac;
        }
        if (!w) continue;
        b[k] = r / w;
        b[k + 1] = g / w;
        b[k + 2] = bl / w;
        b[k + 3] = 1;
      }
      const swap = b;
      b = a;
      a = swap;
    }
    return (x: number, y: number, color: number) => {
      const u = max(0, x * 0.125 - 0.5),
        v = max(0, y * 0.125 - 0.5),
        k = ((u | 0) + gw * (v | 0)) * 4 + color,
        l = k + 4 * gw;
      return mix(
        mix(read(a[k]), read(a[k + 4]), u % 1),
        mix(read(a[l]), read(a[l + 4]), u % 1),
        v % 1,
      );
    };
  }

  // Use the pigment and local light under each surface patch, without a
  // stationary second set of crests or the reflection of a stationary boat.
  function waterPigments(img: ImageBitmap, w: number, h: number, step: number) {
    const source = extract(img, 0, horizon, W, H - horizon);
    const fill = bedLight(source);
    const K = W + 1,
      L = (W + 1) * (H - horizon + 1);
    const channels = [
      new Int32Array(L),
      new Int32Array(L),
      new Int32Array(L),
      new Int32Array(L),
    ] as const;
    for (let y = 0; y < H - horizon; y++) {
      let C = 0,
        R = 0,
        G = 0,
        B = 0;
      for (let x = 0; x < W; x++) {
        const k = y * W + x,
          j = (y + 1) * K + x + 1;
        if (read(wetMask[k]) && !aPatch(x, y + horizon)) {
          const p = k * 4;
          R += read(source[p]);
          G += read(source[p + 1]);
          B += read(source[p + 2]);
          C++;
        }
        channels[0][j] = read(channels[0][j - K]) + R;
        channels[1][j] = read(channels[1][j - K]) + G;
        channels[2][j] = read(channels[2][j - K]) + B;
        channels[3][j] = read(channels[3][j - K]) + C;
      }
    }
    const col = new Uint8ClampedArray(w * h * 4);
    function average(x: number, y: number, sx: number, sy: number, d: number) {
      const u = max(0, x - sx),
        v = min(W, x + sx + 1),
        top = max(0, y - sy) * K,
        bottom = min(H - horizon, y + sy + 1) * K;
      const arr = read(channels[d]);
      return (
        read(arr[bottom + v]) - read(arr[bottom + u]) - read(arr[top + v]) + read(arr[top + u])
      );
    }
    const rnd = rng(5656);
    for (let py = 0; py < h; py++) {
      const y = min(H - horizon - 1, (py * step) | 0),
        Y = y + horizon,
        d = y / (H - horizon);
      const sx = lake ? 8 : 15 + ((d * 47) | 0),
        sy = lake ? 3 : 4 + ((d * 14) | 0);
      for (let px = 0; px < w; px++) {
        const x = (px * step) | 0,
          k = y * W + x,
          i = 4 * (py * w + px),
          p = k * 4,
          e = read(wetMask[k]);
        if (!e) continue;
        const plant = smoothBand(-17, 2, Y - read(herbTop[x]));
        const edge = (1 - smoothBand(3, 56, e)) * (Y < 804 && !lake ? 1 : 0);
        const area = average(x, y, sx, sy, 3),
          broad = average(x, y, sx * 3, sy * 3, 3);
        const fixed = lake
          ? 0.3 - 0.14 * d + 0.13 * exp(-sq((x - 342) / 91)) + 0.73 * smoothBand(0.68, 0.982, d)
          : 0.237 + edge * 0.47;
        const grain = (rnd() - 0.5) * (lake ? 3.5 : 5.1);
        for (let c = 0; c < 3; c++) {
          const a = average(x, y, sx, sy, c) / max(1, area);
          const b = average(x, y, sx * 3, sy * 3, c) / max(1, broad);
          let base = mix(mix(a, b, lake ? 0.15 : 0.32), read(source[p + c]), fixed);
          if (plant > 0) base = mix(base, fill(x, y, c), plant);
          col[i + c] = base + grain;
        }
        col[i + 3] = 255 * smoothBand(0.1, plant > 0 ? 2.3 : lake ? 6 : 5.8, e);
      }
    }
    return col;
  }
  type Waves = ReturnType<typeof waveMesh>;

  function initWater() {
    makeMask();
    // Only the moving pigment under the boats needs a wave grid. Keep the
    // silhouettes, rigging, shoreline and underlying painting at full size.
    const w = 840;
    const step = W / w,
      h = Math.ceil((H - horizon) / step);
    const dst = layer(w, h),
      img = dst.createImageData(w, h);
    // Both paintings inform the shoreline, but the water and its reflections
    // are independent. Compute each palette only when it is first displayed.
    let day: Uint8ClampedArray | undefined;
    let night: Uint8ClampedArray | undefined;
    const mesh = waveMesh(lake, horizon, w, h, step),
      data = img.data;
    const n = w * h,
      shine = new Float32Array(n),
      grain = new Float32Array(n),
      rib = grain.slice(),
      fret = grain.slice(),
      wet = grain.slice();
    const rnd = rng(427604);
    // Small directionally correlated ripples break highlights into brush marks.
    for (let j = 0; j < h; j++) {
      const y = j * step,
        d = y / (H - horizon);
      let u = 0,
        v = 0,
        q = rnd() - 0.5,
        s = rnd() - 0.5;
      for (let i = 0; i < w; i++) {
        const x = i * step,
          k = j * w + i;
        const dx = x - (lake ? 342 : 413),
          width = lake ? 32 + 92 * d : 116 + 140 * d;
        const inLight = exp(-sq(dx / width));
        shine[k] = inLight * (lake ? 0.92 - 0.39 * d : 0.92 - 0.47 * d);
        const wall = read(wetMask[(y | 0) * W + (x | 0)]);
        wet[k] = wall ? smoothBand(34, 2, wall) : 0;
        const rt = lake ? 0.91 : 0.84;
        u = u * rt + (rnd() - 0.5) * 0.49;
        v = v * rt + (rnd() - 0.5) * 0.49;
        if (rnd() < 0.028) {
          q = rnd() - 0.5;
          s = rnd() - 0.5;
        }
        const above = k - w + (rnd() < 0.5 ? 1 : 0);
        grain[k] = (rnd() - 0.5) * 0.27;
        rib[k] = (u + 0.68 * q) * 0.76 + (j ? read(rib[above]) * 0.44 : 0);
        fret[k] = (v + 0.68 * s) * 0.76 + (j ? read(fret[above]) * 0.44 : 0);
      }
    }
    const model = lake ? lakeHorizon(w, h, step, mesh) : surfModel(w, h, step, mesh);
    const rays = makeSunPath(w, h, step, mesh);
    function draw() {
      mesh.update(state.time);
      const base = state.dusk
        ? (night ??= waterPigments(nightImg, w, h, step))
        : (day ??= waterPigments(dayImg, w, h, step));
      const windy = hasGust();
      const { sx, sy, cols, dx } = mesh;
      const glowR = mix(255, lake ? 247 : 250, state.dusk),
        glowG = mix(240, lake ? 190 : 169, state.dusk),
        glowB = mix(193, 162, state.dusk);
      const white = mix(251, 170, state.dusk),
        foamG = mix(251, 190, state.dusk),
        foamB = mix(235, 211, state.dusk);
      const intensity = lake ? 0.34 : 0.58;
      for (let y = 0; y < h; y++) {
        const d = y / h;
        const waveT = state.time * (lake ? 1.27 : 1.58) + 0.64 * sin(0.37 * state.time + y * 0.027);
        const u = sin(waveT),
          v = cos(waveT);
        const horiz = smoothBand(0, 0.15, d);
        const spec = lake ? 0.84 : 0.88;
        const roll = sin(state.time * 2.83 - 345 / (d + 0.54));
        for (let x = 0, i = y * cols; x < w; x += dx, i++) {
          const A = read(sx[i]),
            B = read(sy[i]),
            da = (read(sx[i + 1]) - A) / dx,
            db = (read(sy[i + 1]) - B) / dx;
          const gust = windy ? 1 + min(1.2, abs(atWind(x * step, horizon + y * step))) : 1;
          const k = y * w + x;
          const sun = read(shine[k]) > 0.001;
          for (let a = 0; a < dx && a + x < w; a++) {
            const s = k + a,
              p = s * 4;
            if (!base[p + 3]) continue;
            const f = A + da * a,
              g = B + db * a;
            const grit = read(grain[s]),
              micro = (read(rib[s]) * u + read(fret[s]) * v) * gust;
            const lit = read(shine[s]),
              wall = read(wet[s]);
            const wave = spec * (g * 0.66 - f * 0.19) + micro * 0.43 + grit * 0.72;
            const face = (g * 0.19 - f * 0.66 + micro * 0.33 + grit * 0.42) * (lake ? 0.58 : 1);
            const film = face * 0.39 + wave * 0.086;
            const shade = clamp(
              1 + film * intensity * (0.28 + 0.72 * horiz) + 0.028 * (gust - 1) * g,
              0.68,
              1.31,
            );
            const green = lake ? 0 : max(0, g + f * 0.23 - 0.18) * horiz * (1 - state.dusk * 0.53);
            const r = read(base[p]) * shade - 19 * green,
              gr = read(base[p + 1]) * shade + 7 * green,
              b = read(base[p + 2]) * shade + 5 * green;
            data[p + 3] = read(base[p + 3]);
            if (lake && !sun) {
              data[p] = r;
              data[p + 1] = gr;
              data[p + 2] = b;
              continue;
            }
            const grazing = clamp(
              1 - abs(f + 0.22 * micro + grit * 0.6 + 0.062 * roll) / (0.1 + 0.065 * lit),
            );
            const glint = clamp((wave + 0.18 * roll - 0.088) * 2.65);
            const glitter = clamp(
              (glint * glint * 0.76 + wave * 0.113) * lit * (0.24 + grazing * 1.49),
            );
            if (lake) {
              data[p] = mix(r, glowR, glitter);
              data[p + 1] = mix(gr, glowG, glitter);
              data[p + 2] = mix(b, glowB, glitter);
              continue;
            }
            const edge = clamp(1 - abs(f + 0.064 * micro + grit * 0.22) / 0.17);
            const foam = clamp((wave - 0.14 + 0.27 * wall + grit * 0.56) * 3.1) * horiz * edge;
            const cap = foam * foam * (0.48 - 0.19 * state.dusk);
            data[p] = mix(mix(r, white, cap), glowR, glitter);
            data[p + 1] = mix(mix(gr, foamG, cap), glowG, glitter);
            data[p + 2] = mix(mix(b, foamB, cap), glowB, glitter);
          }
        }
      }
      model(data);
      rays(data);
      dst.putImageData(img, 0, 0);
      ctx.drawImage(dst.canvas, 0, horizon, W, H - horizon);
    }
    return { draw, heave: mesh.heave, swell: mesh.swell };
  }
  const sea = initWater();

  // Localized wave groups travel towards the viewer. A crest moves faster
  // than its envelope. Projected sections carry a translucent face, a reflected
  // shoulder, and an irregular film of foam that only forms at the curling lip.
  function surfModel(w: number, h: number, step: number, mesh: Waves) {
    const random = rng(317);
    const between = (a: number, b: number) => a + (b - a) * random();
    const groups: {
      x: number;
      z: number;
      rise: number;
      angle: number;
      lifetime: number;
      offset: number;
      hero: boolean;
      n: number;
      rough: Float32Array;
      spark: Float32Array;
      fold: Float32Array;
      fleck: Float32Array;
      phase: number;
      stretch: number;
    }[] = [];
    function packet(
      x: number,
      z: number,
      rise: number,
      angle: number,
      lifetime: number,
      offset: number,
      hero: boolean,
    ) {
      const n = 512,
        rough = new Float32Array(n),
        spark = rough.slice(),
        fold = rough.slice(),
        fleck = rough.slice();
      let r = 0,
        gl = 0,
        q = 0;
      for (let i = 0; i < n; i++) {
        r = r * 0.89 + (random() - 0.5) * 1.6;
        gl = gl * 0.91 + (random() - 0.5) * 0.8;
        q = q * 0.76 + (random() - 0.5) * 0.7;
        rough[i] = r;
        spark[i] = gl;
        fold[i] = q;
        fleck[i] = random();
      }
      groups.push({
        x,
        z,
        rise,
        angle,
        lifetime,
        offset,
        hero,
        n,
        rough,
        spark,
        fold,
        fleck,
        phase: between(0, TAU),
        stretch: between(0.88, 1.43),
      });
    }
    for (let i = 0; i < 78; i++) {
      const z = between(0.045, 0.998),
        a = random() < 0.22 ? between(0.018, 0.19) : between(-0.18, -0.045);
      packet(between(-85, 1621), z, between(0.31, 0.96), a, between(10, 18), random(), false);
    }
    packet(783, 0.59, 1.26, -0.135, 16, 0.33, true);
    packet(607, 0.57, 1.18, -0.13, 16, 0.83, true);
    packet(934, 0.78, 1.01, -0.11, 18, 0.23, true);
    packet(288, 0.43, 0.85, 0.085, 14, 0.18, true);
    packet(696, 0.369, 0.8, -0.091, 16, 0.85, true);
    packet(996, 0.399, 0.9, -0.08, 14, 0.38, true);
    groups.sort((a, b) => a.z - b.z);
    function draw(data: Uint8ClampedArray) {
      const rSea = 21 - 9 * state.dusk,
        gSea = 110 - 58 * state.dusk,
        bSea = 124 - 52 * state.dusk;
      const rS = 246 - 63 * state.dusk,
        gS = 250 - 51 * state.dusk,
        bS = 231 - 14 * state.dusk;
      const e = 1 / step;
      for (const g of groups) {
        const {
          x,
          z,
          rise,
          angle,
          lifetime,
          offset,
          hero,
          rough,
          spark,
          fold,
          fleck,
          phase,
          stretch,
        } = g;
        const wave = mod(state.time / lifetime + offset, 1),
          alive = sin(wave * PI) ** 1.5;
        if (alive < 0.015) continue;
        const depth = 0.225 + z,
          drift = (wave - 0.5) * 103 * depth * depth;
        const mx = x + drift * angle * 0.8 + 17 * depth * sin(0.17 * state.time + phase);
        const my = z * (H - horizon) + drift,
          half = (hero ? 316 : 202) * depth * stretch;
        const i0 = max(0, ((mx - half) * e) | 0),
          i1 = min(w, ((mx + half) * e) | 0);

        const phase0 = phase + state.time * 0.72;

        const hh = (hero ? 25 : 18) * rise * depth * depth;
        const sunX = 416 + sin(0.31 * state.time + phase) * 21;
        const cc = cos(phase0),
          ss = sin(phase0);
        for (let i = i0; i < i1; i++) {
          const X = i * step,
            f = (X - mx) / half;
          const waveShape = max(0, 1 - f * f),
            taper = waveShape * waveShape;
          const env = alive * taper;
          if (env < 0.014) continue;
          const j = (i + 137 + (x | 0)) & 511;
          const roll = sin(f * 9.15 + phase0) + 0.58 * sin(f * 19.3 - phase0 * 0.81);
          const grain = (read(rough[j]) * cc + read(rough[(j + 187) & 511]) * ss) * 0.63;
          const chop = read(fold[j]) * 0.74 + grain * 0.56;
          const wr = 1 + 0.09 * roll + 0.049 * grain;
          const height = hh * env * wr;
          const base =
            my +
            angle * (X - mx) * (0.6 + 0.42 * z) +
            depth * (roll * 1.72 + grain + chop * 0.78 + sin(f * 5.2 + phase) * 1.79);
          const top = (base - 0.53 * height - 0.45 * mesh.heave(X, horizon + base)) * e;
          if (top < 0 || top >= h) continue;
          const index = (top | 0) * w + i;
          if (!data[index * 4 + 3]) continue;
          const motion = sin(phase0 * 1.7 + f * 26);
          const glow = clamp(1 - abs((X - sunX) / (320 + 0.23 * my)));
          const illum = clamp(
            0.24 + read(spark[j]) * 0.64 + chop * 0.48 + 0.26 * motion + 0.23 * glow + 0.17 * roll,
          );
          const crest = clamp((illum - 0.23) * 1.64);
          const spume = (0.24 + crest * 0.97) * (1 - 0.23 * state.dusk);
          const shadow = (hero ? 0.66 : 0.51) * env;
          const curls = env * clamp((grain + 1.5 * read(fold[j]) + 0.5 * roll + 0.4) * 0.5);
          const faceRadius = max(2, height * e * 1.8);
          const backRadius = faceRadius * 0.65;
          const edge = max(0.32, depth * e * (0.38 + 1.7 * illum + 0.41 * chop));
          const extra = clamp(0.9 + 0.12 * motion + 0.1 * roll);
          const rLip = rS + glow * 9,
            gLip = gS - glow * (22 + 8 * state.dusk),
            bLip = bS - glow * (46 + 19 * state.dusk);
          const upper = max(0, Math.floor(top - backRadius - 1.6)),
            lower = min(h - 1, Math.ceil(top + faceRadius + 2));
          for (let y = upper; y <= lower; y++) {
            const off = (y * w + i) * 4;
            if (!data[off + 3]) continue;
            const dy = y - top;
            const u = clamp(1 - abs(dy) / (dy < 0 ? backRadius : faceRadius));
            const face = dy >= 0;
            const shear = face ? u * u * shadow * extra * (1 + 0.08 * chop) : 0;
            const light = face ? 0 : 0.18 * u * u * env;
            const line = clamp(1 - abs(dy) / edge);
            const spray = face
              ? curls *
                0.56 *
                clamp(1 - abs(dy - 0.9) / max(1.1, edge * 2.6)) *
                read(fleck[(j + y * 67) & 511])
              : 0;
            const white = clamp(light + line * spume * clamp(env * 2.7) + spray);
            const shade = 1 - shear;
            data[off] = (read(data[off]) * shade + rSea * shear) * (1 - white) + white * rLip;
            data[off + 1] =
              (read(data[off + 1]) * shade + gSea * shear) * (1 - white) + white * gLip;
            data[off + 2] =
              (read(data[off + 2]) * shade + bSea * shear) * (1 - white) + white * bLip;
          }
        }
      }
    }
    return draw;
  }
  // High points on the short wind waves catch the reflection in broken strokes.
  function makeSunPath(w: number, h: number, step: number, mesh: Waves) {
    const r = rng(70427),
      lights: { x: number; y: number; len: number; p: number; sv: number; intensity: number }[] =
        [];
    const glints = lake ? 1790 : 2310;
    for (let i = 0; i < glints; i++) {
      const depth = r() ** 1.45,
        y = depth * (H - horizon) * (lake ? 0.84 : 0.77) + 4;
      const range = lake ? 53 + depth * 179 : 209 + depth * 271;
      const x = (lake ? 342 : 415) + (r() + r() + r() - 1.5) * range;
      const len = (1.34 + r() ** 3 * 20) * (lake ? 1.12 : 1.65) * (0.6 + depth * 1.25);
      const p = r() * TAU;
      const sv = (lake ? 1.12 : 1.54) + r() * (lake ? 1.22 : 1.37);
      const intensity = ((lake ? 0.74 : 0.53) + r() * 0.65) * (1 - 0.28 * depth);
      lights.push({ x, y, len, p, sv, intensity });
    }
    function rays(data: Uint8ClampedArray) {
      const red = 255,
        green = 251 - 51 * state.dusk,
        blue = 223 - 49 * state.dusk;
      for (const l of lights) {
        const a = state.time * l.sv + l.p,
          v = 0.5 + 0.5 * cos(a);
        if (v < 0.25) continue;
        const x = l.x + sin(0.52 * a + l.x * 0.006) * 8,
          y = l.y - mesh.heave(x, horizon + l.y) * 0.76 + sin(a * 0.73) * 1.5;
        const center = x / step,
          row = y / step;
        const glow = l.intensity * v * v * (0.75 + 0.25 * cos(a * 1.57));
        const length = (l.len * (0.5 + 0.48 * v) + 0.82) / step;
        const lean = lake ? 0.012 * sin(l.p) : sin(l.p) * 0.103;
        const i0 = max(0, Math.floor(center - length)),
          i1 = min(w - 1, Math.ceil(center + length));
        for (let j = i0; j <= i1; j++) {
          const dx = j - center,
            alpha = glow * max(0, 1 - sq(dx / length));
          const z = row + dx * lean + 0.12 * sin(j * 0.46 + l.p),
            yy = Math.floor(z),
            weight = z - yy;
          for (let m = 0; m < 2; m++) {
            const k = 4 * ((yy + m) * w + j);
            if (!data[k + 3]) continue;
            const f = clamp(alpha * (m ? weight : 1 - weight) * (lake ? 1.04 : 0.99));
            data[k] = mix(read(data[k]), red, f);
            data[k + 1] = mix(read(data[k + 1]), green, f);
            data[k + 2] = mix(read(data[k + 2]), blue, f);
          }
        }
      }
    }
    return rays;
  }
  // Thin accents on grazing wavelets in the sheltered cove. Each short stroke
  // follows an actual crest and breaks up before reaching its tapered ends.
  function lakeRipples(w: number, h: number, step: number, mesh: Waves) {
    const r = rng(12732),
      light: {
        x: number;
        y: number;
        d: number;
        size: number;
        a: number;
        t: number;
        speed: number;
        rough: number;
        tilt: number;
      }[] = [];
    for (let i = 0; i < 611; i++) {
      const d = 0.025 + r() * 0.914;
      const x = r() * W,
        y = d * (H - horizon);
      if (x > 212 && x < 439 && r() > 0.13) continue;
      const size = (5 + 25 * r() ** 1.8) * (0.66 + 1.09 * d);
      const a = (0.074 + r() ** 3 * 0.418) * (0.566 + 0.61 * d);
      light.push({
        x,
        y,
        d,
        size,
        a,
        t: r() * TAU,
        speed: 0.58 + r() * 1.14,
        rough: r(),
        tilt: (r() - 0.5) * 0.064,
      });
    }
    const tex = Float32Array.from({ length: 1159 }, () => r());
    function touches(data: Uint8ClampedArray) {
      const red = 248 - 42 * state.dusk,
        green = 241 - 28 * state.dusk,
        blue = 208 + 20 * state.dusk;
      for (const { x, y, d, size, a, t, speed, tilt } of light) {
        const f = state.time * speed,
          life = 0.52 + 0.48 * cos(f + t);
        if (life < 0.29) continue;
        const amp = a * life * life;
        const X = x + 10 * sin(t + f * 0.42),
          Y = y + sin(t * 0.72 + f * 0.65) * (1.29 + d * 2.7);
        const length = (size * (0.6 + 0.39 * life)) / step;
        const center = X / step;
        const a0 = max(0, (center - length) | 0),
          a1 = min(w - 1, Math.ceil(center + length));
        const b0 = mesh.heave(X - size, horizon + Y),
          b1 = mesh.heave(X + size, horizon + Y),
          b2 = mesh.heave(X, horizon + Y);
        const reflect = 0.9 + 0.1 * sin(t * 4.44 + f);
        for (let i = a0; i <= a1; i++) {
          const u = (i - center) / length;
          const rise = mix(b2, u < 0 ? b0 : b1, abs(u));
          const off = tilt * u * length + 0.26 * sin(t + u * 5.2 + 0.63 * f);
          const v = (Y - 0.68 * rise) / step + off,
            iy = v | 0;
          const grain = read(tex[(i + ((y * 117) | 0)) % 1159]);
          const power = amp * max(0, 1 - u * u) * (0.29 + 0.94 * grain);
          for (let j = 0; j < 3; j++) {
            const k = 4 * ((iy + j) * w + i);
            if (!data[k + 3]) continue;
            const l = j === 2 ? -0.21 * power : power * (j === 0 ? 1 - (v - iy) : v - iy);
            data[k] = mix(read(data[k]), red * reflect, l);
            data[k + 1] = mix(read(data[k + 1]), green, l);
            data[k + 2] = mix(read(data[k + 2]), blue, l);
          }
        }
      }
    }
    return touches;
  }
  // Samples of incident light from the actual opposing shore. Reflect the view
  // ray about each surface normal, so the pine silhouettes flicker on the water.
  function lakeHorizon(w: number, h: number, step: number, mesh: Waves) {
    const y0 = 329,
      rows = 302;
    let day: Uint8ClampedArray | undefined;
    let night: Uint8ClampedArray | undefined;
    const minor = lakeRipples(w, h, step, mesh);
    const wiggle = new Float32Array(w);
    function draw(data: Uint8ClampedArray) {
      const sky = state.dusk
        ? (night ??= extract(nightImg, 0, y0, W, rows))
        : (day ??= extract(dayImg, 0, y0, W, rows));
      for (let i = 0; i < w; i++) wiggle[i] = 2 * sin(0.8 * state.time + i * step * 0.0137);
      minor(data);
      const dh = 212 / step;
      for (let j = 0; j < dh; j++) {
        const Y = j * step;
        const near = clamp((218 - Y) / 99);
        const Z = (Y + 89) * 0.000036;
        const off = j * mesh.cols;
        const base =
          sin(0.86 * state.time + j * 0.83) * 0.083 + cos(1.38 * state.time + j * 0.43) * 0.076;
        const jitter = sin(state.time * 2.3 - j * 3.86) + sin(state.time * 1.23 - j * 1.71);
        for (let i = 0; i < w; i++) {
          const x = i * step;
          const distance = min(x, W - x);
          if (distance > 375) continue;
          const k = 4 * (i + w * j);
          if (!data[k + 3]) continue;
          const f = i / mesh.dx,
            u = f | 0;
          const a = read(mesh.sx[off + u]),
            b = read(mesh.sx[off + u + 1]);
          const slope = mix(a, b, f - u) + base;
          const norX = (b - a) * 0.49,
            norZ = slope + 0.08 * jitter;
          const nx = norX * Z,
            nz = norZ * Z * 3.9;
          const incident = (Y - 8) * 0.0011;
          const dot = (2 * (nz - incident + (nx * (x - 768)) / 1080)) / (1 + nx * nx + nz * nz);
          const tx = clamp(x - nx * dot * 1100 + 2.25 * jitter + read(wiggle[i]), 0, 1535) | 0;
          const ty = clamp(282 - 1100 * (-incident - dot) + 0.11 * distance, 0, 301) | 0;
          const p = (ty * W + tx) * 4,
            fac = near * clamp((375 - distance) / 131) * clamp((Y - 4) * 0.071) * 0.34;
          data[k] = mix(read(data[k]), read(sky[p]) * 0.83 + 7, fac);
          data[k + 1] = mix(read(data[k + 1]), read(sky[p + 1]) * 0.83 + 10, fac);
          data[k + 2] = mix(read(data[k + 2]), read(sky[p + 2]) * 0.83 + 16, fac);
        }
      }
    }
    return draw;
  }

  return { inWater, waterPath, nearY, nearShore, wetMask, herbTop, sea };
}
