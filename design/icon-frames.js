// The horizon runs under the first ripple. Coordinates are fractions of the
// source width, height, and height respectively.
const crops = {
  normal: { lake: [0.48, 0.723, 0.5], meadow: [0.36, 0.698, 0.56], coast: [0.575, 0.655, 0.62] },
  painting: { lake: [0.47, 0.6, 0.72], meadow: [0.46, 0.575, 0.74], coast: [0.5, 0.543, 0.8] },
};

async function load(path) {
  const img = new Image();
  img.src = '../../assets/stillwater/' + path;
  await img.decode();
  return img;
}

async function capture(scene, theme, style, pixels) {
  const [center, horizon, span] = crops[style][scene];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  function crop(source) {
    const side = Math.min(span * source.height, source.width, source.height);
    const x = Math.max(0, Math.min(center * source.width - side / 2, source.width - side));
    const y = Math.max(0, Math.min(horizon * source.height - (380 / 824) * side, source.height - side));
    ctx.drawImage(source, x, y, side, side, 0, 0, pixels, pixels);
  }
  function png() {
    return canvas.toDataURL('image/png').split(',')[1];
  }
  if (style === 'normal') {
    crop(await load(scene + '-' + theme + '.webp'));
    return [png()];
  }

  // Capture five seconds from the same worker as the app. Simulate at 12 Hz
  // (the worker caps each step at 100 ms), sampling every other frame.
  const source = document.createElement('canvas');
  const [dayImg, nightImg] = await Promise.all(
    ['sunrise', 'dusk'].map(async name =>
      createImageBitmap(await load('painting/' + scene + '-' + name + '.png')),
    ),
  );
  source.width = dayImg.width;
  source.height = dayImg.height;
  const output = source.transferControlToOffscreen();
  const worker = new Worker('../../dist/renderer/painting/worker.js', { type: 'module' });
  function send(message, expected, transfers = []) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Painting timed out')), 15000);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessage = event => {
        if (event.data !== expected) return;
        clearTimeout(timer);
        resolve();
      };
      worker.postMessage(message, transfers);
    });
  }
  const warmup = 10,
    count = 30,
    blend = 6;
  const frames = [];
  try {
    await send({ scene, dayImg, nightImg, output }, 'ready', [dayImg, nightImg, output]);
    const tick = { dark: theme === 'dusk', seconds: 1 / 12, brush: null, tap: null };
    for (let i = -warmup; i < count + blend; i++) {
      await send(tick, theme);
      await send(tick, theme);
      if (i < 0) continue;
      // Give Chromium a paint after the worker acknowledges its last draw.
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      crop(source);
      if (!ctx.getImageData(0, 0, 1, 1).data[3]) throw new Error('Empty frame');
      frames.push(await createImageBitmap(canvas));
    }
    return frames.slice(0, count).map((frame, i) => {
      ctx.globalAlpha = 1;
      ctx.drawImage(frame, 0, 0);
      if (i < blend) {
        ctx.globalAlpha = 1 - i / blend;
        ctx.drawImage(frames[count + i], 0, 0);
      }
      return png();
    });
  } finally {
    worker.terminate();
    for (const frame of frames) frame.close();
  }
}
