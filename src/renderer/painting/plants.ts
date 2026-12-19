import { read, clamp, mix, rng } from './art.ts';
const { sin, cos, hypot, min, max, abs, sqrt } = Math;
export interface Host {
  x: number;
  tipX: number;
  tipY: number;
  homeY: number;
  h: number;
  r: number;
  tilt: number;
  root?: [number, number, number, number];
  seed?: number;
  softness?: number;
  bow?: number;
  z?: number;
}

export function meadowPlants(hostA: Host, hostB: Host) {
  const R = rng(5292),
    rand = (lo: number, hi: number) => mix(lo, hi, R());
  // Keep the roots off the footpath and rocks. The tips can lean over them.
  const ridge: [number, number][] = [
    [0, 685],
    [79, 716],
    [149, 725],
    [219, 739],
    [277, 744],
    [337, 735],
    [400, 715],
    [466, 706],
    [520, 699],
    [641, 677],
    [740, 666],
    [845, 642],
    [920, 625],
    [979, 616],
    [1053, 610],
    [1108, 615],
    [1161, 611],
    [1203, 599],
    [1240, 594],
    [1266, 581],
    [1315, 576],
    [1372, 559],
    [1442, 544],
    [1536, 526],
  ];
  const trail: [number, number, number][] = [
    [602, 1151, 1157],
    [610, 1131, 1148],
    [615, 1140, 1153],
    [620, 1140, 1154],
    [627, 1127, 1147],
    [632, 1116, 1135],
    [640, 1090, 1117],
    [646, 1073, 1101],
    [650, 1067, 1097],
    [655, 1080, 1106],
    [661, 1102, 1129],
    [669, 1132, 1159],
    [677, 1150, 1182],
    [686, 1167, 1200],
    [695, 1174, 1212],
    [704, 1177, 1215],
    [712, 1163, 1210],
    [720, 1141, 1195],
    [728, 1100, 1177],
    [743, 1031, 1128],
    [758, 959, 1065],
    [774, 886, 1003],
    [789, 831, 949],
    [803, 788, 895],
    [816, 752, 848],
    [828, 728, 809],
    [844, 705, 784],
    [861, 681, 773],
    [874, 680, 777],
    [889, 692, 815],
    [911, 724, 884],
    [932, 760, 919],
    [952, 724, 920],
    [982, 650, 918],
    [1010, 601, 944],
    [1024, 568, 911],
    [1170, 434, 1004],
  ];
  function lineAt(points: number[][], x: number, k = 1) {
    if (x <= read(read(points[0])[0])) return read(read(points[0])[k]);
    let low = 0;
    let high = points.length - 1;
    while (high - low > 1) {
      const mid = (high + low) >> 1;
      if (x <= read(read(points[mid])[0])) high = mid;
      else low = mid;
    }
    const p = read(points[high]),
      q = read(points[low]);
    if (x >= read(p[0])) return read(p[k]);
    return mix(read(q[k]), read(p[k]), (x - read(q[0])) / (read(p[0]) - read(q[0])));
  }
  function soil(x: number, y: number) {
    let dist = y - lineAt(ridge, x);
    if (dist < 0) return dist;
    if (y >= 606 && x > 480 && x < 1280) {
      const left = lineAt(trail, y),
        right = lineAt(trail, y, 2);
      const scale = clamp((y - 587) / 361);
      const bay =
        sin(0.047 * x + 0.038 * y) * 4.3 +
        sin(y * 0.092 - x * 0.05) * 5.3 +
        sin(y * 0.137 + x * 0.093) * 3.2;
      const fringe =
        scale * (bay + 2.6 * cos(0.53 * x + 0.28 * y) + 0.96 * sin(0.96 * x - 0.58 * y));
      dist = min(
        dist,
        max(left - x, x - right) * max(0.33, 1 / (1 + abs(lineAt(trail, y + 3) - left) / 3)) +
          fringe,
      );
    }
    if (x > 1088 && x < 1370 && y > 811) {
      const dx = x - 1279,
        dy = y - 880;
      dist = min(
        dist,
        (hypot(dx * 0.81 - dy * 0.48, dy * 1.6 + dx * 0.53) - 78) * 0.65,
        (hypot(x - 1164, (y - 908) * 1.12) - 37) * 0.87,
      );
    }
    return dist;
  }
  function sow() {
    const batch: [number, number[]][] = [];
    const add = (order: number, data: number[]) => batch.push([order, data]);
    // Behind the oats the lake continues to the near shore.
    add(-1000, [0, 598, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const deep = (y: number) => clamp((y - 676) / 355);
    const slope = (x: number, y: number) => clamp((y - lineAt(ridge, x)) / 255);
    // Crown geometry, shared by stem, leaves and flowers. The third dimension is
    // inclination towards the viewer. Keep the arc length the same as the stem flexes.
    const sinc = (n: number) => (abs(n) < 0.00001 ? 1 : sin(n) / n);
    function anchored(
      x: number,
      y: number,
      h: number,
      lean: number,
      bow: number,
      z: number,
    ): [number, number, number, number] {
      const r = h * sinc(bow * 0.5);
      return [x - r * sin(lean) * cos(z), y + r * (cos(lean) * cos(z) - 0.31 * sin(z)), h, lean];
    }
    function grounded(x: number, y: number, h: number, angle: number, bow: number, z: number) {
      const first = anchored(x, y, h, angle, bow, z);
      if (soil(first[0], first[1]) >= 2 || first[1] > 1034) return first;
      for (let f = 0.93; f > 0.34; f -= 0.06) {
        for (const a of [angle, angle - 0.44 * (1 - f), angle + 0.44 * (1 - f)]) {
          const base = anchored(x, y, h * f, a, bow, z);
          if (soil(base[0], base[1]) >= 2) return base;
        }
      }
      return null;
    }
    function grass(x: number, y: number, fat: boolean) {
      const dist = soil(x, y);
      if (dist < -1.7) return;
      const depth = deep(y),
        side = slope(x, y);
      const patch =
        sin(x * 0.032 + sin(y * 0.034) * 1.7) +
        sin(y * 0.075 + x * 0.022) * 0.65 +
        cos(x * 0.115 - y * 0.039) * 0.25;
      const stiff = clamp(dist * 0.051, 0.09, 1);
      const h =
        (8 + side * 15 + depth * 35 + patch * (1.9 + depth * 3.2)) *
        rand(0.66, 1.56) *
        (fat ? 0.84 : 1.04) *
        (0.32 + 0.68 * stiff);
      const z = rand(-0.43, 0.48),
        tilt = rand(-0.48, 0.67) + 0.15 * patch + 0.29 * (1 - depth) + 0.09;
      const bow = rand(-0.38, 0.61) + tilt * 0.53;
      const root = anchored(x, y, h, tilt, bow, z);
      const clearance = soil(root[0], root[1]);
      if (clearance < -(fat ? 0 : 2.4) - depth * 1.6) return;
      if (fat && clearance < 3 && R() > 0.41) return;
      const width = (fat ? rand(2, 4.7) : rand(0.64, 1.84)) * (0.81 + 0.45 * side + depth * 0.39);
      const gloss = rand(0.86, 1.13) + (fat ? -0.034 : 0.052) + 0.048 * patch;
      const kind = fat ? 0 : 1;
      add(root[1] - (fat ? 15 + depth * 12 : 0), [
        ...root,
        kind,
        width,
        bow,
        z,
        R(),
        rand(0.72, 1.24),
        gloss,
        0,
        x,
        y,
        0,
        0,
      ]);
    }
    // The thick undergrowth closes gaps between bundles of longer, finer blades.
    for (let i = 0; i < 30300; i++) {
      const x = rand(-24, 1560),
        v = R(),
        a = lineAt(ridge, x),
        y = a + v ** 1.36 * (1044 - a);
      grass(x, y, true);
    }
    for (let i = 0; i < 21600; i++) {
      const x = rand(-36, 1566),
        y = rand(lineAt(ridge, x) - 1, 1035);
      grass(x, y, false);
    }
    // Place loose strokes along the top of each bank. They flash pale in a gust.
    function bloom(
      x: number,
      y: number,
      kind: number,
      rx: number,
      ry: number,
      h: number,
      tilt: number,
      orderBias = 0,
    ) {
      const seed = R(),
        bow = rand(-0.18, 0.26) + tilt * 0.51,
        z = rand(-0.27, 0.32);
      const root = grounded(x, y, h, tilt, bow, z);
      if (!root) return;
      const w = clamp(rx * 0.086, 0.48, 1.87),
        softness = rand(0.52, 0.75);
      const order = root[1] + orderBias;
      const geom = [seed, softness, rx, ry, x, y, 0, 0];
      if (x === 310 || x === 1158)
        Object.assign(x === 310 ? hostA : hostB, {
          root,
          seed,
          softness,
          bow,
          z,
        });
      add(order, [...root, 2, w, bow, z, ...geom]);
      if (h > 57) {
        for (let j = 0; j < (h > 93 ? 8 : 4); j++) {
          const u = rand(0.051, 0.72);
          add(order, [
            ...root,
            3,
            rand(1.7, 4.7),
            bow,
            z,
            seed,
            softness,
            u,
            (j % 2 ? 1 : -1) * rand(0.49, 1.04),
            x,
            y,
            rand(0.11, 0.29),
            0,
          ]);
        }
      }
      add(order + 0.02, [...root, kind, rx, bow, z, ...geom]);
    }
    // The flower heads carry the original pigments on a shallow curved calyx.
    const poppies: [number, number, number, number, number, number][] = [
      [117, 315, 35, 27, 176, 0.028],
      [165, 333, 16, 16, 137, 0.16],
      [74, 349, 12, 16, 128, -0.18],
      [152, 385, 39, 29, 157, 0.15],
      [204, 362, 41, 31, 168, 0.21],
      [252, 421, 31, 27, 140, 0.19],
      [267, 373, 17, 14, 140, 0.26],
      [270, 462, 11, 14, 105, 0.27],
      [226, 445, 11, 15, 113, 0.12],
      [183, 301, 11, 9, 92, 0.22],
      [1461, 336, 47, 32, 220, 0.12],
      [1390, 394, 42, 33, 185, 0.18],
      [1502, 407, 27, 31, 155, 0.16],
      [1306, 418, 41, 31, 140, 0.24],
      [1347, 435, 14, 20, 124, 0.04],
      [1267, 464, 13, 16, 89, 0.03],
      [1433, 421, 9, 16, 162, 0.15],
      [1516, 450, 12, 18, 140, 0.24],
      [1518, 327, 8, 11, 103, 0.13],
    ];
    const daisies: [number, number, number, number, number, number][] = [
      [39, 384, 28, 21, 115, -0.23],
      [79, 424, 41, 31, 159, -0.13],
      [145, 463, 39, 32, 119, 0.17],
      [310, 404, 26, 17, 116, 0.19],
      [331, 458, 32, 27, 118, 0.22],
      [383, 449, 29, 22, 103, 0.39],
      [365, 416, 25, 16, 114, 0.29],
      [1351, 487, 35, 29, 86, 0.12],
      [1388, 456, 33, 25, 121, 0.15],
      [1452, 468, 29, 24, 112, 0.25],
      [1513, 360, 16, 13, 114, 0.26],
      [1158, 307, 28, 14, 98, 0.18],
      [1131, 334, 25, 16, 109, 0.26],
      [1208, 329, 26, 17, 103, 0.18],
      [1096, 346, 26, 18, 110, 0.25],
      [1066, 354, 19, 14, 105, 0.38],
      [1173, 327, 15, 11, 90, 0.32],
      [545, 364, 18, 13, 87, 0.14],
    ];
    for (const [x, y, w, v, h, t] of poppies) bloom(x, y + 500, 4, w, v, h, t, x > 1380 ? 16 : 4);
    for (const [x, y, w, v, h, t] of daisies) bloom(x, y + 500, 5, w, v, h, t, 20);
    for (const [x, y, r] of [
      [455, 334, 14],
      [476, 330, 10],
      [491, 361, 15],
      [517, 340, 16],
      [577, 353, 15],
      [606, 346, 11],
      [628, 366, 10],
      [593, 376, 9],
      [933, 335, 11],
      [953, 330, 11],
      [977, 325, 12],
      [958, 345, 12],
      [922, 352, 9],
      [968, 349, 8],
    ] as const) {
      bloom(x, 500 + y, 4, r, r * 0.79, rand(65, 99), rand(0.12, 0.35), 10);
    }
    // Flowering drifts. Vary the distance between spokes and keep the lower florets broader.
    function stalk(
      x: number,
      y: number,
      h: number,
      angle: number,
      scale: number,
      type: number,
      orderBias: number,
    ) {
      const seed = R(),
        bow = type === 8 ? rand(0.59, 1.01) : rand(0.12, 0.42);
      const z = rand(-0.19, 0.25),
        root = grounded(x, y, h, angle, bow, z);
      if (!root) return;
      const order = root[1] + orderBias;
      const softness = rand(0.66, 0.93);
      add(order, [...root, 2, 0.4 + scale * 0.7, bow, z, seed, softness, 1, 1, x, y, 0, type]);
      const count = type === 8 ? 22 : 18;
      for (let i = 0; i < count; i++) {
        const k = i / (count - 1),
          s = 1 - (type === 8 ? 0.35 : 0.5) * k;
        const width =
          scale * (type === 8 ? rand(1.05, 2.38) : rand(1.88, 4.1)) * mix(0.56, 1.14, k);
        const length = scale * (type === 8 ? rand(8, 19) : rand(3.2, 6.1)) * (0.8 + 0.34 * k);
        const orient = type === 8 ? rand(-0.18, 1.12) : (i % 2 === 0 ? -1 : 1) * rand(0.34, 1.08);
        add(order + 0.01 * i, [
          ...root,
          type,
          width,
          bow,
          z,
          seed,
          softness,
          s,
          orient,
          x,
          y,
          length,
          R(),
        ]);
      }
    }
    for (const [x, y, h, t, s] of [
      [41, 737, 182, 0.18, 1.16],
      [68, 774, 141, 0.27, 0.87],
      [376, 872, 160, 0.41, 0.83],
      [414, 866, 158, 0.43, 0.98],
      [439, 850, 174, 0.48, 1.12],
      [456, 884, 147, 0.55, 0.92],
      [485, 881, 139, 0.56, 0.67],
      [400, 914, 132, 0.3, 0.86],
      [1010, 923, 145, 0.29, 1],
      [1038, 900, 175, 0.42, 1.14],
      [1069, 915, 191, 0.28, 1.28],
      [1098, 863, 221, 0.25, 1.15],
      [1134, 925, 144, 0.29, 0.87],
      [1357, 776, 141, -0.08, 0.96],
      [1384, 742, 161, 0.14, 1.16],
      [1416, 696, 207, 0.24, 1.24],
      [1447, 750, 142, 0.31, 0.89],
    ] as const) {
      stalk(x, y, h, t, s, 7, 0);
    }
    for (const [x, y, n, s] of [
      [667, 770, 8, 0.49],
      [1036, 791, 12, 0.54],
      [896, 808, 7, 0.38],
      [417, 890, 7, 0.54],
      [129, 770, 3, 0.4],
      [1063, 937, 11, 0.72],
      [1398, 772, 7, 0.66],
    ] as const) {
      for (let k = 0; k < n; k++)
        stalk(x + rand(-66, 66), y + rand(-10, 36), s * rand(98, 146), rand(0.08, 0.51), s, 7, 0);
    }
    // Long oat panicles. Offshoots attach at arc fractions, with a second hinge at each node.
    for (const [x, y, h, t, s] of [
      [98, 618, 182, 0.76, 1.29],
      [49, 627, 162, 0.82, 0.86],
      [154, 650, 160, 0.79, 1.12],
      [110, 684, 130, 0.75, 1.14],
      [205, 663, 157, 0.86, 1.18],
      [276, 697, 172, 0.83, 1.28],
      [222, 689, 174, 0.85, 0.77],
      [341, 711, 163, 0.86, 1.02],
      [365, 732, 169, 0.78, 1.01],
      [441, 723, 136, 0.88, 1.18],
      [500, 750, 140, 0.9, 1.04],
      [1408, 721, 146, 0.66, 0.97],
      [1502, 705, 145, 0.7, 0.84],
    ] as const)
      stalk(x, y, h, t, s, 8, 7);
    for (const [x, y, n, l] of [
      [141, 710, 7, 129],
      [228, 747, 9, 131],
      [370, 759, 9, 144],
      [499, 799, 8, 117],
      [1493, 735, 10, 153],
      [1360, 756, 5, 121],
    ] as const) {
      for (let k = 0; k < n; k++)
        stalk(
          x + rand(-91, 83),
          y + rand(-22, 53),
          l * rand(0.8, 1.17),
          rand(0.35, 0.91),
          rand(0.5, 1.06),
          8,
          -13,
        );
    }
    // Uneven tufts at the margins keep the footpath ragged and low.
    for (let i = 0; i < 364; i++) {
      const y = rand(666, 1054),
        side = R() < 0.5 ? -1 : 1;
      const x = lineAt(trail, y, side < 0 ? 1 : 2) + side * rand(0, 24);
      if (soil(x, y) < -4) continue;
      const size = rand(0.5, 1.07) * (0.48 + deep(y) * 0.76);
      for (let n = 0; n < 6; n++) {
        const h = rand(4, 20) * size;
        add(y + 4, [
          x + rand(-4, 4),
          y + rand(-3, 3),
          h,
          rand(-1.04, 1.19),
          1,
          rand(0.67, 1.76) * size,
          rand(-0.57, 0.79),
          rand(-0.39, 0.53),
          R(),
          0.7,
          rand(0.63, 0.99),
          0,
          x,
          y,
          0,
          0,
        ]);
      }
    }
    // Broken streaks of small blooms and sunlit seed heads on the slope.
    function fleck(x: number, y: number, r: number, kind: number) {
      if (soil(x, y) < 2) return;
      const z = rand(-0.28, 0.29),
        bow = rand(0.06, 0.45),
        h = rand(0.82, 1.22) * (11 + 17 * slope(x, y) + 37 * deep(y));
      const root = anchored(x, y, h, rand(-0.12, 0.62), bow, z);
      if (soil(root[0], root[1]) < 1) return;
      const seed = R();
      if (h > 29 && r > 2)
        add(root[1] + 4, [...root, 2, 0.44, bow, z, seed, 0.86, 0, 0, x, y, 0, 0]);
      add(root[1] + 5, [
        ...root,
        6,
        r,
        bow,
        z,
        seed,
        0.86,
        r,
        rand(0.38, 0.96) * r,
        x,
        y,
        kind,
        rand(0.75, 1.05),
      ]);
    }
    for (const [x, y, w, h, n, col, r] of [
      [132, 769, 54, 23, 44, 2, 2.1],
      [244, 781, 119, 32, 94, 1, 2.6],
      [340, 816, 99, 30, 67, 0, 2.1],
      [447, 822, 66, 34, 69, 2, 2.7],
      [571, 843, 106, 38, 81, 1, 2.6],
      [543, 948, 52, 44, 139, 1, 4.2],
      [613, 760, 120, 21, 113, 1, 2.5],
      [724, 761, 117, 24, 138, 0, 2.4],
      [813, 749, 99, 15, 84, 2, 2.6],
      [908, 734, 91, 16, 129, 2, 2.6],
      [1065, 713, 86, 17, 94, 2, 2.1],
      [1311, 711, 119, 28, 127, 1, 2.2],
      [1326, 678, 185, 18, 156, 0, 1.9],
      [1451, 645, 108, 19, 132, 2, 2.2],
      [898, 858, 53, 24, 105, 1, 2.7],
      [958, 837, 59, 16, 59, 2, 3.3],
      [1028, 902, 58, 27, 127, 1, 3.2],
      [1207, 967, 79, 71, 235, 1, 4.1],
      [1245, 772, 72, 17, 93, 1, 2.8],
      [493, 740, 84, 14, 67, 0, 1.8],
      [823, 705, 103, 10, 113, 0, 1.9],
      [994, 686, 126, 13, 108, 0, 1.9],
      [1405, 655, 112, 18, 96, 0, 2.1],
      [1069, 628, 68, 7, 48, 0, 1.5],
      [754, 682, 109, 9, 76, 0, 1.65],
      [1293, 602, 133, 9, 102, 0, 1.7],
    ] as const) {
      for (let j = 0; j < n; j++) {
        const dx = rand(-1, 1) * w;
        fleck(
          x + dx,
          y - 0.19 * dx + rand(-h, h) * sqrt(max(0, 1 - (dx / w) ** 2)),
          r * rand(0.43, 1.23),
          R() < 0.83 ? col : 0,
        );
      }
    }
    batch.sort((a, b) => a[0] - b[0]);
    const result = new Float32Array(batch.length * 16);
    for (let i = 0; i < batch.length; i++) result.set(read(batch[i])[1], i * 16);
    return result;
  }

  return sow();
}
