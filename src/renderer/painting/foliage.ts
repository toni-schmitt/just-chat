import { layer, mix, read, type Ink } from './art.ts';
import { foliageRenderer } from './foliage-gpu.ts';

// Every pixel of a branch or stem is a pigment sample in local coordinates.
// The pose consists of two rows of a 3D-to-2D transform and a third row for
// the anchor, bend and brightness. Both renderers use exactly the same data.
export interface FoliageMesh {
  x: number;
  y: number;
  w: number;
  h: number;
  points: Float32Array;
  ranges: { start: number; end: number; radius: number }[];
  poses: Float32Array;
  edge?: Float32Array;
}
export interface Pigments {
  base: Uint8ClampedArray;
  colors: Uint8ClampedArray;
  original?: Uint8ClampedArray;
}

type Projection =
  | { kind: 'layer'; acc: Float32Array; colors: Uint8ClampedArray }
  | { kind: 'hit'; x: number; y: number };

function add(acc: Float32Array, k: number, r: number, g: number, b: number, a: number) {
  acc[k] = read(acc[k]) + r * a;
  acc[k + 1] = read(acc[k + 1]) + g * a;
  acc[k + 2] = read(acc[k + 2]) + b * a;
  acc[k + 3] = read(acc[k + 3]) + a;
}

function project(mesh: FoliageMesh, target: Projection) {
  let coverage = 0;
  const { w, h, poses, points, ranges } = mesh;
  let k = 0;
  for (const { start, end, radius } of ranges) {
    const tx = read(poses[k + 3]),
      ty = read(poses[k + 7]);
    const homeX = read(poses[k + 8]),
      homeY = read(poses[k + 9]);
    const index = k;
    k += 12;
    // A hit test only needs the stems within reach of the pointer.
    if (
      target.kind === 'hit' &&
      (target.x < Math.min(tx, homeX) - radius ||
        target.x > Math.max(tx, homeX) + radius ||
        target.y < Math.min(ty, homeY) - radius ||
        target.y > Math.max(ty, homeY) + radius)
    )
      continue;
    const xx = read(poses[index]),
      xy = read(poses[index + 1]),
      xz = read(poses[index + 2]);
    const yx = read(poses[index + 4]),
      yy = read(poses[index + 5]),
      yz = read(poses[index + 6]);
    const tip = read(poses[index + 10]),
      glow = read(poses[index + 11]);
    for (let i = start; i < end; i += 8) {
      const dx = read(points[i]),
        dy = read(points[i + 1]),
        z = read(points[i + 2]);
      const bend = tip * read(points[i + 5]);
      const fixed = read(points[i + 6]);
      const x = mix(xx * dx + xy * dy + xz * z + tx - dy * bend, homeX + dx, fixed);
      const y = mix(yx * dx + yy * dy + yz * z + ty + dx * bend, homeY + dy, fixed);
      if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
      const alpha = read(points[i + 4]);
      if (target.kind === 'hit') {
        const u = Math.abs(x - target.x),
          v = Math.abs(y - target.y);
        if (u < 1 && v < 1) coverage += alpha * (1 - u) * (1 - v);
        continue;
      }
      const { colors, acc } = target;
      const loc = read(points[i + 7]) * 4;
      const r = read(colors[loc]) * glow,
        g = read(colors[loc + 1]) * glow,
        b = read(colors[loc + 2]) * glow;
      const ix = x | 0,
        iy = y | 0,
        fx = x - ix,
        fy = y - iy;
      const offset = (iy * w + ix) * 4;
      const left = alpha * (1 - fx),
        right = alpha * fx;
      add(acc, offset, r, g, b, left * (1 - fy));
      add(acc, offset + 4, r, g, b, right * (1 - fy));
      add(acc, offset + w * 4, r, g, b, left * fy);
      add(acc, offset + w * 4 + 4, r, g, b, right * fy);
    }
  }
  return coverage;
}

// Project a single pixel against the same moving reeds as the renderer.
// Reading back the full layer from the GPU would stall the next frame.
export function hitsBank(mesh: FoliageMesh, base: Uint8ClampedArray, px: number, py: number) {
  const x = Math.floor(px) - mesh.x;
  const y = Math.floor(py) - mesh.y;
  if (x < 0 || y < 0 || x >= mesh.w || y >= mesh.h) return false;
  const background = read(base[(y * mesh.w + x) * 4 + 3]);
  if (background > 43) return true;
  const coverage = project(mesh, { kind: 'hit', x, y });
  if (coverage <= 0.015) return false;
  return background + (255 - background) * coverage * 1.57 > 43;
}

function software(ctx: Ink, mesh: FoliageMesh) {
  const { x, y, w, h, edge } = mesh;
  const surface = layer(w, h);
  const image = surface.createImageData(w, h);
  const pixels = image.data;
  const acc = new Float32Array(pixels.length);
  return ({ base, colors, original }: Pigments) => {
    acc.fill(0);
    project(mesh, { kind: 'layer', acc, colors });
    pixels.set(base);
    for (let k = 0; k < acc.length; k += 4) {
      const total = read(acc[k + 3]);
      if (total > (edge ? 0 : 0.015)) {
        const a = Math.min(1, total * (edge ? 1.68 : 1.57));
        const b = (read(base[k + 3]) / 255) * (1 - a);
        const t = a + b,
          intensity = a / (total * t),
          mul = b / t;
        pixels[k] = read(acc[k]) * intensity + read(base[k]) * mul;
        pixels[k + 1] = read(acc[k + 1]) * intensity + read(base[k + 1]) * mul;
        pixels[k + 2] = read(acc[k + 2]) * intensity + read(base[k + 2]) * mul;
        pixels[k + 3] = 255 * t;
      }
      if (edge && original) {
        const strength = read(edge[k / 4]);
        if (strength)
          for (let j = k; j < k + 3; j++)
            pixels[j] = mix(read(pixels[j]), read(original[j]), strength);
      }
    }
    surface.putImageData(image, 0, 0);
    ctx.drawImage(surface.canvas, x, y);
  };
}

export function createFoliage(ctx: Ink) {
  const prepare = foliageRenderer(ctx);
  return (
    x: number,
    y: number,
    w: number,
    h: number,
    groups: readonly number[][],
    trees?: { fixed: Float32Array; edge: Float32Array },
  ) => {
    const count = groups.reduce((total, row) => total + row.length / 6, 0);
    const points = new Float32Array(count * 8);
    let i = 0;
    const ranges: FoliageMesh['ranges'] = [];
    for (const [group, row] of groups.entries()) {
      const start = i;
      let radius = 0;
      for (let j = 0; j < row.length; j += 6) {
        const source = read(row[j + 3]);
        if (!trees)
          radius = Math.max(
            radius,
            Math.abs(read(row[j])) + Math.abs(read(row[j + 1])) + Math.abs(read(row[j + 2])) + 1,
          );
        points[i++] = read(row[j]); // local offset
        points[i++] = read(row[j + 1]);
        points[i++] = read(row[j + 2]);
        points[i++] = group;
        points[i++] = read(row[j + 4]); // coverage
        points[i++] = trees ? read(row[j + 5]) : 0; // needle flex
        points[i++] = trees ? read(trees.fixed[source]) : 1 - read(row[j + 5]); // anchored fraction
        points[i++] = source;
      }
      ranges.push({ start, end: i, radius });
    }
    const poses = new Float32Array(groups.length * 12);
    const mesh: FoliageMesh = {
      x,
      y,
      w,
      h,
      points,
      poses,
      ranges,
      ...(trees && { edge: trees.edge }),
    };
    let draw = prepare?.(mesh);
    let fallback: ReturnType<typeof software> | undefined;
    let base: Uint8ClampedArray | undefined;
    return {
      poses,
      draw(pigments: Pigments) {
        base = pigments.base;
        if (draw?.(pigments)) return;
        draw = undefined;
        fallback ??= software(ctx, mesh);
        fallback(pigments);
      },
      hit: (px: number, py: number) => base !== undefined && hitsBank(mesh, base, px, py),
    };
  };
}
