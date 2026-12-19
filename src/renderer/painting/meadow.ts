import { graphics, linkProgram } from './gpu.ts';
import { butterfly } from './butterfly.ts';
import { meadowPlants, type Host } from './plants.ts';
import { VS, FS } from './shaders.ts';
import { createWind } from './wind.ts';
import {
  read,
  clamp,
  mix,
  rng,
  layer,
  extract,
  dot,
  context,
  type Art,
  type Painting,
  type Brush,
} from './art.ts';
export function meadow(art: Art): Painting {
  const { ctx, dayImg, nightImg } = art;
  let brush: Brush | null = null;
  const PI = Math.PI,
    TAU = 2 * PI,
    { sin, cos, hypot, exp, min, max, abs, sqrt } = Math;
  const state = { time: 0, dusk: 0 };

  const {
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
  } = createWind(art, state);
  // A resting butterfly follows the same joint as its daisy.
  function follow(host: Host) {
    if (!host.root) return;
    const {
      seed = 0,
      softness = 0,
      bow = 0,
      z = 0,
      root: [x, y, h, a],
    } = host;
    const u = clamp(((x + 0.31 * h * sin(a) + 90) * (NX - 1)) / 1716, 0, NX - 1.0001);
    const v = clamp(((y - 0.44 * h - 476) * (NY - 1)) / 690, 0, NY - 1.0001);
    const i = Math.floor(u),
      j = Math.floor(v),
      k = (i + j * NX) * 4;
    const channel = (c: number) => {
      const at = (d: number) => mix(read(airflow[d + c]), read(airflow[d + c + 4]), u - i);
      return mix(at(k), at(k + NX * 4), v - j);
    };
    const phase = seed * 31.4 + windClock() * (3.25 + seed * 2.7),
      wave = sin(phase) + 0.47 * sin(1.52 * phase);
    const dx = channel(0),
      dy = channel(1),
      speed = channel(2);
    const b =
      softness * (dx + speed * (0.042 - seed * 0.066) + wave * (0.018 + abs(dx) * 0.049)) * 1.02;
    const turn = (1.48 * b) / sqrt(2.19 + b * b),
      depth = z + 0.5 * (dy * 0.47 + wave * 0.019) * softness;
    const arc = 0.5 * (bow + turn),
      r = h * (1 - arc * arc * (0.16666667 - arc * arc * 0.00833333));
    const l = r / (1 - 0.00052 * r * sin(depth));
    host.tipX = x + l * cos(depth) * sin(a + 0.5 * turn);
    host.tipY = y + l * (-cos(depth) * cos(a + 0.5 * turn) + 0.31 * sin(depth));
    host.tilt = (dy * 0.09 + 0.49 * turn + 0.01 * wave) * 0.61;
  }
  let turf = new OffscreenCanvas(1536, 514);
  let gl: WebGL2RenderingContext | null = null,
    instances = 0,
    eveningU: WebGLUniformLocation | null = null,
    secondsU: WebGLUniformLocation | null = null,
    cpu: (() => void) | null = null;
  function init() {
    const gpu = (gl = graphics(turf));
    if (!gpu) return initCanvas();
    const program = linkProgram(gpu, VS, FS);
    gpu.useProgram(program);
    gpu.enable(gpu.BLEND);
    gpu.blendFuncSeparate(gpu.SRC_ALPHA, gpu.ONE_MINUS_SRC_ALPHA, gpu.ONE, gpu.ONE_MINUS_SRC_ALPHA);
    const pigments = (name: string, unit: number, src: ImageBitmap | null) => {
      const t = gpu.createTexture();
      gpu.activeTexture(gpu.TEXTURE0 + unit);
      gpu.bindTexture(gpu.TEXTURE_2D, t);
      gpu.texParameteri(gpu.TEXTURE_2D, gpu.TEXTURE_WRAP_S, gpu.CLAMP_TO_EDGE);
      gpu.texParameteri(gpu.TEXTURE_2D, gpu.TEXTURE_WRAP_T, gpu.CLAMP_TO_EDGE);
      gpu.texParameteri(
        gpu.TEXTURE_2D,
        gpu.TEXTURE_MIN_FILTER,
        src ? gpu.LINEAR_MIPMAP_LINEAR : gpu.LINEAR,
      );
      gpu.texParameteri(gpu.TEXTURE_2D, gpu.TEXTURE_MAG_FILTER, gpu.LINEAR);
      if (src) {
        gpu.texImage2D(gpu.TEXTURE_2D, 0, gpu.RGBA, gpu.RGBA, gpu.UNSIGNED_BYTE, src);
        gpu.generateMipmap(gpu.TEXTURE_2D);
      } else
        gpu.texImage2D(gpu.TEXTURE_2D, 0, gpu.RGBA16F, NX, NY, 0, gpu.RGBA, gpu.FLOAT, airflow);
      gpu.uniform1i(gpu.getUniformLocation(program, name), unit);
      return t;
    };
    pigments('dawn', 0, dayImg);
    pigments('evening', 1, nightImg);
    pigments('breeze', 2, null);
    secondsU = gpu.getUniformLocation(program, 'time');
    eveningU = gpu.getUniformLocation(program, 'dusk');

    instances = plants.length / 16;
    const data = gpu.createBuffer();
    gpu.bindBuffer(gpu.ARRAY_BUFFER, data);
    gpu.bufferData(gpu.ARRAY_BUFFER, plants, gpu.STATIC_DRAW);
    for (let i = 0; i < 4; i++) {
      gpu.enableVertexAttribArray(i);
      gpu.vertexAttribPointer(i, 4, gpu.FLOAT, false, 64, i * 16);
      gpu.vertexAttribDivisor(i, 1);
    }

    return true;
  }
  function plantsPass() {
    if (cpu) {
      cpu();
      follow(hostA);
      follow(hostB);
      return;
    }
    if (!gl) return;
    gl.viewport(0, 0, turf.width, turf.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NX, NY, gl.RGBA, gl.FLOAT, airflow);
    gl.uniform1f(eveningU, state.dusk);
    gl.uniform1f(secondsU, windClock());
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 10, instances);
    follow(hostA);
    follow(hostB);
  }

  // Software back end. Draw the same depth-sorted stems to a small pixel buffer.
  // Cache rest geometry and pigments. Nothing in this pass requires a GPU.
  function initCanvas() {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    gl = null;
    turf = new OffscreenCanvas(1248, 418);
    const ctx = context(turf);
    const sun = extract(dayImg, 0, 0, 1536, 1024),
      night = extract(nightImg, 0, 0, 1536, 1024);
    const count = plants.length / 16;
    instances = count;
    const index = (x: number, y: number) =>
      (clamp(y | 0, 0, 1023) * 1536 + clamp(x | 0, 0, 1535)) * 4;
    const packed = (r: number, g: number, b: number) =>
      0xff000000 | (min(255, max(0, b)) << 16) | (min(255, max(0, g)) << 8) | min(255, max(0, r));
    function rgb(pixels: Uint8ClampedArray, i: number, alpha = 1) {
      return packed(
        read(pixels[i]) * alpha,
        read(pixels[i + 1]) * alpha,
        read(pixels[i + 2]) * alpha,
      );
    }
    function shade(c: number, d: number) {
      return packed((c & 255) * d, ((c >> 8) & 255) * d, ((c >> 16) & 255) * d);
    }
    function tint(a: number, b: number, f: number) {
      return packed(
        (a & 255) * (1 - f) + (b & 255) * f,
        ((a >> 8) & 255) * (1 - f) + ((b >> 8) & 255) * f,
        ((a >> 16) & 255) * (1 - f) + ((b >> 16) & 255) * f,
      );
    }
    const lookup = new Uint32Array(count * 4),
      colours = new Uint32Array(count * 2),
      structure = new Float32Array(count * 10);
    function vegetation(x: number, y: number, kind: number, gloss: number, amount: number) {
      const k = index(x, y),
        red = read(sun[k]),
        green = read(sun[k + 1]),
        blue = read(sun[k + 2]);
      const fore = clamp((y - 716) / 274) * clamp((abs(x - 768) - 83) / 510);
      const occ = (1 - 0.19 * fore) * (0.964 + 0.046 * sin(x * 0.023 + y * 0.057));
      const mask = clamp(
        max((red - green - 26) * 0.047, (blue - green - 17) * 0.034, (blue - 144) * 0.023),
      );
      const shadeDay = packed(65, 81, 40),
        shadeNight = packed(23, 36, 37),
        gold = packed(222, 198, 122),
        gray = packed(82, 88, 84);
      const strength = clamp((green - 50) / 166);
      const day = tint(
        tint(rgb(sun, k), tint(shadeDay, packed(136, 137, 69), 0.71 - 0.61 * fore), mask),
        tint(shadeDay, gold, strength),
        0.205,
      );
      const dark = tint(
        tint(rgb(night, k), tint(shadeNight, packed(47, 62, 60), 0.77 - 0.58 * fore), mask),
        tint(shadeNight, gray, strength),
        0.19,
      );
      const weight = (kind === 1 ? 0.126 : 0.03) * amount;
      const l = (0.72 * gloss + 0.28) * occ * mix(0.89, 1.06, amount);
      return [shade(tint(day, gold, weight), l), shade(tint(dark, gray, weight), l)];
    }
    for (let i = 0; i < count; i++) {
      const n = i * 16,
        k = i * 10,
        x = read(plants[n]),
        y = read(plants[n + 1]),
        h = read(plants[n + 2]),
        a = read(plants[n + 3]),
        kind = read(plants[n + 4]);
      const z = read(plants[n + 7]),
        seed = read(plants[n + 8]),
        s = read(plants[n + 10]);
      const tx = read(plants[n + 12]),
        ty = read(plants[n + 13]),
        type = read(plants[n + 14]),
        r = read(plants[n + 15]);
      const posX = clamp(((x + h * 0.31 * sin(a) + 90) * (NX - 1)) / 1716, 0, NX - 1.0001);
      const posY = clamp(((y - 0.44 * h - 476) * (NY - 1)) / 690, 0, NY - 1.0001);
      const u = posX | 0,
        v = posY | 0;
      structure[k] = u + v * NX;
      structure[k + 1] = posX - u;
      structure[k + 2] = posY - v;
      structure[k + 3] = cos(z);
      structure[k + 4] = sin(z);
      structure[k + 5] = cos(a);
      structure[k + 6] = sin(a);
      structure[k + 7] = sin(31.4 * seed);
      structure[k + 8] = cos(31.4 * seed);
      structure[k + 9] = (seed * 128) | 0;
      let day, dark;
      if (kind <= 1) {
        const b = vegetation(mix(x, tx, 0.56), mix(y, ty, 0.56), kind, s, 0.53);
        const t = vegetation(tx, ty, kind, s, 1);
        lookup.set([read(b[0]), read(b[1]), read(t[0]), read(t[1])], i * 4);
        continue;
      }
      if (kind === 2 || kind === 3) {
        day = tint(packed(70, 83, 40), packed(184, 161, 80), seed * 0.6);
        dark = tint(packed(25, 36, 34), packed(83, 84, 82), seed * 0.58);
        if (r === 8) {
          day = packed(209, 186, 128);
          dark = packed(106, 94, 83);
        }
      } else if (kind === 6) {
        day = shade(
          read([packed(255, 244, 204), packed(255, 195, 54), packed(240, 105, 68)][type]),
          r,
        );
        dark = shade(
          read([packed(181, 181, 173), packed(178, 132, 67), packed(139, 63, 59)][type]),
          r,
        );
      } else if (kind === 7) {
        day = tint(packed(89, 74, 115), packed(221, 196, 219), r * 0.84);
        dark = tint(packed(52, 54, 91), packed(146, 139, 181), r * 0.75);
      } else {
        day = tint(packed(194, 157, 92), packed(255, 236, 190), 0.26 + 0.73 * r);
        dark = tint(packed(96, 83, 77), packed(182, 153, 132), 0.14 + 0.7 * r);
      }
      lookup.set([shade(day, 0.82), shade(dark, 0.82), day, dark], i * 4);
    }
    // Trace warm seed heads against the cool distant shore.
    const bank: [number, number, number, number][] = [];
    function grain(k: number) {
      return (
        clamp((read(sun[k]) - read(sun[k + 1]) + 0.9) / 17) *
        clamp((read(sun[k]) - read(sun[k + 2]) - 15) / 21) *
        clamp((read(sun[k]) - 104) / 70)
      );
    }
    for (let y = 600; y < 743; y++)
      for (let x = 0; x < 376; x++) {
        const k = index(x, y),
          a = grain(k) * clamp((min(696 + x * 0.17, 742) - y) / 4);
        if (a < 0.03) continue;
        let da = 0,
          db = 0,
          total = 0;
        for (let n = 1; n < 9; n++) {
          for (let j = -1; j < 2; j += 2) {
            const sample = index(x + 2.55 * n * j, y + 1.4 * n * j),
              weight = (1 - grain(sample)) / n;
            if (weight < 0.003) continue;
            da = tint(da, rgb(sun, sample), weight / (total + weight));
            db = tint(db, rgb(night, sample), weight / (total + weight));
            total += weight;
          }
        }
        if (!total) {
          da = rgb(sun, index(x, y - 20));
          db = rgb(night, index(x, y - 20));
        }
        bank.push([x, y, tint(rgb(sun, k), da, a), tint(rgb(night, k), db, a)]);
      }
    let img: ImageData,
      pixels: Uint32Array,
      w = 0,
      h = 0,
      scale = 0,
      prev = -1,
      under: Uint32Array;
    const flutter = new Float32Array(129),
      flutterY = new Float32Array(129);
    function setLight() {
      if (w !== turf.width || h !== turf.height) {
        w = turf.width;
        h = turf.height;
        scale = w / 1536;
        img = ctx.createImageData(w, h);
        pixels = new Uint32Array(img.data.buffer);
        under = new Uint32Array(pixels.length);
        prev = -1;
      }
      if (state.dusk !== prev) {
        for (let j = 0; j < count * 2; j++)
          colours[j] = tint(read(lookup[2 * j]), read(lookup[2 * j + 1]), state.dusk);
        for (const [x, y, a, b] of bank) {
          const c = tint(a, b, state.dusk),
            x0 = (x * scale) | 0,
            y0 = ((y - 510) * scale) | 0;
          for (let v = y0; v < (y + 1 - 510) * scale; v++)
            for (let u = x0; u < (x + 1) * scale; u++) under[v * w + u] = c;
        }
        prev = state.dusk;
      }
      pixels.set(under);
    }
    function dab(
      ax: number,
      ay: number,
      bx: number,
      by: number,
      r1: number,
      r2: number,
      c: number,
    ) {
      const dx = bx - ax,
        dy = by - ay,
        major = abs(dy) > abs(dx),
        long = major ? abs(dy) : abs(dx),
        steps = (long | 0) + 1;
      const stride = major ? 1 : w;
      const expand = 0.69 + (0.27 * min(abs(dx), abs(dy))) / (long + 0.1);
      let radius = r1 * expand + 0.015;
      const sx = dx / steps,
        sy = dy / steps,
        dr = ((r2 - r1) * expand) / steps;
      if (min(ax, bx) < 10 || max(ax, bx) >= w - 10 || min(ay, by) < 9 || max(ay, by) > h - 10) {
        for (let j = 0; j <= steps; j++, ax += sx, ay += sy, radius += dr) {
          if (ax < 0 || ax >= w || ay < 0 || ay >= h) continue;
          const start = major ? ax : ay,
            m = (ay | 0) * w + (ax | 0),
            lim = major ? w : h;
          for (let u = max(0, (start - radius) | 0); u <= min(lim - 1, start + radius); u++)
            pixels[m + (u - (start | 0)) * stride] = c;
        }
        return;
      }
      for (let j = 0; j <= steps; j++, ax += sx, ay += sy, radius += dr) {
        const lo = major ? ax : ay,
          m = (ay | 0) * w + (ax | 0),
          last = (lo + radius) | 0;
        let a = (lo - radius) | 0,
          p = m + (a - (lo | 0)) * stride;
        for (; a <= last; a++, p += stride) pixels[p] = c;
      }
    }
    function floret(x: number, y: number, rx: number, ry: number, c: number, turn: number) {
      rx = max(0.64, rx);
      ry = max(0.56, ry);
      const a = 1 / (rx * rx),
        b = 1 / (ry * ry);
      const l = max(0, (x - rx - 1) | 0),
        r = min(w - 1, (x + rx + 1) | 0);
      const top = max(0, (y - ry - rx * 0.32 - 1) | 0),
        bottom = min(h - 1, (y + ry + rx * 0.32 + 1) | 0);
      for (let j = top; j <= bottom; j++) {
        for (let i = l; i <= r; i++) {
          const dx = i - x,
            dy = j - y + turn * dx;
          const k = j * w + i,
            d2 = dx * dx * a + dy * dy * b;
          const cover = clamp(1.33 - d2 * 0.85);
          if (cover > 0) pixels[k] = read(pixels[k]) ? tint(read(pixels[k]), c, cover) : c;
        }
      }
    }
    function head(x: number, y: number, angle: number, n: number, kind: number, light: number) {
      const cx = read(plants[n + 12]),
        cy = read(plants[n + 13]),
        rx = read(plants[n + 10]),
        ry = read(plants[n + 11]);
      const ra = cos(angle) / scale,
        rb = sin(angle) / scale;
      const r = scale * (max(rx, ry) + 1),
        invX = 1 / rx,
        invY = 1 / ry;
      const x1 = min(w - 1, x + r),
        y1 = min(h - 1, y + r);
      for (let v = max(0, (y - r) | 0); v <= y1; v++) {
        for (let u = max(0, (x - r) | 0); u <= x1; u++) {
          const sx = (u - x) * ra + (v - y) * rb,
            sy = (v - y) * ra - (u - x) * rb;
          const a = sx * invX,
            b = sy * invY,
            d = a * a + b * b;
          if (d > 1) continue;
          const k = index(cx + sx, cy + sy),
            red = read(sun[k]),
            green = read(sun[k + 1]),
            blue = read(sun[k + 2]);
          if (
            kind === 4
              ? d > 0.29 && (red - green < 29 || red < 76)
              : d > 0.15 && (blue < 94 || green < 122 || red - blue < 9)
          )
            continue;
          pixels[v * w + u] = shade(tint(rgb(sun, k), rgb(night, k), state.dusk), light);
        }
      }
    }
    function bilinear(arr: Float32Array, k: number, a: number, b: number) {
      return mix(
        mix(read(arr[k]), read(arr[k + 1]), a),
        mix(read(arr[k + NX]), read(arr[k + NX + 1]), a),
        b,
      );
    }
    cpu = () => {
      setLight();
      for (let j = 0; j <= 128; j++) {
        const phase = windClock() * (3.25 + (j * 2.7) / 128);
        flutter[j] = cos(phase);
        flutterY[j] = sin(phase);
      }
      for (let i = 1; i < count; i++) {
        // The painting already supplies the fine undergrowth. Sample the
        // dense grass evenly on software renderers, retaining every flower,
        // seed head, supporting stem and both butterfly perches.
        const n = i * 16;
        const kind = read(plants[n + 4]);
        if (kind < 2 && i % 2 === 0) continue;
        const q = i * 10,
          x = read(plants[n]) * scale,
          y = (read(plants[n + 1]) - 510) * scale;
        const length = read(plants[n + 2]) * scale,
          wid = read(plants[n + 5]) * scale;
        if (y - length > h + 3 || x + length < 0 || x - length >= w) continue;
        const k = read(structure[q]) | 0,
          fx = read(structure[q + 1]),
          fy = read(structure[q + 2]);
        const u = bilinear(bend, k, fx, fy),
          v = bilinear(roll, k, fx, fy),
          vel = bilinear(speed, k, fx, fy);
        const phase = read(structure[q + 9]),
          wave =
            read(structure[q + 7]) * read(flutter[phase]) +
            read(structure[q + 8]) * read(flutterY[phase]);
        const soft = read(plants[n + 9]),
          b =
            soft *
            1.02 *
            (u + vel * (0.042 - read(plants[n + 8]) * 0.066) + wave * (0.018 + abs(u) * 0.049));
        const flex = (1.48 * b) / sqrt(2.19 + b * b),
          tilt = (0.47 * v + wave * 0.019) * soft;
        const glow = clamp(1 + 0.116 * u + 0.087 * v + 0.022 * vel, 0.81, 1.24);
        const f = kind === 3 || kind >= 7 ? read(plants[n + 10]) : 1;
        const arc = (read(plants[n + 6]) + flex) * f * 0.5;
        const da = arc - 0.5 * read(plants[n + 6]),
          dz = tilt * 0.5 * f;
        const co = 1 - 0.5 * da * da,
          cz = 1 - 0.5 * dz * dz,
          si = da * (1 - (da * da) / 6);
        const ex = read(structure[q + 6]) * co + read(structure[q + 5]) * si,
          ey = read(structure[q + 5]) * co - read(structure[q + 6]) * si;
        const zz = read(structure[q + 3]) * cz - read(structure[q + 4]) * dz,
          zd = read(structure[q + 4]) * cz + read(structure[q + 3]) * dz;
        const r = length * f * (1 - arc * arc * (1 / 6 - (arc * arc) / 120));
        const L = r / (1 - (0.00052 * r * zd) / scale);
        const tx = x + L * ex * zz,
          ty = y - L * (ey * zz - 0.31 * zd);
        const c = shade(read(colours[i * 2 + 1]), kind < 4 ? glow : 0.93 + (glow - 1) * 0.52);
        if (kind <= 2) {
          const curve = arc * 0.24;
          const mx = mix(x, tx, 0.55) + (ty - y) * curve,
            my = mix(y, ty, 0.55) - (tx - x) * curve;
          const wide = wid * (kind === 0 ? 1.48 : kind === 1 ? 0.93 : 0.61);
          dab(x, y, mx, my, wide, wide * 0.93, shade(read(colours[i * 2]), glow));
          dab(mx, my, tx, ty, wide * 0.93, wide * (kind === 0 ? 0.21 : 0.07), c);
        } else if (kind === 4 || kind === 5) {
          head(tx, ty, 0.61 * (0.09 * v + 0.49 * flex + 0.01 * wave), n, kind, 0.61 + 0.39 * glow);
        } else if (kind === 6) {
          const dy = read(plants[n + 11]) * scale * 0.92;
          floret(tx, ty, wid, dy, c, 0.45 - read(plants[n + 8]) * 0.44 - flex * 0.35);
        } else {
          const orient = read(plants[n + 11]),
            angle =
              read(plants[n + 3]) +
              2 * arc -
              0.5 * read(plants[n + 6]) +
              orient * (kind === 8 ? 0.83 : 1);
          const size = kind === 3 ? length * read(plants[n + 14]) : read(plants[n + 14]) * scale;
          const bx = tx + size * sin(angle),
            by = ty - size * cos(angle);
          const mx = mix(tx, bx, 0.54) + (by - ty) * 0.1 * orient,
            my = mix(ty, by, 0.54) - (bx - tx) * 0.1 * orient;
          dab(tx, ty, mx, my, 0.42 * wid, wid, shade(read(colours[i * 2]), glow));
          dab(mx, my, bx, by, wid, wid * 0.15, c);
        }
      }
      // Light scatter from the linen surface softens adjacent brush marks.
      for (let i = 1; i < pixels.length - 1; i++) {
        const p = read(pixels[i]);
        if (!p) continue;
        const prev = read(pixels[i - 1]) || p,
          next = read(pixels[i + 1]) || p;
        const side = ((prev & 0xfefefe) >>> 1) + ((next & 0xfefefe) >>> 1);
        pixels[i] =
          0xff000000 |
          (((p & 0xfefefe) >>> 1) + ((side & 0xfcfcfc) >>> 2) + ((p & 0xfcfcfc) >>> 2));
      }
      ctx.putImageData(img, 0, 0);
    };

    return true;
  }

  // Dew, insects and loose petals share the wind but have different amounts of inertia.
  const drifting: {
      sx: number;
      sy: number;
      when: number;
      dx: number;
      height: number;
      life: number;
      a: number;
      size: number;
      col: number;
      wind: number;
    }[] = [],
    driftR = rng(7961);
  const pollen = Array.from({ length: 42 }, (_, i) => ({
    x: (i % 2 ? 54 : 957) + 485 * driftR(),
    y: 656 + 342 * driftR(),
    k: driftR() * TAU,
    r: driftR() * 1.04 + 0.95,
  }));
  const warmGlow = layer(64, 64);
  const glow = warmGlow.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, '#fff7b6');
  glow.addColorStop(0.13, '#fff8a4b0');
  glow.addColorStop(0.4, '#ffb74b4d');
  glow.addColorStop(1, '#ffae2900');
  warmGlow.fillStyle = glow;
  warmGlow.fillRect(0, 0, 64, 64);
  function release(x: number, y: number) {
    if (drifting.length > 48) drifting.splice(0, drifting.length - 48);
    // The long gust lifts petals in turn as it reaches the two banks.
    for (let i = 0; i < 11; i++) {
      const wide = x < 0 || y < 711;
      let sx = wide ? (i % 2 ? 40 : 980) + 520 * driftR() : x + (driftR() - 0.5) * 318;
      if (sx > 620 && sx < 933) sx = sx < 780 ? 593 : 963;
      const sy = wide ? 826 + 143 * driftR() : clamp(y + (driftR() - 0.5) * 215, 746, 976);
      const a = driftR() * TAU;
      drifting.push({
        sx,
        sy,
        when: state.time + 0.09 + hypot(x - sx, (y - sy) * 1.3) / gustSpeed + 0.22 * driftR(),
        dx: 48 + driftR() * 93 + (sx - x > 0 ? 24 : -100),
        height: 73 + driftR() * 115,
        life: 2.1 + driftR() * 2.28,
        a,
        size: 2.6 + driftR() * 4.1,
        col: i % 5,
        wind: 0.42 + 0.25 * driftR(),
      });
    }
  }
  function petals() {
    for (let i = drifting.length - 1; i >= 0; i--) {
      const p = read(drifting[i]),
        age = state.time - p.when;
      if (age < 0) continue;
      const f = age / p.life;
      if (f > 1) {
        drifting.splice(i, 1);
        continue;
      }
      const rise = 1 - exp(-4.3 * f);
      const x = p.sx + p.dx * rise + f * 97 + 21 * rise * sin(age * 4.3 + p.a);
      const y = p.sy - p.height * rise + (p.height + 105) * f * f + sin(5 * age + p.a) * rise * 16;
      const radius = p.size;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = clamp(min(f * 17, (1 - f) * 4)) * 0.94;
      if (state.dusk > 0.05) {
        ctx.globalAlpha *= state.dusk;
        ctx.drawImage(warmGlow.canvas, -16, -16, 32, 32);
        dot(ctx, 0, 0, 2.1, 2.1, 0, '#fff1ac');
      }
      ctx.globalAlpha = clamp(min(f * 17, (1 - f) * 4)) * 0.91 * (1 - state.dusk);
      ctx.rotate(p.a + age * (2.5 + p.wind));
      ctx.scale(radius * (0.55 + 0.45 * sin(age * 6 + p.a)), radius);
      ctx.fillStyle = read(['#fdaf68', '#e46e46', '#fff2c8', '#f6d794', '#eab5aa'][p.col]);
      ctx.beginPath();
      ctx.moveTo(-0.52, 0.62);
      ctx.bezierCurveTo(-1.36, -0.25, -0.45, -1.25, 0.84, -1);
      ctx.quadraticCurveTo(1.48, 0.46, -0.52, 0.62);
      ctx.fill();
      ctx.restore();
    }
  }
  const hostA: Host = {
      x: 310,
      tipX: 310,
      homeY: 904,
      h: 109,
      tipY: 904,
      r: 18,
      tilt: 0,
    },
    hostB: Host = { x: 1158, tipX: 1158, homeY: 807, h: 93, tipY: 807, r: 15, tilt: 0 };
  const amber = butterfly(hostA, 2.4, '#ffb14f', 1.06);
  const cream = butterfly(hostB, 9.3, '#ffefb9', 0.77);
  function atmosphere(seconds: number) {
    for (const p of pollen) {
      const a = state.time * 0.44 + p.k;
      const x = p.x + 41 * cos(a * 0.76) + 14 * sin(a * 2.08),
        y = p.y + 39 * sin(a * 1.04) + 13 * sin(a * 2.31);
      const lum = (0.5 + 0.5 * sin(p.k * 4 + state.time * (1.21 + 0.034 * p.k))) ** 2;
      if (state.dusk > 0.04) {
        ctx.globalAlpha = state.dusk * lum * 0.82;
        ctx.drawImage(warmGlow.canvas, x - 17, y - 17, 34, 34);
      }
      ctx.globalAlpha = lum * (0.54 + 0.43 * state.dusk);
      dot(ctx, x, y, p.r, p.r * 0.91, 0.42, '#fff4bf');
    }
    for (let i = 0; i < 34; i++) {
      const x = 139 + 200 * (0.5 + 0.5 * sin(45.1 * i)),
        y = 669 + 18 * cos(i * 27.3);
      const a = (0.5 + 0.5 * sin(state.time * 1.58 + 7 * i)) ** 4;
      ctx.globalAlpha = (0.72 - 0.4 * state.dusk) * a;
      ctx.fillStyle = '#fffbde';
      ctx.fillRect(x, y, 2 + 8 * a, 1.35);
    }
    if (state.dusk > 0.05) {
      for (const [x, y, r] of [
        [1138, 572, 26],
        [1171, 574, 22],
        [1218, 570, 35],
      ] as const) {
        ctx.globalAlpha = state.dusk * (0.28 + 0.07 * cos(state.time * 1.64 + x));
        ctx.drawImage(warmGlow.canvas, x - r, y - r, 2 * r, 2 * r);
      }
      for (const [x, y] of [
        [345, 160],
        [477, 68],
        [893, 54],
        [968, 181],
        [1065, 105],
        [1098, 137],
        [1198, 94],
        [1283, 47],
        [701, 312],
        [1403, 189],
        [530, 234],
      ] as const) {
        const shine = (0.5 + 0.5 * cos(state.time * 1.39 + x)) ** 6 * state.dusk;
        ctx.globalAlpha = shine * 0.38;
        ctx.drawImage(warmGlow.canvas, x - 7, y - 7, 14, 14);
        ctx.globalAlpha = shine;
        dot(ctx, x, y, 1.13, 1.13, 0, '#fff4d2');
      }
    }
    // Keep the banks and lift in phase with the flight path through theme changes.
    ctx.globalAlpha = 0.96 * clamp(1 - 1.6 * state.dusk);
    amber(ctx, state.time, seconds, brush);
    cream(ctx, state.time, seconds, brush);
    ctx.globalAlpha = 1;
    petals();
  }

  const plants = meadowPlants(hostA, hostB);
  function advance(seconds: number) {
    const count = Math.ceil(seconds * 65);
    for (let i = 0; i < count; i++) {
      const dt = seconds / count;
      state.time += dt;
      springStep(dt);
    }
  }
  advance(1);
  initTrees();
  try {
    init();
  } catch {
    initCanvas();
  }
  return {
    move(p) {
      brush = p && p.y >= 510 ? p : null;
      move(brush);
    },
    tap(x, y) {
      const row = max(626, y);
      blow(x, row, 1.04);
      release(x, row);
    },
    draw(seconds, light) {
      state.dusk = light;
      advance(seconds);
      treesPass();
      if (gl?.isContextLost()) initCanvas();
      plantsPass();
      ctx.drawImage(turf, 0, 510, 1536, 514);
      atmosphere(seconds);
    },
  };
}
