import type { Waterside } from './waterside.ts';
import type { createWater } from './water.ts';
import { read, clamp, mix, rng, smoothBand, sq, mod, TAU } from './art.ts';
const { sin, cos, hypot, max, abs } = Math;
export function createShore(env: Waterside, water: ReturnType<typeof createWater>) {
  const { lake, W, H, ctx, dayImg, nightImg, state, colour, curve, extract, atWind } = env;
  const { windClock, roll } = env.wind;
  const { nearY, herbTop } = water;
  // Botanical field notes. On each bank a grounded stem carries a crown of
  // painted petals, a cluster of reeds, or a nodding panicle of marram grass.
  // The axes follow the stems in the artwork. Each one is a chain of rigid links
  // with its own elastic response, inclination and weight.
  const shoreViews: ReturnType<typeof makeBank>[] = [],
    sprays: ReturnType<typeof newPlant>[] = [];
  const heads: [number, number, number, number, number, number, number, number][] = lake
    ? [
        // Flowers and seed heads: center, radii, buried root, inclination and species
        [37, 882, 25, 26, 14, 1000, 0, 1],
        [124, 851, 24, 24, 122, 913, 0, 1],
        [164, 813, 32, 28, 149, 931, 0, 1],
        [189, 865, 20, 20, 158, 923, 0, 1],
        [122, 789, 8, 19, 108, 881, 0.28, 1],
        [94, 775, 8, 28, 79, 869, 0.17, 2],
        [70, 795, 6, 25, 75, 865, -0.04, 2],
        [1317, 820, 6, 18, 1327, 897, -0.2, 1],
        [1337, 897, 14, 18, 1354, 936, -0.32, 1],
        [1362, 844, 32, 26, 1362, 932, 0, 1],
        [1402, 881, 26, 24, 1389, 937, 0, 1],
        [1394, 833, 7, 26, 1409, 907, -0.2, 2],
        [1422, 788, 8, 29, 1416, 904, 0.03, 2],
        [1453, 776, 9, 29, 1429, 888, 0.31, 2],
        [1476, 793, 7, 23, 1446, 885, 0.45, 2],
      ]
    : [
        [54, 916, 27, 19, 32, 1015, 0, 3],
        [65, 962, 26, 18, 48, 1036, 0, 3],
        [104, 934, 26, 18, 81, 1015, 0.03, 3],
        [130, 901, 14, 13, 137, 955, 0, 4],
        [153, 879, 14, 12, 150, 953, 0, 4],
        [150, 925, 11, 11, 147, 968, 0, 4],
        [172, 900, 15, 14, 171, 963, 0, 4],
        [197, 868, 15, 14, 184, 957, 0, 4],
        [198, 917, 11, 11, 192, 955, 0, 4],
        [213, 894, 14, 13, 208, 954, 0, 4],
        [235, 876, 16, 14, 219, 944, 0, 4],
        [234, 922, 12, 12, 221, 956, 0, 4],
        [260, 895, 13, 12, 239, 936, 0, 4],
        [1246, 922, 12, 12, 1266, 979, 0, 4],
        [1264, 900, 13, 13, 1295, 967, 0, 4],
        [1291, 883, 15, 14, 1307, 968, 0, 4],
        [1298, 927, 11, 11, 1305, 974, 0, 4],
        [1314, 901, 14, 13, 1320, 958, 0, 4],
        [1332, 882, 13, 13, 1330, 970, 0, 4],
        [1346, 924, 11, 11, 1333, 966, 0, 4],
        [1358, 898, 13, 12, 1345, 972, 0, 4],
        [1321, 945, 12, 10, 1311, 991, 0, 4],
        [1398, 973, 23, 18, 1389, 1031, 0, 3],
        [1427, 938, 25, 19, 1410, 1025, 0, 3],
        [1455, 966, 26, 19, 1444, 1035, 0, 3],
        [1485, 930, 26, 19, 1471, 1015, 0, 3],
      ];
  const stems: [number, number, number, number, number, number][] = lake
    ? [
        [-5, 843, 3, 703, 57, 700],
        [23, 862, 41, 724, 94, 724],
        [46, 852, 18, 741, 52, 730],
        [38, 838, 60, 743, 72, 742],
        [78, 875, 95, 752, 105, 724],
        [81, 894, 118, 751, 137, 734],
        [111, 889, 124, 754, 169, 744],
        [154, 917, 167, 802, 197, 800],
        [166, 924, 205, 759, 252, 770],
        [184, 917, 223, 798, 271, 805],
        [207, 917, 253, 837, 289, 852],
        [216, 899, 239, 828, 260, 824],
        [155, 913, 182, 739, 219, 727],
        [20, 1018, 49, 912, 77, 904],
        [53, 1036, 61, 946, 96, 934],
        [1138, 998, 1122, 906, 1075, 925],
        [1153, 979, 1146, 858, 1067, 898],
        [1157, 976, 1167, 846, 1121, 853],
        [1168, 974, 1158, 876, 1188, 839],
        [1171, 954, 1197, 834, 1244, 852],
        [1239, 898, 1241, 816, 1200, 832],
        [1275, 896, 1267, 798, 1227, 791],
        [1277, 903, 1279, 856, 1243, 850],
        [1307, 903, 1283, 792, 1269, 778],
        [1362, 930, 1336, 764, 1329, 786],
        [1415, 906, 1391, 742, 1361, 741],
        [1441, 895, 1438, 729, 1478, 718],
        [1461, 907, 1504, 741, 1531, 744],
        [1489, 866, 1516, 730, 1539, 739],
        [1427, 909, 1432, 759, 1429, 734],
        [1506, 1007, 1492, 896, 1468, 881],
        [1526, 1004, 1511, 878, 1519, 854],
      ]
    : [
        [-4, 855, 2, 737, 51, 710],
        [2, 872, 46, 690, 119, 714],
        [16, 851, 46, 736, 98, 740],
        [43, 891, 92, 724, 199, 739],
        [53, 852, 92, 776, 152, 747],
        [76, 906, 141, 777, 196, 777],
        [64, 883, 155, 742, 242, 773],
        [115, 899, 195, 753, 261, 779],
        [137, 907, 182, 793, 229, 811],
        [153, 926, 219, 800, 255, 826],
        [194, 941, 264, 829, 301, 836],
        [223, 933, 262, 845, 336, 822],
        [253, 926, 346, 816, 405, 851],
        [275, 928, 365, 820, 391, 853],
        [337, 950, 417, 869, 478, 871],
        [376, 945, 391, 880, 426, 887],
        [425, 958, 450, 890, 483, 888],
        [463, 982, 497, 882, 533, 901],
        [479, 980, 550, 916, 582, 919],
        [492, 1001, 571, 926, 640, 942],
        [562, 1006, 609, 950, 652, 959],
        [579, 1021, 666, 946, 713, 973],
        [649, 1040, 686, 988, 735, 1000],
        [1102, 1004, 1133, 897, 1168, 908],
        [1160, 987, 1161, 903, 1180, 906],
        [1324, 940, 1337, 851, 1381, 820],
        [1344, 930, 1391, 813, 1440, 810],
        [1357, 917, 1436, 802, 1485, 802],
        [1380, 911, 1453, 801, 1491, 804],
        [1426, 889, 1484, 795, 1519, 793],
        [1464, 887, 1504, 807, 1549, 798],
        [1500, 948, 1489, 883, 1533, 874],
        [1520, 978, 1539, 891, 1551, 895],
      ];
  // The low edge of each clump follows stone and moss, never the moving water.
  const roots: [number, number][] = lake
    ? [
        [0, 839],
        [36, 846],
        [68, 860],
        [116, 892],
        [148, 935],
        [170, 920],
        [201, 918],
        [250, 911],
        [285, 906],
        [310, 916],
        [345, 930],
        [410, 941],
        [1020, 961],
        [1092, 973],
        [1162, 983],
        [1172, 982],
        [1186, 940],
        [1219, 898],
        [1257, 889],
        [1309, 899],
        [1347, 933],
        [1383, 928],
        [1401, 923],
        [1430, 894],
        [1461, 867],
        [1507, 854],
        [1536, 847],
      ]
    : [
        [0, 1045],
        [105, 1041],
        [149, 993],
        [165, 962],
        [229, 939],
        [273, 933],
        [304, 925],
        [354, 922],
        [390, 929],
        [426, 947],
        [463, 984],
        [503, 1000],
        [536, 979],
        [584, 1010],
        [624, 1038],
        [677, 1053],
        [1033, 1039],
        [1079, 989],
        [1168, 956],
        [1209, 935],
        [1241, 959],
        [1269, 984],
        [1280, 1036],
        [1490, 1041],
        [1536, 1038],
      ];
  const toe = Float32Array.from({ length: W }, (_, x) => curve(roots, x));
  function newPlant(
    rootX: number,
    rootY: number,
    cx: number,
    cy: number,
    tipX: number,
    tipY: number,
    kind: number,
    k: number,
  ) {
    const joints: {
        x: number;
        y: number;
        z: number;
        dx: number;
        dy: number;
        dz: number;
        px: number;
        py: number;
        pz: number;
        a: number;
        b: number;
        t: number;
      }[] = [],
      lean = sin(k * 17.84) * 0.295;
    let length = 0;
    for (let j = 0; j <= 8; j++) {
      const t = j / 8,
        v = 1 - t;
      const x = rootX * v * v + 2 * t * v * cx + t * t * tipX;
      const y = rootY * v * v + 2 * t * v * cy + t * t * tipY;
      const z = lean * t * hypot(tipX - rootX, tipY - rootY);
      const a = joints[j - 1];
      const dx = a ? x - a.x : 0,
        dy = a ? y - a.y : 0,
        dz = a ? z - a.z : 0;
      length += hypot(dx, dy, dz);
      joints.push({ x, y, z, dx, dy, dz, px: x, py: y, pz: z, a: 0, b: 0, t });
    }
    const p = {
      joints,
      kind,
      phase: mod(k * 7.31, TAU),
      length,
      elastic: (kind === 2 ? 0.37 : kind ? 0.48 : 0.73) * (0.96 + 0.12 * sin(2.2 * k)),
      lean: 0,
      vel: 0,
      depth: 0,
      spin: 0,
    };

    return p;
  }
  function stepShore(dt: number) {
    const t = windClock();
    for (const p of sprays) {
      const n = read(p.joints[5]),
        u = atWind(n.x, n.y),
        v = atWind(n.x, n.y, roll);
      const torque =
        p.elastic *
        (0.99 * Math.tanh(u * 1.14) +
          0.045 * sin(t * 3.48 + p.phase) +
          0.025 * sin(t * 1.48 - p.phase)) *
        (0.4 + (0.12 * abs(read(p.joints[0]).x - read(p.joints[8]).x)) / p.length);
      const f = (p.kind === 2 ? 6.6 : p.kind ? 7.2 : 8.42) * (1.26 - clamp(p.length / 528, 0, 0.4));
      p.vel += dt * ((torque - p.lean) * f * f - p.vel * 1.62 * f);
      p.lean += dt * p.vel;
      p.spin +=
        dt * ((p.elastic * 0.23 * Math.tanh(v * 1.13) - p.depth) * f * f - p.spin * 1.57 * f);
      p.depth += dt * p.spin;
    }
  }
  function poseShore() {
    for (const p of sprays) {
      const knots = p.joints;
      for (let j = 1; j <= 8; j++) {
        const k = read(knots[j]),
          a = read(knots[j - 1]);
        const bend = (k.a = (p.lean - p.vel * 0.023 * k.t) * k.t * (1.75 - 0.69 * k.t));
        const roll = (k.b = p.depth * k.t);
        const c = cos(bend),
          s = sin(bend),
          cs = cos(roll),
          sn = sin(roll);
        const x = k.dx * c - k.dy * s,
          y = k.dy * c + k.dx * s;
        k.px = a.px + x;
        k.py = a.py + y * cs - k.dz * sn;
        k.pz = a.pz + y * sn + k.dz * cs;
      }
    }
  }
  function makeBank(x0: number, y0: number, w: number, h: number) {
    const rand = rng(3321 + x0),
      count = w * h;
    const day = extract(dayImg, x0, y0, w, h),
      night = extract(nightImg, x0, y0, w, h);
    const basal = new Uint8ClampedArray(count * 4),
      shade = new Uint8ClampedArray(count * 4);
    type Herb = ReturnType<typeof newPlant>;
    const tree = new Map<number, { herb: Herb; pivot: Herb['joints'][number]; cloud: number[] }>(),
      moving = new Uint8Array(count);
    // The stems and flower outlines are fixed in the source image. Index
    // them once, instead of testing every bloom against every shoreline pixel.
    const segments = stems.flatMap(([x], i) => {
      if (x <= x0 - 130 || x >= x0 + w + 130) return [];
      const joints = read(sprays[i]).joints;
      return joints.slice(1).map(({ dx, dy }, j) => ({
        i,
        j,
        start: read(joints[j]),
        dx,
        dy,
        length2: sq(dx) + 1.6 * sq(dy),
      }));
    });
    const blooms = heads
      .map(([cx, cy, rx, ry, , , a, type], idx) => ({
        idx,
        cx,
        cy,
        rx,
        ry,
        type,
        cosine: cos(a),
        sine: sin(a),
        width: rx + abs(ry * sin(a)) + 2,
        height: ry + abs(rx * sin(a)) + 1,
      }))
      .filter(({ cx }) => cx > x0 - 40 && cx < x0 + w + 40);
    const rows = Array.from({ length: h }, (_, y) =>
      blooms.filter(({ cy, height }) => abs(y0 + y - cy) <= height),
    );
    const matches = new Map<number, [number, number]>();
    function nearest(x: number, y: number) {
      const k = (((y / 3) | 0) << 12) + ((x / 3) | 0);
      const cached = matches.get(k);
      if (cached) return cached;
      let minD = Infinity,
        result: [number, number] = [-1, 0];
      for (const { i, j, start, dx, dy, length2 } of segments) {
        const u = x - start.x,
          v = y - start.y;
        const t = clamp((u * dx + 1.6 * v * dy) / length2);
        const d = sq(u - t * dx) + sq(v - t * dy) * 1.6;
        if (d < minD) {
          minD = d;
          result = [i, t < 0.5 ? j : j + 1];
        }
      }
      matches.set(k, result);
      return result;
    }

    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x0 + x,
          Y = y0 + y,
          p = y * w + x,
          k = 4 * p;
        if (Y < read(herbTop[X]) - 3 || Y >= H) continue;
        const r = read(day[k]),
          g = read(day[k + 1]),
          b = read(day[k + 2]);
        const nightB = read(night[k + 2]),
          nightR = read(night[k]);
        const dy = Y - read(nearY[X]),
          s = Y - read(toe[X]);
        let which = -1,
          joint = 8,
          alpha = 0;
        let best = 1.1;
        for (const { idx, cx, cy, rx, ry, type, cosine, sine, width } of read(rows[y])) {
          if (abs(X - cx) > width) continue;
          const u = (X - cx) * cosine + (Y - cy) * sine,
            v = (Y - cy) * cosine - (X - cx) * sine,
            d = sq(u / rx) + sq(v / ry);
          if (d > best) continue;
          const iris =
            type === 1 && ((b > r - 7 && b > g + 4 && b > 77) || d < 0.31 || (r > 211 && d < 0.79));
          const cattail = type === 2 && r - b > 47 && r > g + 11 && d < 1.065;
          const daisy =
            type === 3 && (d < 0.19 || (r > 151 && g > 126 && b > 85 && r - b < 119 && g - b < 82));
          const thrift =
            type === 4 && ((r - g > 30 && b > g - 29) || (r > 193 && g > 151) || d < 0.52);
          if (iris || cattail || daisy || thrift) {
            which = stems.length + idx;
            best = d;
            alpha = clamp((1.13 - d) * 6);
          }
        }
        if (which < 0) {
          if (s > 3) continue;
          const warm = clamp((r - b - 18) / 26) * clamp((g - b - 3) / 16);
          const dark = clamp((100 - b) / 32) * clamp((r - b + 3) / 19);
          const lit = clamp((nightR - nightB + 7) / 32);
          alpha = max(warm, dark, lit * clamp((r - b - 5) / 20));
          if (!lake && Y < 790 && nightB > nightR + 16) alpha *= 0.26;
          if (dy >= -7) alpha = mix(alpha, 1, smoothBand(-7, 1, dy));
          if (alpha < 0.064) continue;
          [which, joint] = nearest(X, Y);
        }
        if (which < 0) continue;
        const herb = read(sprays[which]),
          pivot = read(herb.joints[joint]);
        const key = which * 12 + joint;
        let part = tree.get(key);
        if (!part) {
          part = { herb, pivot, cloud: [] };
          tree.set(key, part);
        }
        const depth = herb.kind ? (rand() - 0.5) * 5.6 : (rand() - 0.5) * 8;
        const xOff = X - pivot.x + (rand() - 0.5) * 0.24,
          yOff = Y - pivot.y + (rand() - 0.5) * 0.24;
        const rootFlex = herb.kind ? 1 : smoothBand(1, 63, -s);
        part.cloud.push(xOff, yOff, depth, p, alpha, rootFlex);
        moving[p] = herb.kind ? 2 : 1;
      }
    const clusters = Array.from(tree.values());
    const bank = env.wind.foliage(
      x0,
      y0,
      w,
      h,
      clusters.map(part => part.cloud),
    );
    const groups = clusters.map(({ pivot, herb }) => ({ pivot, herb }));
    tree.clear();
    // Keep the moss and stone beneath the heads still. Only reconstruct the
    // small area behind a bloom that can be uncovered by a stronger breeze.
    // The spiral is shared by every row and both palettes at this x.
    const samples = 22;
    const sampleX = new Uint16Array(w * samples);
    const sampleY = new Float64Array(w * samples);
    for (let x = 0; x < w; x++) {
      for (let dz = 0; dz < samples; dz++) {
        const radius = 7 + dz * 1.42;
        const phi = dz * 2.39 + (x0 + x) * 0.02;
        sampleX[x * samples + dz] = clamp((x + radius * cos(phi)) | 0, 0, w - 1);
        sampleY[x * samples + dz] = radius * sin(phi);
      }
    }
    function earth(source: Uint8ClampedArray, out: Uint8ClampedArray) {
      out.fill(0);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = y * w + x,
            k = 4 * p,
            X = x0 + x,
            Y = y0 + y;
          if (Y < read(nearY[X]) - 3) continue;
          const patch = read(moving[p]) === 2;
          let r = 0,
            g = 0,
            b = 0,
            k0 = 0;
          if (patch) {
            for (let dz = 0; dz < samples; dz++) {
              const sample = x * samples + dz;
              const xx = read(sampleX[sample]),
                yy = clamp((y + read(sampleY[sample])) | 0, 0, h - 1);
              const z = yy * w + xx;
              if (read(moving[z]) === 2 || yy + y0 < read(nearY[x0 + xx])) continue;
              r += read(source[z * 4]);
              g += read(source[z * 4 + 1]);
              b += read(source[z * 4 + 2]);
              k0++;
            }
          }
          if (k0) {
            const l = 0.91 + 0.18 * rand();
            out[k] = (r / k0) * l;
            out[k + 1] = (g / k0) * l;
            out[k + 2] = (b / k0) * l;
          } else {
            out[k] = read(source[k]);
            out[k + 1] = read(source[k + 1]);
            out[k + 2] = read(source[k + 2]);
          }
          out[k + 3] = 255 * smoothBand(-1.3, 1.5, Y - read(nearY[X]));
        }
    }
    earth(day, basal);
    earth(night, shade);
    function draw() {
      let index = 0;
      for (const { pivot: k, herb } of groups) {
        const angle = k.a * (herb.kind ? 0.74 : 1),
          ca = cos(angle),
          sa = sin(angle),
          cs = cos(k.b),
          ss = sin(k.b);
        const px = k.px - x0,
          py = k.py - y0 + 0.27 * (k.pz - k.z),
          shine = 1 + 0.107 * herb.depth + 0.016 * sin(herb.phase + 0.8 * state.time);
        bank.poses.set(
          [ca, -sa, 0, px, sa * cs, ca * cs, -ss, py, k.x - x0, k.y - y0, 0, shine],
          index,
        );
        index += 12;
      }
      bank.draw({ base: state.dusk ? shade : basal, colors: state.dusk ? night : day });
    }
    return { draw, hit: bank.hit };
  }
  function initShore() {
    let index = 0;
    for (const [x, y, cx, cy, X, Y] of stems) sprays.push(newPlant(x, y, cx, cy, X, Y, 0, index++));
    for (const [X, Y, , , x, y, , type] of heads)
      sprays.push(
        newPlant(x, y, mix(x, X, 0.46) + 3 * sin(index), mix(y, Y, 0.52), X, Y, type, index++),
      );
    if (lake) shoreViews.push(makeBank(0, 669, 357, 355), makeBank(1018, 679, 518, 345));
    else shoreViews.push(makeBank(0, 663, 750, 361), makeBank(1040, 754, 496, 270));
  }
  function inReeds(x: number, y: number) {
    return shoreViews.some(b => b.hit(x, y));
  }
  function petioles() {
    const olive = colour([113, 108, 49], [42, 54, 46]),
      sun = colour([239, 196, 108], [121, 116, 94]);
    const stem = colour([89, 97, 46], [42, 51, 54]),
      light = colour([177, 167, 84], [100, 103, 84]);
    ctx.save();
    ctx.lineCap = 'round';
    for (const plant of sprays) {
      const k = plant.joints;
      const blossom = plant.kind > 0;
      const width = blossom ? (plant.kind === 2 ? 3.29 : 2.17) : 1.24;

      // Render the live support behind the petals. The world-space joints are
      // shared with the flower, including the last part tucked within its head.
      ctx.globalAlpha = blossom ? 0.92 : 0.48;
      ctx.lineWidth = width;
      ctx.strokeStyle = blossom ? stem : olive;
      ctx.beginPath();
      for (let n = 0; n < k.length; n++) {
        const j = read(k[n]);
        const xx = j.px,
          yy = j.py + 0.27 * (j.pz - j.z);
        if (n < 7) {
          const l = read(k[n + 1]);
          ctx.quadraticCurveTo(xx, yy, (xx + l.px) * 0.5, (yy + l.py + 0.27 * (l.pz - l.z)) * 0.5);
        } else ctx.lineTo(xx, yy);
      }
      ctx.stroke();
      ctx.save();
      ctx.translate(-width * 0.31, 0);
      ctx.strokeStyle = blossom ? light : sun;
      ctx.globalAlpha = blossom ? 0.65 : 0.44;
      ctx.lineWidth = width * 0.46;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
  function shorePass() {
    poseShore();
    petioles();
    for (const b of shoreViews) b.draw();
  }

  initShore();
  return { shorePass, stepShore, inReeds };
}
