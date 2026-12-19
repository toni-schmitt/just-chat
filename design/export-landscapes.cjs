// Optional artwork tool. Run with Electron after npm run build, with cwebp on PATH.
// Write a new set for review without modifying the originals or the installed app.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { resolve, join } = require('node:path');

const root = resolve(__dirname, '..');
const art = join(root, 'assets/stillwater');
mkdirSync(join(root, '.local'), { recursive: true });
const dest = mkdtempSync(join(root, '.local/landscapes-'));
const profile = join(dest, 'profile');
mkdirSync(profile);
app.setPath('userData', profile);
if (process.platform === 'darwin') app.setActivationPolicy('accessory');

// Use the shipped worker so the painter, motion settings and initial pose stay
// in sync. The temporary, local page has no app preload or provider access.
async function firstFrame(page, scene, dark) {
  const { preview, layer } = await page.executeJavaScript(`(async () => {
    const scene = ${JSON.stringify(scene)}, dark = ${JSON.stringify(dark)};
    const [day, night] = await Promise.all(['sunrise', 'dusk'].map(async theme => {
      const img = new Image();
      img.src = '../../assets/stillwater/painting/' + scene + '-' + theme + '.png';
      await img.decode();
      return img;
    }));
    const source = dark ? night : day;
    const w = source.naturalWidth, h = source.naturalHeight;
    const canvas = document.createElement('canvas'), workerCanvas = document.createElement('canvas');
    canvas.width = workerCanvas.width = w;
    canvas.height = workerCanvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    const base = ctx.getImageData(0, 0, w, h).data;
    const [dayImg, nightImg] = await Promise.all([createImageBitmap(day), createImageBitmap(night)]);
    const output = workerCanvas.transferControlToOffscreen();
    const worker = new Worker('../../dist/renderer/painting/worker.js', { type: 'module' });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Painting timed out')), 15000);
        worker.onmessage = ({ data }) => {
          if (data === 'ready') worker.postMessage({ dark, seconds: 0, brush: null, tap: null });
          if (data === (dark ? 'dusk' : 'sunrise')) {
            clearTimeout(timer);
            resolve();
          }
        };
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({ scene, dayImg, nightImg, output }, [dayImg, nightImg, output]);
      });
      // The worker can acknowledge a draw before the compositor commits it.
      ctx.clearRect(0, 0, w, h);
      for (let attempt = 0; attempt < 120; attempt++) {
        await new Promise(requestAnimationFrame);
        ctx.drawImage(workerCanvas, 0, 0);
        if (ctx.getImageData(0, 0, 1, 1).data[3] === 255) break;
      }
      // Capture the complete pose before isolating the transparent layer.
      // Otherwise the boats and flowers pop into view when the full art loads.
      const preview = canvas.toDataURL('image/png').split(',')[1];
      const frame = ctx.getImageData(0, 0, w, h), data = frame.data;
      for (let i = 0; i < base.length; i += 4) {
        if (data[i+3] !== 255) throw new Error('Incomplete painting');
        if (data[i] === base[i] && data[i+1] === base[i+1] && data[i+2] === base[i+2])
          data.fill(0, i, i+4);
      }
      ctx.putImageData(frame, 0, 0);
      return { preview, layer: canvas.toDataURL('image/png').split(',')[1] };
    } finally {
      worker.terminate();
    }
  })()`);
  return { preview: Buffer.from(preview, 'base64'), layer: Buffer.from(layer, 'base64') };
}

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        offscreen: true,
      },
    });
    const page = join(dest, 'canvas.html');
    writeFileSync(
      page,
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; object-src 'none'">`,
    );
    await window.loadFile(page);
    for (const dir of ['cards/painting', 'painting/rest'])
      mkdirSync(join(dest, dir), { recursive: true });
    for (const scene of ['lake', 'meadow', 'coast']) {
      for (const theme of ['sunrise', 'dusk']) {
        const name = `${scene}-${theme}`;
        const thumbnail = ['-quiet', '-metadata', 'icc', '-resize', '512', '0', '-q', '91'];
        execFileSync('cwebp', [
          ...thumbnail,
          join(art, name + '.webp'),
          '-o',
          join(dest, 'cards', name + '.webp'),
        ]);
        const { preview, layer } = await firstFrame(window.webContents, scene, theme === 'dusk');
        execFileSync(
          'cwebp',
          [...thumbnail, '-o', join(dest, 'cards/painting', name + '.webp'), '--', '-'],
          { input: preview },
        );
        execFileSync(
          'cwebp',
          [
            '-quiet',
            '-lossless',
            '-m',
            '4',
            '-q',
            '76',
            '-o',
            join(dest, 'painting/rest', name + '.webp'),
            '--',
            '-',
          ],
          { input: layer },
        );
        console.log(name);
      }
    }
    console.log(dest);
    app.exit(0);
  })
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
