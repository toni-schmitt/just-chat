import { dockPhotoSize as size } from '../shared/ipc.ts';
import type { Scene } from './painting/art.ts';

// Only the small, opaque, square crop crosses into the main process. The
// original path and the stored photo stay out of the system's icon cache.
async function crop(photo: HTMLImageElement): Promise<Uint8Array<ArrayBuffer>> {
  await photo.decode();
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Photo canvas unavailable');
  const w = photo.naturalWidth;
  const h = photo.naturalHeight;
  const side = Math.min(w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fffaef';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(photo, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  return new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer);
}

export function dockIcon() {
  let last = '';
  let selected: HTMLImageElement | undefined;
  let request = 0;
  return (
    scene: Scene | 'photo',
    style: 'normal' | 'painting',
    dark: boolean,
    motion: boolean,
    photo: HTMLImageElement | undefined,
  ) => {
    if (window.justChat.platform !== 'darwin') return;
    const theme = dark ? 'dusk' : 'sunrise';
    const key = scene === 'photo' ? String(motion) : [scene, style, theme, motion].join('/');
    const image = scene === 'photo' ? photo : undefined;
    if (last === key && selected === image) return;
    last = key;
    selected = image;
    const current = ++request;
    if (scene !== 'photo') {
      window.justChat.setDockIcon({ scene, style, theme, motion });
    } else if (image) {
      void crop(image).then(
        pixels => {
          if (current === request) window.justChat.setDockIcon({ scene, pixels, motion });
        },
        () => {
          if (current === request)
            window.justChat.setDockIcon({ scene: 'lake', style, theme, motion });
        },
      );
    }
  };
}
