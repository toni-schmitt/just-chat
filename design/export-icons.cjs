// Optional artwork tool for macOS. Run npm run build, then
// env -u ELECTRON_RUN_AS_NODE npx electron design/export-icons.cjs
// with img2webp and cwebp on PATH.
// Review the output in .local before copying it into assets/.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
mkdirSync(join(root, '.local'), { recursive: true });
const out = mkdtempSync(join(root, '.local/icons-'));
const profile = join(out, 'profile');
mkdirSync(profile);
app.setPath('userData', profile);
app.setActivationPolicy('accessory');

function writeICO(images) {
  // A directory of PNG entries. In an ICO header zero means 256 pixels.
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  const data = images.map(([size, png], i) => {
    const pos = 6 + 16 * i;
    header[pos] = header[pos + 1] = size % 256;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += png.length;
    return png;
  });
  writeFileSync(join(out, 'icon.ico'), Buffer.concat([header, ...data]));
}

function exportIcons(lake) {
  const renderer = join(out, 'render');
  execFileSync('clang', [
    '-fobjc-arc',
    '-O2',
    '-framework',
    'Foundation',
    '-framework',
    'CoreGraphics',
    '-framework',
    'ImageIO',
    join(__dirname, 'icon.m'),
    join(root, 'src/desktop/macos/DockArt.m'),
    '-o',
    renderer,
  ]);
  const iconset = join(out, 'icon.iconset');
  mkdirSync(iconset);
  const generate = size => {
    const path = join(out, size + '.png');
    execFileSync(renderer, [lake, String(size), path]);
    return path;
  };
  for (const size of [16, 32, 128, 256, 512]) {
    const base = join(iconset, 'icon_' + size + 'x' + size);
    copyFileSync(generate(size), base + '.png');
    copyFileSync(generate(size * 2), base + '@2x.png');
  }
  execFileSync('iconutil', ['-c', 'icns', iconset]);
  copyFileSync(join(out, '1024.png'), join(out, 'icon.png'));
  writeICO([16, 24, 32, 48, 64, 128, 256].map(size => [size, readFileSync(generate(size))]));
}

async function run() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      offscreen: true,
      backgroundThrottling: false,
    },
  });
  const page = join(out, 'canvas.html');
  writeFileSync(
    page,
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; object-src 'none'"><script src="../../design/icon-frames.js"></script>`,
  );
  await window.loadFile(page);
  async function frames(...args) {
    const result = await window.webContents.executeJavaScript(
      'capture(...' + JSON.stringify(args) + ')',
    );
    return result.map((data, i) => {
      const file = join(out, 'frame-' + i + '.png');
      writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    });
  }
  exportIcons((await frames('lake', 'sunrise', 'normal', 824))[0]);
  for (const style of ['normal', 'painting']) {
    const folder = join(out, 'dock', style);
    mkdirSync(folder, { recursive: true });
    for (const scene of ['lake', 'meadow', 'coast']) {
      for (const theme of ['sunrise', 'dusk']) {
        const name = join(folder, scene + '-' + theme + '.webp');
        const input = await frames(scene, theme, style, 206);
        if (style === 'normal') {
          execFileSync('cwebp', ['-quiet', '-q', '94', input[0], '-o', name]);
        } else {
          execFileSync('img2webp', ['-d', '167', '-lossy', '-q', '91', ...input, '-o', name]);
        }
        console.log(name);
      }
    }
  }
  console.log(out);
}

app
  .whenReady()
  .then(run)
  .then(() => app.exit(0))
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
